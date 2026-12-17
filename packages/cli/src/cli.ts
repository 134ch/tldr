#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import {
  SqliteDecisionLedger,
  TldrDecisionRuntime,
  resolveOption,
  trimProposal,
  type DecisionBrief,
  type DecisionOption,
  type EphemeralQueryMode,
  type LockEnvelope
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
  readonly relay_endpoint?: string;
  readonly mcp_url?: string;
  readonly api_key?: string;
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

export interface McpConfigSnippets {
  readonly remoteMcpUrl: string;
  readonly remote: {
    readonly url: string;
    readonly claudeCodeCommand: string;
    readonly claudeConnectorUrl: string;
    readonly chatgptConnectorUrl: string;
    readonly gemini: Record<string, unknown>;
  };
  readonly gemini: Record<string, unknown>;
  readonly claudeDesktop: Record<string, unknown>;
  readonly claudeCodeCommand: string;
  readonly chatgptHttpUrl: string;
  readonly chatgptLaunchCommand: string;
}

interface RelaySettings {
  readonly relayEndpoint: string;
  readonly apiKey?: string;
  readonly workspace: string;
}

const DEFAULT_RELAY_URL = 'https://thetldr.app';
const DEFAULT_LOCAL_MCP_SERVER_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../mcp/src/server.ts'
);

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
  'audio',
  'relay',
  'api-key',
  'timeout'
]);

export function normalizeRelayBaseUrl(rawUrl: string): string {
  let clean = rawUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/api/v1')) {
    clean = clean.slice(0, -'/api/v1'.length);
  }
  return clean;
}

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

function resolveRelaySettings(
  cwd: string,
  flags: Readonly<Record<string, string | boolean>>
): RelaySettings | undefined {
  const config = loadLocalConfig(cwd);
  const explicitRelay = getStringFlag(flags, 'relay');
  const explicitDb = getStringFlag(flags, 'db');
  const explicitApiKey = getStringFlag(flags, 'api-key');
  const workspace = getStringFlag(flags, 'workspace') ?? config?.workspace ?? 'default';

  let rawRelay: string | undefined;
  if (explicitRelay) {
    rawRelay = explicitRelay;
  } else if (!explicitDb && typeof config?.relay_endpoint === 'string' && config.relay_endpoint.trim().length > 0) {
    rawRelay = config.relay_endpoint;
  }

  if (!rawRelay) {
    return undefined;
  }

  const relayEndpoint = normalizeRelayBaseUrl(rawRelay);
  const apiKey = explicitApiKey ?? config?.api_key ?? process.env.TLDR_API_KEY;
  return {
    relayEndpoint,
    workspace,
    ...(apiKey && apiKey.trim().length > 0 ? { apiKey: apiKey.trim() } : {})
  };
}

async function relayRequest<T = Record<string, unknown>>(
  settings: RelaySettings,
  method: 'GET' | 'POST' | 'DELETE',
  apiPath: string,
  body?: unknown
): Promise<T> {
  const url = `${settings.relayEndpoint}${apiPath}`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-TLDR-Workspace': settings.workspace
  };
  if (settings.apiKey) {
    headers.Authorization = `Bearer ${settings.apiKey}`;
  }

  const init: RequestInit = {
    method,
    headers
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  const res = await fetch(url, init);
  const rawText = await res.text();
  let parsed: unknown = null;
  if (rawText.trim().length > 0) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = { raw: rawText };
    }
  }

  if (!res.ok) {
    const errObj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    const detail =
      (errObj && typeof errObj.error === 'string' && errObj.error) ||
      (errObj && typeof errObj.message === 'string' && errObj.message) ||
      rawText ||
      res.statusText;
    throw new Error(`Relay ${method} ${apiPath} failed (${res.status}): ${detail}`);
  }

  return (parsed ?? {}) as T;
}

export function buildMcpConfigSnippets(opts: {
  readonly workspace: string;
  readonly ledgerPath: string;
  readonly httpPort?: number;
  readonly relayUrl?: string;
  readonly mcpServerPath?: string;
  readonly apiKey?: string;
}): McpConfigSnippets {
  const port = opts.httpPort ?? 3333;
  const relayBase = normalizeRelayBaseUrl(opts.relayUrl ?? DEFAULT_RELAY_URL);
  const remoteMcpUrl = `${relayBase}/mcp`;
  const localServerPath = opts.mcpServerPath ?? DEFAULT_LOCAL_MCP_SERVER_PATH;
  const serverDef = {
    command: 'node',
    args: [localServerPath, '--workspace', opts.workspace, '--db', opts.ledgerPath]
  };
  return {
    remoteMcpUrl,
    remote: {
      url: remoteMcpUrl,
      // Claude Code and Gemini send the workspace key as a header; Claude/ChatGPT connectors use OAuth instead.
      claudeCodeCommand: `claude mcp add --transport http tldr ${remoteMcpUrl} --header "Authorization: Bearer ${opts.apiKey ?? 'tldr_wk_YOUR_KEY'}"`,
      claudeConnectorUrl: remoteMcpUrl,
      chatgptConnectorUrl: remoteMcpUrl,
      gemini: {
        mcpServers: {
          'tldr-cloud': {
            httpUrl: remoteMcpUrl,
            headers: {
              Authorization: `Bearer ${opts.apiKey ?? 'tldr_wk_YOUR_KEY'}`
            }
          }
        }
      }
    },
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
    claudeCodeCommand: `claude mcp add tldr -- node ${localServerPath} --workspace ${opts.workspace} --db ${opts.ledgerPath}`,
    chatgptHttpUrl: `http://127.0.0.1:${port}/mcp`,
    chatgptLaunchCommand: `tldr mcp --http --port ${port} --workspace ${opts.workspace} --db ${opts.ledgerPath}`
  };
}

function resolveOptionSelection(
  options: readonly DecisionOption[],
  chooseArg: string
): DecisionOption {
  return resolveOption(options, chooseArg);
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
    '  init    [--workspace <slug>] [--region <weur>] [--dir <targetDir>] [--db <sqlitePath>] [--relay <url>] [--api-key <key>] [--json]',
    '  connect [--workspace <slug>] [--relay <url>] [--api-key <key>] [--region <weur>] [--channels <csv>] [--dir <targetDir>] [--json]',
    '  trim    <text> [--stdin] [--title <title>] [--workspace <slug>] [--relay <url>] [--api-key <key>] [--json]',
    '  lock    <text> [--stdin] [--choose <optionId>] [--ask <question>] [--image <path>] [--audio <path>] [--signer <handle>] [--db <sqlitePath>] [--relay <url>] [--api-key <key>] [--json]',
    '  decide  <lockId> [--choose <a|b|1|optionId>] [--signer <handle>] [--db <sqlitePath>] [--json]   Approve a waiting decision as a person',
    '  pending [--workspace <slug>] [--db <sqlitePath>] [--json]                                     List decisions waiting for a person',
    '  wait    <lockId> [--timeout <seconds>] [--db <sqlitePath>] [--json]                           Block until a person decides (for scripts/agents)',
    '  channels serve [--port <port>] [--host <host>] [--db <sqlitePath>] [--workspace <slug>]        Run the Slack/Telegram/Discord/GitHub/GitLab bot gateway',
    '  ledger  <list|lookup|export|erase> [--query <q>] [--workspace <w>] [--threshold <n>] [--db <sqlitePath>] [--relay <url>] [--api-key <key>] [--json]',
    '  mcp     [--http] [--port <port>] [--host <host>] [--db <sqlitePath>] [--workspace <slug>]',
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
  const rawRelayFlag = getStringFlag(parsed.flags, 'relay');
  const rawApiKeyFlag = getStringFlag(parsed.flags, 'api-key');
  const relayBase = rawRelayFlag
    ? normalizeRelayBaseUrl(rawRelayFlag)
    : rawApiKeyFlag
      ? DEFAULT_RELAY_URL
      : undefined;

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
    ...(relayBase ? { relay_endpoint: relayBase, mcp_url: `${relayBase}/mcp` } : {}),
    ...(rawApiKeyFlag ? { api_key: rawApiKeyFlag } : {}),
    mcp: {
      stdio: {
        command: 'node',
        args: [DEFAULT_LOCAL_MCP_SERVER_PATH, '--workspace', workspace, '--db', resolvedLedgerPath]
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
    ledgerPath: resolvedLedgerPath,
    ...(relayBase ? { relayUrl: relayBase } : {})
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
      '=== Option A: Zero-Install Remote Cloud MCP (Open-Core Relay) ===',
      `  Remote MCP URL: ${mcpSnippets.remoteMcpUrl}`,
      '',
      '  • Claude (Claude.ai Connectors / Claude Code):',
      `    Connector URL:   ${mcpSnippets.remote.claudeConnectorUrl}`,
      `    Claude Code CLI: ${mcpSnippets.remote.claudeCodeCommand}`,
      '',
      '  • ChatGPT (Remote MCP Connector):',
      `    Connector URL:   ${mcpSnippets.remote.chatgptConnectorUrl}`,
      '',
      '  • Gemini (Gemini CLI ~/.gemini/settings.json & Antigravity mcp_config.json):',
      JSON.stringify(mcpSnippets.remote.gemini, null, 2),
      '',
      '=== Option B: Local Apache-2.0 MCP (@134ch/tldr-mcp, 100% SQLite) ===',
      '',
      '1) Gemini CLI (~/.gemini/settings.json) & Antigravity (mcp_config.json):',
      JSON.stringify(mcpSnippets.gemini, null, 2),
      '',
      '2) Claude Desktop (claude_desktop_config.json) & Claude Code:',
      JSON.stringify(mcpSnippets.claudeDesktop, null, 2),
      `   Claude Code CLI: ${mcpSnippets.claudeCodeCommand}`,
      '',
      '3) ChatGPT (Local Streamable HTTP MCP):',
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

  const rawRelayFlag = getStringFlag(parsed.flags, 'relay');
  const rawApiKeyFlag = getStringFlag(parsed.flags, 'api-key');
  const effectiveRelay = rawRelayFlag
    ? normalizeRelayBaseUrl(rawRelayFlag)
    : rawApiKeyFlag
      ? normalizeRelayBaseUrl(existing?.relay_endpoint ?? DEFAULT_RELAY_URL)
      : existing?.relay_endpoint
        ? normalizeRelayBaseUrl(existing.relay_endpoint)
        : undefined;
  const effectiveApiKey = rawApiKeyFlag ?? existing?.api_key;

  const updated: TldrConfig = {
    schemaVersion: '1',
    workspace,
    region,
    ledgerPath,
    channels,
    ...(effectiveRelay
      ? {
          relay_endpoint: effectiveRelay,
          mcp_url: `${effectiveRelay}/mcp`
        }
      : {}),
    ...(effectiveApiKey ? { api_key: effectiveApiKey } : {}),
    mcp: existing?.mcp ?? {
      stdio: {
        command: 'node',
        args: [DEFAULT_LOCAL_MCP_SERVER_PATH, '--workspace', workspace, '--db', resolvedLedgerPath]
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
      ...(effectiveRelay
        ? [
            `  Relay:    ${effectiveRelay}`,
            `  MCP URL:  ${effectiveRelay}/mcp`
          ]
        : []),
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

function renderTrimOutput(
  brief: DecisionBrief,
  asJson: boolean,
  stdout: NodeJS.WritableStream
): void {
  if (asJson) {
    stdout.write(`${JSON.stringify(brief, null, 2)}\n`);
    return;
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
}

async function handleTrim(
  parsed: ParsedCliArgs,
  cwd: string,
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
  const asJson = getBoolFlag(parsed.flags, 'json');
  const relay = resolveRelaySettings(cwd, parsed.flags);

  if (relay) {
    const payload: Record<string, unknown> = {
      rawText,
      ...(title ? { title } : {}),
      ...(decisionId ? { decisionId } : {})
    };
    const res = await relayRequest<Record<string, unknown>>(
      relay,
      'POST',
      '/api/v1/trim',
      payload
    );
    const brief = (
      res.brief && typeof res.brief === 'object' ? res.brief : res
    ) as DecisionBrief;
    renderTrimOutput(brief, asJson, stdout);
    return 0;
  }

  const opts: { title?: string; decisionId?: string } = {};
  if (title) opts.title = title;
  if (decisionId) opts.decisionId = decisionId;

  const brief = trimProposal(rawText, opts);
  renderTrimOutput(brief, asJson, stdout);
  return 0;
}

async function handleLockRelay(
  parsed: ParsedCliArgs,
  cwd: string,
  rawText: string,
  relay: RelaySettings,
  stdin: NodeJS.ReadableStream,
  stdout: NodeJS.WritableStream,
  isTTY: boolean
): Promise<number> {
  const title = getStringFlag(parsed.flags, 'title');
  const decisionId = getStringFlag(parsed.flags, 'decision-id');
  const lockPayload: Record<string, unknown> = {
    rawText,
    workspace: relay.workspace,
    agentRunId: 'cli-agent',
    ...(title ? { title } : {}),
    ...(decisionId ? { decisionId } : {})
  };

  const lockRaw = await relayRequest<Record<string, unknown>>(
    relay,
    'POST',
    '/api/v1/locks',
    lockPayload
  );
  const lock = (
    lockRaw.lock && typeof lockRaw.lock === 'object' ? lockRaw.lock : lockRaw
  ) as LockEnvelope;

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

    let base64Image = '';
    let sha = '';
    let mimeType: 'image/png' | 'image/jpeg' | 'image/webp' = 'image/png';
    try {
      sha = sha256Hex(imageBytes);
      mimeType = detectImageMimeFromPath(absImg, imageBytes);
      base64Image = Buffer.from(imageBytes).toString('base64');
    } finally {
      imageBytes.fill(0);
    }
    const zeroed = imageBytes.every((b) => b === 0);

    const askRes = await relayRequest<Record<string, unknown>>(
      relay,
      'POST',
      `/api/v1/locks/${encodeURIComponent(lock.lockId)}/ask`,
      {
        mode: 'vision',
        query: askQuestion ?? 'Inspect attached image',
        base64Image,
        imageMimeType: mimeType,
        sha256: sha
      }
    );
    attachmentSha256 =
      typeof askRes.attachmentSha256 === 'string' ? askRes.attachmentSha256 : sha;
    inquiry = {
      ...askRes,
      stage: askRes.stage ?? 'LOCK',
      sideQueriesLeakedToMainAgent: askRes.sideQueriesLeakedToMainAgent ?? 0,
      attachmentSha256,
      bufferZeroed: zeroed
    };
  } else if (audioPath) {
    const absAudio = path.resolve(cwd, audioPath);
    const rawBuf = readFileSync(absAudio);
    const audioBytes = new Uint8Array(rawBuf.byteLength);
    rawBuf.copy(audioBytes);
    rawBuf.fill(0);

    let base64Audio = '';
    const originalByteLen = audioBytes.byteLength;
    try {
      base64Audio = Buffer.from(audioBytes).toString('base64');
    } finally {
      audioBytes.fill(0);
    }
    const zeroed = audioBytes.every((b) => b === 0);

    const askRes = await relayRequest<Record<string, unknown>>(
      relay,
      'POST',
      `/api/v1/locks/${encodeURIComponent(lock.lockId)}/ask`,
      {
        mode: 'stt',
        query: askQuestion ?? '',
        base64Audio,
        audioMimeType: 'audio/wav'
      }
    );
    inquiry = {
      ...askRes,
      stage: askRes.stage ?? 'LOCK',
      sideQueriesLeakedToMainAgent: askRes.sideQueriesLeakedToMainAgent ?? 0,
      purgedAudioBytes: askRes.purgedAudioBytes ?? originalByteLen,
      bufferZeroed: zeroed
    };
  } else if (askQuestion) {
    const mode: EphemeralQueryMode =
      askModeFlag === 'stt' || askModeFlag === 'vision' ? askModeFlag : 'chip';
    const askRes = await relayRequest<Record<string, unknown>>(
      relay,
      'POST',
      `/api/v1/locks/${encodeURIComponent(lock.lockId)}/ask`,
      {
        mode,
        query: askQuestion
      }
    );
    inquiry = {
      ...askRes,
      stage: askRes.stage ?? 'LOCK',
      sideQueriesLeakedToMainAgent: askRes.sideQueriesLeakedToMainAgent ?? 0
    };
  }

  const chooseArg = getStringFlag(parsed.flags, 'choose');
  const signer = getStringFlag(parsed.flags, 'signer') ?? 'cli-user';
  const channel = getStringFlag(parsed.flags, 'channel') ?? 'cli';
  const asJson = getBoolFlag(parsed.flags, 'json');

  const commitChoiceRemote = async (chosen: DecisionOption): Promise<Record<string, unknown>> => {
    const decideRaw = await relayRequest<Record<string, unknown>>(
      relay,
      'POST',
      `/api/v1/locks/${encodeURIComponent(lock.lockId)}/decide`,
      {
        selectedOptionId: chosen.id,
        signer,
        channel,
        ...(attachmentSha256 ? { visualAttachmentSha256: attachmentSha256 } : {})
      }
    );
    const inner =
      decideRaw.commit && typeof decideRaw.commit === 'object'
        ? (decideRaw.commit as Record<string, unknown>)
        : decideRaw;
    return {
      ...inner,
      lockId: inner.lockId ?? lock.lockId,
      decisionId: inner.decisionId ?? lock.brief.decisionId,
      selectedOptionId: inner.selectedOptionId ?? chosen.id,
      chosenOption: inner.chosenOption ?? chosen,
      signer: inner.signer ?? signer,
      channel: inner.channel ?? channel,
      ledgerSha256: inner.ledgerSha256 ?? inner.ledger_sha256 ?? '',
      sideQueriesPurged:
        typeof inner.sideQueriesPurged === 'number'
          ? inner.sideQueriesPurged
          : inquiry
            ? 1
            : 0
    };
  };

  if (chooseArg) {
    const chosen = resolveOptionSelection(lock.brief.options, chooseArg);
    const commit = await commitChoiceRemote(chosen);

    if (asJson) {
      stdout.write(
        `${JSON.stringify(
          {
            stage: 'RUN',
            mode: 'relay',
            relayEndpoint: relay.relayEndpoint,
            workspace: relay.workspace,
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
      `[LOCK · relay] ${lock.brief.title} (${lock.lockId})`,
      ...(inquiry
        ? [`[ASK · 0 leaks] ${String(inquiry.visionAnswer ?? inquiry.answer ?? '')}`]
        : []),
      `[DECIDE -> RUN] Committed '${String(commit.selectedOptionId)}' (${chosen.label})`,
      `  Signer:        ${String(commit.signer)}`,
      `  Ledger SHA256: ${String(commit.ledgerSha256)}`,
      `  Purged asks:   ${String(commit.sideQueriesPurged)}`
    ];
    stdout.write(`${lines.join('\n')}\n`);
    return 0;
  }

  if (isTTY && !asJson) {
    stdout.write(
      [
        `[LOCK · relay] ${lock.brief.title} (${lock.lockId})`,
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
          const ans = await relayRequest<Record<string, unknown>>(
            relay,
            'POST',
            `/api/v1/locks/${encodeURIComponent(lock.lockId)}/ask`,
            { mode: 'chip', query: q }
          );
          stdout.write(`[IN-LOCK · 0 leaks] ${String(ans.answer ?? '')}\n`);
          continue;
        }
        try {
          const picked = resolveOptionSelection(lock.brief.options, input);
          const commit = await commitChoiceRemote(picked);
          stdout.write(
            `[RUN] Committed ${String(commit.selectedOptionId)} (ledger ${String(commit.ledgerSha256)})\n`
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
          mode: 'relay',
          relayEndpoint: relay.relayEndpoint,
          workspace: relay.workspace,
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
      `[LOCK · relay] ${lock.brief.title} (${lock.lockId})`,
      ...lock.brief.lines.map((l) => `  • ${l}`),
      ...lock.brief.options.map((o, i) => `  [${i + 1}] ${o.id} — ${o.label}`),
      ...(inquiry ? [`[IN-LOCK · 0 leaks] ${String(inquiry.answer ?? '')}`] : []),
      `Re-run with --choose <optionId> to commit.`
    ].join('\n') + '\n'
  );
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

  const relay = resolveRelaySettings(cwd, parsed.flags);
  if (relay) {
    return handleLockRelay(parsed, cwd, rawText, relay, stdin, stdout, isTTY);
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
    const lock = await runtime.lock(brief, 'cli-agent', { sourceText: rawText });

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
        ...lock.brief.options.map(
          (o, i) => `  [${String.fromCharCode(65 + i)}] ${o.label}${o.recommended ? ' (recommended)' : ''}`
        ),
        ...(inquiry ? [`[IN-LOCK · 0 leaks] ${String(inquiry.answer ?? '')}`] : []),
        '',
        'Waiting for a person to decide. They can run:',
        `  tldr decide ${lock.lockId} --choose a --signer @name${dbPath !== path.resolve(cwd, 'tldr-ledger.sqlite') ? ` --db ${dbPath}` : ''}`
      ].join('\n') + '\n'
    );
    return 0;
  } finally {
    ledger.close();
  }
}

async function handleLedgerRelay(
  action: 'list' | 'lookup' | 'export' | 'erase',
  parsed: ParsedCliArgs,
  relay: RelaySettings,
  stdout: NodeJS.WritableStream,
  stderr: NodeJS.WritableStream
): Promise<number> {
  const explicitWorkspace = getStringFlag(parsed.flags, 'workspace');
  const targetWorkspace = explicitWorkspace ?? parsed.positionals[1] ?? relay.workspace;
  const asJson = getBoolFlag(parsed.flags, 'json');

  switch (action) {
    case 'list': {
      const qs = new URLSearchParams({ action: 'list', workspace: targetWorkspace });
      const raw = await relayRequest<Record<string, unknown> | unknown[]>(
        relay,
        'GET',
        `/api/v1/ledger?${qs.toString()}`
      );
      const rawObj = !Array.isArray(raw) && raw && typeof raw === 'object' ? raw : null;
      const decisions = Array.isArray(raw)
        ? raw
        : rawObj && Array.isArray(rawObj.decisions)
          ? rawObj.decisions
          : rawObj && Array.isArray(rawObj.rows)
            ? rawObj.rows
            : rawObj && Array.isArray(rawObj.ledger)
              ? rawObj.ledger
              : [];

      if (asJson) {
        stdout.write(
          `${JSON.stringify(
            {
              action: 'list',
              mode: 'relay',
              workspace: targetWorkspace,
              count: decisions.length,
              decisions
            },
            null,
            2
          )}\n`
        );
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
      const qs = new URLSearchParams({
        action: 'lookup',
        query,
        workspace: targetWorkspace,
        threshold: String(threshold)
      });
      const raw = await relayRequest<Record<string, unknown>>(
        relay,
        'GET',
        `/api/v1/ledger?${qs.toString()}`
      );
      const precedent = raw.precedent ?? null;
      const found = typeof raw.found === 'boolean' ? raw.found : precedent !== null;
      stdout.write(
        `${JSON.stringify(
          {
            action: 'lookup',
            mode: 'relay',
            workspace: targetWorkspace,
            query,
            found,
            precedent
          },
          null,
          2
        )}\n`
      );
      return 0;
    }

    case 'export': {
      const qs = new URLSearchParams({ action: 'export', workspace: targetWorkspace });
      const raw = await relayRequest<unknown>(
        relay,
        'GET',
        `/api/v1/ledger?${qs.toString()}`
      );
      stdout.write(`${JSON.stringify(raw, null, 2)}\n`);
      return 0;
    }

    case 'erase': {
      const qs = new URLSearchParams({ action: 'erase', workspace: targetWorkspace });
      const raw = await relayRequest<Record<string, unknown>>(
        relay,
        'DELETE',
        `/api/v1/ledger?${qs.toString()}`
      );
      const deletedCount = Number(
        raw.deletedCount ?? raw.erased_rows ?? raw.erasedCount ?? 0
      );
      if (asJson) {
        stdout.write(
          `${JSON.stringify(
            { action: 'erase', mode: 'relay', workspace: targetWorkspace, deletedCount },
            null,
            2
          )}\n`
        );
        return 0;
      }
      stdout.write(
        `Erased ${deletedCount} decision record(s) for workspace '${targetWorkspace}' (GDPR Art. 17).\n`
      );
      return 0;
    }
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
    stderr.write(
      'Usage: tldr ledger <list|lookup|export|erase> [--query <q>] [--workspace <w>] [--db <sqlitePath>] [--relay <url>] [--api-key <key>]\n'
    );
    return 1;
  }

  const relay = resolveRelaySettings(cwd, parsed.flags);
  if (relay) {
    return handleLedgerRelay(action, parsed, relay, stdout, stderr);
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

function openLocalRuntime(
  cwd: string,
  flags: Readonly<Record<string, string | boolean>>
): { runtime: TldrDecisionRuntime; ledger: SqliteDecisionLedger; dbPath: string; workspace: string } {
  const { dbPath, workspace } = resolveDbAndWorkspace(cwd, flags);
  const ledger = new SqliteDecisionLedger(dbPath);
  return { runtime: new TldrDecisionRuntime({ ledger, workspace }), ledger, dbPath, workspace };
}

/**
 * `tldr decide <lockId>`: the person approves a decision an agent is waiting on.
 * Runs in the person's terminal against the shared ledger file.
 */
async function handleDecide(
  parsed: ParsedCliArgs,
  cwd: string,
  stdin: NodeJS.ReadableStream,
  stdout: NodeJS.WritableStream,
  stderr: NodeJS.WritableStream,
  isTTY: boolean
): Promise<number> {
  const lockId = parsed.positionals[0];
  if (!lockId) {
    stderr.write('Usage: tldr decide <lockId> [--choose <a|1|optionId>] [--signer <handle>]\n');
    return 1;
  }
  const { runtime, ledger } = openLocalRuntime(cwd, parsed.flags);
  try {
    const stored = runtime.getStoredLock(lockId);
    if (!stored) {
      stderr.write(`No decision '${lockId}' in this ledger. Check --db points at the same file the agent uses.\n`);
      return 1;
    }
    if (stored.status !== 'pending') {
      stderr.write(
        `Decision '${lockId}' is already ${stored.status}${stored.commit ? ` (${stored.commit.chosenOption.label} by ${stored.commit.signer})` : ''}.\n`
      );
      return 1;
    }
    const signer = getStringFlag(parsed.flags, 'signer') ?? process.env.USER ?? 'cli-user';
    let choice = getStringFlag(parsed.flags, 'choose');
    const asJson = getBoolFlag(parsed.flags, 'json');
    const brief = stored.envelope.brief;

    if (!choice) {
      if (!isTTY) {
        stderr.write('tldr decide needs --choose when not run in an interactive terminal.\n');
        return 1;
      }
      stdout.write(
        [
          `${brief.title} (${lockId})`,
          ...brief.lines.map((l) => `  • ${l}`),
          '',
          ...brief.options.map(
            (o, i) =>
              `  [${String.fromCharCode(65 + i)}] ${o.label}${o.recommended ? ' (recommended)' : ''}\n      ${o.summary}`
          ),
          '',
          'Choose a letter, "? <question>" to ask, or "q" to leave it pending:'
        ].join('\n') + '\n'
      );
      const rl = createInterface({ input: stdin, output: stdout });
      try {
        for await (const line of rl) {
          const input = line.trim();
          if (!input) continue;
          if (input === 'q' || input === 'quit') {
            stdout.write('Left pending.\n');
            return 0;
          }
          if (input.startsWith('?')) {
            const ans = await runtime.askInLock(lockId, 'chip', input.slice(1).trim() || 'why');
            stdout.write(`  ${ans.answer}\n`);
            continue;
          }
          try {
            resolveOption(brief.options, input);
            choice = input;
            break;
          } catch (err) {
            stdout.write(`${err instanceof Error ? err.message : String(err)}\n`);
          }
        }
      } finally {
        rl.close();
      }
      if (!choice) return 0;
    }

    const commit = await runtime.decide(lockId, choice, signer, 'cli');
    if (asJson) {
      stdout.write(`${JSON.stringify({ stage: 'RUN', commit }, null, 2)}\n`);
    } else {
      stdout.write(
        `Decided: ${commit.chosenOption.label} (signed ${commit.signer}, ledger ${commit.ledgerSha256}). The agent will continue.\n`
      );
    }
    return 0;
  } finally {
    ledger.close();
  }
}

async function handlePending(
  parsed: ParsedCliArgs,
  cwd: string,
  stdout: NodeJS.WritableStream
): Promise<number> {
  const { runtime, ledger } = openLocalRuntime(cwd, parsed.flags);
  try {
    const pending = runtime.listPending();
    if (getBoolFlag(parsed.flags, 'json')) {
      stdout.write(
        `${JSON.stringify(
          pending.map((p) => ({ lockId: p.lockId, title: p.envelope.brief.title, createdAtIso: p.createdAtIso, options: p.envelope.brief.options })),
          null,
          2
        )}\n`
      );
      return 0;
    }
    if (pending.length === 0) {
      stdout.write('Nothing waiting for a decision.\n');
      return 0;
    }
    for (const p of pending) {
      stdout.write(`${p.lockId}  ${p.envelope.brief.title}  (${p.createdAtIso})\n`);
    }
    stdout.write(`\nDecide with: tldr decide <lockId>\n`);
    return 0;
  } finally {
    ledger.close();
  }
}

async function handleWait(
  parsed: ParsedCliArgs,
  cwd: string,
  stdout: NodeJS.WritableStream,
  stderr: NodeJS.WritableStream
): Promise<number> {
  const lockId = parsed.positionals[0];
  if (!lockId) {
    stderr.write('Usage: tldr wait <lockId> [--timeout <seconds>]\n');
    return 1;
  }
  const timeoutSec = Number(getStringFlag(parsed.flags, 'timeout') ?? '600');
  const { runtime, ledger } = openLocalRuntime(cwd, parsed.flags);
  try {
    const result = await runtime.awaitDecision(lockId, {
      timeoutMs: (Number.isFinite(timeoutSec) ? timeoutSec : 600) * 1000
    });
    if (getBoolFlag(parsed.flags, 'json')) {
      stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else if (result.commit) {
      stdout.write(`${result.commit.chosenOption.id}\t${result.commit.chosenOption.label}\t${result.commit.signer}\n`);
    } else {
      stdout.write(`${result.status}\n`);
    }
    return result.status === 'committed' ? 0 : 2;
  } finally {
    ledger.close();
  }
}

async function handleChannels(
  parsed: ParsedCliArgs,
  cwd: string,
  stdout: NodeJS.WritableStream,
  stderr: NodeJS.WritableStream
): Promise<number> {
  if (parsed.positionals[0] !== 'serve') {
    stderr.write('Usage: tldr channels serve [--port 8787] [--host 127.0.0.1] [--db <sqlitePath>]\n');
    return 1;
  }
  const { runChannelGateway } = await import('../../channels/src/gateway.ts');
  const { dbPath, workspace } = resolveDbAndWorkspace(cwd, parsed.flags);
  const port = Number(getStringFlag(parsed.flags, 'port') ?? '8787');
  const host = getStringFlag(parsed.flags, 'host') ?? '127.0.0.1';
  await runChannelGateway({ dbPath, workspace, port, host, env: process.env, log: (m) => stdout.write(`${m}\n`) });
  return 0;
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
        return await handleTrim(parsed, cwd, stdin, stdout, stderr, isTTY);
      case 'lock':
        return await handleLock(parsed, cwd, stdin, stdout, stderr, isTTY);
      case 'ledger':
        return await handleLedger(parsed, cwd, stdout, stderr);
      case 'decide':
        return await handleDecide(parsed, cwd, stdin, stdout, stderr, isTTY);
      case 'pending':
        return await handlePending(parsed, cwd, stdout);
      case 'wait':
        return await handleWait(parsed, cwd, stdout, stderr);
      case 'channels':
        return await handleChannels(parsed, cwd, stdout, stderr);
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
