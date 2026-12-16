import { createHash } from 'node:crypto';

/** Generates a deterministic hex digest fragment for synthetic channel IDs. */
export function deterministicHex(seed: string, length = 16): string {
  return createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, length);
}

/** Generates a deterministic positive integer ID bounded to safe JS integers. */
export function deterministicNumericId(seed: string, min = 100_000_000, span = 899_999_999): number {
  const hex = deterministicHex(seed, 12);
  const value = Number.parseInt(hex, 16);
  return min + (value % span);
}

/** Generates a deterministic decimal snowflake-like string of 18 digits. */
export function deterministicSnowflake(seed: string): string {
  const hex = deterministicHex(seed, 16);
  const raw = BigInt(`0x${hex}`);
  const base = 1_200_000_000_000_000_000n;
  const span = 800_000_000_000_000_000n;
  return (base + (raw % span)).toString(10);
}

/** Truncates text cleanly without exceeding platform character limits. */
export function truncateText(text: string, maxLength: number): string {
  if (maxLength <= 0) return '';
  if (text.length <= maxLength) return text;
  if (maxLength === 1) return '…';
  return `${text.slice(0, maxLength - 1)}…`;
}

/** Escapes HTML special characters for Telegram HTML parse_mode and SVG XML. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Normalizes a callback/custom ID suffix to fit strict byte budgets. */
export function fitUtf8Bytes(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) {
    return value;
  }
  const hash = deterministicHex(value, 8);
  const suffix = `:${hash}`;
  const suffixBytes = Buffer.byteLength(suffix, 'utf8');
  const budget = Math.max(0, maxBytes - suffixBytes);
  let out = '';
  for (const ch of value) {
    const next = out + ch;
    if (Buffer.byteLength(next, 'utf8') > budget) {
      break;
    }
    out = next;
  }
  return `${out}${suffix}`;
}
