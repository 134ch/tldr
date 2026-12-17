import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  SqliteDecisionLedger,
  TldrDecisionRuntime,
  findOption,
  findOptionsMentioned
} from '../src/index.ts';

const PROPOSAL = `We need to pick a session revocation strategy for the auth service.
Option A: Redis session index. Revocation takes 2ms. Mobile refresh tokens keep working because the index stores refresh token ids.
Option B: Stateless JWT with 15 minute TTL. No new infra. Revocation can take up to 15 minutes.`;

test('findOption accepts letters, numbers, ids, option-a and labels', async () => {
  const rt = new TldrDecisionRuntime();
  const brief = await rt.trim('Option A: Redis index. Option B: Stateless JWT.');
  const [a, b] = brief.options;
  for (const ref of ['a', 'A', 'option-a', 'Option A', '1', 'opt-1', 'first', 'Redis index']) {
    assert.equal(findOption(brief.options, ref)?.id, a!.id, ref);
  }
  for (const ref of ['b', 'option-b', '2', 'opt-2', 'second']) {
    assert.equal(findOption(brief.options, ref)?.id, b!.id, ref);
  }
  assert.equal(findOption(brief.options, 'z'), undefined);
  assert.deepEqual(
    findOptionsMentioned(brief.options, 'Does Option A break mobile refresh tokens?').map((o) => o.id),
    [a!.id]
  );
});

test('ask answers from the proposal and says so when it cannot', async () => {
  const rt = new TldrDecisionRuntime();
  const lock = await rt.lock(await rt.trim(PROPOSAL), 'run', { sourceText: PROPOSAL });
  const a1 = await rt.askInLock(lock.lockId, 'chip', 'Does Option A break mobile refresh tokens?');
  assert.match(a1.answer, /Option A/);
  assert.match(a1.answer, /refresh tokens keep working/i);
  const a2 = await rt.askInLock(lock.lockId, 'chip', 'How long does revocation take with option B?');
  assert.match(a2.answer, /Option B/);
  assert.match(a2.answer, /15 minutes/);
  const a3 = await rt.askInLock(lock.lockId, 'chip', 'What about GDPR?');
  assert.match(a3.answer, /doesn't cover/);

  const bare = await rt.lock(await rt.trim('Option A: Redis index. Option B: Stateless JWT.'), 'run');
  const a4 = await rt.askInLock(bare.lockId, 'chip', 'Does Option A break mobile refresh tokens?');
  assert.match(a4.answer, /doesn't cover/);
  assert.match(a4.answer, /Option A \(Redis index/);
  assert.doesNotMatch(a4.answer, /Stateless JWT/);
});

test('custom answerFn is used, and failures fall back to the grounded answer', async () => {
  const rt = new TldrDecisionRuntime({ answerFn: async (ctx) => `LLM says about ${ctx.mentionedOptions.length} option(s)` });
  const lock = await rt.lock(await rt.trim(PROPOSAL), 'run', { sourceText: PROPOSAL });
  assert.equal((await rt.askInLock(lock.lockId, 'chip', 'Is option A safe?')).answer, 'LLM says about 1 option(s)');
  const rt2 = new TldrDecisionRuntime({ answerFn: async () => { throw new Error('down'); } });
  const lock2 = await rt2.lock(await rt2.trim(PROPOSAL), 'run', { sourceText: PROPOSAL });
  assert.match((await rt2.askInLock(lock2.lockId, 'chip', 'How long does revocation take with option B?')).answer, /15 minutes/);
});

test('locks persist, approval tokens verify, and another process can decide while the agent waits', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tldr-gate-'));
  const dbPath = path.join(dir, 'ledger.sqlite');
  const agentSide = new TldrDecisionRuntime({ ledger: new SqliteDecisionLedger(dbPath), workspace: 'ws' });
  const lock = await agentSide.lock(await agentSide.trim(PROPOSAL), 'run-1', { sourceText: PROPOSAL });

  const token = agentSide.getApprovalToken(lock.lockId)!;
  assert.ok(token.length >= 20);
  assert.equal(agentSide.verifyApprovalToken(lock.lockId, token), true);
  assert.equal(agentSide.verifyApprovalToken(lock.lockId, 'nope'), false);
  assert.equal(agentSide.verifyApprovalToken(lock.lockId, undefined), false);
  assert.ok(!JSON.stringify(lock).includes(token), 'token must not be in the envelope the agent sees');

  const pending = await agentSide.awaitDecision(lock.lockId, { timeoutMs: 0 });
  assert.equal(pending.status, 'pending');

  // A person decides from a different process (CLI, gateway) sharing the ledger file.
  const humanSide = new TldrDecisionRuntime({ ledger: new SqliteDecisionLedger(dbPath), workspace: 'ws' });
  assert.equal(humanSide.listPending().length, 1);
  const waiting = agentSide.awaitDecision(lock.lockId, { timeoutMs: 5000, pollMs: 50 });
  setTimeout(() => {
    void humanSide.decide(lock.lockId, 'b', '@bach', 'cli');
  }, 100);
  const done = await waiting;
  assert.equal(done.status, 'committed');
  assert.equal(done.commit?.signer, '@bach');
  assert.equal(done.commit?.chosenOption.label.startsWith('Stateless JWT'), true);

  // Both sides now see the lock as closed; it cannot be decided twice.
  await assert.rejects(() => agentSide.decide(lock.lockId, 'a', '@agent'), /already closed/);
  await assert.rejects(() => humanSide.askInLock(lock.lockId, 'chip', 'why'), /already closed/);
  assert.equal(humanSide.listPending().length, 0);
  assert.equal(humanSide.getStoredLock(lock.lockId)?.sourceText, undefined, 'proposal text is purged on commit');
  agentSide.ledger.close();
  humanSide.ledger.close();
});

test('cancel closes a pending lock', async () => {
  const rt = new TldrDecisionRuntime();
  const lock = await rt.lock(await rt.trim(PROPOSAL), 'run');
  assert.equal(rt.cancel(lock.lockId), true);
  assert.equal((await rt.awaitDecision(lock.lockId)).status, 'cancelled');
  await assert.rejects(() => rt.decide(lock.lockId, 'a', '@x'), /already closed/);
});
