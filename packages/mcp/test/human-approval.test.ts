import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';

import { createTldrMcpServer } from '../src/server.ts';

const PROPOSAL = 'Option A: Roll back to v2.4.0 (recommended). Option B: Patch forward in production.';

test('HTTP: the approval link lets a person decide; the agent only learns the result', async () => {
  const mcp = createTldrMcpServer({ workspace: 'approve-ws' });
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
    assert.ok(approval.url.startsWith(`${handle.url}/approve/${lockId}?t=`));
    assert.match(String(lock.result.structuredContent.next), /tldr_await_decision/);

    // Wrong token: no page, no decision.
    const bad = await fetch(`${handle.url}/approve/${lockId}?t=wrong`);
    assert.match(await bad.text(), /not valid/);
    const forged = await fetch(`${handle.url}/approve/${lockId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ t: 'wrong', option: 'a', signer: '@agent' }).toString()
    });
    assert.equal(forged.status, 403);

    const page = await (await fetch(approval.url)).text();
    assert.match(page, /Roll back to v2\.4\.0/);
    assert.match(page, /name="option"/);

    const waiting = rpc(2, 'tldr_await_decision', { lockId, timeoutSeconds: 5 });
    await new Promise((r) => setTimeout(r, 150));
    const submit = await fetch(`${handle.url}/approve/${lockId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ t: approval.token, option: 'b', signer: '@bach' }).toString()
    });
    assert.match(await submit.text(), /Decided: <b>Patch forward/);

    const awaited = (await waiting).result.structuredContent;
    assert.equal(awaited.status, 'committed');
    assert.equal(awaited.signer, '@bach');
    assert.equal(awaited.channel, 'approval-page');
  } finally {
    await handle.close();
  }
});

test('stdio: tldr_await_decision asks the person via elicitation when the client supports it', async () => {
  const mcp = createTldrMcpServer({ workspace: 'elicit-ws' });
  const toServer = new PassThrough();
  const fromServer = new PassThrough();
  const done = mcp.startStdio(toServer, fromServer);
  const lines = createInterface({ input: fromServer });
  const inbox: Array<Record<string, any>> = [];
  const waiters: Array<() => void> = [];
  lines.on('line', (l) => {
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

  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { elicitation: {} } } });
  const init = await next((m) => m.id === 1);
  assert.equal(init.result.protocolVersion, '2025-06-18');

  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'tldr_lock_decision', arguments: { rawText: PROPOSAL } } });
  const lockId = (await next((m) => m.id === 2)).result.structuredContent.lockId as string;

  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'tldr_await_decision', arguments: { lockId } } });
  const elicit = await next((m) => m.method === 'elicitation/create');
  assert.match(elicit.params.message, /Roll back/);
  assert.equal(elicit.params.requestedSchema.properties.choice.enum.length, 2);
  // The recommended option (A, roll back) is pre-selected.
  assert.equal(elicit.params.requestedSchema.properties.choice.default, elicit.params.requestedSchema.properties.choice.enum[0]);

  // While waiting on the person, other calls still work (no head-of-line blocking).
  send({ jsonrpc: '2.0', id: 4, method: 'ping' });
  assert.deepEqual((await next((m) => m.id === 4)).result, {});

  send({ jsonrpc: '2.0', id: elicit.id, result: { action: 'accept', content: { choice: elicit.params.requestedSchema.properties.choice.enum[1] } } });
  const awaited = (await next((m) => m.id === 3)).result.structuredContent;
  assert.equal(awaited.status, 'committed');
  assert.equal(awaited.channel, 'mcp-elicitation');

  toServer.end();
  await done;
});
