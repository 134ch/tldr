import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';

import { createTldrMcpServer } from '../src/server.ts';

const ERASE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: 'tldr_ledger_manage', arguments: { action: 'erase' } }
});

/** node:http, because fetch() does not let a test set the Host header. */
function send(port: number, path: string, headers: Record<string, string>, body: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'POST', headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('HTTP: only direct requests from this computer are answered', async () => {
  const mcp = createTldrMcpServer({ workspace: 'local-only' });
  const handle = await mcp.startHttp({ port: 0 });
  const json = { 'Content-Type': 'application/json' };
  const local = `127.0.0.1:${handle.port}`;
  const mcpCall = (headers: Record<string, string>) => send(handle.port, '/mcp', { ...json, ...headers }, ERASE);
  try {
    assert.equal(await mcpCall({ Host: local }), 200);
    assert.equal(await mcpCall({ Host: `localhost:${handle.port}`, Origin: 'http://localhost:6274' }), 200);

    // A tunnel forwards its public host name, or rewrites Host but adds forwarding headers.
    assert.equal(await mcpCall({ Host: 'random-words.trycloudflare.com' }), 403);
    assert.equal(await mcpCall({ Host: 'localhost.evil.example' }), 403);
    assert.equal(await mcpCall({ Host: local, 'X-Forwarded-For': '203.0.113.9' }), 403);
    assert.equal(await mcpCall({ Host: local, 'Cf-Connecting-Ip': '203.0.113.9' }), 403);

    // A website open in the person's browser.
    assert.equal(await mcpCall({ Host: local, Origin: 'https://evil.example' }), 403);
    assert.equal(await mcpCall({ Host: local, Origin: 'null' }), 403);

    // The approval page posts with "Origin: null" and still reaches its own token check.
    const lockCall = await fetch(`${handle.url}/mcp`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'tldr_lock_decision', arguments: { rawText: 'Option A: Redis. Option B: JWT.' } }
      })
    });
    const lock = (await lockCall.json()) as { result: Record<string, any> };
    const lockId = lock.result.structuredContent.lockId as string;
    const token = lock.result._meta['tldr/approval'].token as string;
    const form = { Host: local, Origin: 'null', 'Content-Type': 'application/x-www-form-urlencoded' };
    assert.equal(await send(handle.port, `/approve/${lockId}`, form, `t=${token}&option=a&signer=me`), 200);
  } finally {
    await handle.close();
  }
});

test('HTTP: refuses to listen on a public address', async () => {
  const mcp = createTldrMcpServer({ workspace: 'local-only' });
  try {
    await assert.rejects(mcp.startHttp({ port: 0, host: '0.0.0.0' }), /no login/);
  } finally {
    mcp.close();
  }
});
