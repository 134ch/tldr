import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { trimProposal, type LockEnvelope } from '../../core/src/index.ts';
import { CLI_COMMANDS, buildMcpConfigSnippets } from '../src/index.ts';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '../..');
const CLI_ENTRY = path.join(PACKAGE_ROOT, 'src/cli.ts');

const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const SAMPLE_PROPOSAL = [
  'Settle database migration strategy for production orders table.',
  'Option A: Expand-and-contract zero-downtime backfill (reversible, zero table lock, recommended).',
  'Option B: In-place ALTER TABLE with maintenance window (blocks writes for 4 minutes).'
].join('\n');

interface CliRunResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runCliSubprocess(
  args: readonly string[],
  opts: { cwd?: string; stdinText?: string } = {}
): Promise<CliRunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
      cwd: opts.cwd ?? REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => outChunks.push(c));
    child.stderr.on('data', (c: Buffer) => errChunks.push(c));

    child.once('error', reject);
    child.once('exit', (code) => {
      resolve({
        code,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8')
      });
    });

    if (opts.stdinText !== undefined) {
      child.stdin.write(opts.stdinText);
    }
    child.stdin.end();
  });
}

test('CLI_COMMANDS contract preserves core commands and documents full CLI surface', () => {
  const names = CLI_COMMANDS.map((c) => c.name);
  assert.ok(names.includes('init'));
  assert.ok(names.includes('connect'));
  assert.ok(names.includes('lock'));
  assert.ok(names.includes('trim'));
  assert.ok(names.includes('ledger'));
  assert.ok(names.includes('mcp'));
});

test('tldr init creates tldr.config.json, initializes SQLite ledger, and outputs Gemini/Claude/ChatGPT MCP instructions', async () => {
  const tempDir = mkdtempSync(path.join(tmpdir(), 'tldr-cli-init-'));

  try {
    const res = await runCliSubprocess(
      ['init', '--workspace', 'acme-sec', '--region', 'weur', '--dir', tempDir],
      { cwd: tempDir }
    );
    assert.equal(res.code, 0, res.stderr);

    const configPath = path.join(tempDir, 'tldr.config.json');
    const ledgerPath = path.join(tempDir, 'tldr-ledger.sqlite');
    assert.equal(existsSync(configPath), true);
    assert.equal(existsSync(ledgerPath), true);

    const cfg = JSON.parse(readFileSync(configPath, 'utf8')) as {
      workspace: string;
      region: string;
      ledgerPath: string;
    };
    assert.equal(cfg.workspace, 'acme-sec');
    assert.equal(cfg.region, 'weur');
    assert.equal(cfg.ledgerPath, './tldr-ledger.sqlite');

    assert.match(res.stdout, /Gemini/i);
    assert.match(res.stdout, /Claude/i);
    assert.match(res.stdout, /ChatGPT/i);
    assert.match(res.stdout, /https:\/\/thetldr\.app\/mcp/);
    assert.match(res.stdout, /packages\/mcp\/src\/server\.ts/);
    assert.match(res.stdout, /@134ch\/tldr-mcp/);
    // Local TLDR has no login, so init must not suggest connecting ChatGPT to it.
    assert.doesNotMatch(res.stdout, /--http|127\.0\.0\.1/);
    assert.match(res.stdout, /cannot use local TLDR/);

    const snippets = buildMcpConfigSnippets({
      workspace: 'acme-sec',
      ledgerPath
    });
    assert.equal(snippets.remoteMcpUrl, 'https://thetldr.app/mcp');
    assert.equal(snippets.remote.claudeConnectorUrl, 'https://thetldr.app/mcp');
    assert.equal(snippets.remote.chatgptConnectorUrl, 'https://thetldr.app/mcp');
    assert.match(snippets.remote.claudeCodeCommand, /https:\/\/thetldr\.app\/mcp/);
    assert.match(JSON.stringify(snippets.remote.gemini), /https:\/\/thetldr\.app\/mcp/);
    assert.match(snippets.claudeCodeCommand, /node .*packages\/mcp\/src\/server\.ts/);
    assert.match(JSON.stringify(snippets.claudeDesktop), /packages\/mcp\/src\/server\.ts/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('tldr trim supports positional text and --stdin with JSON output', async () => {
  const resPos = await runCliSubprocess(['trim', SAMPLE_PROPOSAL, '--json']);
  assert.equal(resPos.code, 0, resPos.stderr);
  const briefPos = JSON.parse(resPos.stdout) as {
    title: string;
    lines: string[];
    options: Array<{ id: string }>;
    chips: Array<{ id: string }>;
  };
  assert.equal(briefPos.lines.length, 3);
  assert.ok(briefPos.options.length >= 2);
  assert.equal(briefPos.chips.length, 3);

  const resStdin = await runCliSubprocess(['trim', '--stdin', '--json'], {
    stdinText: SAMPLE_PROPOSAL
  });
  assert.equal(resStdin.code, 0, resStdin.stderr);
  const briefStdin = JSON.parse(resStdin.stdout) as { lines: string[]; options: Array<{ id: string }> };
  assert.equal(briefStdin.lines.length, 3);
  assert.ok(briefStdin.options.length >= 2);
});

test('tldr lock --ask --choose and tldr ledger (list, lookup, export, erase) full lifecycle', async () => {
  const tempDir = mkdtempSync(path.join(tmpdir(), 'tldr-cli-flow-'));
  const dbPath = path.join(tempDir, 'flow.sqlite');
  const pngPath = path.join(tempDir, 'shot.png');
  const pngBytes = Buffer.from(SAMPLE_PNG_BASE64, 'base64');
  writeFileSync(pngPath, pngBytes);
  const expectedSha = createHash('sha256').update(pngBytes).digest('hex');

  try {
    // Init workspace first so config is picked up cleanly
    const initRes = await runCliSubprocess(
      ['init', '--workspace', 'orders-team', '--db', dbPath, '--dir', tempDir],
      { cwd: tempDir }
    );
    assert.equal(initRes.code, 0, initRes.stderr);

    // 1. lock with --ask and --choose 1
    const lockRes1 = await runCliSubprocess(
      [
        'lock',
        SAMPLE_PROPOSAL,
        '--ask',
        'why',
        '--choose',
        '1',
        '--signer',
        '@alice',
        '--db',
        dbPath,
        '--json'
      ],
      { cwd: tempDir }
    );
    assert.equal(lockRes1.code, 0, lockRes1.stderr);
    const lockData1 = JSON.parse(lockRes1.stdout) as {
      stage: string;
      inquiry: { sideQueriesLeakedToMainAgent: number; stage: string };
      commit: { signer: string; ledgerSha256: string; sideQueriesPurged: number };
    };
    assert.equal(lockData1.stage, 'RUN');
    assert.equal(lockData1.inquiry.sideQueriesLeakedToMainAgent, 0);
    assert.equal(lockData1.inquiry.stage, 'LOCK');
    assert.equal(lockData1.commit.signer, '@alice');
    assert.equal(lockData1.commit.sideQueriesPurged, 1);
    assert.match(lockData1.commit.ledgerSha256, /^[a-f0-9]{12}$/);

    // 2. lock with --image attachment
    const lockRes2 = await runCliSubprocess(
      [
        'lock',
        SAMPLE_PROPOSAL,
        '--image',
        pngPath,
        '--choose',
        'recommended',
        '--signer',
        '@bob',
        '--db',
        dbPath,
        '--json'
      ],
      { cwd: tempDir }
    );
    assert.equal(lockRes2.code, 0, lockRes2.stderr);
    const lockData2 = JSON.parse(lockRes2.stdout) as {
      inquiry: { attachmentSha256: string; bufferZeroed: boolean };
      commit: { visualAttachmentSha256: string };
    };
    assert.equal(lockData2.inquiry.bufferZeroed, true);
    assert.equal(lockData2.inquiry.attachmentSha256, expectedSha);
    assert.equal(lockData2.commit.visualAttachmentSha256, expectedSha);

    // 3. ledger list
    const listRes = await runCliSubprocess(
      ['ledger', 'list', '--workspace', 'orders-team', '--db', dbPath, '--json'],
      { cwd: tempDir }
    );
    assert.equal(listRes.code, 0, listRes.stderr);
    const listData = JSON.parse(listRes.stdout) as { count: number };
    assert.equal(listData.count, 2);

    // 4. ledger lookup
    const lookupRes = await runCliSubprocess(
      [
        'ledger',
        'lookup',
        '--query',
        'database migration strategy orders table',
        '--workspace',
        'orders-team',
        '--threshold',
        '0.3',
        '--db',
        dbPath
      ],
      { cwd: tempDir }
    );
    assert.equal(lookupRes.code, 0, lookupRes.stderr);
    const lookupData = JSON.parse(lookupRes.stdout) as { found: boolean; precedent: unknown };
    assert.equal(lookupData.found, true);
    assert.ok(lookupData.precedent);

    // 5. ledger export
    const exportRes = await runCliSubprocess(
      ['ledger', 'export', '--workspace', 'orders-team', '--db', dbPath],
      { cwd: tempDir }
    );
    assert.equal(exportRes.code, 0, exportRes.stderr);
    const exportJson = JSON.parse(exportRes.stdout) as unknown;
    assert.ok(exportJson);

    // 6. ledger erase (GDPR Art. 17)
    const eraseRes = await runCliSubprocess(
      ['ledger', 'erase', '--workspace', 'orders-team', '--db', dbPath, '--json'],
      { cwd: tempDir }
    );
    assert.equal(eraseRes.code, 0, eraseRes.stderr);
    const eraseData = JSON.parse(eraseRes.stdout) as { deletedCount: number };
    assert.equal(eraseData.deletedCount, 2);

    const listAfterRes = await runCliSubprocess(
      ['ledger', 'list', '--workspace', 'orders-team', '--db', dbPath, '--json'],
      { cwd: tempDir }
    );
    assert.equal(listAfterRes.code, 0, listAfterRes.stderr);
    assert.equal((JSON.parse(listAfterRes.stdout) as { count: number }).count, 0);

    // 7. mcp --help
    const mcpHelpRes = await runCliSubprocess(['mcp', '--help'], { cwd: tempDir });
    assert.equal(mcpHelpRes.code, 0);
    assert.match(mcpHelpRes.stderr, /--http/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Open-Core Cloud Relay mode: connect --relay, trim --relay, lock --relay --choose, and ledger list --relay via mock HTTP server', async () => {
  const tempDir = mkdtempSync(path.join(tmpdir(), 'tldr-cli-relay-'));
  const pngPath = path.join(tempDir, 'relay-shot.png');
  const pngBytes = Buffer.from(SAMPLE_PNG_BASE64, 'base64');
  writeFileSync(pngPath, pngBytes);
  const expectedPngSha = createHash('sha256').update(pngBytes).digest('hex');

  const expectedApiKey = 'tldr_wk_mock_9f8e7d6c5b4a3210';
  const expectedWorkspace = 'cloud-orders';
  const requestLog: Array<{
    method: string;
    path: string;
    auth: string | undefined;
    workspace: string | undefined;
    body: Record<string, unknown> | null;
  }> = [];

  const locks = new Map<string, { lock: LockEnvelope; asks: number }>();
  const ledgerRows: Array<Record<string, unknown>> = [];
  let lockSeq = 1;

  const readJsonBody = async (req: IncomingMessage): Promise<Record<string, unknown> | null> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) return null;
    return JSON.parse(raw) as Record<string, unknown>;
  };

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = reqUrl.pathname;
    const method = req.method ?? 'GET';
    const body = method === 'POST' ? await readJsonBody(req) : null;
    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
    const wsHeader =
      typeof req.headers['x-tldr-workspace'] === 'string' ? req.headers['x-tldr-workspace'] : undefined;

    requestLog.push({
      method,
      path: pathname,
      auth: authHeader,
      workspace: wsHeader,
      body
    });

    if (authHeader !== `Bearer ${expectedApiKey}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized: invalid Bearer token' }));
      return;
    }
    if (wsHeader !== expectedWorkspace) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing or mismatched X-TLDR-Workspace' }));
      return;
    }

    const sendJson = (status: number, payload: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    if (method === 'POST' && pathname === '/api/v1/trim') {
      const brief = trimProposal(String(body?.rawText ?? ''), {
        ...(typeof body?.title === 'string' ? { title: body.title } : {}),
        ...(typeof body?.decisionId === 'string' ? { decisionId: body.decisionId } : {})
      });
      sendJson(200, { ok: true, brief });
      return;
    }

    if (method === 'POST' && pathname === '/api/v1/locks') {
      const brief = trimProposal(String(body?.rawText ?? ''), {
        ...(typeof body?.title === 'string' ? { title: body.title } : {}),
        ...(typeof body?.decisionId === 'string' ? { decisionId: body.decisionId } : {})
      });
      const lockId = `lock-cloud-${lockSeq}`;
      lockSeq += 1;
      const lock: LockEnvelope = {
        lockId,
        stage: 'LOCK',
        agentRunId: String(body?.agentRunId ?? 'cli-agent'),
        brief,
        createdAtIso: new Date().toISOString()
      };
      locks.set(lockId, { lock, asks: 0 });
      sendJson(201, { ok: true, lock });
      return;
    }

    const askMatch = /^\/api\/v1\/locks\/([^/]+)\/ask$/.exec(pathname);
    if (method === 'POST' && askMatch) {
      const lockId = decodeURIComponent(askMatch[1] ?? '');
      const entry = locks.get(lockId);
      if (!entry) {
        sendJson(404, { error: 'Unknown lock' });
        return;
      }
      entry.asks += 1;
      const mode = String(body?.mode ?? 'chip');
      const query = String(body?.query ?? '');
      const sha = typeof body?.sha256 === 'string' ? body.sha256 : undefined;
      sendJson(200, {
        lockId,
        mode,
        query,
        answer: `[relay:${mode}] Answered '${query}' inside lock with 0 main-agent leaks.`,
        stage: 'LOCK',
        sideQueriesLeakedToMainAgent: 0,
        ...(sha ? { attachmentSha256: sha } : {})
      });
      return;
    }

    const decideMatch = /^\/api\/v1\/locks\/([^/]+)\/decide$/.exec(pathname);
    if (method === 'POST' && decideMatch) {
      const lockId = decodeURIComponent(decideMatch[1] ?? '');
      const entry = locks.get(lockId);
      if (!entry) {
        sendJson(404, { error: 'Unknown lock' });
        return;
      }
      const selectedOptionId = String(body?.selectedOptionId ?? '');
      const chosenOption =
        entry.lock.brief.options.find((o) => o.id === selectedOptionId) ??
        entry.lock.brief.options[0]!;
      const ledgerSha256 = createHash('sha256')
        .update(`${lockId}:${chosenOption.id}:${ledgerRows.length}`)
        .digest('hex')
        .slice(0, 12);
      const commit = {
        lockId,
        decisionId: entry.lock.brief.decisionId,
        selectedOptionId: chosenOption.id,
        chosenOption,
        signer: String(body?.signer ?? 'cli-user'),
        channel: String(body?.channel ?? 'cli'),
        ...(typeof body?.visualAttachmentSha256 === 'string'
          ? { visualAttachmentSha256: body.visualAttachmentSha256 }
          : {}),
        committedAtIso: new Date().toISOString(),
        ledgerSha256,
        sideQueriesPurged: entry.asks
      };
      ledgerRows.push({
        ledgerSha256,
        workspace: expectedWorkspace,
        lockId,
        decisionId: entry.lock.brief.decisionId,
        title: entry.lock.brief.title,
        selectedOptionId: chosenOption.id,
        signer: commit.signer
      });
      sendJson(200, { ok: true, commit });
      return;
    }

    if (method === 'GET' && pathname === '/api/v1/ledger') {
      const action = reqUrl.searchParams.get('action') ?? 'list';
      if (action === 'lookup') {
        const hit = ledgerRows[0] ?? null;
        sendJson(200, {
          action: 'lookup',
          found: hit !== null,
          precedent: hit
            ? {
                precedentId: hit.ledgerSha256,
                summary: `${hit.title} -> ${hit.selectedOptionId}`,
                committedBy: hit.signer,
                committedAtIso: new Date().toISOString(),
                similarityScore: 0.91
              }
            : null
        });
        return;
      }
      sendJson(200, {
        action,
        workspace: expectedWorkspace,
        count: ledgerRows.length,
        decisions: ledgerRows
      });
      return;
    }

    if (method === 'DELETE' && pathname === '/api/v1/ledger') {
      const deletedCount = ledgerRows.length;
      ledgerRows.length = 0;
      sendJson(200, { action: 'erase', workspace: expectedWorkspace, deletedCount });
      return;
    }

    sendJson(404, { error: `Unhandled route ${method} ${pathname}` });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  const relayUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. tldr connect --relay writes tldr.config.json with relay_endpoint, mcp_url, api_key
    const connectRes = await runCliSubprocess(
      [
        'connect',
        '--workspace',
        expectedWorkspace,
        '--relay',
        relayUrl,
        '--api-key',
        expectedApiKey,
        '--region',
        'weur',
        '--dir',
        tempDir,
        '--json'
      ],
      { cwd: tempDir }
    );
    assert.equal(connectRes.code, 0, connectRes.stderr);

    const cfgPath = path.join(tempDir, 'tldr.config.json');
    assert.equal(existsSync(cfgPath), true);
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
      workspace: string;
      region: string;
      relay_endpoint: string;
      mcp_url: string;
      api_key: string;
    };
    assert.equal(cfg.workspace, expectedWorkspace);
    assert.equal(cfg.region, 'weur');
    assert.equal(cfg.relay_endpoint, relayUrl);
    assert.equal(cfg.mcp_url, `${relayUrl}/mcp`);
    assert.equal(cfg.api_key, expectedApiKey);

    // 2. tldr trim --relay
    const trimRes = await runCliSubprocess(
      [
        'trim',
        SAMPLE_PROPOSAL,
        '--relay',
        relayUrl,
        '--api-key',
        expectedApiKey,
        '--workspace',
        expectedWorkspace,
        '--json'
      ],
      { cwd: tempDir }
    );
    assert.equal(trimRes.code, 0, trimRes.stderr);
    const trimJson = JSON.parse(trimRes.stdout) as { lines: string[]; options: Array<{ id: string }> };
    assert.equal(trimJson.lines.length, 3);
    assert.ok(trimJson.options.length >= 2);

    // 3. tldr lock --ask --choose reading relay_endpoint + api_key automatically from tldr.config.json in cwd
    const lockConfigRes = await runCliSubprocess(
      ['lock', SAMPLE_PROPOSAL, '--ask', 'why', '--choose', '1', '--signer', '@cloud-alice', '--json'],
      { cwd: tempDir }
    );
    assert.equal(lockConfigRes.code, 0, lockConfigRes.stderr);
    const lockConfigJson = JSON.parse(lockConfigRes.stdout) as {
      stage: string;
      mode: string;
      relayEndpoint: string;
      inquiry: { sideQueriesLeakedToMainAgent: number; answer: string };
      commit: { signer: string; ledgerSha256: string; sideQueriesPurged: number };
    };
    assert.equal(lockConfigJson.stage, 'RUN');
    assert.equal(lockConfigJson.mode, 'relay');
    assert.equal(lockConfigJson.relayEndpoint, relayUrl);
    assert.equal(lockConfigJson.inquiry.sideQueriesLeakedToMainAgent, 0);
    assert.match(lockConfigJson.inquiry.answer, /relay:chip/);
    assert.equal(lockConfigJson.commit.signer, '@cloud-alice');
    assert.equal(lockConfigJson.commit.sideQueriesPurged, 1);
    assert.match(lockConfigJson.commit.ledgerSha256, /^[a-f0-9]{12}$/);

    // 4. tldr lock --relay --image --choose recommended
    const lockImgRes = await runCliSubprocess(
      [
        'lock',
        SAMPLE_PROPOSAL,
        '--relay',
        relayUrl,
        '--api-key',
        expectedApiKey,
        '--workspace',
        expectedWorkspace,
        '--image',
        pngPath,
        '--choose',
        'recommended',
        '--signer',
        '@cloud-bob',
        '--json'
      ],
      { cwd: tempDir }
    );
    assert.equal(lockImgRes.code, 0, lockImgRes.stderr);
    const lockImgJson = JSON.parse(lockImgRes.stdout) as {
      inquiry: { bufferZeroed: boolean; attachmentSha256: string };
      commit: { visualAttachmentSha256: string };
    };
    assert.equal(lockImgJson.inquiry.bufferZeroed, true);
    assert.equal(lockImgJson.inquiry.attachmentSha256, expectedPngSha);
    assert.equal(lockImgJson.commit.visualAttachmentSha256, expectedPngSha);

    // 5. tldr ledger list --relay
    const ledgerListRes = await runCliSubprocess(
      [
        'ledger',
        'list',
        '--relay',
        relayUrl,
        '--api-key',
        expectedApiKey,
        '--workspace',
        expectedWorkspace,
        '--json'
      ],
      { cwd: tempDir }
    );
    assert.equal(ledgerListRes.code, 0, ledgerListRes.stderr);
    const ledgerListJson = JSON.parse(ledgerListRes.stdout) as {
      action: string;
      mode: string;
      count: number;
      decisions: Array<{ signer: string }>;
    };
    assert.equal(ledgerListJson.action, 'list');
    assert.equal(ledgerListJson.mode, 'relay');
    assert.equal(ledgerListJson.count, 2);

    // 6. tldr ledger lookup & erase via relay config
    const lookupRes = await runCliSubprocess(
      ['ledger', 'lookup', '--query', 'database migration'],
      { cwd: tempDir }
    );
    assert.equal(lookupRes.code, 0, lookupRes.stderr);
    const lookupJson = JSON.parse(lookupRes.stdout) as { found: boolean; mode: string };
    assert.equal(lookupJson.mode, 'relay');
    assert.equal(lookupJson.found, true);

    const eraseRes = await runCliSubprocess(
      ['ledger', 'erase', '--relay', relayUrl, '--api-key', expectedApiKey, '--json'],
      { cwd: tempDir }
    );
    assert.equal(eraseRes.code, 0, eraseRes.stderr);
    assert.equal((JSON.parse(eraseRes.stdout) as { deletedCount: number }).deletedCount, 2);

    // Verify no local SQLite file was created when operating strictly in Cloud Relay mode
    assert.equal(existsSync(path.join(tempDir, 'tldr-ledger.sqlite')), false);

    // Verify expected relay endpoints and headers were hit
    assert.ok(requestLog.some((r) => r.method === 'POST' && r.path === '/api/v1/trim'));
    assert.ok(requestLog.some((r) => r.method === 'POST' && r.path === '/api/v1/locks'));
    assert.ok(requestLog.some((r) => r.method === 'POST' && /\/api\/v1\/locks\/[^/]+\/ask$/.test(r.path)));
    assert.ok(requestLog.some((r) => r.method === 'POST' && /\/api\/v1\/locks\/[^/]+\/decide$/.test(r.path)));
    assert.ok(requestLog.some((r) => r.method === 'GET' && r.path === '/api/v1/ledger'));
    assert.ok(requestLog.some((r) => r.method === 'DELETE' && r.path === '/api/v1/ledger'));
    for (const entry of requestLog) {
      assert.equal(entry.auth, `Bearer ${expectedApiKey}`);
      assert.equal(entry.workspace, expectedWorkspace);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tempDir, { recursive: true, force: true });
  }
});
