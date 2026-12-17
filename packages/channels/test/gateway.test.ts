import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, sign } from 'node:crypto';

import { TldrDecisionRuntime } from '../../core/src/index.ts';
import { ChannelGateway, parseCommentCommand, parseNotifyTarget } from '../src/gateway.ts';

const PROPOSAL = 'Option A: Roll back to v2.4.0 (recommended). Option B: Patch forward in production.';

function fakeFetch() {
  const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
  let n = 100;
  const impl = (async (url: string | URL, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ url: String(url), method: init?.method ?? 'GET', body });
    n += 1;
    let out: Record<string, unknown> = { ok: true };
    if (String(url).includes('chat.postMessage')) out = { ok: true, ts: `17000.${n}`, channel: body.channel };
    if (String(url).includes('/sendMessage')) out = { ok: true, result: { message_id: n } };
    if (/discord\.com.*\/messages$/.test(String(url))) out = { id: String(n) };
    if (/issues\/\d+\/comments$/.test(String(url))) out = { id: n };
    if (/pulls\/\d+$/.test(String(url))) out = { head: { sha: 'abc123' } };
    return new Response(JSON.stringify(out), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { calls, impl };
}

test('parses notify targets and PR comment commands', () => {
  assert.deepEqual(parseNotifyTarget('github:134ch/tldr#12'), { surface: 'github', target: '134ch/tldr#12' });
  assert.deepEqual(parseNotifyTarget('gitlab:group/sub/proj!7'), { surface: 'gitlab', target: 'group/sub/proj!7' });
  assert.equal(parseNotifyTarget('github:bad'), undefined);
  assert.deepEqual(parseCommentCommand('LGTM\n/tldr choose b'), { option: 'b' });
  assert.deepEqual(parseCommentCommand('/tldr decide lock-abc123 opt-2'), { lockId: 'lock-abc123', option: 'opt-2' });
  assert.deepEqual(parseCommentCommand('/tldr A'), { option: 'A' });
  assert.equal(parseCommentCommand('no command here'), undefined);
});

test('Slack: posts the card, a signed button click decides as the clicking person, and the card updates', async () => {
  const runtime = new TldrDecisionRuntime();
  const { calls, impl } = fakeFetch();
  const secret = 'slack-signing-secret';
  const gw = new ChannelGateway({ runtime, fetchImpl: impl, slack: { signingSecret: secret, botToken: 'xoxb-1', defaultChannel: 'C123' } });

  const lock = await runtime.lock(await runtime.trim(PROPOSAL), 'run-1');
  await gw.syncOnce();
  const post = calls.find((c) => c.url.endsWith('chat.postMessage'));
  assert.ok(post, 'card posted');
  assert.equal(post!.body.channel, 'C123');
  await gw.syncOnce();
  assert.equal(calls.filter((c) => c.url.endsWith('chat.postMessage')).length, 1, 'not posted twice');

  const optId = lock.brief.options[1]!.id;
  const payload = JSON.stringify({ type: 'block_actions', user: { id: 'U1', username: 'bach' }, actions: [{ action_id: `tldr_decide:${lock.lockId}:${optId}` }] });
  const rawBody = `payload=${encodeURIComponent(payload)}`;
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = `v0=${createHmac('sha256', secret).update(`v0:${ts}:${rawBody}`).digest('hex')}`;

  const bad = await gw.handle({ method: 'POST', path: '/slack/interactions', headers: { 'x-slack-request-timestamp': ts, 'x-slack-signature': 'v0=00' }, rawBody });
  assert.equal(bad.status, 401);
  assert.equal(runtime.listPending().length, 1, 'unsigned click does nothing');

  const ok = await gw.handle({ method: 'POST', path: '/slack/interactions', headers: { 'x-slack-request-timestamp': ts, 'x-slack-signature': sig }, rawBody });
  assert.equal(ok.status, 200);
  const result = await runtime.awaitDecision(lock.lockId);
  assert.equal(result.status, 'committed');
  assert.equal(result.commit?.signer, 'slack:bach');
  assert.equal(result.commit?.selectedOptionId, optId);

  await gw.syncOnce();
  assert.ok(calls.some((c) => c.url.endsWith('chat.update')), 'card updated after decision');
});

test('Telegram: secret token is required and callback buttons decide', async () => {
  const runtime = new TldrDecisionRuntime();
  const { calls, impl } = fakeFetch();
  const gw = new ChannelGateway({ runtime, fetchImpl: impl, telegram: { botToken: '123:abc', secretToken: 's3cret', defaultChatId: '-100', allowedUserIds: ['42'] } });
  const lock = await runtime.lock(await runtime.trim(PROPOSAL), 'run-1');
  await gw.syncOnce();
  assert.ok(calls.some((c) => c.url.endsWith('/sendMessage')));

  const optId = lock.brief.options[0]!.id;
  const mk = (from: number) => JSON.stringify({ callback_query: { id: 'cb1', data: `tldr:d:${lock.lockId}:${optId}`, from: { id: from, username: 'bach' } } });
  assert.equal((await gw.handle({ method: 'POST', path: '/telegram/webhook', headers: {}, rawBody: mk(42) })).status, 401);
  await gw.handle({ method: 'POST', path: '/telegram/webhook', headers: { 'x-telegram-bot-api-secret-token': 's3cret' }, rawBody: mk(7) });
  assert.equal(runtime.listPending().length, 1, 'user not on the allow list cannot decide');
  await gw.handle({ method: 'POST', path: '/telegram/webhook', headers: { 'x-telegram-bot-api-secret-token': 's3cret' }, rawBody: mk(42) });
  assert.equal((await runtime.awaitDecision(lock.lockId)).commit?.signer, 'telegram:bach');
});

test('Discord: Ed25519-verified PING and button interactions', async () => {
  const runtime = new TldrDecisionRuntime();
  const { impl } = fakeFetch();
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pubHex = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('hex');
  const gw = new ChannelGateway({ runtime, fetchImpl: impl, discord: { publicKey: pubHex, botToken: 'bot', defaultChannelId: '999' } });
  const signed = (body: string) => {
    const ts = '1700000000';
    return { 'x-signature-timestamp': ts, 'x-signature-ed25519': sign(null, Buffer.from(ts + body), privateKey).toString('hex') };
  };

  const ping = JSON.stringify({ type: 1 });
  const pong = await gw.handle({ method: 'POST', path: '/discord/interactions', headers: signed(ping), rawBody: ping });
  assert.deepEqual(JSON.parse(pong.body), { type: 1 });
  const forged = await gw.handle({ method: 'POST', path: '/discord/interactions', headers: { 'x-signature-timestamp': '1', 'x-signature-ed25519': '00' }, rawBody: ping });
  assert.equal(forged.status, 401);

  const lock = await runtime.lock(await runtime.trim(PROPOSAL), 'run-1');
  const click = JSON.stringify({ type: 3, data: { custom_id: `tldr:decide:${lock.lockId}:${lock.brief.options[1]!.id}` }, member: { user: { id: '5', username: 'bach' } } });
  const res = await gw.handle({ method: 'POST', path: '/discord/interactions', headers: signed(click), rawBody: click });
  assert.equal(JSON.parse(res.body).type, 7);
  assert.equal((await runtime.awaitDecision(lock.lockId)).commit?.signer, 'discord:bach');
});

test('GitHub: only collaborators can decide with a /tldr comment, and the status goes green', async () => {
  const runtime = new TldrDecisionRuntime();
  const { calls, impl } = fakeFetch();
  const secret = 'gh-secret';
  const gw = new ChannelGateway({ runtime, fetchImpl: impl, github: { webhookSecret: secret, token: 'ghp' } });
  const lock = await runtime.lock(await runtime.trim(PROPOSAL), 'run-1', { notify: ['github:134ch/tldr#12'] });
  await gw.syncOnce();
  assert.ok(calls.some((c) => c.url.endsWith('/repos/134ch/tldr/issues/12/comments')));
  assert.ok(calls.some((c) => c.url.endsWith('/statuses/abc123') && c.body.state === 'pending'));

  const send = (assoc: string) => {
    const rawBody = JSON.stringify({
      action: 'created',
      comment: { body: '/tldr choose b', user: { login: 'bach', type: 'User' }, author_association: assoc },
      issue: { number: 12, pull_request: {} },
      repository: { full_name: '134ch/tldr' }
    });
    const sig = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
    return gw.handle({ method: 'POST', path: '/github/webhook', headers: { 'x-github-event': 'issue_comment', 'x-hub-signature-256': sig }, rawBody });
  };
  await send('NONE');
  assert.equal(runtime.listPending().length, 1, 'outside commenters cannot decide');
  await send('OWNER');
  const done = await runtime.awaitDecision(lock.lockId);
  assert.equal(done.commit?.signer, 'github:bach');
  await gw.syncOnce();
  assert.ok(calls.some((c) => c.url.endsWith('/statuses/abc123') && c.body.state === 'success'));
});
