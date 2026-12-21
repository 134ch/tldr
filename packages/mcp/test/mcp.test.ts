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

test('MCP contracts and host-adaptive SEP-1865 UI card HTML (claude, chatgpt, gemini, auto)', () => {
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
  assert.match(html, /data-theme="auto"/);
  assert.match(html, /ui:\/\/tldr\/decision-card/);
  assert.match(html, /postMessage/);
  assert.match(html, /tools\/call/);
  assert.match(html, /tldr_decide_commit/);
  assert.match(html, /tldr_ask_in_lock/);
  assert.match(html, /Ctrl\+V/);
  assert.match(html, /Mic \/ PTT/);
  assert.match(html, /host-switcher/);
  assert.match(html, /object-fit:\s*contain/);
  assert.match(html, /viewBox="0 0 640 340"/);
  // Must remain self-contained (zero external CDN scripts/styles).
  assert.equal(/https?:\/\/cdn/i.test(html), false);

  // Verify embedded inline script compiles cleanly with zero syntax errors.
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch && scriptMatch[1]);
  assert.doesNotThrow(() => new vm.Script(scriptMatch[1]!));

  // Verify explicit hostTheme presets & required tokens.
  const claudeHtml = renderDecisionCardHtml({ hostTheme: 'claude' });
  assert.match(claudeHtml, /data-theme="claude"/);
  assert.match(claudeHtml, /#FAF9F5/i);
  assert.match(claudeHtml, /#F3F1EA/i);
  assert.match(claudeHtml, /#C96442/i);

  const chatgptHtml = renderDecisionCardHtml({ hostTheme: 'chatgpt' });
  assert.match(chatgptHtml, /data-theme="chatgpt"/);
  assert.match(chatgptHtml, /#FFFFFF/i);
  assert.match(chatgptHtml, /#F4F4F4/i);
  assert.match(chatgptHtml, /#0D0D0D/i);

  const geminiHtml = renderDecisionCardHtml({ hostTheme: 'gemini' });
  assert.match(geminiHtml, /data-theme="gemini"/);
  assert.match(geminiHtml, /#FFFFFF/i);
  assert.match(geminiHtml, /#F0F4F9/i);
  assert.match(geminiHtml, /#0B57D0/i);
  assert.match(geminiHtml, /#D3E3FD/i);

  // Execute inline UI card JS in a minimal DOM/postMessage VM sandbox to verify SEP-1865 ui/initialize
  // & hostContext theme adaptation plus uncropped SVG diagnostic preview generation.
  const elements = new Map<string, Record<string, unknown>>();
  const makeEl = (id: string): Record<string, unknown> => {
    const attrs: Record<string, string> = {};
    const listeners = new Map<string, Array<(ev: unknown) => void>>();
    const el: Record<string, unknown> = {
      id,
      innerHTML: '',
      textContent: '',
      value: '',
      src: '',
      hidden: false,
      disabled: false,
      firstChild: null,
      className: '',
      classList: {
        add: () => {},
        remove: () => {},
        toggle: () => {}
      },
      style: { setProperty: () => {} },
      setAttribute: (k: string, v: string) => {
        attrs[k] = v;
      },
      getAttribute: (k: string) => attrs[k] ?? null,
      removeAttribute: (k: string) => {
        delete attrs[k];
      },
      appendChild: () => {},
      insertBefore: () => {},
      querySelectorAll: () => [],
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      _trigger: (type: string, ev: unknown = {}) => {
        for (const fn of listeners.get(type) ?? []) {
          fn(ev);
        }
      }
    };
    elements.set(id, el);
    return el;
  };

  for (const id of [
    'tldr-lock-card',
    'host-brand-badge',
    'host-switcher',
    'lock-id-label',
    'stage-pill',
    'card-title',
    'brief-lines',
    'precedent-banner',
    'options-list',
    'commit-receipt',
    'chip-row',
    'btn-ptt',
    'btn-sample-shot',
    'screenshot-input',
    'ask-form',
    'ask-input',
    'inquiry-drawer',
    'drawer-title',
    'drawer-meta',
    'drawer-body',
    'drawer-preview',
    'leak-counter'
  ]) {
    makeEl(id);
  }

  const postedMessages: unknown[] = [];
  const docAttrs: Record<string, string> = {};
  const windowListeners = new Map<string, Array<(ev: unknown) => void>>();
  const mockWindow: Record<string, unknown> = {
    location: { search: '' },
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = windowListeners.get(type) ?? [];
      list.push(fn);
      windowListeners.set(type, list);
    },
    postMessage: (msg: unknown) => {
      postedMessages.push(msg);
    }
  };
  const mockParent = {
    postMessage: (msg: unknown) => {
      postedMessages.push(msg);
    }
  };
  mockWindow.parent = mockParent;

  const sandbox = {
    window: mockWindow,
    document: {
      documentElement: {
        style: { setProperty: () => {} },
        setAttribute: (k: string, v: string) => {
          docAttrs[k] = v;
        },
        getAttribute: (k: string) => docAttrs[k] ?? null
      },
      getElementById: (id: string) => elements.get(id) ?? makeEl(id),
      createElement: () => makeEl('dyn'),
      addEventListener: () => {}
    },
    navigator: {},
    URLSearchParams,
    Map,
    Set,
    Uint8Array,
    btoa: (s: string) => Buffer.from(s, 'binary').toString('base64'),
    encodeURIComponent,
    Buffer
  };

  vm.runInNewContext(scriptMatch[1]!, sandbox);
  assert.equal(docAttrs['data-theme'], 'auto');

  const onMessage = (windowListeners.get('message') ?? [])[0];
  assert.ok(onMessage);

  // Receive SEP-1865 ui/initialize with ChatGPT hostContext
  onMessage({
    data: {
      jsonrpc: '2.0',
      id: 'init-1',
      method: 'ui/initialize',
      params: {
        hostInfo: { name: 'ChatGPT' },
        hostContext: { theme: 'light', host: 'chatgpt' }
      }
    }
  });
  assert.equal(docAttrs['data-theme'], 'chatgpt');

  // Receive SEP-1865 ui/notifications/host-context-changed switching to Gemini
  onMessage({
    data: {
      jsonrpc: '2.0',
      method: 'ui/notifications/host-context-changed',
      params: {
        hostContext: { host: 'gemini', clientInfo: { name: 'Gemini' } }
      }
    }
  });
  assert.equal(docAttrs['data-theme'], 'gemini');

  // Trigger Sample SVG preview in standby and verify uncropped SVG data URL uses Gemini palette
  const sampleBtn = elements.get('btn-sample-shot') as { _trigger: (t: string) => void };
  sampleBtn._trigger('click');
  const previewImg = elements.get('drawer-preview') as { src: string; hidden: boolean };
  assert.equal(previewImg.hidden, false);
  assert.ok(previewImg.src.startsWith('data:image/svg+xml;charset=utf-8,'));
  const decodedSvg = decodeURIComponent(previewImg.src.split(',')[1] ?? '');
  assert.match(decodedSvg, /viewBox="0 0 640 340"/);
  assert.match(decodedSvg, /#0B57D0/i);
  assert.match(decodedSvg, /#F0F4F9/i);

  // Switch dynamically to Claude via hostContext and confirm SVG preview re-renders with Claude palette
  onMessage({
    data: {
      jsonrpc: '2.0',
      method: 'ui/notifications/host-context-changed',
      params: { host: 'claude' }
    }
  });
  assert.equal(docAttrs['data-theme'], 'claude');
  const updatedSvg = decodeURIComponent(previewImg.src.split(',')[1] ?? '');
  assert.match(updatedSvg, /#FAF9F5/i);
  assert.match(updatedSvg, /#C96442/i);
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

    const resReadGemini = await sendRpc('resources/read', {
      uri: `${TLDR_UI_RESOURCE_URI}?hostTheme=gemini`
    });
    const geminiContents = (
      resReadGemini.result as { contents: Array<{ text: string }> }
    ).contents;
    assert.match(geminiContents[0]?.text ?? '', /data-theme="gemini"/);
    assert.match(geminiContents[0]?.text ?? '', /#0B57D0/i);

    const resReadClaude = await sendRpc('resources/read', {
      uri: `${TLDR_UI_RESOURCE_URI}?host=claude`
    });
    const claudeContents = (
      resReadClaude.result as { contents: Array<{ text: string }> }
    ).contents;
    assert.match(claudeContents[0]?.text ?? '', /data-theme="claude"/);
    assert.match(claudeContents[0]?.text ?? '', /#C96442/i);

    // 5. tools/list
    const toolsList = await sendRpc('tools/list');
    const tools = (toolsList.result as { tools: Array<Record<string, unknown>> }).tools;
    assert.deepEqual(
      tools.map((t) => t.name),
      [
        'tldr_trim',
        'tldr_lock_decision',
        'tldr_ask_in_lock',
        'tldr_await_decision',
        'tldr_decide_commit',
        'tldr_ledger_manage'
      ]
    );
    const decideToolMeta = tools.find((t) => t.name === 'tldr_decide_commit')?._meta as {
      ui: { visibility: string[] };
    };
    assert.deepEqual(decideToolMeta.ui.visibility, ['app']);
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
      _meta: { ui: { resourceUri: string }; 'tldr/approval': { token: string } };
      content: Array<{ text: string }>;
    };
    assert.equal(lockResultObj._meta.ui.resourceUri, TLDR_UI_RESOURCE_URI);
    assert.equal(lockResultObj.structuredContent.stage, 'LOCK');
    const approvalToken = lockResultObj._meta['tldr/approval'].token;
    assert.ok(approvalToken.length >= 20);
    // The token must never reach the model-visible parts of the result.
    assert.ok(!JSON.stringify(lockResultObj.structuredContent).includes(approvalToken));
    assert.ok(!lockResultObj.content[0]!.text.includes(approvalToken));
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

    // 9a. The agent cannot commit for the human.
    const agentCommitRes = await sendRpc('tools/call', {
      name: 'tldr_decide_commit',
      arguments: { lockId, selectedOptionId: firstOptionId, signer: '@agent-itself' }
    });
    assert.equal((agentCommitRes.result as { isError: boolean }).isError, true);
    const pendingRes = await sendRpc('tools/call', {
      name: 'tldr_await_decision',
      arguments: { lockId, timeoutSeconds: 0 }
    });
    assert.equal(
      (pendingRes.result as { structuredContent: { status: string } }).structuredContent.status,
      'pending'
    );

    // 9b. The card commits with the approval token.
    const commitRes = await sendRpc('tools/call', {
      name: 'tldr_decide_commit',
      arguments: {
        lockId,
        selectedOptionId: firstOptionId,
        approvalToken,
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

    const awaitedRes = await sendRpc('tools/call', {
      name: 'tldr_await_decision',
      arguments: { lockId, timeoutSeconds: 1 }
    });
    const awaited = (awaitedRes.result as { structuredContent: Record<string, unknown> }).structuredContent;
    assert.equal(awaited.status, 'committed');
    assert.equal(awaited.selectedOptionId, firstOptionId);
    assert.equal(awaited.signer, '@lead-eng');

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

test('Streamable HTTP MCP subprocess (--http --port 0): /health, /ui/decision-card, local-only CORS, and POST /mcp tools roundtrip', async () => {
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
    const preflight = await fetch(`${baseUrl}/mcp`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:6274' }
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:6274');

    // 2. GET /health
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('access-control-allow-origin'), null);
    const healthJson = (await healthRes.json()) as { ok: boolean; transport: string; tools: string[] };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.transport, 'streamable-http');
    assert.equal(healthJson.tools.length, 6);

    // 3. GET /ui/decision-card (+ ?host=claude|chatgpt|gemini)
    const uiRes = await fetch(`${baseUrl}/ui/decision-card`);
    assert.equal(uiRes.status, 200);
    const uiHtml = await uiRes.text();
    assert.match(uiHtml, /ui:\/\/tldr\/decision-card/);
    assert.match(uiHtml, /tldr_decide_commit/);
    assert.match(uiHtml, /data-theme="auto"/);
    assert.match(uiHtml, /object-fit:\s*contain/);

    const claudeUiRes = await fetch(`${baseUrl}/ui/decision-card?host=claude`);
    assert.equal(claudeUiRes.status, 200);
    const claudeUiHtml = await claudeUiRes.text();
    assert.match(claudeUiHtml, /data-theme="claude"/);
    assert.match(claudeUiHtml, /#FAF9F5/i);
    assert.match(claudeUiHtml, /#F3F1EA/i);
    assert.match(claudeUiHtml, /#C96442/i);
    assert.match(claudeUiHtml, /object-fit:\s*contain/);

    const chatgptUiRes = await fetch(`${baseUrl}/ui/decision-card?host=chatgpt`);
    assert.equal(chatgptUiRes.status, 200);
    const chatgptUiHtml = await chatgptUiRes.text();
    assert.match(chatgptUiHtml, /data-theme="chatgpt"/);
    assert.match(chatgptUiHtml, /#F4F4F4/i);
    assert.match(chatgptUiHtml, /#0D0D0D/i);
    assert.match(chatgptUiHtml, /object-fit:\s*contain/);

    const geminiUiRes = await fetch(`${baseUrl}/ui/decision-card?host=gemini`);
    assert.equal(geminiUiRes.status, 200);
    const geminiUiHtml = await geminiUiRes.text();
    assert.match(geminiUiHtml, /data-theme="gemini"/);
    assert.match(geminiUiHtml, /#F0F4F9/i);
    assert.match(geminiUiHtml, /#0B57D0/i);
    assert.match(geminiUiHtml, /#D3E3FD/i);
    assert.match(geminiUiHtml, /object-fit:\s*contain/);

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
    assert.equal(toolsBody.result.tools.length, 6);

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
        _meta: { ui: { resourceUri: string }; 'tldr/approval': { token: string; url: string } };
      };
    };
    assert.equal(lockJson.result._meta.ui.resourceUri, TLDR_UI_RESOURCE_URI);
    const httpApproval = lockJson.result._meta['tldr/approval'];
    assert.match(httpApproval.url, /\/approve\/lock-/);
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
          approvalToken: httpApproval.token,
          signer: '@http-reviewer',
          channel: 'local-http'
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
