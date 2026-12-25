import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  SqliteDecisionLedger,
  TldrDecisionRuntime,
  trimProposal,
} from '../src/index.ts';

describe('trimProposal', () => {
  test('distills Option A/B/C list with recommended & irreversible cues', () => {
    const prose = `
      Production traffic spike on auth-gateway requires immediate mitigation.
      Latency hit 420ms p99 after the latest config push.

      Option A: Keep existing pool size and wait for autoscaling.
      Option B: Enable Redis token cache (recommended): Drops p99 latency under 20ms safely.
      Option C: Purge all active session rows permanently from Postgres.
    `;

    const brief1 = trimProposal(prose);
    const brief2 = trimProposal(prose);

    assert.deepEqual(brief1, brief2, 'trimProposal must be deterministic');
    assert.equal(brief1.lines.length, 3);
    for (const line of brief1.lines) {
      assert.ok(line.trim().length > 0, 'every brief line must be non-empty');
    }

    assert.equal(brief1.options.length, 3);
    const recommended = brief1.options.filter((o) => o.recommended === true);
    assert.equal(recommended.length, 1);
    assert.equal(recommended[0]?.id, 'opt-2');
    assert.match(recommended[0]?.label ?? '', /Redis token cache/i);

    assert.equal(brief1.options[2]?.reversible, false);
    for (const opt of brief1.options) {
      assert.ok(opt.label.trim().length > 0);
      assert.ok(opt.summary.trim().length > 0, 'option summary must never be empty');
    }

    assert.equal(brief1.chips.length, 3);
    assert.deepEqual(
      brief1.chips.map((c) => c.id),
      ['why', 'impact', 'reversibility']
    );
    for (const chip of brief1.chips) {
      assert.ok(chip.cachedAnswer.trim().length > 0);
    }
  });

  test('distills numbered and bullet option lists without empty summaries', () => {
    const numbered = trimProposal(`
      Title: Rollout strategy for checkout-v2
      1. **10% EU canary** (recommended) — Isolate blast radius before global cutover.
      2. **100% immediate cutover**
      3. **Defer to Monday**
    `);

    assert.equal(numbered.title, 'Rollout strategy for checkout-v2');
    assert.equal(numbered.options.length, 3);
    assert.equal(numbered.options.filter((o) => o.recommended).length, 1);
    assert.equal(numbered.options[0]?.recommended, true);
    for (const opt of numbered.options) {
      assert.ok(opt.summary.length > 0);
      assert.ok(!opt.label.includes('**'));
    }

    const bullets = trimProposal(`
      Choose queue consumer concurrency policy:
      - Scale workers to 16 partitions
      - Keep workers at 4 partitions
    `);
    assert.equal(bullets.options.length, 2);
    for (const opt of bullets.options) {
      assert.ok(opt.summary.length > 0);
    }
  });

  test('distills unified code diff without misparsing deleted lines as bullet options', () => {
    const diffInput = `
diff --git a/src/auth/session.ts b/src/auth/session.ts
index 1111111..2222222 100644
--- a/src/auth/session.ts
+++ b/src/auth/session.ts
@@ -14,3 +14,4 @@ export function getSessionTtl() {
-  const ttlSeconds = 86400;
+  const ttlSeconds = 3600;
+  const enforceStrictRotation = true;
   return ttlSeconds;
 }
    `.trim();

    const brief = trimProposal(diffInput);
    assert.match(brief.title, /session\.ts/);
    assert.equal(brief.lines.length, 3);
    assert.ok(brief.options.length >= 2 && brief.options.length <= 4);
    assert.equal(brief.options.filter((o) => o.recommended).length, 1);
    assert.ok(
      !brief.options.some((o) => o.label.includes('ttlSeconds')),
      'deleted diff lines must not be parsed as bullet options'
    );
    assert.equal(brief.chips.length, 3);
  });

  test('handles unstructured prose and empty input gracefully', () => {
    const unstructured = trimProposal(
      'Background worker retries lack exponential backoff and are saturating database CPU at 92% during burst windows.'
    );
    assert.equal(unstructured.lines.length, 3);
    assert.ok(unstructured.options.length >= 2 && unstructured.options.length <= 4);
    assert.equal(unstructured.options.filter((o) => o.recommended).length, 1);
    for (const opt of unstructured.options) {
      assert.ok(opt.summary.trim().length > 0);
    }
    assert.equal(unstructured.chips.length, 3);

    const empty = trimProposal('   ');
    assert.ok(empty.title.trim().length > 0);
    assert.equal(empty.lines.length, 3);
    assert.equal(empty.options.length, 2);
    assert.equal(empty.chips.length, 3);
  });

  test('handles bolded colons, inline either/or choices, prose recommendation hints, and >4 option capping', () => {
    const inlineBrief = trimProposal(
      'Should we enable edge rate limiting or keep origin throttling? We recommend option B for safety.'
    );
    assert.equal(inlineBrief.options.length, 2);
    assert.equal(inlineBrief.options[1]?.recommended, true);
    assert.equal(inlineBrief.options[0]?.recommended, undefined);

    const manyBrief = trimProposal(`
      **Option A:** Keep legacy worker
      **Option B**: Split into 2 queues
      Option C: Pause background jobs
      Option D: Drop unacked retries permanently
      Option E: Enable adaptive concurrency (recommended) — Scales automatically under load.
    `);
    assert.equal(manyBrief.options.length, 4);
    const rec = manyBrief.options.filter((o) => o.recommended === true);
    assert.equal(rec.length, 1);
    assert.match(rec[0]?.label ?? '', /adaptive concurrency/i);
    for (const opt of manyBrief.options) {
      assert.ok(!opt.label.includes('**'));
      assert.ok(opt.summary.length > 0);
    }
  });
});

describe('SqliteDecisionLedger', () => {
  test('records 12-char commit hashes, matches precedents per workspace, exports JSON, and enforces GDPR Art. 17 erasure', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tldr-ledger-'));
    const dbPath = join(dir, 'ledger.sqlite');
    const ledger = new SqliteDecisionLedger(dbPath);

    try {
      const briefA = trimProposal(
        'Enable Redis session cache to reduce Postgres session read latency during peak load.\nOption A: Enable Redis cache (recommended)\nOption B: Keep Postgres sessions',
        { title: 'Enable Redis session cache' }
      );
      const hashA = ledger.recordCommit(
        {
          lockId: 'lock-a1',
          decisionId: briefA.decisionId,
          selectedOptionId: 'opt-1',
          signer: '@alice',
          channel: 'slack',
          committedAtIso: '2026-12-16T10:00:00.000Z',
        },
        briefA,
        'ws-alpha'
      );

      assert.match(hashA, /^[a-f0-9]{12}$/);

      const briefB = trimProposal(
        'Upgrade Kubernetes ingress controller in production.\nOption A: Canary upgrade (recommended)\nOption B: Stay on current version',
        { title: 'Upgrade Kubernetes ingress controller' }
      );
      ledger.recordCommit(
        {
          lockId: 'lock-b1',
          decisionId: briefB.decisionId,
          selectedOptionId: 'opt-1',
          signer: '@bob',
          channel: 'github-pr',
          committedAtIso: '2026-12-16T10:05:00.000Z',
        },
        briefB,
        'ws-beta'
      );

      const precedentHit = ledger.findPrecedent(
        'Should we enable Redis caching for user sessions?',
        0.55,
        'ws-alpha'
      );
      assert.ok(precedentHit, 'similar query in same workspace must match precedent');
      assert.equal(precedentHit.precedentId, hashA);
      assert.equal(precedentHit.committedBy, '@alice');
      assert.ok(precedentHit.similarityScore >= 0.55);

      const precedentMiss = ledger.findPrecedent(
        'Rotate production TLS certificates on load balancer',
        0.55,
        'ws-alpha'
      );
      assert.equal(precedentMiss, undefined);

      const crossWorkspaceMiss = ledger.findPrecedent(
        'Enable Redis session cache',
        0.55,
        'ws-beta'
      );
      assert.equal(
        crossWorkspaceMiss,
        undefined,
        'precedent lookup must stay isolated per workspace'
      );

      const exported = JSON.parse(ledger.exportWorkspaceJson('ws-alpha')) as {
        workspace: string;
        count: number;
        decisions: Array<{ ledgerSha256: string }>;
      };
      assert.equal(exported.workspace, 'ws-alpha');
      assert.equal(exported.count, 1);
      assert.equal(exported.decisions[0]?.ledgerSha256, hashA);

      const deletedCount = ledger.eraseWorkspace('ws-alpha');
      assert.equal(deletedCount, 1);
      assert.equal(ledger.listDecisions('ws-alpha').length, 0);
      assert.equal(
        ledger.findPrecedent('Enable Redis session cache', 0.55, 'ws-alpha'),
        undefined
      );
      assert.equal(
        ledger.listDecisions('ws-beta').length,
        1,
        'erasing ws-alpha must not affect ws-beta'
      );
    } finally {
      ledger.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('TldrDecisionRuntime', () => {
  test('enforces TRIM -> LOCK -> DECIDE -> RUN lifecycle with zero side-query leaks and post-commit purge', async () => {
    const ledger = new SqliteDecisionLedger(':memory:');
    const runtime = new TldrDecisionRuntime({ ledger, workspace: 'acme' });

    const brief1 = await runtime.trim(
      `
      Title: Roll back payment-api v2.4.1
      Error rate climbed to 4.2% on EU checkout after v2.4.1 rollout.
      Option A: Roll back to v2.4.0 immediately (recommended): Restores baseline error rate in 90 seconds.
      Option B: Debug forward in production: Keeps elevated checkout failures live.
      `
    );

    const envelope1 = await runtime.lock(brief1, 'run-001');
    assert.equal(envelope1.stage, 'LOCK');
    assert.equal(envelope1.agentRunId, 'run-001');
    assert.equal(envelope1.precedentMatch, undefined);
    assert.equal(runtime.getLock(envelope1.lockId)?.stage, 'LOCK');

    const chipAns = await runtime.askInLock(envelope1.lockId, 'chip', 'why');
    assert.equal(chipAns.stage, 'LOCK');
    assert.equal(chipAns.sideQueriesLeakedToMainAgent, 0);
    assert.ok(chipAns.answer.length > 0);

    const sttAns = await runtime.askInLock(
      envelope1.lockId,
      'stt',
      'Can we roll back cleanly if needed?'
    );
    assert.equal(sttAns.stage, 'LOCK');
    assert.equal(sttAns.sideQueriesLeakedToMainAgent, 0);
    assert.match(sttAns.answer, /reversible/i);

    const visionSha = 'a'.repeat(64);
    const visionAns = await runtime.askInLock(
      envelope1.lockId,
      'vision',
      'Does dashboard confirm error spike?',
      visionSha
    );
    assert.equal(visionAns.stage, 'LOCK');
    assert.equal(visionAns.sideQueriesLeakedToMainAgent, 0);
    assert.equal(visionAns.attachmentSha256, visionSha);
    assert.ok(visionAns.answer.includes(envelope1.lockId));

    assert.equal(runtime.getLock(envelope1.lockId)?.stage, 'LOCK');
    assert.equal(runtime.getEphemeralQueryCount(envelope1.lockId), 3);

    const commit = await runtime.decide(
      envelope1.lockId,
      'opt-1',
      '@lead-sre',
      'cli',
      visionSha
    );

    assert.match(commit.ledgerSha256, /^[a-f0-9]{12}$/);
    assert.equal(commit.chosenOption.id, 'opt-1');
    assert.equal(commit.sideQueriesPurged, 3);
    assert.equal(commit.visualAttachmentSha256, visionSha);
    assert.equal(runtime.getEphemeralQueryCount(envelope1.lockId), 0);
    assert.equal(runtime.getLock(envelope1.lockId)?.stage, 'RUN');

    await assert.rejects(
      () => runtime.askInLock(envelope1.lockId, 'chip', 'impact'),
      /already closed/i
    );
    await assert.rejects(
      () => runtime.decide(envelope1.lockId, 'opt-1', '@lead-sre', 'cli'),
      /already closed/i
    );

    const brief2 = await runtime.trim(
      'Payment API v2.4.2 error spike on EU checkout: should we roll back to v2.4.1?\nOption A: Roll back to v2.4.1\nOption B: Patch forward',
      { title: 'Roll back payment-api v2.4.2' }
    );
    const envelope2 = await runtime.lock(brief2, 'run-002');
    assert.ok(envelope2.precedentMatch, 'second similar lock should match precedent');
    assert.equal(envelope2.precedentMatch.precedentId, commit.ledgerSha256);

    ledger.close();
  });

  test('supports custom distillerFn and rejects invalid lockId or optionId', async () => {
    const runtime = new TldrDecisionRuntime({
      distillerFn: async (rawProse) => ({
        decisionId: 'custom-dec-1',
        title: `Custom: ${rawProse.slice(0, 20)}`,
        lines: ['Line 1', 'Line 2', 'Line 3'],
        options: [
          { id: 'c1', label: 'Choice 1', summary: 'First custom choice', recommended: true },
          { id: 'c2', label: 'Choice 2', summary: 'Second custom choice' },
        ],
        chips: [{ id: 'why', label: 'Why?', cachedAnswer: 'Custom rationale' }],
      }),
    });

    const brief = await runtime.trim('Test custom distiller input');
    assert.equal(brief.decisionId, 'custom-dec-1');
    const env = await runtime.lock(brief);

    await assert.rejects(
      () => runtime.askInLock('lock-missing', 'chip', 'why'),
      /Unknown lockId/i
    );
    await assert.rejects(
      () => runtime.decide(env.lockId, 'nonexistent-opt'),
      /Invalid selectedOptionId/i
    );

    runtime.ledger.close();
  });
});

describe('trimProposal inline options', () => {
  test('keeps every item of "should we use A, B, or C?"', () => {
    const brief = trimProposal('Should we use Redis, Memcached, or nothing for the session cache?');
    assert.deepEqual(
      brief.options.map((o) => o.label.toLowerCase()),
      ['use redis', 'memcached', 'nothing for the session cache']
    );
  });

  test('splits "(1) ... (2) ..." written on one line', () => {
    const brief = trimProposal('Pick: (1) JWT tokens, stateless (2) Server sessions, stored in Redis');
    assert.equal(brief.options.length, 2);
    assert.equal(brief.options[0]?.label, 'JWT tokens');
    assert.equal(brief.options[1]?.label, 'Server sessions');
  });

  test('splits "Option A: ... Option B: ..." written on one line', () => {
    const brief = trimProposal('Option A: Redis session index (2ms revoke). Option B: Stateless JWT (15m TTL).');
    assert.equal(brief.options.length, 2);
    assert.equal(brief.options[0]?.label, 'Redis session index (2ms revoke)');
    assert.equal(brief.options[1]?.label, 'Stateless JWT (15m TTL)');
  });

  test('keeps leading context and the recommended marker', () => {
    const brief = trimProposal(
      'Pick a session store before merging PR #412. Option A: Redis session index, 2ms lookup, instant revoke (recommended). Option B: Stateless JWT with a 15 minute TTL, no lookup but revocation waits for expiry.'
    );
    assert.equal(brief.options.length, 2);
    assert.equal(brief.options[0]?.label, 'Redis session index');
    assert.equal(brief.options[0]?.recommended, true);
    assert.equal(brief.options[1]?.label, 'Stateless JWT with a 15 minute TTL');
    assert.match(brief.title, /session store/);
  });
});

test('trimProposal keeps commas inside parentheses out of option labels', () => {
  const brief = trimProposal('Option A: Redis session index (recommended, 2ms). Option B: Stateless JWT, 15 min TTL.');
  assert.equal(brief.options[0]!.label, 'Redis session index (2ms)');
  assert.equal(brief.options[0]!.recommended, true);
  assert.equal(brief.options[1]!.label, 'Stateless JWT');
  assert.ok(!brief.title.includes('(recommended vs'));
});
