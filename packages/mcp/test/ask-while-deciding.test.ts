import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';

import { createTldrMcpServer } from '../src/server.ts';

const PROPOSAL = 'Option A: Roll back to v2.4.0 (recommended). Option B: Patch forward in production.';
// 1x1 transparent PNG.
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function stdioClient() {
  const mcp = createTldrMcpServer({ workspace: `ask-ws-${Math.random()}` });
  const toServer = new PassThrough();
  const fromServer = new PassThrough();
  const done = mcp.startStdio(toServer, fromServer);
  const inbox: Array<Record<string, any>> = [];
  const waiters: Array<() => void> = [];
  createInterface({ input: fromServer }).on('line', (l) => {
    inbox.push(JSON.parse(l));
    waiters.splice(0).forEach((w) => w());
  });
  const next = async (pred: (m: Record<string, any>) => boolean) => {
    for (;;) {
      const i = inbox.findIndex(pred);
      if (i >= 0) return inbox.splice(i, 1)[0]!;
      await new Promise<void>((r) => waiters.push(r));
    }
  };
  const send = (m: unknown) => toServer.write(`${JSON.stringify(m)}\n`);
  const close = async () => {
    toServer.end();
    await done;
  };
  return { next, send, close };
}

test('elicitation: a question goes to the agent, the form comes back, then the choice and note commit', async () => {
  const { next, send, close } = stdioClient();
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { elicitation: {} } } });
  await next((m) => m.id === 1);
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'tldr_lock_decision', arguments: { rawText: PROPOSAL } } });
  const lockId = (await next((m) => m.id === 2)).result.structuredContent.lockId as string;

  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'tldr_await_decision', arguments: { lockId } } });
  const form = await next((m) => m.method === 'elicitation/create');
  const props = form.params.requestedSchema.properties;
  assert.ok(props.question && props.note, 'form has question and note fields');
  assert.equal(props.choice.default, props.choice.enum[0]);

  send({ jsonrpc: '2.0', id: form.id, result: { action: 'accept', content: { choice: props.choice.enum[0], question: 'How long does a rollback take?' } } });
  const asked = (await next((m) => m.id === 3)).result;
  assert.equal(asked.structuredContent.status, 'question');
  assert.equal(asked.structuredContent.questions[0].text, 'How long does a rollback take?');
  assert.match(asked.structuredContent.next, /tldr_await_decision again/);

  // Nothing was decided: waiting again shows the form again.
  send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'tldr_await_decision', arguments: { lockId } } });
  const form2 = await next((m) => m.method === 'elicitation/create');
  send({ jsonrpc: '2.0', id: form2.id, result: { action: 'accept', content: { choice: props.choice.enum[1], note: 'Only after the hotfix review.' } } });
  const done = (await next((m) => m.id === 4)).result.structuredContent;
  assert.equal(done.status, 'committed');
  assert.equal(done.note, 'Only after the hotfix review.');
  assert.match(done.chosenOption.label, /Patch forward/);
  await close();
});

test('elicitation: Esc returns "paused" at once so the person can talk in the chat', async () => {
  const { next, send, close } = stdioClient();
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { elicitation: {} } } });
  await next((m) => m.id === 1);
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'tldr_lock_decision', arguments: { rawText: PROPOSAL } } });
  const lockId = (await next((m) => m.id === 2)).result.structuredContent.lockId as string;

  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'tldr_await_decision', arguments: { lockId, timeoutSeconds: 60 } } });
  const form = await next((m) => m.method === 'elicitation/create');
  const started = Date.now();
  send({ jsonrpc: '2.0', id: form.id, result: { action: 'cancel' } });
  const paused = (await next((m) => m.id === 3)).result.structuredContent;
  assert.equal(paused.status, 'paused');
  assert.ok(Date.now() - started < 2000, 'does not wait for the timeout');
  assert.match(paused.next, /End your turn/);
  await close();
});

test('HTTP approval page: a question with a screenshot reaches the agent as an image', async () => {
  const mcp = createTldrMcpServer({ workspace: 'ask-http-ws' });
  const handle = await mcp.startHttp({ port: 0 });
  try {
    const rpc = async (id: number, name: string, args: Record<string, unknown>) => {
      const res = await fetch(`${handle.url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
      });
      return (await res.json()) as { result: Record<string, any> };
    };
    const lock = await rpc(1, 'tldr_lock_decision', { rawText: PROPOSAL });
    const lockId = lock.result.structuredContent.lockId as string;
    const approval = lock.result._meta['tldr/approval'] as { token: string; url: string };

    const page = await (await fetch(approval.url)).text();
    assert.match(page, /Ask the agent/);
    assert.match(page, /name="note"/);

    const post = (body: Record<string, string>) =>
      fetch(`${handle.url}/approve/${lockId}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(body).toString()
      });

    // Wrong token and fake images are refused.
    assert.equal((await post({ t: 'wrong', question: 'hi' })).status, 403);
    const fake = await post({ t: approval.token, question: 'x', image: `data:image/png;base64,${Buffer.from('not an image').toString('base64')}` });
    assert.equal(fake.status, 400);

    const waiting = rpc(2, 'tldr_await_decision', { lockId, timeoutSeconds: 5 });
    await new Promise((r) => setTimeout(r, 150));
    const sent = await post({ t: approval.token, question: 'Is this error from v2.4.1?', image: `data:image/png;base64,${PNG_B64}` });
    assert.match(await sent.text(), /Sent to the agent/);

    const result = (await waiting).result;
    assert.equal(result.structuredContent.status, 'question');
    assert.equal(result.structuredContent.questions[0].text, 'Is this error from v2.4.1?');
    const img = result.content.find((c: Record<string, string>) => c.type === 'image');
    assert.equal(img.mimeType, 'image/png');
    assert.equal(img.data, PNG_B64);

    // Still pending; the person can decide with a note.
    const submit = await fetch(`${handle.url}/approve/${lockId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ t: approval.token, option: 'a', signer: '@akira', note: 'Roll back tonight.' }).toString()
    });
    assert.match(await submit.text(), /Decided: <b>Roll back/);
    const awaited = (await rpc(3, 'tldr_await_decision', { lockId, timeoutSeconds: 1 })).result.structuredContent;
    assert.equal(awaited.status, 'committed');
    assert.equal(awaited.commit.note, 'Roll back tonight.');
  } finally {
    await handle.close();
  }
});
