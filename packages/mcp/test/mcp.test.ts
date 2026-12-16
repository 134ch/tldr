import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  TLDR_MCP_PROTOCOL_VERSION,
  TLDR_UI_MIME_TYPE,
  TLDR_UI_RESOURCE_URI,
  renderDecisionCardHtml,
  tldrLockDecisionToolSchema
} from '../src/index.ts';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '../..');
const SERVER_ENTRY = path.join(PACKAGE_ROOT, 'src/server.ts');

// Minimal valid 1x1 PNG (68 bytes) with explicit IHDR dimensions (1x1).
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

// Minimal valid RIFF/WAVE header (44 bytes, PCM 8kHz mono).
function createSampleWavBase64(): string {
  const buf = Buffer.alloc(44);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(8000, 24);
  buf.writeUInt32LE(8000, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(0, 40);
  return buf.toString('base64');
}

const SAMPLE_PROPOSAL = [
  'We need to pick an authentication session store for PR #412 across our global edge pop nodes.',
  'Option A: Redis Session Index (~2 ms edge lookup, instant global revocation, reversible via feature flag, recommended).',
  'Option B: 15-min Stateless JWT (zero network hop, revocation delayed up to 15 minutes).',
  'Option C: Postgres Session Table (strong ACID durability, adds ~12 ms query overhead).'
].join('\n');

test('MCP contracts and self-contained SEP-1865 UI card HTML', () => {
  assert.equal(TLDR_UI_RESOURCE_URI, 'ui://tldr/decision-card');
  assert.equal(tldrLockDecisionToolSchema.name, 'tldr_lock_decision');
  assert.equal(tldrLockDecisionToolSchema.uiResourceUri, TLDR_UI_RESOURCE_URI);
  assert.deepEqual(tldrLockDecisionToolSchema.inputSchema.required, [
    'decisionId',
    'title',
    'lines',
    'options'
  ]);

  const html = renderDecisionCardHtml();
  assert.match(html, /<!DOCTYPE html>/);
  assert.match(html, /ui:\/\/tldr\/decision-card/);
  assert.match(html, /postMessage/);
  assert.match(html, /tools\/call/);
  assert.match(html, /tldr_decide_commit/);
  assert.match(html, /tldr_ask_in_lock/);
  assert.match(html, /Ctrl\+V/);
  assert.match(html, /Mic \/ PTT/);
  // Must remain self-contained (zero external CDN scripts/styles).
  assert.equal(/https?:\/\/cdn/i.test(html), false);

  // Verify embedded inline script compiles cleanly with zero syntax errors.
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch && scriptMatch[1]);
  assert.doesNotThrow(() => new vm.Script(scriptMatch[1]!));
});

test('Stdio MCP subprocess roundtrip: initialize, resources, all 5 tools, zero leaks, and ledger lifecycle', async () => {
  const tempDir = mkdtempSync(path.join(tmpdir(), 'tldr-mcp-stdio-'));
  const dbPath = path.join(tempDir, 'ledger.sqlite');

  const child = spawn(
    process.execPath,
    [SERVER_ENTRY, '--db', dbPath, '--workspace', 'acme-auth'],
    {
      cwd: REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe']
    }
  );

  const stderrLines: string[] = [];
  child.stderr.on('data', (chunk: Buffer) => {
    stderrLines.push(chunk.toString('utf8'));
  });

  const pending = new Map<
    string | number,
    { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();
  const unexpectedMessages: unknown[] = [];

  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const msg = JSON.parse(trimmed) as Record<string, unknown>;
    const id = msg.id as string | number | undefined;
    if (id !== undefined && id !== null && pending.has(id)) {
      const waiter = pending.get(id)!;
      pending.delete(id);
      waiter.resolve(msg);
    } else {
      unexpectedMessages.push(msg);
    }
  });

  let seq = 1;
  function sendRpc(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = seq;
    seq += 1;
    const payload = { jsonrpc: '2.0', id, method, ...(params ? { params } : {}) };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout waiting for stdio RPC response to ${method} (id=${id})`));
      }, 5000);
      pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        }
      });
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  function sendNotification(method: string, params?: Record<string, unknown>): void {
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) })}\n`
    );
  }

  try {
    // 1. initialize
    const initRes = await sendRpc('initialize', {
      protocolVersion: TLDR_MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'mcp-test-client', version: '1.0.0' }
    });
    const initResult = initRes.result as Record<string, unknown>;
    assert.equal(initResult.protocolVersion, TLDR_MCP_PROTOCOL_VERSION);
    const caps = initResult.capabilities as Record<string, unknown>;
    const exts = caps.extensions as Record<string, { mimeTypes: string[] }>;
    assert.ok(exts['io.modelcontextprotocol/ui']?.mimeTypes.includes(TLDR_UI_MIME_TYPE));

    // 2. notifications/initialized (must NOT produce stdout reply)
    sendNotification('notifications/initialized');

    // 3. ping
    const pingRes = await sendRpc('ping');
    assert.deepEqual(pingRes.result, {});
    assert.equal(unexpectedMessages.length, 0);

    // 4. resources/list & resources/read
    const resList = await sendRpc('resources/list');
    const resources = (resList.result as { resources: Array<Record<string, unknown>> }).resources;
    assert.equal(resources.length, 1);
    assert.equal(resources[0]?.uri, TLDR_UI_RESOURCE_URI);
    assert.equal(resources[0]?.mimeType, TLDR_UI_MIME_TYPE);

    const resRead = await sendRpc('resources/read', { uri: TLDR_UI_RESOURCE_URI });
    const contents = (resRead.result as { contents: Array<{ uri: string; mimeType: string; text: string }> }).contents;
    assert.equal(contents[0]?.uri, TLDR_UI_RESOURCE_URI);
    assert.equal(contents[0]?.mimeType, TLDR_UI_MIME_TYPE);
    assert.match(contents[0]?.text ?? '', /tldr_decide_commit/);

    // 5. tools/list
    const toolsList = await sendRpc('tools/list');
    const tools = (toolsList.result as { tools: Array<Record<string, unknown>> }).tools;
    assert.deepEqual(
      tools.map((t) => t.name),
      [
        'tldr_trim',
        'tldr_lock_decision',
        'tldr_ask_in_lock',
        'tldr_decide_commit',
        'tldr_ledger_manage'
      ]
    );
    const lockToolMeta = tools.find((t) => t.name === 'tldr_lock_decision')?._meta as {
      ui: { resourceUri: string };
    };
    assert.equal(lockToolMeta.ui.resourceUri, TLDR_UI_RESOURCE_URI);

    // 6. tldr_trim
    const trimRes = await sendRpc('tools/call', {
      name: 'tldr_trim',
      arguments: { rawText: SAMPLE_PROPOSAL, title: 'Auth Session Revocation Store' }
    });
    const trimData = (trimRes.result as { structuredContent: { brief: { lines: string[]; options: Array<{ id: string }> } } }).structuredContent;
    assert.equal(trimData.brief.lines.length, 3);
    assert.ok(trimData.brief.options.length >= 2);

    // 7. tldr_lock_decision (rawText auto-trim & lock)
    const lockRes = await sendRpc('tools/call', {
      name: 'tldr_lock_decision',
      arguments: { rawText: SAMPLE_PROPOSAL, agentRunId: 'run-stdio-1' }
    });
    const lockResultObj = lockRes.result as {
      structuredContent: { lockId: string; stage: string; brief: { options: Array<{ id: string }> } };
      _meta: { ui: { resourceUri: string } };
    };
    assert.equal(lockResultObj._meta.ui.resourceUri, TLDR_UI_RESOURCE_URI);
    assert.equal(lockResultObj.structuredContent.stage, 'LOCK');
    const lockId = lockResultObj.structuredContent.lockId;
    const firstOptionId = lockResultObj.structuredContent.brief.options[0]!.id;

    // 8. tldr_ask_in_lock across chip, stt, and vision
    const chipRes = await sendRpc('tools/call', {
      name: 'tldr_ask_in_lock',
      arguments: { lockId, mode: 'chip', query: 'why' }
    });
    const chipData = (chipRes.result as { structuredContent: Record<string, unknown> }).structuredContent;
    assert.equal(chipData.stage, 'LOCK');
    assert.equal(chipData.sideQueriesLeakedToMainAgent, 0);

    const sttRes = await sendRpc('tools/call', {
      name: 'tldr_ask_in_lock',
      arguments: {
        lockId,
        mode: 'stt',
        base64Audio: createSampleWavBase64(),
        audioMimeType: 'audio/wav',
        durationMs: 420
      }
    });
    const sttData = (sttRes.result as { structuredContent: Record<string, unknown> }).structuredContent;
    assert.equal(sttData.stage, 'LOCK');
    assert.equal(sttData.sideQueriesLeakedToMainAgent, 0);
    assert.equal(sttData.bufferZeroed, true);
    assert.equal(sttData.purgedAudioBytes, 44);

    const expectedPngSha = createHash('sha256')
      .update(Buffer.from(SAMPLE_PNG_BASE64, 'base64'))
      .digest('hex');
    const visionRes = await sendRpc('tools/call', {
      name: 'tldr_ask_in_lock',
      arguments: {
        lockId,
        mode: 'vision',
        query: 'Check mobile login error box',
        base64Image: SAMPLE_PNG_BASE64,
        imageMimeType: 'image/png'
      }
    });
    const visionData = (visionRes.result as { structuredContent: Record<string, unknown> }).structuredContent;
    assert.equal(visionData.stage, 'LOCK');
    assert.equal(visionData.sideQueriesLeakedToMainAgent, 0);
    assert.equal(visionData.bufferZeroed, true);
    assert.equal(visionData.attachmentSha256, expectedPngSha);

    // 9. tldr_decide_commit
    const commitRes = await sendRpc('tools/call', {
      name: 'tldr_decide_commit',
      arguments: {
        lockId,
        selectedOptionId: firstOptionId,
        signer: '@lead-eng',
        channel: 'mcp-stdio',
        visualAttachmentSha256: expectedPngSha
      }
    });
    const commitData = (commitRes.result as { structuredContent: Record<string, unknown> }).structuredContent;
    assert.equal(commitData.stage, 'RUN');
    assert.equal(commitData.selectedOptionId, firstOptionId);
    assert.equal(commitData.sideQueriesPurged, 3);
    assert.equal(commitData.visualAttachmentSha256, expectedPngSha);
    assert.match(String(commitData.ledgerSha256), /^[a-f0-9]{12}$/);

    // Clarifying a closed lock must return isError: true
    const closedAskRes = await sendRpc('tools/call', {
      name: 'tldr_ask_in_lock',
      arguments: { lockId, mode: 'chip', query: 'why' }
    });
    assert.equal((closedAskRes.result as { isError: boolean }).isError, true);

    // 10. Structured tldr_lock_decision variant
    const structuredLockRes = await sendRpc('tools/call', {
      name: 'tldr_lock_decision',
      arguments: {
        decisionId: 'dec-struct-1',
        title: 'Choose Canary Rollout Percentage',
        lines: [
          'Edge auth patch ready for gradual deployment.',
          'Canary limits blast radius to initial cohort.',
          'Select traffic split before applying Terraform.'
        ],
        options: [
          { id: 'canary-5', label: '5% Canary', summary: 'Minimal blast radius', recommended: true },
          { id: 'full-100', label: '100% Immediate', summary: 'Fastest rollout' }
        ]
      }
    });
    const structuredData = (structuredLockRes.result as { structuredContent: { lockId: string; stage: string } }).structuredContent;
    assert.equal(structuredData.stage, 'LOCK');
    assert.ok(structuredData.lockId.startsWith('lock-'));

    // 11. tldr_ledger_manage: list, lookup, export, erase
    const listRes = await sendRpc('tools/call', {
      name: 'tldr_ledger_manage',
      arguments: { action: 'list', workspace: 'acme-auth' }
    });
    const listData = (listRes.result as { structuredContent: { count: number } }).structuredContent;
    assert.equal(listData.count, 1);

    const lookupRes = await sendRpc('tools/call', {
      name: 'tldr_ledger_manage',
      arguments: { action: 'lookup', query: 'authentication session store Redis edge', threshold: 0.35 }
    });
    const lookupData = (lookupRes.result as { structuredContent: { found: boolean; precedent: { summary: string } | null } }).structuredContent;
    assert.equal(lookupData.found, true);
    assert.ok(lookupData.precedent);

    const exportRes = await sendRpc('tools/call', {
      name: 'tldr_ledger_manage',
      arguments: { action: 'export', workspace: 'acme-auth' }
    });
    const exportData = (exportRes.result as { structuredContent: { json: string } }).structuredContent;
    assert.doesNotThrow(() => JSON.parse(exportData.json));

    const eraseRes = await sendRpc('tools/call', {
      name: 'tldr_ledger_manage',
      arguments: { action: 'erase', workspace: 'acme-auth' }
    });
    const eraseData = (eraseRes.result as { structuredContent: { deletedCount: number } }).structuredContent;
    assert.equal(eraseData.deletedCount, 1);

    const listAfterErase = await sendRpc('tools/call', {
      name: 'tldr_ledger_manage',
      arguments: { action: 'list', workspace: 'acme-auth' }
    });
    assert.equal(
      (listAfterErase.result as { structuredContent: { count: number } }).structuredContent.count,
      0
    );

    // Close stdin and assert clean exit
    child.stdin.end();
    const exitCode = await new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
    });
    assert.equal(exitCode, 0);
    assert.ok(stderrLines.join('').includes('Stdio JSON-RPC 2.0 server ready'));
  } finally {
    rl.close();
    if (!child.killed) {
      child.kill('SIGKILL');
    }
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Streamable HTTP MCP subprocess (--http --port 0): /health, /ui/decision-card, CORS, and POST /mcp tools roundtrip', async () => {
  const tempDir = mkdtempSync(path.join(tmpdir(), 'tldr-mcp-http-'));
  const dbPath = path.join(tempDir, 'http-ledger.sqlite');

  const child = spawn(
    process.execPath,
    [SERVER_ENTRY, '--http', '--port', '0', '--db', dbPath, '--workspace', 'http-ws'],
    {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );

  const baseUrl = await new Promise<string>((resolve, reject) => {
    let stderrAcc = '';
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for HTTP server startup. stderr: ${stderrAcc}`));
    }, 5000);

    child.stderr.on('data', (chunk: Buffer) => {
      stderrAcc += chunk.toString('utf8');
      const match = /http:\/\/127\.0\.0\.1:\d+/.exec(stderrAcc);
      if (match) {
        clearTimeout(timer);
        resolve(match[0]);
      }
    });

    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`HTTP server exited early with code ${code}: ${stderrAcc}`));
    });
  });

  try {
    // 1. CORS preflight
    const preflight = await fetch(`${baseUrl}/mcp`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

    // 2. GET /health
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('access-control-allow-origin'), '*');
    const healthJson = (await healthRes.json()) as { ok: boolean; transport: string; tools: string[] };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.transport, 'streamable-http');
    assert.equal(healthJson.tools.length, 5);

    // 3. GET /ui/decision-card
    const uiRes = await fetch(`${baseUrl}/ui/decision-card`);
    assert.equal(uiRes.status, 200);
    const uiHtml = await uiRes.text();
    assert.match(uiHtml, /ui:\/\/tldr\/decision-card/);
    assert.match(uiHtml, /tldr_decide_commit/);

    // Helper for POST /mcp
    let sessionId: string | null = null;
    async function postMcp(body: unknown): Promise<Response> {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (sessionId) headers['Mcp-Session-Id'] = sessionId;
      return fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body)
      });
    }

    // 4. initialize
    const initHttp = await postMcp({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: TLDR_MCP_PROTOCOL_VERSION }
    });
    assert.equal(initHttp.status, 200);
    sessionId = initHttp.headers.get('mcp-session-id');
    assert.ok(sessionId);
    const initBody = (await initHttp.json()) as { result: { protocolVersion: string } };
    assert.equal(initBody.result.protocolVersion, TLDR_MCP_PROTOCOL_VERSION);

    // 5. notification -> 202 Accepted
    const notifHttp = await postMcp({
      jsonrpc: '2.0',
      method: 'notifications/initialized'
    });
    assert.equal(notifHttp.status, 202);

    // 6. tools/list
    const toolsHttp = await postMcp({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list'
    });
    const toolsBody = (await toolsHttp.json()) as { result: { tools: Array<{ name: string }> } };
    assert.equal(toolsBody.result.tools.length, 5);

    // 7. resources/read
    const readHttp = await postMcp({
      jsonrpc: '2.0',
      id: 3,
      method: 'resources/read',
      params: { uri: TLDR_UI_RESOURCE_URI }
    });
    const readBody = (await readHttp.json()) as { result: { contents: Array<{ text: string }> } };
    assert.match(readBody.result.contents[0]?.text ?? '', /SEP-1865/);

    // 8. Lock -> Ask -> Commit -> Ledger list
    const lockHttp = await postMcp({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'tldr_lock_decision',
        arguments: { rawText: SAMPLE_PROPOSAL }
      }
    });
    const lockJson = (await lockHttp.json()) as {
      result: {
        structuredContent: { lockId: string; brief: { options: Array<{ id: string }> } };
        _meta: { ui: { resourceUri: string } };
      };
    };
    assert.equal(lockJson.result._meta.ui.resourceUri, TLDR_UI_RESOURCE_URI);
    const lockId = lockJson.result.structuredContent.lockId;
    const optId = lockJson.result.structuredContent.brief.options[0]!.id;

    // Fetch hydrated /ui/decision-card?lockId=...
    const hydratedUi = await fetch(`${baseUrl}/ui/decision-card?lockId=${encodeURIComponent(lockId)}`);
    const hydratedHtml = await hydratedUi.text();
    assert.ok(hydratedHtml.includes(lockId));

    const askHttp = await postMcp({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'tldr_ask_in_lock',
        arguments: {
          lockId,
          mode: 'vision',
          base64Image: SAMPLE_PNG_BASE64,
          query: 'Verify login dialog layout'
        }
      }
    });
    const askJson = (await askHttp.json()) as {
      result: { structuredContent: { sideQueriesLeakedToMainAgent: number; bufferZeroed: boolean } };
    };
    assert.equal(askJson.result.structuredContent.sideQueriesLeakedToMainAgent, 0);
    assert.equal(askJson.result.structuredContent.bufferZeroed, true);

    const commitHttp = await postMcp({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'tldr_decide_commit',
        arguments: {
          lockId,
          selectedOptionId: optId,
          signer: '@http-reviewer',
          channel: 'chatgpt-http'
        }
      }
    });
    const commitJson = (await commitHttp.json()) as {
      result: { structuredContent: { stage: string; ledgerSha256: string } };
    };
    assert.equal(commitJson.result.structuredContent.stage, 'RUN');
    assert.match(commitJson.result.structuredContent.ledgerSha256, /^[a-f0-9]{12}$/);

    const listHttp = await postMcp({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'tldr_ledger_manage',
        arguments: { action: 'list', workspace: 'http-ws' }
      }
    });
    const listJson = (await listHttp.json()) as {
      result: { structuredContent: { count: number } };
    };
    assert.equal(listJson.result.structuredContent.count, 1);
  } finally {
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 2000);
      child.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    rmSync(tempDir, { recursive: true, force: true });
  }
});
