import { createHash } from 'node:crypto';

/** Zero-fills an ephemeral media buffer immediately after in-memory inference. */
export function purgeEphemeralBuffer(buffer: Uint8Array): number {
  const length = buffer.byteLength;
  buffer.fill(0);
  return length;
}

/** Computes a lowercase hexadecimal SHA-256 digest of raw bytes. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
