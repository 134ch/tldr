import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SqliteDecisionLedger,
  TldrDecisionRuntime,
} from '../packages/core/src/index.ts';
import {
  EphemeralSttEngine,
  EphemeralVisionEngine,
  sha256Hex,
} from '../packages/stt-vision/src/index.ts';
import {
  GitHubPrGateAdapter,
  SlackBlockKitAdapter,
  verifyGitHubSignature,
  verifySlackSignature,
} from '../packages/channels/src/index.ts';
import { renderDecisionCardHtml } from '../packages/mcp/src/index.ts';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function createMinimalWavBytes(pcmPayloadBytes = 256): Uint8Array {
  const buffer = new Uint8Array(44 + pcmPayloadBytes);
  const view = new DataView(buffer.buffer);
  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) {
      buffer[offset + i] = text.charCodeAt(i);
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + pcmPayloadBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 16000, true); // 16 kHz
  view.setUint32(28, 32000, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, pcmPayloadBytes, true);

  for (let i = 0; i < pcmPayloadBytes; i += 1) {
    buffer[44 + i] = ((i * 37) % 251) + 1;
  }
  return buffer;
}

function createMinimalPngBytes(width = 1280, height = 720): Uint8Array {
  // Valid 8-byte PNG signature + 25-byte IHDR chunk + 12-byte IEND chunk
  const bytes = new Uint8Array(8 + 25 + 12);
  const view = new DataView(bytes.buffer);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);

  // IHDR length = 13
  view.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // 'IHDR'
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  bytes[24] = 8; // bit depth
  bytes[25] = 6; // RGBA
  bytes[26] = 0; // compression
  bytes[27] = 0; // filter
  bytes[28] = 0; // interlace
  view.setUint32(29, 0x12345678, false);

  // IEND
  view.setUint32(33, 0, false);
  bytes.set([0x49, 0x45, 0x4e, 0x44], 37);
  view.setUint32(41, 0xae426082, false);
  return bytes;
}

test('E2E pipeline: trim -> lock -> ephemeral STT/Vision purge -> askInLock -> Slack & GitHub PR -> precedent -> GDPR erase', async (t) => {
  const tempDir = mkdtempSync(join(tmpdir(), 'tldr-e2e-pipeline-'));
  const dbPath = join(tempDir, 'ledger.sqlite');
  const workspace = 'acme-e2e';
  const ledger = new SqliteDecisionLedger(dbPath);

  t.after(() => {
    ledger.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  const runtime = new TldrDecisionRuntime({ ledger, workspace });

  const multiOptionProse = [
    'Before merging PR #412 to harden user session revocation and stop brute-force attempts at the edge, pick the backing store:',
    'Option A: Redis Session Index (Recommended) — 2 ms lookup latency, instant revocation across edge nodes, reversible via feature flag.',
    'Option B: 15-min Stateless JWT — zero backing store lookup, revocation waits up to 15 minutes until token expiry.',
    'Option C: Postgres Token Table — transactional durability, adds 14 ms DB read per authenticated request.',
  ].join('\n');

  const brief = await runtime.trim(multiOptionProse, {
    decisionId: 'dec-auth-412',
    title: 'PR #412 Auth Session Revocation Store',
  });

  assert.equal(brief.decisionId, 'dec-auth-412');
  assert.equal(brief.lines.length, 3);
  assert.ok(brief.options.length >= 2 && brief.options.length <= 4);
  const recommendedOption = brief.options.find((opt) => opt.recommended);
  assert.ok(recommendedOption, 'Expected one option marked recommended');
  assert.equal(brief.chips.length, 3);

  const envelope = await runtime.lock(brief, 'agent-pr-412');
  assert.equal(envelope.stage, 'LOCK');
  assert.equal(envelope.precedentMatch, undefined);

  // 1. Ephemeral Push-to-Talk STT: verify transcript + complete buffer zero-filling
  const stt = new EphemeralSttEngine({
    fallbackTranscript: 'Does Redis session revocation break existing iOS mobile refresh tokens?',
  });
  const audioBuffer = createMinimalWavBytes(256);
  const originalAudioBytes = audioBuffer.byteLength;
  assert.ok(audioBuffer.some((b) => b !== 0), 'Audio buffer should contain non-zero bytes pre-purge');

  const transcriptResult = await stt.transcribeEphemeral({
    mimeType: 'audio/wav',
    buffer: audioBuffer,
    durationMs: 2400,
  });
  assert.equal(transcriptResult.purgedAudioBytes, originalAudioBytes);
  assert.ok(transcriptResult.transcript.length > 0);
  assert.equal(
    audioBuffer.every((b) => b === 0),
    true,
    'EphemeralSttEngine must zero-fill every byte of audioBuffer',
  );

  // 2. Ephemeral Vision inspection: PNG IHDR check + SHA-256 + buffer zero-filling
  const vision = new EphemeralVisionEngine();
  const pngBuffer = createMinimalPngBytes(1280, 720);
  const expectedPngSha = sha256Hex(pngBuffer);
  assert.match(expectedPngSha, /^[a-f0-9]{64}$/);

  const visionResult = await vision.inspectScreenshot({
    lockId: envelope.lockId,
    mimeType: 'image/png',
    imageBytes: pngBuffer,
    sha256: expectedPngSha,
    prompt: 'Verify auth middleware sequence diagram dimensions and tokens',
  });
  assert.equal(visionResult.lockId, envelope.lockId);
  assert.equal(visionResult.sha256, expectedPngSha);
  assert.ok(visionResult.answer.includes('1280') && visionResult.answer.includes('720'));
  assert.equal(
    pngBuffer.every((b) => b === 0),
    true,
    'EphemeralVisionEngine must zero-fill every byte of pngBuffer',
  );

  // 3. Ephemeral side-queries inside LOCK: zero leakage to main agent
  const chipAnswer = await runtime.askInLock(envelope.lockId, 'chip', 'why');
  const sttAnswer = await runtime.askInLock(envelope.lockId, 'stt', transcriptResult.transcript);
  const visionAnswer = await runtime.askInLock(
    envelope.lockId,
    'vision',
    visionResult.answer,
    visionResult.sha256,
  );

  for (const ans of [chipAnswer, sttAnswer, visionAnswer]) {
    assert.equal(ans.lockId, envelope.lockId);
    assert.equal(ans.stage, 'LOCK');
    assert.equal(ans.sideQueriesLeakedToMainAgent, 0);
    assert.ok(ans.answer.length > 0);
  }
  assert.equal(visionAnswer.attachmentSha256, expectedPngSha);
  assert.equal(runtime.getLock(envelope.lockId)?.stage, 'LOCK');

  // 4. Render & commit across Slack and GitHub PR channel adapters
  const slack = new SlackBlockKitAdapter();
  const githubPr = new GitHubPrGateAdapter();

  const slackMsg = await slack.publishLockCard(envelope, 'C-ENG-RELEASES');
  const ghMsg = await githubPr.publishLockCard(envelope, '134ch/tldr#412');
  assert.equal(slackMsg.surface, 'slack');
  assert.equal(slackMsg.lockId, envelope.lockId);
  assert.equal(slackMsg.payload.method, 'chat.postMessage');
  assert.equal(ghMsg.surface, 'github-pr');
  assert.equal(ghMsg.lockId, envelope.lockId);
  assert.equal(ghMsg.checkRun.status, 'in_progress');
  assert.equal(ghMsg.checkRun.name, 'tldr/decision');

  const slackEphemeral = slack.buildEphemeralReply({
    channel: 'C-ENG-RELEASES',
    user: 'U123LEAD',
    lockId: envelope.lockId,
    query: sttAnswer.query,
    answer: sttAnswer.answer,
    mode: 'stt',
  });
  assert.equal(slackEphemeral.method, 'chat.postEphemeral');

  const slackSecret = 'slack-e2e-secret';
  const slackTs = '1765884000';
  const slackRawBody = `payload=${encodeURIComponent(JSON.stringify({ lockId: envelope.lockId }))}`;
  const slackSig = `v0=${createHmac('sha256', slackSecret).update(`v0:${slackTs}:${slackRawBody}`).digest('hex')}`;
  assert.equal(verifySlackSignature(slackSecret, slackTs, slackRawBody, slackSig), true);
  assert.equal(verifySlackSignature(slackSecret, slackTs, slackRawBody, 'v0=deadbeef'), false);

  const ghSecret = 'gh-e2e-secret';
  const ghRawBody = JSON.stringify({ lockId: envelope.lockId, optionId: recommendedOption.id });
  const ghSig = `sha256=${createHmac('sha256', ghSecret).update(ghRawBody).digest('hex')}`;
  assert.equal(verifyGitHubSignature(ghSecret, ghRawBody, ghSig), true);
  assert.equal(verifyGitHubSignature(ghSecret, ghRawBody, 'sha256=deadbeef'), false);

  const commit = await runtime.decide(
    envelope.lockId,
    recommendedOption.id,
    '@lead',
    'github-pr',
    expectedPngSha,
  );
  assert.equal(commit.lockId, envelope.lockId);
  assert.equal(commit.chosenOption.id, recommendedOption.id);
  assert.equal(commit.visualAttachmentSha256, expectedPngSha);
  assert.match(commit.ledgerSha256, /^[a-f0-9]{12}$/);
  assert.equal(commit.sideQueriesPurged, 3);
  assert.equal(runtime.getLock(envelope.lockId)?.stage, 'RUN');
  assert.equal(runtime.getEphemeralQueryCount(envelope.lockId), 0);

  await slack.updateCommittedCard(slackMsg, commit);
  await githubPr.updateCommittedCard(ghMsg, commit);
  assert.equal(slack.getCommittedPayload(slackMsg.externalMessageId)?.method, 'chat.update');
  assert.equal(githubPr.getCheckRun(envelope.lockId)?.status, 'completed');
  assert.equal(githubPr.getCheckRun(envelope.lockId)?.conclusion, 'success');
  assert.ok(githubPr.getCommittedComment(ghMsg.externalMessageId)?.body.includes(expectedPngSha));

  // 5. Second similar prompt matches stored precedent via SqliteDecisionLedger
  const directPrecedent = ledger.findPrecedent(
    'PR #412 Auth Session Revocation Store Redis Session Index Stateless JWT',
    0.55,
    workspace,
  );
  assert.ok(directPrecedent, 'Expected direct findPrecedent match above threshold 0.55');
  assert.ok(directPrecedent.similarityScore >= 0.55);
  assert.equal(directPrecedent.committedBy, '@lead');

  const similarBrief = await runtime.trim(
    [
      'PR #412 Auth Session Revocation Store follow-up:',
      'Option A: Redis Session Index — 2 ms lookup, instant revocation.',
      'Option B: 15-min Stateless JWT — delayed revocation.',
    ].join('\n'),
    { title: 'PR #412 Auth Session Revocation Store' },
  );
  const secondEnvelope = await runtime.lock(similarBrief, 'agent-pr-419');
  assert.ok(secondEnvelope.precedentMatch, 'Expected runtime.lock to populate precedentMatch');
  assert.ok(secondEnvelope.precedentMatch.similarityScore >= 0.55);

  // 6. GDPR Art. 17 hard erasure
  const exportedBefore = JSON.parse(ledger.exportWorkspaceJson(workspace));
  assert.ok(Array.isArray(exportedBefore) ? exportedBefore.length >= 1 : Boolean(exportedBefore));

  const erasedCount = ledger.eraseWorkspace(workspace);
  assert.ok(erasedCount >= 1);
  assert.equal(ledger.listDecisions(workspace).length, 0);
  assert.equal(
    ledger.findPrecedent('PR #412 Auth Session Revocation Store Redis Session Index', 0.55, workspace),
    undefined,
  );
});

test('E2E live MCP stdio server roundtrip: initialize -> ui resource -> lock -> ask_in_lock -> decide -> ledger erase', async (t) => {
  const tempDir = mkdtempSync(join(tmpdir(), 'tldr-e2e-mcp-'));
  const dbPath = join(tempDir, 'mcp-ledger.sqlite');
  const serverPath = join(REPO_ROOT, 'packages/mcp/src/server.ts');

  t.after(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  const child = spawn(process.execPath, [serverPath, '--db', dbPath, '--workspace', 'mcp-e2e'], {
    cwd: REPO_ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stderrLog = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderrLog += chunk.toString('utf8');
  });

  let stdoutBuffer = '';
  const pending = new Map<number, { resolve: (msg: Record<string, unknown>) => void; reject: (err: Error) => void }>();

  child.stdout.on('data', (chunk: Buffer) => {
    stdoutBuffer += chunk.toString('utf8');
    let newlineIndex = stdoutBuffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = stdoutBuffer.slice(0, newlineIndex).trim();
      stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
      if (line.length > 0) {
        const msg = JSON.parse(line) as Record<string, unknown>;
        if (typeof msg.id === 'number' && pending.has(msg.id)) {
          const waiter = pending.get(msg.id);
          pending.delete(msg.id);
          waiter?.resolve(msg);
        }
      }
      newlineIndex = stdoutBuffer.indexOf('\n');
    }
  });

  const rpc = (id: number, method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> =>
    new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectReq(new Error(`Timed out waiting for MCP RPC ${method} (id=${id}). stderr=${stderrLog}`));
      }, 5000);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolveReq(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          rejectReq(err);
        },
      });
      const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
      child.stdin.write(`${payload}\n`);
    });

  const notify = (method: string, params?: Record<string, unknown>): void => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  };

  try {
    const initResp = await rpc(1, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'tldr-e2e-test', version: '0.1.0' },
    });
    const initResult = initResp.result as Record<string, unknown>;
    assert.ok(initResult, `Expected initialize result, got: ${JSON.stringify(initResp)}`);
    assert.equal(initResult.protocolVersion, '2025-03-26');

    notify('notifications/initialized', {});

    const pingResp = await rpc(2, 'ping', {});
    assert.ok(pingResp.result !== undefined);

    const resourcesResp = await rpc(3, 'resources/list', {});
    const resources = (resourcesResp.result as { resources: Array<{ uri: string; mimeType: string }> }).resources;
    const cardResource = resources.find((r) => r.uri === 'ui://tldr/decision-card');
    assert.ok(cardResource, 'Expected ui://tldr/decision-card in resources/list');
    assert.equal(cardResource.mimeType, 'text/html;profile=mcp-app');

    const readResp = await rpc(4, 'resources/read', { uri: 'ui://tldr/decision-card' });
    const contents = (readResp.result as { contents: Array<{ uri: string; text: string }> }).contents;
    assert.ok(contents[0]?.text.includes('tldr_decide_commit'));

    const toolsResp = await rpc(5, 'tools/list', {});
    const tools = (toolsResp.result as { tools: Array<{ name: string }> }).tools;
    const toolNames = tools.map((tool) => tool.name);
    for (const expected of [
      'tldr_trim',
      'tldr_lock_decision',
      'tldr_ask_in_lock',
      'tldr_decide_commit',
      'tldr_ledger_manage',
    ]) {
      assert.ok(toolNames.includes(expected), `Missing MCP tool ${expected}`);
    }

    const lockResp = await rpc(6, 'tools/call', {
      name: 'tldr_lock_decision',
      arguments: {
        rawText: [
          'Choose rate-limit storage for login endpoint:',
          'Option A: Edge Durable Object counter (Recommended) — 1 ms atomic check.',
          'Option B: Central Postgres advisory lock — adds 18 ms latency.',
        ].join('\n'),
        title: 'Login Rate-Limit Backend',
        agentRunId: 'mcp-agent-1',
      },
    });
    const lockResult = lockResp.result as {
      _meta?: { ui?: { resourceUri?: string }; 'tldr/approval'?: { token: string } };
      structuredContent?: { lockId: string; brief: { options: Array<{ id: string; recommended?: boolean }> } };
      content: Array<{ text: string }>;
    };
    assert.equal(lockResult._meta?.ui?.resourceUri, 'ui://tldr/decision-card');
    const lockData = lockResult.structuredContent ?? JSON.parse(lockResult.content[0]?.text ?? '{}');
    assert.ok(lockData.lockId);
    const chosenId = lockData.brief.options[0].id;

    const pngBase64 = Buffer.from(createMinimalPngBytes(800, 600)).toString('base64');
    const askResp = await rpc(7, 'tools/call', {
      name: 'tldr_ask_in_lock',
      arguments: {
        lockId: lockData.lockId,
        mode: 'vision',
        query: 'Inspect rate limit graph',
        base64Image: pngBase64,
      },
    });
    const askResult = askResp.result as {
      structuredContent?: { sideQueriesLeakedToMainAgent: number; stage: string };
      content: Array<{ text: string }>;
    };
    const askData = askResult.structuredContent ?? JSON.parse(askResult.content[0]?.text ?? '{}');
    assert.equal(askData.sideQueriesLeakedToMainAgent, 0);
    assert.equal(askData.stage, 'LOCK');

    const commitResp = await rpc(8, 'tools/call', {
      name: 'tldr_decide_commit',
      arguments: {
        lockId: lockData.lockId,
        selectedOptionId: chosenId,
        approvalToken: lockResult._meta?.['tldr/approval']?.token,
        signer: '@mcp-reviewer',
        channel: 'mcp-app',
      },
    });
    const commitResult = commitResp.result as {
      structuredContent?: { ledgerSha256: string; chosenOption: { id: string } };
      content: Array<{ text: string }>;
    };
    const commitData = commitResult.structuredContent ?? JSON.parse(commitResult.content[0]?.text ?? '{}');
    assert.match(commitData.ledgerSha256, /^[a-f0-9]{12}$/);
    assert.equal(commitData.chosenOption.id, chosenId);

    const lookupResp = await rpc(9, 'tools/call', {
      name: 'tldr_ledger_manage',
      arguments: {
        action: 'lookup',
        query: 'Login Rate-Limit Backend Edge Durable Object',
        workspace: 'mcp-e2e',
      },
    });
    const lookupResult = lookupResp.result as {
      structuredContent?: { precedent?: { committedBy: string } };
      content: Array<{ text: string }>;
    };
    const lookupData = lookupResult.structuredContent ?? JSON.parse(lookupResult.content[0]?.text ?? '{}');
    assert.ok(lookupData.precedent, 'Expected precedent returned by tldr_ledger_manage lookup');

    const eraseResp = await rpc(10, 'tools/call', {
      name: 'tldr_ledger_manage',
      arguments: {
        action: 'erase',
        workspace: 'mcp-e2e',
      },
    });
    const eraseResult = eraseResp.result as {
      structuredContent?: { erasedCount?: number; deleted?: number };
      content: Array<{ text: string }>;
    };
    const eraseData = eraseResult.structuredContent ?? JSON.parse(eraseResult.content[0]?.text ?? '{}');
    const deletedCount = eraseData.erasedCount ?? eraseData.deleted ?? 0;
    assert.ok(deletedCount >= 1, `Expected >= 1 erased rows, got ${JSON.stringify(eraseData)}`);
  } finally {
    child.stdin.end();
    const exitCode = await new Promise<number | null>((resolveExit) => {
      const killTimer = setTimeout(() => {
        child.kill('SIGKILL');
        resolveExit(null);
      }, 3000);
      child.once('exit', (code) => {
        clearTimeout(killTimer);
        resolveExit(code);
      });
    });
    assert.equal(exitCode, 0, `MCP stdio server exited with code ${exitCode}. stderr=${stderrLog}`);
  }
});

test('E2E adaptive MCP UI card themes (claude | chatgpt | gemini) with hydrated lock envelope', async (t) => {
  const ledger = new SqliteDecisionLedger(':memory:');
  t.after(() => {
    ledger.close();
  });

  const runtime = new TldrDecisionRuntime({ ledger, workspace: 'theme-e2e' });
  const brief = await runtime.trim(
    [
      'Select session cache policy for edge API gateway:',
      'Option A: Redis Session Index (Recommended) — 2 ms lookup, instant revocation.',
      'Option B: 15-min Stateless JWT — no edge cache hop, delayed revocation.',
    ].join('\n'),
    { decisionId: 'dec-theme-e2e', title: 'Edge Session Cache Policy' },
  );
  const envelope = await runtime.lock(brief, 'agent-theme-e2e');

  const claudeHtml = renderDecisionCardHtml({ initialLock: envelope, hostTheme: 'claude' });
  assert.match(claudeHtml, /data-theme="claude"/);
  assert.match(claudeHtml, /#FAF9F5/i);
  assert.match(claudeHtml, /#F3F1EA/i);
  assert.match(claudeHtml, /#C96442/i);
  assert.ok(claudeHtml.includes(envelope.lockId));
  assert.ok(claudeHtml.includes('Edge Session Cache Policy'));

  const chatgptHtml = renderDecisionCardHtml({ initialLock: envelope, hostTheme: 'chatgpt' });
  assert.match(chatgptHtml, /data-theme="chatgpt"/);
  assert.match(chatgptHtml, /#FFFFFF/i);
  assert.match(chatgptHtml, /#F4F4F4/i);
  assert.match(chatgptHtml, /#0D0D0D/i);
  assert.ok(chatgptHtml.includes(envelope.lockId));

  const geminiHtml = renderDecisionCardHtml({ initialLock: envelope, hostTheme: 'gemini' });
  assert.match(geminiHtml, /data-theme="gemini"/);
  assert.match(geminiHtml, /#FFFFFF/i);
  assert.match(geminiHtml, /#F0F4F9/i);
  assert.match(geminiHtml, /#0B57D0/i);
  assert.match(geminiHtml, /#D3E3FD/i);
  assert.match(geminiHtml, /object-fit:\s*contain/);
  assert.match(geminiHtml, /ui\/initialize/);
  assert.ok(geminiHtml.includes(envelope.lockId));
});

