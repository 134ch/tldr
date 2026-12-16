import { randomUUID } from 'node:crypto';
import type {
  CommitWithHash,
  DecisionBrief,
  DecisionCommitPayload,
  DecisionRuntime,
  EphemeralInquiryAnswer,
  EphemeralQueryMode,
  LockEnvelope,
} from './index.ts';
import { SqliteDecisionLedger } from './ledger.ts';
import { trimProposal, type TrimProposalOptions } from './trim.ts';

export interface TldrRuntimeOptions {
  readonly ledger?: SqliteDecisionLedger;
  readonly workspace?: string;
  readonly distillerFn?: (rawProse: string) => Promise<DecisionBrief>;
}

interface EphemeralQueryRecord {
  mode: EphemeralQueryMode;
  query: string;
  attachmentSha256?: string;
  askedAtIso: string;
}

interface InternalLockState {
  envelope: LockEnvelope;
  ephemeralQueries: EphemeralQueryRecord[];
  closed: boolean;
}

function tokenizeWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2)
  );
}

function tokenOverlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let count = 0;
  for (const token of a) {
    if (b.has(token)) count += 1;
  }
  return count;
}

function answerFromEnvelope(
  envelope: LockEnvelope,
  mode: EphemeralQueryMode,
  query: string,
  attachmentSha256?: string
): string {
  const brief = envelope.brief;
  const trimmedQuery = query.trim();
  const qLower = trimmedQuery.toLowerCase();
  const scopeTag =
    mode === 'vision'
      ? `[vision:${envelope.lockId}${attachmentSha256 ? ` sha256:${attachmentSha256.slice(0, 12)}` : ''}] `
      : '';

  const exactChip = brief.chips.find(
    (chip) =>
      chip.id.toLowerCase() === qLower || chip.label.toLowerCase() === qLower
  );
  if (exactChip) {
    return `${scopeTag}${exactChip.cachedAnswer}`;
  }

  const chipByIntent = (chipId: string) =>
    brief.chips.find((c) => c.id.toLowerCase() === chipId);

  if (/\b(why|reason|rationale|because|purpose|justify)\b/i.test(qLower)) {
    const chip = chipByIntent('why') ?? brief.chips[0];
    if (chip) return `${scopeTag}${chip.cachedAnswer}`;
  }

  if (/\b(revers|rollback|roll\s*back|undo|revert|recover|backout)\b/i.test(qLower)) {
    const chip = chipByIntent('reversibility') ?? brief.chips[2] ?? brief.chips[0];
    if (chip) return `${scopeTag}${chip.cachedAnswer}`;
  }

  if (/\b(impact|effect|risk|blast|scope|latency|cost|downtime|affect|traffic)\b/i.test(qLower)) {
    const chip = chipByIntent('impact') ?? brief.chips[1] ?? brief.chips[0];
    if (chip) return `${scopeTag}${chip.cachedAnswer}`;
  }

  if (/\b(precedent|history|past|previous|earlier|prior)\b/i.test(qLower)) {
    if (envelope.precedentMatch) {
      const p = envelope.precedentMatch;
      return `${scopeTag}Matched precedent ${p.precedentId} (score ${p.similarityScore}, by ${p.committedBy}): ${p.summary}`;
    }
    return `${scopeTag}No prior committed precedent matched "${brief.title}" in this workspace.`;
  }

  const queryTokens = tokenizeWords(trimmedQuery);

  let matchedOption = brief.options.find(
    (opt) =>
      opt.id.toLowerCase() === qLower ||
      opt.label.toLowerCase() === qLower ||
      qLower.includes(opt.id.toLowerCase()) ||
      qLower.includes(opt.label.toLowerCase())
  );

  if (!matchedOption && queryTokens.size > 0) {
    let bestOptScore = 0;
    for (const opt of brief.options) {
      const optTokens = tokenizeWords(`${opt.label} ${opt.summary}`);
      const overlap = tokenOverlap(queryTokens, optTokens);
      if (overlap > bestOptScore && overlap >= 2) {
        bestOptScore = overlap;
        matchedOption = opt;
      }
    }
  }

  if (matchedOption) {
    const revText = matchedOption.reversible === false ? 'irreversible' : 'reversible';
    const recText = matchedOption.recommended ? ' (recommended)' : '';
    return `${scopeTag}Option "${matchedOption.label}"${recText} [${revText}]: ${matchedOption.summary}`;
  }

  let bestChip = brief.chips[0];
  let bestChipScore = -1;
  for (const chip of brief.chips) {
    const score = tokenOverlap(
      queryTokens,
      tokenizeWords(`${chip.id} ${chip.label} ${chip.cachedAnswer}`)
    );
    if (score > bestChipScore) {
      bestChipScore = score;
      bestChip = chip;
    }
  }

  if (bestChip && bestChipScore > 0) {
    return `${scopeTag}${bestChip.cachedAnswer}`;
  }

  const recommended = brief.options.find((o) => o.recommended) ?? brief.options[0];
  const recNote = recommended
    ? ` Recommended: ${recommended.label} — ${recommended.summary}`
    : '';
  const queryEcho = trimmedQuery ? `Re "${trimmedQuery}": ` : '';
  return `${scopeTag}${queryEcho}${brief.lines[0]} ${brief.lines[1]}${recNote}`.trim();
}

/**
 * Transactional TRIM -> LOCK -> DECIDE -> RUN execution runtime.
 * Keeps all side-channel inquiries (`chip`, `stt`, `vision`) strictly bounded
 * inside the active lock envelope with zero leakage to the main agent thread,
 * and purges ephemeral inquiry state upon decision commit.
 */
export class TldrDecisionRuntime implements DecisionRuntime {
  readonly ledger: SqliteDecisionLedger;
  private readonly workspace: string;
  private readonly distillerFn?: ((rawProse: string) => Promise<DecisionBrief>) | undefined;
  private readonly locks = new Map<string, InternalLockState>();

  constructor(opts?: TldrRuntimeOptions) {
    this.ledger = opts?.ledger ?? new SqliteDecisionLedger(':memory:');
    this.workspace = opts?.workspace ?? 'default';
    this.distillerFn = opts?.distillerFn;
  }

  async trim(rawProse: string, opts?: TrimProposalOptions): Promise<DecisionBrief> {
    if (this.distillerFn) {
      const brief = await this.distillerFn(rawProse);
      return {
        ...brief,
        ...(opts?.decisionId?.trim() ? { decisionId: opts.decisionId.trim() } : {}),
        ...(opts?.title?.trim() ? { title: opts.title.trim() } : {}),
      };
    }
    return trimProposal(rawProse, opts);
  }

  async lock(
    brief: DecisionBrief,
    agentRunId = 'agent-default'
  ): Promise<LockEnvelope> {
    if (!brief.decisionId.trim()) {
      throw new Error('DecisionBrief.decisionId must be non-empty.');
    }
    if (!brief.title.trim()) {
      throw new Error('DecisionBrief.title must be non-empty.');
    }
    if (brief.options.length === 0) {
      throw new Error('DecisionBrief.options must contain at least one option.');
    }

    const lockId = `lock-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const queryText = `${brief.title} ${brief.lines.join(' ')}`;
    const precedentMatch = this.ledger.findPrecedent(
      queryText,
      0.55,
      this.workspace
    );

    const envelope: LockEnvelope = {
      lockId,
      stage: 'LOCK',
      agentRunId,
      brief,
      createdAtIso: new Date().toISOString(),
      ...(precedentMatch !== undefined ? { precedentMatch } : {}),
    };

    this.locks.set(lockId, {
      envelope,
      ephemeralQueries: [],
      closed: false,
    });

    return envelope;
  }

  getLock(lockId: string): LockEnvelope | undefined {
    return this.locks.get(lockId)?.envelope;
  }

  getEphemeralQueryCount(lockId: string): number {
    return this.locks.get(lockId)?.ephemeralQueries.length ?? 0;
  }

  async askInLock(
    lockId: string,
    mode: EphemeralQueryMode,
    query: string,
    attachmentSha256?: string
  ): Promise<EphemeralInquiryAnswer> {
    const state = this.locks.get(lockId);
    if (!state) {
      throw new Error(`Unknown lockId: ${lockId}`);
    }
    if (state.closed || state.envelope.stage !== 'LOCK') {
      throw new Error(
        `Lock "${lockId}" is already closed (stage: ${state.envelope.stage}).`
      );
    }

    const answer = answerFromEnvelope(state.envelope, mode, query, attachmentSha256);

    state.ephemeralQueries.push({
      mode,
      query,
      ...(attachmentSha256 !== undefined ? { attachmentSha256 } : {}),
      askedAtIso: new Date().toISOString(),
    });

    return {
      lockId,
      mode,
      query,
      answer,
      stage: 'LOCK',
      sideQueriesLeakedToMainAgent: 0,
      ...(attachmentSha256 !== undefined ? { attachmentSha256 } : {}),
    };
  }

  async decide(
    lockId: string,
    selectedOptionId: string,
    signer = 'human',
    channel = 'cli',
    visualAttachmentSha256?: string
  ): Promise<CommitWithHash> {
    const state = this.locks.get(lockId);
    if (!state) {
      throw new Error(`Unknown lockId: ${lockId}`);
    }
    if (state.closed || state.envelope.stage !== 'LOCK') {
      throw new Error(
        `Lock "${lockId}" is already closed (stage: ${state.envelope.stage}).`
      );
    }

    const chosenOption = state.envelope.brief.options.find(
      (opt) => opt.id === selectedOptionId
    );
    if (!chosenOption) {
      const validIds = state.envelope.brief.options.map((o) => o.id).join(', ');
      throw new Error(
        `Invalid selectedOptionId "${selectedOptionId}" for lock "${lockId}". Valid options: ${validIds}`
      );
    }

    const commit: DecisionCommitPayload = {
      lockId,
      decisionId: state.envelope.brief.decisionId,
      selectedOptionId: chosenOption.id,
      signer,
      channel,
      ...(visualAttachmentSha256 !== undefined ? { visualAttachmentSha256 } : {}),
      committedAtIso: new Date().toISOString(),
    };

    const ledgerSha256 = this.ledger.recordCommit(
      commit,
      state.envelope.brief,
      this.workspace
    );

    const sideQueriesPurged = state.ephemeralQueries.length;
    for (const entry of state.ephemeralQueries) {
      entry.query = '';
      delete entry.attachmentSha256;
    }
    state.ephemeralQueries.length = 0;

    state.closed = true;
    state.envelope = {
      ...state.envelope,
      stage: 'RUN',
    };

    return {
      ...commit,
      ledgerSha256,
      chosenOption,
      sideQueriesPurged,
    };
  }
}
