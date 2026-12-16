#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import {
  SqliteDecisionLedger,
  TldrDecisionRuntime,
  trimProposal,
  type DecisionOption,
  type EphemeralQueryMode
} from '../../core/src/index.ts';
import {
  EphemeralSttEngine,
  EphemeralVisionEngine,
  sha256Hex
} from '../../stt-vision/src/index.ts';
import { runMcpServerCli } from '../../mcp/src/server.ts';

export interface TldrConfig {
  readonly schemaVersion: '1';
  readonly workspace: string;
  readonly region: string;
  readonly ledgerPath: string;
  readonly channels: readonly string[];
  readonly mcp: {
    readonly stdio: {
      readonly command: string;
      readonly args: readonly string[];
    };
    readonly http: {
      readonly port: number;
      readonly endpoint: string;
    };
  };
}

export interface ParsedCliArgs {
  readonly command: string;
  readonly positionals: readonly string[];
  readonly flags: Readonly<Record<string, string | boolean>>;
  readonly rawSubArgs: readonly string[];
}

export interface CliIo {
  readonly cwd?: string;
  readonly stdin?: NodeJS.ReadableStream;
  readonly stdout?: NodeJS.WritableStream;
  readonly stderr?: NodeJS.WritableStream;
  readonly isTTY?: boolean;
}

const VALUE_FLAGS = new Set([
  'workspace',
  'region',
  'dir',
  'title',
  'decision-id',
  'choose',
  'ask',
  'ask-mode',
  'signer',
  'channel',
  'channels',
  'db',
  'query',
  'threshold',
  'port',
  'host',
  'image',
  'clipboard-image',
  'audio'
]);

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let command = '';
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  let commandIdx = -1;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? '';
    if (!command && !token.startsWith('-')) {
      command = token;
      commandIdx = i;
      continue;
    }

    if (token === '--') {
      for (let j = i + 1; j < argv.length; j += 1) {
        positionals.push(argv[j] ?? '');
      }
      break;
    }

    if (token.startsWith('--')) {
      const withoutPrefix = token.slice(2);
      const eqIdx = withoutPrefix.indexOf('=');
      if (eqIdx !== -1) {
        const key = withoutPrefix.slice(0, eqIdx);
        const val = withoutPrefix.slice(eqIdx + 1);
        flags[key] = val;
      } else if (VALUE_FLAGS.has(withoutPrefix) && i + 1 < argv.length) {
        flags[withoutPrefix] = argv[i + 1] ?? '';
        i += 1;
      } else {
        flags[withoutPrefix] = true;
      }
      continue;
    }

    if (token === '-h') {
      flags.help = true;
      continue;
    }
    if (token === '-v') {
      flags.version = true;
      continue;
    }

    positionals.push(token);
  }

  const rawSubArgs = commandIdx >= 0 ? argv.slice(commandIdx + 1) : [];
  return { command, positionals, flags, rawSubArgs };
}

function getStringFlag(
  flags: Readonly<Record<string, string | boolean>>,
  key: string
): string | undefined {
  const val = flags[key];
  if (typeof val === 'string' && val.trim().length > 0) {
    return val.trim();
  }
  return undefined;
}

function getBoolFlag(
  flags: Readonly<Record<string, string | boolean>>,
  key: string
): boolean {
  return flags[key] === true || flags[key] === 'true';
}

async function readStreamText(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function loadLocalConfig(cwd: string): Partial<TldrConfig> | undefined {
  const configPath = path.join(cwd, 'tldr.config.json');
  if (!existsSync(configPath)) return undefined;
  try {
    const raw = readFileSync(configPath, 'utf8');
    return JSON.parse(raw) as Partial<TldrConfig>;
  } catch {
    return undefined;
  }
}

function resolveDbAndWorkspace(
  cwd: string,
  flags: Readonly<Record<string, string | boolean>>
): { readonly dbPath: string; readonly workspace: string; readonly explicitWorkspace?: string } {
  const config = loadLocalConfig(cwd);
  const explicitDb = getStringFlag(flags, 'db');
  const explicitWorkspace = getStringFlag(flags, 'workspace');
  const workspace = explicitWorkspace ?? config?.workspace ?? 'default';

  let dbPath: string;
  if (explicitDb) {
    dbPath = explicitDb === ':memory:' ? ':memory:' : path.resolve(cwd, explicitDb);
  } else if (config?.ledgerPath) {
    dbPath =
      config.ledgerPath === ':memory:' ? ':memory:' : path.resolve(cwd, config.ledgerPath);
  } else {
    dbPath = path.resolve(cwd, 'tldr-ledger.sqlite');
  }

  return {
    dbPath,
    workspace,
    ...(explicitWorkspace !== undefined ? { explicitWorkspace } : {})
  };
}

export function buildMcpConfigSnippets(opts: {
  readonly workspace: string;
  readonly ledgerPath: string;
  readonly httpPort?: number;
}): {
  readonly gemini: Record<string, unknown>;
  readonly claudeDesktop: Record<string, unknown>;
  readonly claudeCodeCommand: string;
  readonly chatgptHttpUrl: string;
  readonly chatgptLaunchCommand: string;
} {
  const port = opts.httpPort ?? 3333;
  const serverDef = {
    command: 'npx',
    args: ['-y', '@134ch/tldr-mcp', '--workspace', opts.workspace, '--db', opts.ledgerPath]
  };
  return {
    gemini: {
      mcpServers: {
        tldr: serverDef
      }
    },
    claudeDesktop: {
      mcpServers: {
        tldr: serverDef
      }
    },
    claudeCodeCommand: `claude mcp add tldr -- npx -y @134ch/tldr-mcp --workspace ${opts.workspace} --db ${opts.ledgerPath}`,
    chatgptHttpUrl: `http://127.0.0.1:${port}/mcp`,
    chatgptLaunchCommand: `tldr mcp --http --port ${port} --workspace ${opts.workspace} --db ${opts.ledgerPath}`
  };
}

function resolveOptionSelection(
  options: readonly DecisionOption[],
  chooseArg: string
): DecisionOption {
  const normalized = chooseArg.trim();
  const exact = options.find((o) => o.id === normalized);
  if (exact) return exact;

  const caseInsensitive = options.find((o) => o.id.toLowerCase() === normalized.toLowerCase());
  if (caseInsensitive) return caseInsensitive;

  if (normalized.toLowerCase() === 'recommended') {
    const rec = options.find((o) => o.recommended) ?? options[0];
    if (rec) return rec;
  }

  const numericIdx = Number(normalized);
  if (Number.isInteger(numericIdx) && numericIdx >= 1 && numericIdx <= options.length) {
    const byNum = options[numericIdx - 1];
    if (byNum) return byNum;
  }

  const validList = options.map((o, i) => `${i + 1}:${o.id}`).join(', ');
  throw new Error(`Option '${chooseArg}' not found. Valid options: ${validList}`);
}

function detectImageMimeFromPath(filePath: string, bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' {
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    return 'image/webp';
  }
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/png';
}

function formatUsage(): string {
  return [
    'tldr — Trim · Lock · Decide · Run (v0.1.0)',
    '',
    'Commands:',
    '  init   [--workspace <slug>] [--region <weur>] [--dir <targetDir>] [--db <sqlitePath>] [--json]',
    '  trim   <text> [--stdin] [--title <title>] [--json]',
    '  lock   <text> [--stdin] [--choose <optionId>] [--ask <question>] [--image <path>] [--audio <path>] [--signer <handle>] [--db <sqlitePath>] [--json]',
    '  ledger <list|lookup|export|erase> [--query <q>] [--workspace <w>] [--threshold <n>] [--db <sqlitePath>] [--json]',
    '  connect [--workspace <slug>] [--region <weur>] [--channels <csv>] [--dir <targetDir>] [--json]',
    '  mcp    [--http] [--port <port>] [--host <host>] [--db <sqlitePath>] [--workspace <slug>]',
    '',
    'Options:',
    '  -h, --help      Show help',
    '  -v, --version   Show version'
  ].join('\n');
}

async function handleInit(
  parsed: ParsedCliArgs,
  cwd: string,
  stdout: NodeJS.WritableStream
): Promise<number> {
  const targetDir = path.resolve(cwd, getStringFlag(parsed.flags, 'dir') ?? '.');
  const workspace = getStringFlag(parsed.flags, 'workspace') ?? 'default';
  const region = getStringFlag(parsed.flags, 'region') ?? 'weur';
  const rawDbFlag = getStringFlag(parsed.flags, 'db');
  const ledgerPathSetting = rawDbFlag ?? './tldr-ledger.sqlite';
  const resolvedLedgerPath =
    ledgerPathSetting === ':memory:'
      ? ':memory:'
      : path.resolve(targetDir, ledgerPathSetting);

  mkdirSync(targetDir, { recursive: true });
  if (resolvedLedgerPath !== ':memory:') {
    mkdirSync(path.dirname(resolvedLedgerPath), { recursive: true });
  }

  const ledger = new SqliteDecisionLedger(resolvedLedgerPath);
  ledger.close();

  const config: TldrConfig = {
    schemaVersion: '1',
    workspace,
    region,
    ledgerPath: ledgerPathSetting,
    channels: ['mcp', 'cli'],
    mcp: {
      stdio: {
        command: 'npx',
        args: ['-y', '@134ch/tldr-mcp', '--workspace', workspace, '--db', resolvedLedgerPath]
      },
      http: {
        port: 3333,
        endpoint: 'http://127.0.0.1:3333/mcp'
      }
    }
  };

  const configPath = path.join(targetDir, 'tldr.config.json');
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');

  const mcpSnippets = buildMcpConfigSnippets({
    workspace,
    ledgerPath: resolvedLedgerPath
  });

  if (getBoolFlag(parsed.flags, 'json')) {
    stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          configPath,
          ledgerPath: resolvedLedgerPath,
          config,
          mcpSnippets
        },
        null,
        2
      )}\n`
    );
    return 0;
  }

  stdout.write(
    [
      `Initialized TLDR workspace '${workspace}' (${region})`,
      `  Config: ${configPath}`,
      `  Ledger: ${resolvedLedgerPath}`,
      '',
      'MCP Setup Instructions:',
      '',
      '1) Gemini CLI (~/.gemini/settings.json) & Antigravity (mcp_config.json):',
      JSON.stringify(mcpSnippets.gemini, null, 2),
      '',
      '2) Claude Desktop (claude_desktop_config.json) & Claude Code:',
      JSON.stringify(mcpSnippets.claudeDesktop, null, 2),
      `   Claude Code CLI: ${mcpSnippets.claudeCodeCommand}`,
      '',
      '3) ChatGPT (Streamable HTTP MCP Connector):',
      `   Start server: ${mcpSnippets.chatgptLaunchCommand}`,
      `   Connect URL:  ${mcpSnippets.chatgptHttpUrl}`
    ].join('\n') + '\n'
  );
  return 0;
}

async function handleConnect(
  parsed: ParsedCliArgs,
  cwd: string,
  stdout: NodeJS.WritableStream
): Promise<number> {
  const targetDir = path.resolve(cwd, getStringFlag(parsed.flags, 'dir') ?? '.');
  mkdirSync(targetDir, { recursive: true });
  const existing = loadLocalConfig(targetDir);

  const workspace = getStringFlag(parsed.flags, 'workspace') ?? existing?.workspace ?? 'default';
  const region = getStringFlag(parsed.flags, 'region') ?? existing?.region ?? 'weur';
  const channelsCsv = getStringFlag(parsed.flags, 'channels');
  const channels = channelsCsv
    ? channelsCsv.split(',').map((c) => c.trim()).filter(Boolean)
    : existing?.channels ?? ['mcp', 'cli'];
  const ledgerPath = existing?.ledgerPath ?? './tldr-ledger.sqlite';
  const resolvedLedgerPath =
    ledgerPath === ':memory:' ? ':memory:' : path.resolve(targetDir, ledgerPath);

  const updated: TldrConfig = {
    schemaVersion: '1',
    workspace,
    region,
    ledgerPath,
    channels,
    mcp: existing?.mcp ?? {
      stdio: {
        command: 'npx',
        args: ['-y', '@134ch/tldr-mcp', '--workspace', workspace, '--db', resolvedLedgerPath]
      },
      http: {
        port: 3333,
        endpoint: 'http://127.0.0.1:3333/mcp'
      }
    }
  };

  const configPath = path.join(targetDir, 'tldr.config.json');
  writeFileSync(configPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');

  if (getBoolFlag(parsed.flags, 'json')) {
    stdout.write(`${JSON.stringify({ ok: true, configPath, config: updated }, null, 2)}\n`);
    return 0;
  }

  stdout.write(
    [
      `Connected workspace '${workspace}' (${region})`,
      `  Channels: ${channels.join(', ')}`,
      `  Config:   ${configPath}`
    ].join('\n') + '\n'
  );
  return 0;
}

async function resolveProposalText(
  parsed: ParsedCliArgs,
  stdin: NodeJS.ReadableStream,
  isTTY: boolean
): Promise<string> {
  const useStdin = getBoolFlag(parsed.flags, 'stdin');
  const positionalText = parsed.positionals.join(' ').trim();
  if (useStdin || (!positionalText && !isTTY)) {
    const piped = await readStreamText(stdin);
    if (piped.trim().length > 0) {
      return piped.trim();
    }
  }
  return positionalText;
}

async function handleTrim(
  parsed: ParsedCliArgs,
  stdin: NodeJS.ReadableStream,
  stdout: NodeJS.WritableStream,
  stderr: NodeJS.WritableStream,
  isTTY: boolean
): Promise<number> {
  const rawText = await resolveProposalText(parsed, stdin, isTTY);
  if (!rawText) {
    stderr.write('tldr trim requires proposal text via argument or --stdin.\n');
    return 1;
  }

  const title = getStringFlag(parsed.flags, 'title');
  const decisionId = getStringFlag(parsed.flags, 'decision-id');
  const opts: { title?: string; decisionId?: string } = {};
  if (title) opts.title = title;
  if (decisionId) opts.decisionId = decisionId;

  const brief = trimProposal(rawText, opts);
  if (getBoolFlag(parsed.flags, 'json')) {
    stdout.write(`${JSON.stringify(brief, null, 2)}\n`);
    return 0;
  }

  const lines = [
    `[TRIM] ${brief.title} (${brief.decisionId})`,
    ...brief.lines.map((l) => `  • ${l}`),
    '',
    'Options:',
    ...brief.options.map(
      (o, idx) =>
        `  [${idx + 1}] ${o.id} — ${o.label}${o.recommended ? ' [RECOMMENDED]' : ''}\n      ${o.summary}`
    ),
    '',
    'Speculative Chips:',
    ...brief.chips.map((c) => `  • ${c.id} (${c.label}): ${c.cachedAnswer}`)
  ];
  stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

async function handleLock(
  parsed: ParsedCliArgs,
  cwd: string,
  stdin: NodeJS.ReadableStream,
  stdout: NodeJS.WritableStream,
  stderr: NodeJS.WritableStream,
  isTTY: boolean
): Promise<number> {
  const rawText = await resolveProposalText(parsed, stdin, isTTY);
  if (!rawText) {
    stderr.write('tldr lock requires proposal text via argument or --stdin.\n');
    return 1;
  }

  const { dbPath, workspace } = resolveDbAndWorkspace(cwd, parsed.flags);
  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const ledger = new SqliteDecisionLedger(dbPath);
  const runtime = new TldrDecisionRuntime({ ledger, workspace });

  try {
    const title = getStringFlag(parsed.flags, 'title');
    const decisionId = getStringFlag(parsed.flags, 'decision-id');
    const trimOpts: { title?: string; decisionId?: string } = {};
    if (title) trimOpts.title = title;
    if (decisionId) trimOpts.decisionId = decisionId;

    const brief = await runtime.trim(rawText, trimOpts);
    const lock = await runtime.lock(brief, 'cli-agent');

    let inquiry: Record<string, unknown> | undefined;
    let attachmentSha256: string | undefined;

    const imagePath =
      getStringFlag(parsed.flags, 'image') ?? getStringFlag(parsed.flags, 'clipboard-image');
    const audioPath = getStringFlag(parsed.flags, 'audio');
    const askQuestion = getStringFlag(parsed.flags, 'ask');
    const askModeFlag = getStringFlag(parsed.flags, 'ask-mode');

    if (imagePath) {
      const absImg = path.resolve(cwd, imagePath);
      const rawBuf = readFileSync(absImg);
      const imageBytes = new Uint8Array(rawBuf.byteLength);
      rawBuf.copy(imageBytes);
      rawBuf.fill(0);

      const sha = sha256Hex(imageBytes);
      const mimeType = detectImageMimeFromPath(absImg, imageBytes);
      const vision = new EphemeralVisionEngine();
      const visionResult = await vision.inspectScreenshot({
        lockId: lock.lockId,
        mimeType,
        imageBytes,
        sha256: sha,
        ...(askQuestion ? { prompt: askQuestion } : {})
      });
      const zeroed = imageBytes.every((b) => b === 0);
      attachmentSha256 = visionResult.sha256;
      const askRes = await runtime.askInLock(
        lock.lockId,
        'vision',
        askQuestion ?? 'Inspect attached image',
        visionResult.sha256
      );
      inquiry = {
        ...askRes,
        visionAnswer: visionResult.answer,
        bufferZeroed: zeroed
      };
    } else if (audioPath) {
      const absAudio = path.resolve(cwd, audioPath);
      const rawBuf = readFileSync(absAudio);
      const audioBytes = new Uint8Array(rawBuf.byteLength);
      rawBuf.copy(audioBytes);
      rawBuf.fill(0);

      const stt = new EphemeralSttEngine();
      const sttResult = await stt.transcribeEphemeral({
        mimeType: 'audio/wav',
        buffer: audioBytes,
        durationMs: 0
      });
      const zeroed = audioBytes.every((b) => b === 0);
      const askRes = await runtime.askInLock(
        lock.lockId,
        'stt',
        askQuestion ?? sttResult.transcript
      );
      inquiry = {
        ...askRes,
        transcript: sttResult.transcript,
        purgedAudioBytes: sttResult.purgedAudioBytes,
        bufferZeroed: zeroed
      };
    } else if (askQuestion) {
      const mode: EphemeralQueryMode =
        askModeFlag === 'stt' || askModeFlag === 'vision' ? askModeFlag : 'chip';
      const askRes = await runtime.askInLock(lock.lockId, mode, askQuestion);
      inquiry = { ...askRes };
    }

    const chooseArg = getStringFlag(parsed.flags, 'choose');
    const signer = getStringFlag(parsed.flags, 'signer') ?? 'cli-user';
    const channel = getStringFlag(parsed.flags, 'channel') ?? 'cli';
    const asJson = getBoolFlag(parsed.flags, 'json');

    if (chooseArg) {
      const chosen = resolveOptionSelection(lock.brief.options, chooseArg);
      const commit = await runtime.decide(
        lock.lockId,
        chosen.id,
        signer,
        channel,
        attachmentSha256
      );

      if (asJson) {
        stdout.write(
          `${JSON.stringify(
            {
              stage: 'RUN',
              workspace,
              dbPath,
              lock,
              ...(inquiry ? { inquiry } : {}),
              commit
            },
            null,
            2
          )}\n`
        );
        return 0;
      }

      const lines = [
        `[LOCK] ${lock.brief.title} (${lock.lockId})`,
        ...(inquiry
          ? [`[ASK · 0 leaks] ${String(inquiry.visionAnswer ?? inquiry.answer ?? '')}`]
          : []),
        `[DECIDE -> RUN] Committed '${commit.selectedOptionId}' (${commit.chosenOption.label})`,
        `  Signer:        ${commit.signer}`,
        `  Ledger SHA256: ${commit.ledgerSha256}`,
        `  Purged asks:   ${commit.sideQueriesPurged}`
      ];
      stdout.write(`${lines.join('\n')}\n`);
      return 0;
    }

    if (isTTY && !asJson) {
      stdout.write(
        [
          `[LOCK] ${lock.brief.title} (${lock.lockId})`,
          ...lock.brief.lines.map((l) => `  • ${l}`),
          '',
          ...lock.brief.options.map(
            (o, i) =>
              `  [${i + 1}] ${o.id} — ${o.label}${o.recommended ? ' [RECOMMENDED]' : ''}\n      ${o.summary}`
          ),
          '',
          'Enter choice [1-' +
            String(lock.brief.options.length) +
            ' or optionId], "? <question>" to clarify in-lock, or "q" to cancel:'
        ].join('\n') + '\n'
      );

      const rl = createInterface({ input: stdin, output: stdout });
      try {
        for await (const line of rl) {
          const input = line.trim();
          if (!input) continue;
          if (input === 'q' || input === 'quit') {
            stdout.write('Lock cancelled without committing.\n');
            return 0;
          }
          if (input.startsWith('?')) {
            const q = input.slice(1).trim() || 'why';
            const ans = await runtime.askInLock(lock.lockId, 'chip', q);
            stdout.write(`[IN-LOCK · 0 leaks] ${ans.answer}\n`);
            continue;
          }
          try {
            const picked = resolveOptionSelection(lock.brief.options, input);
            const commit = await runtime.decide(
              lock.lockId,
              picked.id,
              signer,
              channel,
              attachmentSha256
            );
            stdout.write(
              `[RUN] Committed ${commit.selectedOptionId} (ledger ${commit.ledgerSha256})\n`
            );
            return 0;
          } catch (err) {
            stdout.write(`${err instanceof Error ? err.message : String(err)}\n`);
          }
        }
      } finally {
        rl.close();
      }
      return 0;
    }

    if (asJson) {
      stdout.write(
        `${JSON.stringify(
          {
            stage: lock.stage,
            workspace,
            dbPath,
            lock,
            ...(inquiry ? { inquiry } : {})
          },
          null,
          2
        )}\n`
      );
      return 0;
    }

    stdout.write(
      [
        `[LOCK] ${lock.brief.title} (${lock.lockId})`,
        ...lock.brief.lines.map((l) => `  • ${l}`),
        ...lock.brief.options.map((o, i) => `  [${i + 1}] ${o.id} — ${o.label}`),
        ...(inquiry ? [`[IN-LOCK · 0 leaks] ${String(inquiry.answer ?? '')}`] : []),
        `Re-run with --choose <optionId> to commit.`
      ].join('\n') + '\n'
    );
    return 0;
  } finally {
    ledger.close();
  }
}

async function handleLedger(
  parsed: ParsedCliArgs,
  cwd: string,
  stdout: NodeJS.WritableStream,
  stderr: NodeJS.WritableStream
): Promise<number> {
  const action = parsed.positionals[0] ?? '';
  if (action !== 'list' && action !== 'lookup' && action !== 'export' && action !== 'erase') {
    stderr.write('Usage: tldr ledger <list|lookup|export|erase> [--query <q>] [--workspace <w>] [--db <sqlitePath>]\n');
    return 1;
  }

  const { dbPath, workspace, explicitWorkspace } = resolveDbAndWorkspace(cwd, parsed.flags);
  const asJson = getBoolFlag(parsed.flags, 'json');
  const ledger = new SqliteDecisionLedger(dbPath);

  try {
    switch (action) {
      case 'list': {
        const decisions = ledger.listDecisions(explicitWorkspace);
        if (asJson) {
          stdout.write(`${JSON.stringify({ action: 'list', count: decisions.length, decisions }, null, 2)}\n`);
          return 0;
        }
        if (decisions.length === 0) {
          stdout.write('No committed decisions found.\n');
          return 0;
        }
        stdout.write(`${JSON.stringify(decisions, null, 2)}\n`);
        return 0;
      }

      case 'lookup': {
        const query =
          getStringFlag(parsed.flags, 'query') ?? parsed.positionals.slice(1).join(' ').trim();
        if (!query) {
          stderr.write('tldr ledger lookup requires --query <text> (or positional query).\n');
          return 1;
        }
        const thresholdStr = getStringFlag(parsed.flags, 'threshold');
        const threshold = thresholdStr ? Number(thresholdStr) : 0.55;
        const precedent = ledger.findPrecedent(query, threshold, workspace);
        stdout.write(
          `${JSON.stringify(
            {
              action: 'lookup',
              workspace,
              query,
              found: precedent !== undefined,
              precedent: precedent ?? null
            },
            null,
            2
          )}\n`
        );
        return 0;
      }

      case 'export': {
        const targetWorkspace = explicitWorkspace ?? parsed.positionals[1] ?? workspace;
        const exported = ledger.exportWorkspaceJson(targetWorkspace);
        stdout.write(`${exported.endsWith('\n') ? exported : `${exported}\n`}`);
        return 0;
      }

      case 'erase': {
        const targetWorkspace = explicitWorkspace ?? parsed.positionals[1] ?? workspace;
        const deletedCount = ledger.eraseWorkspace(targetWorkspace);
        if (asJson) {
          stdout.write(
            `${JSON.stringify({ action: 'erase', workspace: targetWorkspace, deletedCount }, null, 2)}\n`
          );
          return 0;
        }
        stdout.write(
          `Erased ${deletedCount} decision record(s) for workspace '${targetWorkspace}' (GDPR Art. 17).\n`
        );
        return 0;
      }
    }
  } finally {
    ledger.close();
  }
}

export async function runCli(
  argv: readonly string[] = process.argv.slice(2),
  io: CliIo = {}
): Promise<number> {
  const cwd = io.cwd ?? process.cwd();
  const stdin = io.stdin ?? process.stdin;
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const isTTY = io.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);

  const parsed = parseCliArgs(argv);

  if (getBoolFlag(parsed.flags, 'version')) {
    stdout.write('0.1.0\n');
    return 0;
  }

  if (!parsed.command || (getBoolFlag(parsed.flags, 'help') && parsed.command !== 'mcp')) {
    stdout.write(`${formatUsage()}\n`);
    return 0;
  }

  try {
    switch (parsed.command) {
      case 'init':
        return await handleInit(parsed, cwd, stdout);
      case 'connect':
        return await handleConnect(parsed, cwd, stdout);
      case 'trim':
        return await handleTrim(parsed, stdin, stdout, stderr, isTTY);
      case 'lock':
        return await handleLock(parsed, cwd, stdin, stdout, stderr, isTTY);
      case 'ledger':
        return await handleLedger(parsed, cwd, stdout, stderr);
      case 'mcp': {
        const mcpArgs = [...parsed.rawSubArgs];
        const cfg = loadLocalConfig(cwd);
        if (!getStringFlag(parsed.flags, 'db') && cfg?.ledgerPath) {
          const resolvedDb =
            cfg.ledgerPath === ':memory:' ? ':memory:' : path.resolve(cwd, cfg.ledgerPath);
          mcpArgs.push('--db', resolvedDb);
        }
        if (!getStringFlag(parsed.flags, 'workspace') && cfg?.workspace) {
          mcpArgs.push('--workspace', cfg.workspace);
        }
        await runMcpServerCli(mcpArgs);
        return 0;
      }
      default:
        stderr.write(`Unknown command '${parsed.command}'. Run 'tldr --help' for usage.\n`);
        return 1;
    }
  } catch (error) {
    stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

function isMainEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isMainEntrypoint()) {
  runCli().then((code) => {
    process.exitCode = code;
  });
}
