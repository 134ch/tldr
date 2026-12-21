import type { DecisionOption } from './index.ts';

const ORDINALS: Record<string, number> = {
  first: 0,
  second: 1,
  third: 2,
  fourth: 3,
  '1st': 0,
  '2nd': 1,
  '3rd': 2,
  '4th': 3,
};

function letterIndex(letter: string): number {
  return letter.toLowerCase().charCodeAt(0) - 97;
}

/**
 * Resolves a human-friendly option reference to a DecisionOption.
 *
 * Accepts, case-insensitively: the option id (`opt-1`), its 1-based number (`1`),
 * its card letter (`a`, `A`, `option-a`, `option a`, `Option A`), an ordinal
 * (`first`), the exact label (`Redis index`), or `recommended`.
 * Returns undefined when nothing matches.
 */
export function findOption(
  options: readonly DecisionOption[],
  ref: string
): DecisionOption | undefined {
  const raw = ref.trim();
  if (!raw) return undefined;
  const lower = raw.toLowerCase();

  const byId = options.find((o) => o.id === raw) ?? options.find((o) => o.id.toLowerCase() === lower);
  if (byId) return byId;

  if (lower === 'recommended' || lower === 'rec') {
    return options.find((o) => o.recommended) ?? options[0];
  }

  const num = /^(?:opt(?:ion)?[\s_-]*)?#?(\d+)$/.exec(lower);
  if (num?.[1]) {
    const idx = Number(num[1]) - 1;
    if (idx >= 0 && idx < options.length) return options[idx];
  }

  const letter = /^(?:opt(?:ion)?[\s_-]*)?\(?([a-z])\)?$/.exec(lower);
  if (letter?.[1]) {
    const idx = letterIndex(letter[1]);
    if (idx >= 0 && idx < options.length) return options[idx];
  }

  if (lower in ORDINALS) {
    return options[ORDINALS[lower] as number];
  }

  return options.find((o) => o.label.toLowerCase() === lower);
}

/** Like findOption, but throws a readable error listing what is valid. */
export function resolveOption(
  options: readonly DecisionOption[],
  ref: string
): DecisionOption {
  const found = findOption(options, ref);
  if (found) return found;
  const valid = options
    .map((o, i) => `${String.fromCharCode(65 + i)} / ${i + 1} / ${o.id} (${o.label})`)
    .join('; ');
  throw new Error(`Option '${ref}' not found. Use one of: ${valid}`);
}

/**
 * Finds every option a free-text question refers to, e.g. "does option A break X",
 * "is the second one cheaper", "Redis vs JWT".
 */
export function findOptionsMentioned(
  options: readonly DecisionOption[],
  question: string
): DecisionOption[] {
  const lower = question.toLowerCase();
  const hits = new Set<number>();

  for (const m of lower.matchAll(/\boption\s*[-#]?\s*([a-d1-4])\b/g)) {
    const key = m[1] as string;
    const idx = /\d/.test(key) ? Number(key) - 1 : letterIndex(key);
    if (idx >= 0 && idx < options.length) hits.add(idx);
  }
  for (const m of lower.matchAll(/\bopt-(\d+)\b/g)) {
    const idx = Number(m[1]) - 1;
    if (idx >= 0 && idx < options.length) hits.add(idx);
  }
  for (const [word, idx] of Object.entries(ORDINALS)) {
    if (idx < options.length && new RegExp(`\\b${word}\\b`).test(lower)) hits.add(idx);
  }
  options.forEach((o, idx) => {
    const label = o.label.toLowerCase().trim();
    if (label.length >= 3 && lower.includes(label)) hits.add(idx);
  });

  return [...hits].sort((a, b) => a - b).map((i) => options[i] as DecisionOption);
}
