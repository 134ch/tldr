import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import {
  EphemeralSttEngine,
  EphemeralVisionEngine,
  purgeEphemeralBuffer,
  sha256Hex,
} from '../src/index.ts';

function buildTestWav(durationMs: number, sampleRate = 16000): Uint8Array {
  const channels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const dataSize = Math.round((byteRate * durationMs) / 1000);
  const buf = new Uint8Array(44 + dataSize);
  const view = new DataView(buf.buffer);

  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 36 + dataSize, true);
  buf.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  buf.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, channels * (bitsPerSample / 8), true);
  view.setUint16(34, bitsPerSample, true);
  buf.set([0x64, 0x61, 0x74, 0x61], 36); // data
  view.setUint32(40, dataSize, true);

  for (let i = 44; i < buf.byteLength; i += 1) {
    buf[i] = (i % 200) + 1;
  }
  return buf;
}

function buildTestPngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13, false); // IHDR length
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  bytes[24] = 8; // bit depth
  bytes[25] = 6; // RGBA
  bytes.set([0xab, 0xcd, 0xef, 0x12, 0x34, 0x56], 26);
  return bytes;
}

function buildTestJpegHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0xff;
  bytes[1] = 0xd8; // SOI
  bytes[2] = 0xff;
  bytes[3] = 0xe0; // APP0
  view.setUint16(4, 4, false); // length
  bytes[8] = 0xff;
  bytes[9] = 0xc0; // SOF0
  view.setUint16(10, 11, false);
  bytes[12] = 8;
  view.setUint16(13, height, false);
  view.setUint16(15, width, false);
  bytes[17] = 3;
  return bytes;
}

function buildTestWebpHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  const view = new DataView(bytes.buffer);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 22, true);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
  view.setUint32(16, 10, true);
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  bytes[24] = wMinus1 & 0xff;
  bytes[25] = (wMinus1 >> 8) & 0xff;
  bytes[26] = (wMinus1 >> 16) & 0xff;
  bytes[27] = hMinus1 & 0xff;
  bytes[28] = (hMinus1 >> 8) & 0xff;
  bytes[29] = (hMinus1 >> 16) & 0xff;
  return bytes;
}

describe('buffer helpers', () => {
  test('purgeEphemeralBuffer zero-fills bytes and sha256Hex matches node:crypto', () => {
    const sample = new Uint8Array([10, 20, 30, 40, 255]);
    const expectedHash = createHash('sha256').update(sample).digest('hex');

    assert.equal(sha256Hex(sample), expectedHash);

    const purged = purgeEphemeralBuffer(sample);
    assert.equal(purged, 5);
    assert.equal(sample.every((b) => b === 0), true);
  });
});

describe('EphemeralSttEngine', () => {
  test('parses WAV metadata and always zero-fills frame.buffer', async () => {
    const wavBytes = buildTestWav(250, 16000);
    const originalLen = wavBytes.byteLength;
    const engine = new EphemeralSttEngine();

    assert.equal(engine.providerName, 'tldr-ephemeral-stt');

    const result = await engine.transcribeEphemeral({
      mimeType: 'audio/wav',
      buffer: wavBytes,
      durationMs: 250,
    });

    assert.equal(result.purgedAudioBytes, originalLen);
    assert.match(result.transcript, /16000Hz/);
    assert.match(result.transcript, /250ms/);
    assert.equal(
      wavBytes.every((b) => b === 0),
      true,
      'all bytes in frame.buffer must equal 0 after transcribeEphemeral'
    );
  });

  test('supports fallbackTranscript on webm frames and zero-fills buffer', async () => {
    const rawWebm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x99, 0x42, 0x77]);
    const engine = new EphemeralSttEngine({
      fallbackTranscript: 'Why is canary rollout preferred over full cutover?',
      languageCode: 'en-US',
    });

    const result = await engine.transcribeEphemeral({
      mimeType: 'audio/webm',
      buffer: rawWebm,
      durationMs: 1200,
    });

    assert.equal(
      result.transcript,
      'Why is canary rollout preferred over full cutover?'
    );
    assert.equal(result.languageCode, 'en-US');
    assert.equal(result.purgedAudioBytes, 7);
    assert.equal(rawWebm.every((b) => b === 0), true);
  });

  test('calls optional HTTP STT endpoint and zero-fills buffer even on HTTP failure', async () => {
    let failMode = false;
    let sawAuthHeader = '';

    const server = createServer((req, res) => {
      sawAuthHeader = req.headers['authorization'] ?? '';
      req.resume();
      req.on('end', () => {
        if (failMode) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'boom' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            transcript: 'Check database connection pool impact',
            languageCode: 'en',
          })
        );
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;

    try {
      const engine = new EphemeralSttEngine({
        endpointUrl: `http://127.0.0.1:${port}/transcribe`,
        apiKey: 'test-stt-key',
      });

      const okBuffer = buildTestWav(100);
      const okLen = okBuffer.byteLength;
      const okRes = await engine.transcribeEphemeral({
        mimeType: 'audio/wav',
        buffer: okBuffer,
        durationMs: 100,
      });
      assert.equal(sawAuthHeader, 'Bearer test-stt-key');
      assert.equal(okRes.transcript, 'Check database connection pool impact');
      assert.equal(okRes.purgedAudioBytes, okLen);
      assert.equal(okBuffer.every((b) => b === 0), true);

      failMode = true;
      const errBuffer = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
      await assert.rejects(
        () =>
          engine.transcribeEphemeral({
            mimeType: 'audio/ogg',
            buffer: errBuffer,
            durationMs: 50,
          }),
        /HTTP 500/
      );
      assert.equal(
        errBuffer.every((b) => b === 0),
        true,
        'buffer must still be zero-filled inside finally when endpoint throws'
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('EphemeralVisionEngine', () => {
  test('inspects PNG IHDR dimensions, verifies SHA-256, scopes to lockId, and zero-fills imageBytes', async () => {
    const pngBytes = buildTestPngHeader(1280, 720);
    const expectedSha = sha256Hex(pngBytes);
    const engine = new EphemeralVisionEngine();

    assert.equal(engine.providerName, 'tldr-ephemeral-vision');

    const res = await engine.inspectScreenshot({
      lockId: 'lock-vis-01',
      mimeType: 'image/png',
      imageBytes: pngBytes,
      sha256: expectedSha,
      prompt: 'Are error bars visible in the spike?',
    });

    assert.equal(res.lockId, 'lock-vis-01');
    assert.equal(res.sha256, expectedSha);
    assert.match(res.answer, /lock-vis-01/);
    assert.match(res.answer, /PNG 1280x720/);
    assert.equal(
      pngBytes.every((b) => b === 0),
      true,
      'PNG imageBytes must be zero-filled after inspection'
    );
  });

  test('computes SHA-256 when omitted and parses JPEG & WebP dimensions', async () => {
    const engine = new EphemeralVisionEngine();

    const jpegBytes = buildTestJpegHeader(800, 600);
    const jpegSha = sha256Hex(jpegBytes);
    const jpegRes = await engine.inspectScreenshot({
      lockId: 'lock-jpg-1',
      mimeType: 'image/jpeg',
      imageBytes: jpegBytes,
      sha256: '',
    });
    assert.equal(jpegRes.sha256, jpegSha);
    assert.match(jpegRes.answer, /JPEG 800x600/);
    assert.equal(jpegBytes.every((b) => b === 0), true);

    const webpBytes = buildTestWebpHeader(1920, 1080);
    const webpSha = sha256Hex(webpBytes);
    const webpRes = await engine.inspectScreenshot({
      lockId: 'lock-webp-1',
      mimeType: 'image/webp',
      imageBytes: webpBytes,
      sha256: webpSha,
    });
    assert.equal(webpRes.sha256, webpSha);
    assert.match(webpRes.answer, /WEBP 1920x1080/);
    assert.equal(webpBytes.every((b) => b === 0), true);
  });

  test('throws on SHA-256 mismatch and still zero-fills imageBytes in finally', async () => {
    const pngBytes = buildTestPngHeader(640, 480);
    const engine = new EphemeralVisionEngine();

    await assert.rejects(
      () =>
        engine.inspectScreenshot({
          lockId: 'lock-bad-sha',
          mimeType: 'image/png',
          imageBytes: pngBytes,
          sha256: '0'.repeat(64),
        }),
      /SHA-256 mismatch/i
    );

    assert.equal(
      pngBytes.every((b) => b === 0),
      true,
      'imageBytes must be zero-filled even on SHA-256 mismatch'
    );
  });

  test('calls optional VLM endpoint and zero-fills imageBytes on both success and failure', async () => {
    let failMode = false;
    let receivedLockId = '';

    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          lockId: string;
        };
        receivedLockId = body.lockId;
        if (failMode) {
          res.writeHead(502, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'vlm unavailable' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            answer: `[lock:${body.lockId}] Observed 503 spike on canary dashboard.`,
          })
        );
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;

    try {
      const engine = new EphemeralVisionEngine({
        endpointUrl: `http://127.0.0.1:${port}/vision`,
        apiKey: 'vlm-secret',
      });

      const pngBytes = buildTestPngHeader(1440, 900);
      const res = await engine.inspectScreenshot({
        lockId: 'lock-vlm-ok',
        mimeType: 'image/png',
        imageBytes: pngBytes,
        sha256: sha256Hex(pngBytes),
        prompt: 'What error code appears?',
      });
      assert.equal(receivedLockId, 'lock-vlm-ok');
      assert.match(res.answer, /503 spike/);
      assert.equal(pngBytes.every((b) => b === 0), true);

      failMode = true;
      const errBytes = buildTestPngHeader(320, 240);
      await assert.rejects(
        () =>
          engine.inspectScreenshot({
            lockId: 'lock-vlm-err',
            mimeType: 'image/png',
            imageBytes: errBytes,
            sha256: '',
          }),
        /HTTP 502/
      );
      assert.equal(errBytes.every((b) => b === 0), true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
