import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { runCli } from '../src/cli.ts';

async function cli(args: string[], cwd: string, input = ''): Promise<{ code: number; out: string; err: string }> {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  let out = '';
  let err = '';
  stdout.on('data', (d) => (out += String(d)));
  stderr.on('data', (d) => (err += String(d)));
  stdin.end(input);
  const code = await runCli(args, { cwd, stdin, stdout, stderr, isTTY: false });
  return { code, out, err };
}

test('README example: lock --choose option-a works', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tldr-cli-'));
  const res = await cli(
    ['lock', 'Option A: Redis index. Option B: Stateless JWT.', '--ask', 'Does Option A break mobile refresh tokens?', '--choose', 'option-a', '--signer', '@lead', '--db', './l.sqlite', '--json'],
    dir
  );
  assert.equal(res.code, 0, res.err);
  const data = JSON.parse(res.out);
  assert.equal(data.commit.chosenOption.label, 'Redis index');
  assert.equal(data.commit.signer, '@lead');
  assert.match(data.inquiry.answer, /Option A/);
});

test('lock without --choose waits; a person decides later with tldr decide; pending/wait reflect it', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tldr-cli-'));
  const lockRes = await cli(['lock', 'Option A: Roll back now. Option B: Patch forward.', '--json'], dir);
  assert.equal(lockRes.code, 0, lockRes.err);
  const lockId = JSON.parse(lockRes.out).lock.lockId as string;

  const plain = await cli(['lock', 'Option A: Keep. Option B: Drop.'], dir);
  assert.match(plain.out, /tldr decide lock-/);

  const pending = await cli(['pending', '--json'], dir);
  assert.ok(JSON.parse(pending.out).some((p: { lockId: string }) => p.lockId === lockId));

  const stillWaiting = await cli(['wait', lockId, '--timeout', '0'], dir);
  assert.equal(stillWaiting.code, 2);

  const noChoice = await cli(['decide', lockId], dir);
  assert.equal(noChoice.code, 1);
  assert.match(noChoice.err, /--choose/);

  const decided = await cli(['decide', lockId, '--choose', 'b', '--signer', '@bach'], dir);
  assert.equal(decided.code, 0, decided.err);
  assert.match(decided.out, /Decided: Patch forward/);

  const again = await cli(['decide', lockId, '--choose', 'a'], dir);
  assert.equal(again.code, 1);
  assert.match(again.err, /already committed/);

  const waited = await cli(['wait', lockId, '--timeout', '1', '--json'], dir);
  assert.equal(waited.code, 0);
  assert.equal(JSON.parse(waited.out).commit.signer, '@bach');
});
