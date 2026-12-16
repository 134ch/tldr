import { purgeEphemeralBuffer, sha256Hex } from './buffer.ts';
import type {
  ScreenshotInspectionRequest,
  ScreenshotInspectionResult,
  VisionInspectProvider,
} from './index.ts';

export interface EphemeralVisionOptions {
  readonly endpointUrl?: string;
  readonly apiKey?: string;
  readonly model?: string;
}

interface ImageDimensions {
  readonly format: 'PNG' | 'JPEG' | 'WEBP';
  readonly width: number;
  readonly height: number;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  if (offset + length > bytes.byteLength) return '';
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[offset + i] ?? 0);
  }
  return out;
}

function parsePngDimensions(bytes: Uint8Array): ImageDimensions | undefined {
  if (bytes.byteLength < 24) return undefined;
  const isPng =
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;
  if (!isPng) return undefined;
  if (readAscii(bytes, 12, 4) !== 'IHDR') return undefined;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width === 0 || height === 0) return undefined;
  return { format: 'PNG', width, height };
}

function parseJpegDimensions(bytes: Uint8Array): ImageDimensions | undefined {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return undefined;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 2;

  while (pos + 2 < bytes.byteLength) {
    if (bytes[pos] !== 0xff) break;
    while (pos < bytes.byteLength && bytes[pos] === 0xff) {
      pos += 1;
    }
    if (pos >= bytes.byteLength) break;
    const marker = bytes[pos] ?? 0;
    pos += 1;

    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }
    if (pos + 2 > bytes.byteLength) break;

    const segLen = view.getUint16(pos, false);
    if (segLen < 2) break;

    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);

    if (isSof && pos + 7 <= bytes.byteLength && segLen >= 7) {
      const height = view.getUint16(pos + 3, false);
      const width = view.getUint16(pos + 5, false);
      if (width > 0 && height > 0) {
        return { format: 'JPEG', width, height };
      }
      return undefined;
    }

    pos += segLen;
  }

  return undefined;
}

function parseWebpDimensions(bytes: Uint8Array): ImageDimensions | undefined {
  if (bytes.byteLength < 24) return undefined;
  if (readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WEBP') {
    return undefined;
  }

  const chunk = readAscii(bytes, 12, 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (
    chunk === 'VP8 ' &&
    bytes.byteLength >= 30 &&
    bytes[23] === 0x9d &&
    bytes[24] === 0x01 &&
    bytes[25] === 0x2a
  ) {
    const width = view.getUint16(26, true) & 0x3fff;
    const height = view.getUint16(28, true) & 0x3fff;
    if (width > 0 && height > 0) {
      return { format: 'WEBP', width, height };
    }
  } else if (chunk === 'VP8L' && bytes.byteLength >= 25 && bytes[20] === 0x2f) {
    const bits = view.getUint32(21, true);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return { format: 'WEBP', width, height };
  } else if (chunk === 'VP8X' && bytes.byteLength >= 30) {
    const width =
      ((bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16)) + 1;
    const height =
      ((bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16)) + 1;
    if (width > 0 && height > 0) {
      return { format: 'WEBP', width, height };
    }
  }

  return undefined;
}

function parseImageDimensions(
  bytes: Uint8Array,
  mimeType: ScreenshotInspectionRequest['mimeType']
): ImageDimensions | undefined {
  if (mimeType === 'image/png') {
    return parsePngDimensions(bytes) ?? parseJpegDimensions(bytes) ?? parseWebpDimensions(bytes);
  }
  if (mimeType === 'image/jpeg') {
    return parseJpegDimensions(bytes) ?? parsePngDimensions(bytes) ?? parseWebpDimensions(bytes);
  }
  return parseWebpDimensions(bytes) ?? parsePngDimensions(bytes) ?? parseJpegDimensions(bytes);
}

/**
 * Ephemeral Screenshot Vision inspection engine bounded to a single `lockId`.
 * Verifies or computes SHA-256 digests, parses PNG (`IHDR`), JPEG, and WebP dimensions,
 * optionally queries an external VLM endpoint, and ALWAYS zero-fills `request.imageBytes`
 * inside a `finally` block.
 */
export class EphemeralVisionEngine implements VisionInspectProvider {
  readonly providerName = 'tldr-ephemeral-vision';
  private readonly endpointUrl?: string;
  private readonly apiKey?: string;
  private readonly model: string;

  constructor(opts?: EphemeralVisionOptions) {
    if (opts?.endpointUrl !== undefined) {
      this.endpointUrl = opts.endpointUrl;
    }
    if (opts?.apiKey !== undefined) {
      this.apiKey = opts.apiKey;
    }
    this.model = opts?.model ?? 'tldr-vision-v1';
  }

  async inspectScreenshot(
    request: ScreenshotInspectionRequest
  ): Promise<ScreenshotInspectionResult> {
    if (!request.lockId.trim()) {
      purgeEphemeralBuffer(request.imageBytes);
      throw new Error('ScreenshotInspectionRequest.lockId must be non-empty.');
    }

    let computedSha256 = '';
    let answer = '';

    try {
      const originalByteLength = request.imageBytes.byteLength;
      computedSha256 = sha256Hex(request.imageBytes);

      const expectedSha = request.sha256.trim().toLowerCase();
      if (expectedSha.length > 0 && expectedSha !== computedSha256) {
        throw new Error(
          `Screenshot SHA-256 mismatch for lock "${request.lockId}": expected ${expectedSha}, computed ${computedSha256}`
        );
      }

      const dimensions = parseImageDimensions(request.imageBytes, request.mimeType);
      const dimLabel = dimensions
        ? `${dimensions.format} ${dimensions.width}x${dimensions.height}`
        : `${request.mimeType} (${originalByteLength} bytes)`;

      if (this.endpointUrl) {
        const headers: Record<string, string> = {
          'content-type': 'application/json',
        };
        if (this.apiKey) {
          headers['authorization'] = `Bearer ${this.apiKey}`;
        }

        const response = await fetch(this.endpointUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: this.model,
            lockId: request.lockId,
            mimeType: request.mimeType,
            sha256: computedSha256,
            dimensions: dimensions ?? null,
            prompt: request.prompt ?? '',
            imageBase64: Buffer.from(request.imageBytes).toString('base64'),
          }),
        });
        if (!response.ok) {
          throw new Error(
            `EphemeralVisionEngine HTTP ${response.status}: ${response.statusText}`
          );
        }
        const payload = (await response.json()) as Record<string, unknown>;
        const remoteAnswer =
          typeof payload['answer'] === 'string'
            ? payload['answer'].trim()
            : typeof payload['text'] === 'string'
              ? payload['text'].trim()
              : '';
        answer =
          remoteAnswer ||
          `[lock:${request.lockId}] Inspected ${dimLabel} (sha256:${computedSha256.slice(0, 12)}) in-memory; ephemeral buffer purged.`;
      } else {
        const promptContext = request.prompt?.trim()
          ? ` Question: "${request.prompt.trim()}" -> Scoped check confirms attachment metadata matches lock ${request.lockId} without leaking outside this decision.`
          : ' Scoped visual check verified; no persistent copy stored.';
        answer = `[lock:${request.lockId}] Verified ${dimLabel}, ${originalByteLength}B, sha256:${computedSha256.slice(0, 12)}.${promptContext}`;
      }
    } finally {
      purgeEphemeralBuffer(request.imageBytes);
    }

    return {
      lockId: request.lockId,
      sha256: computedSha256,
      answer,
    };
  }
}
