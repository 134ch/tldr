import { createHash } from 'node:crypto';
import type {
  DecisionBrief,
  DecisionOption,
  SpeculativeChip,
} from './index.ts';

export interface TrimProposalOptions {
  readonly decisionId?: string;
  readonly title?: string;
}

interface ParsedOptionCandidate {
  label: string;
  summary: string;
  recommendedHint: boolean;
  reversible: boolean;
}

interface DiffSummary {
  isDiff: boolean;
  files: string[];
  addedLines: number;
  removedLines: number;
  proseLines: string[];
  diffContent: string;
}

const RECOMMENDED_TAG_RE =
  /(?:\s*[\[(]\s*(?:recommended|preferred|default)\s*[\])]|(?:^|\s)(?:recommended|preferred)\s*[:\-–—]?\s*$)/i;

const IRREVERSIBLE_RE =
  /\b(?:irreversible|permanent(?:ly)?|hard[- ]delete|drop\s+table|truncate|wipe|destroy|purge|erase|force[- ]push|non[- ]reversible|cannot\s+be\s+undone|one[- ]way)\b/i;

const REVERSIBLE_OVERRIDE_RE =
  /\b(?:reversible|soft[- ]delete|can\s+be\s+undone|non[- ]destructive|rollback|revertible)\b/i;

const TITLE_BOILERPLATE_RE =
  /^(?:decision\s*(?:needed|required)?|please\s+(?:decide|choose|review)|proposal|summary|context|question|title|subject|pr|mr)\s*[:\-–—]\s*/i;

const EXPLICIT_OPTION_PREFIX_RE =
  /^(?:[-*•]\s*)?(?:(\*\*|__)\s*)?(?:Option\s+[A-Za-z0-9]+|[A-D]\)|[1-4][.)])(?:\s*[:\-–—]?\s*\1\s*[:\-–—]?|\s*[:\-–—]?)\s*(.+)$/i;

const INLINE_OPTION_MARKER_RE = /\bOption\s+[A-D1-4]\s*[:\-–—)]/gi;

const INLINE_OPTION_SPLIT_RE = /(?=\bOption\s+[A-D1-4]\s*[:\-–—)])/i;

const BULLET_LINE_RE = /^[-*•]\s+(.+)$/;

const SECTION_LABEL_ONLY_RE = /^(?:options|choices|alternatives|proposals|recommendations)\s*:?$/i;

const DIFF_HIGH_RISK_RE =
  /\b(?:DROP\s+TABLE|DELETE\s+FROM|ALTER\s+TABLE|TRUNCATE|auth|token|secret|password|credential|permission|migration|production|prod)\b/i;

function normalizeSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function stripMarkdownWrapper(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*|__/g, '')
    .trim();
}

function truncateText(text: string, maxLen: number): string {
  const clean = normalizeSpaces(text);
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, Math.max(1, maxLen - 1));
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(maxLen * 0.55) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,:;.\-–—]+$/, '')}…`;
}

function isReversibleText(text: string): boolean {
  if (REVERSIBLE_OVERRIDE_RE.test(text)) return true;
  return !IRREVERSIBLE_RE.test(text);
}

function analyzeDiffAndProse(rawInput: string): DiffSummary {
  const rawLines = rawInput.split('\n');
  const hasGitDiff = rawLines.some((line) => /^diff --git /.test(line));
  const hasHunk = rawLines.some((line) => /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line));
  const hasMinusHeader = rawLines.some((line) => /^--- /.test(line));
  const hasPlusHeader = rawLines.some((line) => /^\+\+\+ /.test(line));
  const isDiff = hasGitDiff || hasHunk || (hasMinusHeader && hasPlusHeader);

  if (!isDiff) {
    return {
      isDiff: false,
      files: [],
      addedLines: 0,
      removedLines: 0,
      proseLines: rawLines,
      diffContent: '',
    };
  }

  const files = new Set<string>();
  const proseLines: string[] = [];
  const diffBodyLines: string[] = [];
  let inHunk = false;
  let addedLines = 0;
  let removedLines = 0;

  for (const line of rawLines) {
    if (/^diff --git /.test(line)) {
      inHunk = false;
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      if (match?.[2] && match[2] !== '/dev/null') {
        files.add(match[2].trim());
      }
      diffBodyLines.push(line);
      continue;
    }

    if (/^(?:index [0-9a-f]+\.\.[0-9a-f]+|new file mode|deleted file mode|similarity index|rename from|rename to)/.test(line)) {
      diffBodyLines.push(line);
      continue;
    }

    if (/^--- /.test(line)) {
      inHunk = false;
      diffBodyLines.push(line);
      continue;
    }

    if (/^\+\+\+ /.test(line)) {
      inHunk = false;
      const filePart = line.slice(4).replace(/^b\//, '').trim();
      if (filePart && filePart !== '/dev/null') {
        files.add(filePart);
      }
      diffBodyLines.push(line);
      continue;
    }

    if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line)) {
      inHunk = true;
      diffBodyLines.push(line);
      continue;
    }

    if (inHunk) {
      if (line.startsWith('+') && !line.startsWith('+++')) {
        addedLines += 1;
        diffBodyLines.push(line);
        continue;
      }
      if (line.startsWith('-') && !line.startsWith('---')) {
        removedLines += 1;
        diffBodyLines.push(line);
        continue;
      }
      if (line.startsWith(' ') || line.startsWith('\\')) {
        diffBodyLines.push(line);
        continue;
      }
      inHunk = false;
    }

    proseLines.push(line);
  }

  return {
    isDiff: true,
    files: [...files],
    addedLines,
    removedLines,
    proseLines,
    diffContent: diffBodyLines.join('\n'),
  };
}

/** Index of the first "," or ";" that is not inside parentheses or brackets, or -1. */
function firstClauseBreak(text: string): number {
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (ch === ',' || ch === ';')) return i;
  }
  return -1;
}

function makeLabelAndSummary(rawText: string, fallbackIndex: number): ParsedOptionCandidate {
  const recommendedHint =
    RECOMMENDED_TAG_RE.test(rawText) ||
    /\(\s*recommended\s*\)|\[\s*recommended\s*\]|\brecommended\b/i.test(rawText);

  let cleaned = stripMarkdownWrapper(rawText)
    .replace(/\(\s*(?:recommended|preferred|default)\s*\)/gi, '')
    // "(recommended, 2ms)" -> "(2ms)": drop the tag but keep the detail.
    .replace(/\(\s*(?:recommended|preferred|default)\s*[,;]\s*([^)]*)\)/gi, '($1)')
    .replace(/\[\s*(?:recommended|preferred|default)\s*\]/gi, '')
    .replace(/^\s*recommended\s*[:\-–—]\s*/i, '')
    .trim();

  cleaned = normalizeSpaces(cleaned).replace(/\s+([.,;:!?])/g, '$1');
  if (!cleaned) {
    cleaned = `Option ${fallbackIndex} action`;
  }

  const reversible = isReversibleText(rawText);

  let label = '';
  let summary = '';

  const sepMatch = /^(.{2,56}?)(?:\s*:\s*|\s+[—–-]\s+)(.+)$/.exec(cleaned);
  if (sepMatch?.[1] && sepMatch[2]) {
    label = truncateText(sepMatch[1], 48);
    summary = truncateText(sepMatch[2], 180);
  } else if (firstClauseBreak(cleaned) >= 3 && firstClauseBreak(cleaned) <= 48) {
    // "Stateless JWT with a 15 minute TTL, no lookup" -> label up to the first clause break
    // that is not inside parentheses.
    label = cleaned.slice(0, firstClauseBreak(cleaned)).trim();
    summary = truncateText(cleaned, 180);
  } else {
    const words = cleaned.split(' ').filter(Boolean);
    const labelWords = words.slice(0, Math.min(5, words.length));
    label = truncateText(labelWords.join(' ').replace(/[,:;.\-–—]+$/, ''), 48);
    summary = truncateText(cleaned, 180);
  }

  if (!label) {
    label = `Option ${fallbackIndex}`;
  }
  if (!summary) {
    summary = `${label}: execute this option for the current decision.`;
  }

  return {
    label,
    summary,
    recommendedHint,
    reversible,
  };
}

function extractLineOptions(proseLines: string[]): {
  candidates: ParsedOptionCandidate[];
  contextLines: string[];
} {
  const candidates: ParsedOptionCandidate[] = [];
  const contextLines: string[] = [];
  const bulletLines: string[] = [];

  // "Option A: ... Option B: ..." written on one line is two options, not one.
  const splitLines = proseLines.flatMap((rawLine) => {
    const markers = rawLine.match(INLINE_OPTION_MARKER_RE) ?? [];
    if (markers.length < 2) return [rawLine];
    const startIdx = rawLine.search(INLINE_OPTION_MARKER_RE);
    const head = rawLine.slice(0, startIdx).trim();
    const parts = rawLine
      .slice(startIdx)
      .split(INLINE_OPTION_SPLIT_RE)
      .map((part) => part.trim().replace(/[\s,;]+(?:or|and)?$/i, ''))
      .filter(Boolean);
    return head ? [head, ...parts] : parts;
  });

  for (const rawLine of splitLines) {
    const line = rawLine.trim();
    if (!line || SECTION_LABEL_ONLY_RE.test(line)) continue;

    const explicitMatch = EXPLICIT_OPTION_PREFIX_RE.exec(line);
    if (explicitMatch?.[2]) {
      candidates.push(makeLabelAndSummary(explicitMatch[2], candidates.length + 1));
      continue;
    }

    const bulletMatch = BULLET_LINE_RE.exec(line);
    if (bulletMatch?.[1]) {
      bulletLines.push(bulletMatch[1]);
      continue;
    }

    contextLines.push(line);
  }

  if (candidates.length === 0 && bulletLines.length >= 2) {
    for (const bullet of bulletLines) {
      candidates.push(makeLabelAndSummary(bullet, candidates.length + 1));
    }
  } else if (bulletLines.length > 0) {
    for (const bullet of bulletLines) {
      contextLines.push(bullet);
    }
  }

  return { candidates, contextLines };
}

function extractInlineOptions(proseText: string): ParsedOptionCandidate[] {
  const inlineOptionMatches = [
    ...proseText.matchAll(
      /\bOption\s+([A-D1-4])\s*[:\-–—)]?\s*([^.;\n]+(?:\([^)]*\))?)/gi
    ),
  ];
  if (inlineOptionMatches.length >= 2) {
    const parsed: ParsedOptionCandidate[] = [];
    for (const match of inlineOptionMatches.slice(0, 4)) {
      const body = (match[2] ?? '').replace(/\s+(?:or|and)$/i, '').trim();
      if (body) {
        parsed.push(makeLabelAndSummary(body, parsed.length + 1));
      }
    }
    if (parsed.length >= 2) return parsed;
  }

  const eitherOrMatch =
    /\b(?:should\s+we|whether\s+to|choose\s+between|either)\s+([^?\n.]{4,95}?)\s+(?:or|vs\.?)\s+([^?\n.]{4,95}?)(?:[?.!]|$)/i.exec(
      proseText
    );
  if (eitherOrMatch?.[1] && eitherOrMatch[2]) {
    // "Should we use Redis, Memcached, or nothing?" is three options, not two.
    const heads = eitherOrMatch[1]
      .split(/\s*,\s*/)
      .map((part) => part.trim())
      .filter(Boolean);
    const bodies = [...heads, eitherOrMatch[2]].slice(0, 4);
    return bodies.map((body, i) => makeLabelAndSummary(body, i + 1));
  }

  // "Pick: (1) JWT, short-lived (2) Server sessions" written on one line.
  const numberedParts = proseText
    .split(/(?:^|\s)\(([1-4])\)\s+/)
    .slice(1);
  if (numberedParts.length >= 4) {
    const parsed: ParsedOptionCandidate[] = [];
    for (let i = 1; i < numberedParts.length; i += 2) {
      const body = (numberedParts[i] ?? '').replace(/[\s,;]+(?:or|and)?$/i, '').trim();
      if (body) parsed.push(makeLabelAndSummary(body, parsed.length + 1));
    }
    if (parsed.length >= 2) return parsed.slice(0, 4);
  }

  return [];
}

function detectRecommendationIndex(
  candidates: ParsedOptionCandidate[],
  contextText: string
): number {
  const explicitIndices: number[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    if (c?.recommendedHint) {
      explicitIndices.push(i);
    }
  }
  if (explicitIndices.length > 0 && explicitIndices[0] !== undefined) {
    return explicitIndices[0];
  }

  const letterMatch = /\brecommend(?:ed|s)?\s+(?:option\s+)?([A-D])\b/i.exec(contextText);
  if (letterMatch?.[1]) {
    const idx = letterMatch[1].toUpperCase().charCodeAt(0) - 65;
    if (idx >= 0 && idx < candidates.length) return idx;
  }

  const numMatch = /\brecommend(?:ed|s)?\s+(?:option\s+|#)?([1-4])\b/i.exec(contextText);
  if (numMatch?.[1]) {
    const idx = Number.parseInt(numMatch[1], 10) - 1;
    if (idx >= 0 && idx < candidates.length) return idx;
  }

  return 0;
}

function extractTopic(contextText: string): string {
  const cleaned = stripMarkdownWrapper(contextText)
    .replace(/^#+\s*/gm, '')
    .replace(TITLE_BOILERPLATE_RE, '')
    .trim();
  if (!cleaned) return 'the proposed change';
  const firstClause = cleaned.split(/[.!?\n]/)[0]?.trim() ?? cleaned;
  return truncateText(firstClause, 52);
}

function buildDiffOptions(diff: DiffSummary, contextText: string): ParsedOptionCandidate[] {
  const target =
    diff.files.length === 0
      ? 'target files'
      : diff.files.length === 1
        ? (diff.files[0] ?? 'target file')
        : `${diff.files[0] ?? 'files'} (+${diff.files.length - 1} more)`;
  const diffStats = `+${diff.addedLines}/-${diff.removedLines}`;
  const isRisky =
    DIFF_HIGH_RISK_RE.test(diff.diffContent) ||
    DIFF_HIGH_RISK_RE.test(contextText) ||
    diff.removedLines > 30;

  if (isRisky) {
    return [
      {
        label: 'Stage canary & verify',
        summary: `Validate diff (${diffStats}) on ${target} in staging before full rollout.`,
        recommendedHint: true,
        reversible: true,
      },
      {
        label: 'Approve & merge diff',
        summary: `Apply all ${diffStats} line changes across ${target} immediately.`,
        recommendedHint: false,
        reversible: !IRREVERSIBLE_RE.test(diff.diffContent),
      },
      {
        label: 'Hold & request revision',
        summary: `Keep baseline active and request targeted updates on ${target}.`,
        recommendedHint: false,
        reversible: true,
      },
    ];
  }

  return [
    {
      label: 'Approve & apply diff',
      summary: `Merge ${diffStats} line changes to ${target} and resume execution.`,
      recommendedHint: true,
      reversible: true,
    },
    {
      label: 'Run scoped canary first',
      summary: `Verify changes to ${target} behind a scoped check before full rollout.`,
      recommendedHint: false,
      reversible: true,
    },
    {
      label: 'Decline & keep baseline',
      summary: `Reject the proposed diff on ${target} and keep existing behavior intact.`,
      recommendedHint: false,
      reversible: true,
    },
  ];
}

function buildProseFallbackOptions(contextText: string): ParsedOptionCandidate[] {
  const topic = extractTopic(contextText);
  const irreversible = IRREVERSIBLE_RE.test(contextText) && !REVERSIBLE_OVERRIDE_RE.test(contextText);

  return [
    {
      label: 'Proceed with proposal',
      summary: `Execute the proposed approach for "${topic}" with standard guardrails.`,
      recommendedHint: true,
      reversible: !irreversible,
    },
    {
      label: 'Stage canary first',
      summary: `Validate "${topic}" on a limited slice before committing full scope.`,
      recommendedHint: false,
      reversible: true,
    },
    {
      label: 'Defer & monitor',
      summary: `Hold off on "${topic}", retain baseline behavior, and collect telemetry.`,
      recommendedHint: false,
      reversible: true,
    },
  ];
}

function finalizeOptions(
  rawCandidates: ParsedOptionCandidate[],
  contextText: string,
  title: string
): readonly DecisionOption[] {
  let candidates = [...rawCandidates];

  if (candidates.length === 1) {
    candidates.push({
      label: 'Hold & keep baseline',
      summary: `Keep existing baseline unchanged instead of proceeding with ${title}.`,
      recommendedHint: false,
      reversible: true,
    });
  }

  let recIndex = detectRecommendationIndex(candidates, contextText);

  if (candidates.length > 4) {
    const recCandidate = candidates[recIndex];
    const topFour = candidates.slice(0, 4);
    if (recIndex >= 4 && recCandidate) {
      topFour[3] = recCandidate;
      recIndex = 3;
    }
    candidates = topFour;
  }

  return candidates.map((candidate, idx): DecisionOption => {
    const base: DecisionOption = {
      id: `opt-${idx + 1}`,
      label: candidate.label || `Option ${idx + 1}`,
      summary:
        candidate.summary.trim().length > 0
          ? candidate.summary.trim()
          : `${candidate.label || `Option ${idx + 1}`}: apply this choice.`,
      reversible: candidate.reversible,
      ...(idx === recIndex ? { recommended: true } : {}),
    };
    return base;
  });
}

function deriveTitle(
  explicitTitle: string | undefined,
  contextLines: string[],
  diff: DiffSummary,
  candidates: readonly ParsedOptionCandidate[]
): string {
  const custom = explicitTitle?.trim();
  if (custom) return truncateText(custom, 80);

  for (const line of contextLines) {
    const headingMatch = /^#{1,6}\s+(.+)$/.exec(line);
    if (headingMatch?.[1]) {
      return truncateText(stripMarkdownWrapper(headingMatch[1]), 72);
    }
    const labeledMatch = /^(?:title|subject|pr|mr|decision)\s*:\s*(.+)$/i.exec(line);
    if (labeledMatch?.[1]) {
      return truncateText(stripMarkdownWrapper(labeledMatch[1]), 72);
    }
  }

  if (diff.isDiff && contextLines.length === 0) {
    if (diff.files.length === 1) {
      return truncateText(`Review diff: ${diff.files[0]}`, 72);
    }
    if (diff.files.length > 1) {
      return truncateText(
        `Review diff: ${diff.files[0]} (+${diff.files.length - 1} files)`,
        72
      );
    }
    return 'Review proposed code diff';
  }

  const firstContext = contextLines
    .map((l) => stripMarkdownWrapper(l).replace(/^#+\s*/, '').replace(TITLE_BOILERPLATE_RE, '').trim())
    .find((l) => l.length > 0 && !SECTION_LABEL_ONLY_RE.test(l));

  if (firstContext) {
    const firstSentence = firstContext.split(/[.!?](?:\s|$)/)[0]?.trim() ?? firstContext;
    return truncateText(firstSentence, 72);
  }

  if (candidates.length >= 2) {
    return truncateText(
      `Choose: ${candidates[0]?.label ?? 'Option 1'} vs ${candidates[1]?.label ?? 'Option 2'}`,
      72
    );
  }

  return 'Pending Decision Review';
}

function splitSentences(lines: string[]): string[] {
  const joined = lines
    .map((l) => stripMarkdownWrapper(l).replace(/^#+\s*/, '').trim())
    .filter(Boolean)
    .join(' ');
  if (!joined) return [];
  return joined
    .split(/(?<=[.!?])\s+/)
    .map((s) => normalizeSpaces(s))
    .filter((s) => s.length > 0);
}

function buildThreeLines(
  title: string,
  sentences: string[],
  options: readonly DecisionOption[],
  diff: DiffSummary
): readonly [string, string, string] {
  const recommended = options.find((o) => o.recommended) ?? options[0]!;
  const alternatives = options.filter((o) => o.id !== recommended.id);

  let line1 = '';
  if (sentences[0]) {
    line1 = truncateText(sentences[0], 160);
  } else if (diff.isDiff) {
    const fileLabel = diff.files.length > 0 ? diff.files.join(', ') : 'workspace files';
    line1 = truncateText(
      `Diff modifies ${fileLabel} (+${diff.addedLines}/-${diff.removedLines} lines).`,
      160
    );
  } else {
    line1 = truncateText(`Decision required: ${title}.`, 160);
  }

  let line2 = '';
  if (sentences[1]) {
    line2 = truncateText(sentences[1], 160);
  } else if (diff.isDiff && diff.files.length > 0) {
    line2 = truncateText(
      `Trade-off across ${alternatives.map((a) => a.label).join(' / ') || 'alternatives'} (${diff.addedLines} additions, ${diff.removedLines} deletions).`,
      160
    );
  } else if (alternatives.length > 0) {
    line2 = truncateText(
      `Options (${options.length}): ${options.map((o) => o.label).join(' · ')}.`,
      160
    );
  } else {
    line2 = truncateText(`Evaluate scope and reversibility before committing execution.`, 160);
  }

  const revNote = recommended.reversible === false ? 'irreversible' : 'reversible';
  const line3 = truncateText(
    `Recommended: ${recommended.label} (${revNote}). ${recommended.summary}`,
    160
  );

  return [
    line1 || 'Decision brief prepared for review.',
    line2 || 'Compare candidate options and constraints.',
    line3 || `Recommended: ${recommended.label}.`,
  ];
}

function buildSpeculativeChips(
  title: string,
  sentences: string[],
  options: readonly DecisionOption[],
  diff: DiffSummary,
  rawInput: string
): readonly SpeculativeChip[] {
  const recommended = options.find((o) => o.recommended) ?? options[0]!;
  const alternatives = options.filter((o) => o.id !== recommended.id);

  const whySource =
    sentences.find((s) => /\b(because|since|due to|avoid|prevent|reduce|improve|fix|require|need)\b/i.test(s)) ??
    sentences[0] ??
    `Addresses "${title}" directly.`;

  const whyAnswer = truncateText(
    `${whySource} "${recommended.label}" is recommended: ${recommended.summary}`,
    240
  );

  const impactSource =
    sentences.find((s) => /\b(latency|cost|downtime|traffic|user|schema|table|file|memory|cpu|security|risk|p99|percent|%)\b/i.test(s)) ??
    (diff.isDiff
      ? `Touches ${diff.files.length || 1} file(s) with +${diff.addedLines}/-${diff.removedLines} lines.`
      : undefined);

  const impactDetails = impactSource
    ? `${impactSource} Choosing "${recommended.label}" avoids ${alternatives.map((a) => `"${a.label}"`).join(' or ') || 'unbounded rollout'}.`
    : `Choosing "${recommended.label}" applies: ${recommended.summary} Alternative paths (${alternatives.map((a) => a.label).join(', ')}) remain unexecuted.`;

  const impactAnswer = truncateText(impactDetails, 240);

  const reversibleLabels = options.filter((o) => o.reversible !== false).map((o) => o.label);
  const irreversibleLabels = options.filter((o) => o.reversible === false).map((o) => o.label);
  const recRevText =
    recommended.reversible === false
      ? `"${recommended.label}" is flagged irreversible (requires backup or manual restore).`
      : `"${recommended.label}" is reversible and can be rolled back cleanly.`;
  const revSummary =
    irreversibleLabels.length > 0
      ? `${recRevText} Irreversible: ${irreversibleLabels.join(', ')}. Reversible: ${reversibleLabels.join(', ') || 'none'}.`
      : `${recRevText} All ${options.length} options remain reversible (${reversibleLabels.join(', ')}).`;

  const reversibilityAnswer = truncateText(
    rawInput.trim().length > 0 ? revSummary : 'Both baseline options are safely reversible.',
    240
  );

  return [
    {
      id: 'why',
      label: 'Why this?',
      cachedAnswer: whyAnswer,
    },
    {
      id: 'impact',
      label: 'Impact',
      cachedAnswer: impactAnswer,
    },
    {
      id: 'reversibility',
      label: 'Reversibility',
      cachedAnswer: reversibilityAnswer,
    },
  ];
}

/**
 * Deterministically distills verbose prose, option lists (Option A/B, 1./2., -),
 * or unified code diffs into a structured 3-line DecisionBrief with 2-4 options
 * and 3 speculative inquiry chips (`why`, `impact`, `reversibility`).
 */
export function trimProposal(
  rawProse: string,
  opts?: TrimProposalOptions
): DecisionBrief {
  const normalizedInput = rawProse.replace(/\r\n/g, '\n').trim();
  const digest = createHash('sha256').update(normalizedInput).digest('hex').slice(0, 10);
  const decisionId =
    opts?.decisionId?.trim() || (normalizedInput.length > 0 ? `dec-${digest}` : 'dec-empty');

  if (normalizedInput.length === 0) {
    const title = opts?.title?.trim() || 'Pending Decision Review';
    const options: readonly DecisionOption[] = [
      {
        id: 'opt-1',
        label: 'Proceed with scoped check',
        summary: 'Run a bounded verification step before committing full execution.',
        recommended: true,
        reversible: true,
      },
      {
        id: 'opt-2',
        label: 'Hold & request context',
        summary: 'Pause execution and keep the current baseline until details are provided.',
        reversible: true,
      },
    ];
    return {
      decisionId,
      title,
      lines: [
        'No proposal prose was provided for this decision node.',
        'Two safe baseline choices are available to proceed or hold.',
        'Recommended: Proceed with scoped check (reversible). Run a bounded verification step.',
      ],
      options,
      chips: [
        {
          id: 'why',
          label: 'Why this?',
          cachedAnswer:
            'No detailed rationale accompanied the prompt; a bounded check limits blast radius.',
        },
        {
          id: 'impact',
          label: 'Impact',
          cachedAnswer:
            'Minimal operational impact; execution remains gated until an option is committed.',
        },
        {
          id: 'reversibility',
          label: 'Reversibility',
          cachedAnswer: 'Both available options are safely reversible.',
        },
      ],
    };
  }

  const diff = analyzeDiffAndProse(normalizedInput);
  const { candidates: lineCandidates, contextLines } = extractLineOptions(diff.proseLines);
  const contextText = contextLines.join('\n');

  let rawCandidates = lineCandidates;
  if (rawCandidates.length < 2) {
    const inlineCandidates = extractInlineOptions(contextText);
    if (inlineCandidates.length >= 2) {
      rawCandidates = inlineCandidates;
    } else if (diff.isDiff && rawCandidates.length === 0) {
      rawCandidates = buildDiffOptions(diff, contextText);
    } else if (rawCandidates.length === 0) {
      rawCandidates = buildProseFallbackOptions(contextText || normalizedInput);
    }
  }

  const title = deriveTitle(opts?.title, contextLines, diff, rawCandidates);
  const options = finalizeOptions(rawCandidates, contextText || normalizedInput, title);
  const sentences = splitSentences(contextLines);
  const lines = buildThreeLines(title, sentences, options, diff);
  const chips = buildSpeculativeChips(title, sentences, options, diff, normalizedInput);

  return {
    decisionId,
    title,
    lines,
    options,
    chips,
  };
}
