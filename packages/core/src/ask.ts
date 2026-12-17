import type { DecisionOption, LockEnvelope } from './index.ts';
import { findOptionsMentioned } from './options.ts';

/** Context handed to an answerer for one in-lock question. */
export interface AskContext {
  readonly envelope: LockEnvelope;
  /** The original proposal text the brief was trimmed from, when known. */
  readonly sourceText?: string;
  readonly question: string;
  /** Options the question explicitly refers to ("option A", "the second one", a label). */
  readonly mentionedOptions: readonly DecisionOption[];
}

/**
 * Pluggable answerer, e.g. an LLM call. Return undefined to fall back to the
 * built-in grounded answerer. It must answer only from the context it is given.
 */
export type AskAnswerFn = (ctx: AskContext) => Promise<string | undefined>;

const STOP = new Set(
  (
    'a an the is are was were be been being am do does did doing to of and or in on at for with by from as it its ' +
    'this that these those we our you your i me my he she they them their should can could would will shall may might ' +
    'must have has had not no but if then than into about what which who whom whose when where why how there here ' +
    'any some all each both either neither more most less least very just also too so such only own same other ' +
    'option options opt choose choice pick one ones vs versus between compared compare break breaks work works ' +
    'make makes get gets going go use using used tell explain mean means happen happens'
  ).split(' ')
);

function stem(token: string): string {
  if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith('ed')) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith('es')) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

function contentTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP.has(w))
    .map(stem);
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\r/g, '')
    .split(/(?<=[.!?])\s+|\n+|(?=\bOption\s+[A-D1-4]\s*[:\-–—)])/i)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function optionLetter(options: readonly DecisionOption[], opt: DecisionOption): string {
  const idx = options.indexOf(opt);
  return idx >= 0 ? String.fromCharCode(65 + idx) : '?';
}

function describeOption(options: readonly DecisionOption[], opt: DecisionOption): string {
  const tags = [opt.recommended ? 'recommended' : '', opt.reversible === false ? 'irreversible' : 'reversible']
    .filter(Boolean)
    .join(', ');
  const clean = opt.summary.trim().replace(/[.\s]+$/, '');
  const summary = clean && clean.toLowerCase() !== opt.label.toLowerCase() ? `: ${clean}` : '';
  return `Option ${optionLetter(options, opt)} (${opt.label}, ${tags})${summary}`;
}

/** Returns the part of the source text that talks about one option, when it can be found. */
function optionSegment(sourceSentences: string[], opt: DecisionOption): string[] {
  const label = opt.label.toLowerCase();
  return sourceSentences.filter((s) => s.toLowerCase().includes(label));
}

const INTENTS: Array<{ re: RegExp; chip: string }> = [
  { re: /\b(why|reason|rationale|justify|recommend)/i, chip: 'why' },
  { re: /\b(revers|rollback|roll\s*back|undo|revert|recover|back\s*out)/i, chip: 'reversibility' },
  { re: /\b(impact|effect|risk|blast|downtime|affect)/i, chip: 'impact' },
];

/**
 * Built-in answerer. It never invents facts: it quotes the proposal or the brief,
 * and says plainly when the proposal does not cover what was asked.
 */
export function answerGrounded(ctx: AskContext): string {
  const { envelope, question } = ctx;
  const brief = envelope.brief;
  const options = brief.options;
  const q = question.trim();
  const qLower = q.toLowerCase();

  const exactChip = brief.chips.find((c) => c.id.toLowerCase() === qLower || c.label.toLowerCase() === qLower);
  if (exactChip) return exactChip.cachedAnswer;

  if (/\b(precedent|history|past|previous|earlier|prior|before)\b/i.test(qLower)) {
    const p = envelope.precedentMatch;
    return p
      ? `A similar decision was made before (${Math.round(p.similarityScore * 100)}% match, by ${p.committedBy}): ${p.summary}`
      : 'No similar past decision was found in this workspace.';
  }

  const mentioned = ctx.mentionedOptions;
  const optionWords = new Set(
    mentioned.flatMap((o) => contentTokens(o.label))
  );
  const intent = INTENTS.find((i) => i.re.test(qLower));
  const intentWords = /^(roll|back|rollback|revers|reversibl|undo|revert|recover|why|reason|impact|effect|risk|affect|clean|cleanly|safe|safely|need)/;
  const topic = [...new Set(contentTokens(q))].filter(
    (t) => !optionWords.has(t) && !/^[a-d1-4]$/.test(t) && !(intent && intentWords.test(t))
  );

  const sourceSentences = ctx.sourceText ? splitSentences(ctx.sourceText) : [];
  const briefSentences = [
    ...options.map((o) => `${o.label}: ${o.summary}`),
    ...brief.lines,
  ];

  // 1. Find where the proposal talks about the topic, preferring the option asked about.
  let found: { s: string; score: number } | undefined;
  if (topic.length > 0) {
    const pools: string[][] = [];
    for (const opt of mentioned) pools.push(optionSegment(sourceSentences, opt));
    pools.push(sourceSentences, briefSentences);
    for (const pool of pools) {
      for (const s of pool) {
        const toks = new Set(contentTokens(s));
        const score = topic.filter((t) => toks.has(t)).length;
        if (score > 0 && (!found || score > found.score)) found = { s, score };
      }
      if (found) break;
    }
  }
  // 2. Why / impact / reversibility questions, unless the proposal has a strong direct hit.
  if (intent && (!found || found.score < 2)) {
    if (mentioned.length === 1) {
      const opt = mentioned[0] as DecisionOption;
      if (intent.chip === 'reversibility') {
        return `${describeOption(options, opt)}. ${opt.reversible === false ? 'It is marked irreversible: it cannot be cleanly rolled back.' : 'It is marked reversible: it can be rolled back.'}`;
      }
      if (!opt.recommended) {
        return `${describeOption(options, opt)}. ${found ? `The proposal also says: "${found.s}"` : 'The proposal gives no more detail on this.'}`;
      }
    }
    const chip = brief.chips.find((c) => c.id === intent.chip);
    if (chip) return chip.cachedAnswer;
  }

  if (found) {
    const lead =
      mentioned.length === 1
        ? `About Option ${optionLetter(options, mentioned[0] as DecisionOption)}, the proposal says: `
        : 'The proposal says: ';
    return `${lead}"${found.s}"`;
  }

  // 3. Nothing in the proposal answers it. Say so, and show what is known.
  const subject = topic.length > 0 ? `"${q.replace(/\?+$/, '')}"` : 'that';
  if (mentioned.length > 0) {
    const known = mentioned.map((o) => `${describeOption(options, o)}.`).join(' ');
    return `The proposal doesn't cover ${subject}. What it does say: ${known} Ask the agent for detail before deciding if this matters.`;
  }
  if (topic.length === 0) {
    const rec = options.find((o) => o.recommended) ?? options[0];
    return rec ? `Recommended: ${describeOption(options, rec)}.` : brief.lines[0];
  }
  return `The proposal doesn't cover ${subject}. Ask the agent for detail before deciding if this matters.`;
}

export function buildAskContext(envelope: LockEnvelope, question: string, sourceText?: string): AskContext {
  return {
    envelope,
    question,
    mentionedOptions: findOptionsMentioned(envelope.brief.options, question),
    ...(sourceText ? { sourceText } : {}),
  };
}

export interface AnthropicAnswererOptions {
  readonly apiKey: string;
  readonly model?: string;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Optional LLM answerer using the Anthropic Messages API over plain fetch
 * (no SDK dependency). The model sees only the brief and the proposal text.
 */
export function createAnthropicAnswerer(opts: AnthropicAnswererOptions): AskAnswerFn {
  const doFetch = opts.fetchImpl ?? fetch;
  const model = opts.model ?? 'claude-haiku-5-5';
  const base = (opts.baseUrl ?? 'https://api.anthropic.com').replace(/\/+$/, '');
  return async (ctx) => {
    const b = ctx.envelope.brief;
    const optionsText = b.options
      .map((o, i) => `Option ${String.fromCharCode(65 + i)} (${o.id}): ${o.label}. ${o.summary}${o.recommended ? ' [recommended]' : ''}${o.reversible === false ? ' [irreversible]' : ''}`)
      .join('\n');
    const prompt = [
      `Decision: ${b.title}`,
      b.lines.join('\n'),
      '',
      optionsText,
      '',
      ctx.sourceText ? `Original proposal:\n${ctx.sourceText.slice(0, 12000)}` : 'Original proposal: (not available)',
      '',
      `Question from the person deciding: ${ctx.question}`,
    ].join('\n');
    const res = await doFetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': opts.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 300,
        system:
          'You help a person choose between options in a decision card. Answer in at most 3 short sentences, using only the decision and proposal text given. If the text does not answer the question, say so plainly and do not guess. Refer to options by letter.',
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { content?: Array<{ type: string; text?: string }> };
    const text = (data.content ?? [])
      .filter((c) => c.type === 'text' && c.text)
      .map((c) => c.text)
      .join('')
      .trim();
    return text || undefined;
  };
}
