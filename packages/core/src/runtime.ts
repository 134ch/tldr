import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type {
  CommitWithHash,
  DecisionBrief,
  DecisionCommitPayload,
  DecisionRuntime,
  EphemeralInquiryAnswer,
  EphemeralQueryMode,
  LockEnvelope,
} from './index.ts';
import { SqliteDecisionLedger, type StoredLock } from './ledger.ts';
import { answerGrounded, buildAskContext, type AskAnswerFn } from './ask.ts';
import { resolveOption } from './options.ts';
import { trimProposal, type TrimProposalOptions } from './trim.ts';

export interface TldrRuntimeOptions {
  readonly ledger?: SqliteDecisionLedger;
  readonly workspace?: string;
  readonly distillerFn?: (rawProse: string) => Promise<DecisionBrief>;
  /** Optional LLM answerer for in-lock questions. Falls back to the grounded answerer. */
  readonly answerFn?: AskAnswerFn;
}

export interface LockOptions {
  /** Original proposal text. Kept only until the decision is made, to answer questions. */
  readonly sourceText?: string;
  /** Extra places to post the decision (see LockEnvelope.notify). */
  readonly notify?: readonly string[];
}

/** A question the person asked while a decision is locked, for the agent to answer. */
export interface PersonQuestion {
  readonly text: string;
  readonly image?: { readonly bytes: Uint8Array; readonly mimeType: string };
  readonly channel: string;
  readonly askedAtIso: string;
}

export interface AwaitDecisionResult {
  readonly lockId: string;
  /** `question`: the person asked something before deciding. The lock stays pending. */
  readonly status: 'pending' | 'committed' | 'cancelled' | 'question';
  readonly commit?: CommitWithHash;
  readonly questions?: readonly PersonQuestion[];
}

export function hashApprovalToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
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

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Transactional TRIM -> LOCK -> DECIDE -> RUN execution runtime.
 * Keeps all side-channel inquiries (`chip`, `stt`, `vision`) strictly bounded
 * inside the active lock envelope with zero leakage to the main agent thread,
 * and purges ephemeral inquiry state upon decision commit.
 */
export class TldrDecisionRuntime implements DecisionRuntime {
  readonly ledger: SqliteDecisionLedger;
  readonly workspace: string;
  private readonly distillerFn?: ((rawProse: string) => Promise<DecisionBrief>) | undefined;
  private readonly answerFn?: AskAnswerFn | undefined;
  private readonly locks = new Map<string, InternalLockState>();
  private readonly approvalTokens = new Map<string, string>();
  private readonly questionInbox = new Map<string, PersonQuestion[]>();

  constructor(opts?: TldrRuntimeOptions) {
    this.ledger = opts?.ledger ?? new SqliteDecisionLedger(':memory:');
    this.workspace = opts?.workspace ?? 'default';
    this.distillerFn = opts?.distillerFn;
    this.answerFn = opts?.answerFn;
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

  /**
   * Locks the agent on one decision. The lock is persisted as `pending` in the
   * ledger so a human can approve it from any surface that shares the ledger
   * (card, CLI, approval page, Slack/Telegram/Discord/GitHub/GitLab gateway).
   *
   * A one-time approval token is generated for the lock. Hand it only to human
   * surfaces (never to the agent): `getApprovalToken(lockId)`.
   */
  async lock(
    brief: DecisionBrief,
    agentRunId = 'agent-default',
    opts?: LockOptions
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
      ...(opts?.notify && opts.notify.length > 0 ? { notify: [...opts.notify] } : {}),
    };

    const token = randomBytes(18).toString('base64url');
    this.approvalTokens.set(lockId, token);
    this.ledger.saveLock(envelope, this.workspace, hashApprovalToken(token), opts?.sourceText);

    this.locks.set(lockId, {
      envelope,
      ephemeralQueries: [],
      closed: false,
    });

    return envelope;
  }

  /** The approval token for a lock created by this runtime instance (for human-facing surfaces only). */
  getApprovalToken(lockId: string): string | undefined {
    return this.approvalTokens.get(lockId);
  }

  /** Constant-time check of an approval token against the stored hash. */
  verifyApprovalToken(lockId: string, token: string | undefined): boolean {
    if (!token) return false;
    const stored = this.ledger.getLock(lockId);
    if (!stored) return false;
    const a = Buffer.from(hashApprovalToken(token), 'hex');
    const b = Buffer.from(stored.approvalTokenHash, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private loadState(lockId: string): InternalLockState | undefined {
    const stored = this.ledger.getLock(lockId);
    if (!stored) {
      return this.locks.get(lockId);
    }
    let state = this.locks.get(lockId);
    if (!state) {
      state = { envelope: stored.envelope, ephemeralQueries: [], closed: false };
      this.locks.set(lockId, state);
    }
    if (stored.status !== 'pending' && !state.closed) {
      this.purge(state);
      state.closed = true;
      state.envelope = { ...state.envelope, stage: 'RUN' };
    }
    return state;
  }

  getLock(lockId: string): LockEnvelope | undefined {
    return this.loadState(lockId)?.envelope;
  }

  getStoredLock(lockId: string): StoredLock | undefined {
    return this.ledger.getLock(lockId);
  }

  listPending(): StoredLock[] {
    return this.ledger.listLocks(this.workspace, 'pending');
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
    const state = this.loadState(lockId);
    if (!state) {
      throw new Error(`Unknown lockId: ${lockId}`);
    }
    if (state.closed || state.envelope.stage !== 'LOCK') {
      throw new Error(
        `Lock "${lockId}" is already closed (stage: ${state.envelope.stage}).`
      );
    }

    const sourceText = this.ledger.getLock(lockId)?.sourceText;
    const ctx = buildAskContext(state.envelope, query, sourceText);
    let answer: string | undefined;
    if (this.answerFn) {
      try {
        answer = await this.answerFn(ctx);
      } catch {
        answer = undefined;
      }
    }
    answer ??= answerGrounded(ctx);
    if (mode === 'vision') {
      answer = `[vision:${lockId}${attachmentSha256 ? ` sha256:${attachmentSha256.slice(0, 12)}` : ''}] ${answer}`;
    }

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

  private purge(state: InternalLockState): number {
    const n = state.ephemeralQueries.length;
    for (const entry of state.ephemeralQueries) {
      entry.query = '';
      delete entry.attachmentSha256;
    }
    state.ephemeralQueries.length = 0;
    return n;
  }

  /**
   * Commits a human decision. This is the trusted path: call it only from code
   * that knows a human made the choice (a card click carrying the approval token,
   * a signed Slack/Telegram/Discord/GitHub/GitLab event, a person at a terminal).
   * Agent-facing surfaces must check `verifyApprovalToken` first.
   *
   * `selectedOptionId` accepts an id, number, letter (`a`, `option-a`) or label.
   */
  async decide(
    lockId: string,
    selectedOptionId: string,
    signer = 'human',
    channel = 'cli',
    visualAttachmentSha256?: string,
    note?: string
  ): Promise<CommitWithHash> {
    const state = this.loadState(lockId);
    if (!state) {
      throw new Error(`Unknown lockId: ${lockId}`);
    }
    if (state.closed || state.envelope.stage !== 'LOCK') {
      throw new Error(
        `Lock "${lockId}" is already closed (stage: ${state.envelope.stage}).`
      );
    }
    if (!signer.trim()) {
      throw new Error('A decision needs a signer (who decided).');
    }

    let chosenOption;
    try {
      chosenOption = resolveOption(state.envelope.brief.options, selectedOptionId);
    } catch (err) {
      throw new Error(
        `Invalid selectedOptionId "${selectedOptionId}" for lock "${lockId}". ${(err as Error).message}`
      );
    }

    const commit: DecisionCommitPayload = {
      lockId,
      decisionId: state.envelope.brief.decisionId,
      selectedOptionId: chosenOption.id,
      signer: signer.trim(),
      channel,
      ...(visualAttachmentSha256 !== undefined ? { visualAttachmentSha256 } : {}),
      ...(note?.trim() ? { note: note.trim().slice(0, 2000) } : {}),
      committedAtIso: new Date().toISOString(),
    };

    const sideQueriesPurged = this.purge(state);
    const stored = this.ledger.getLock(lockId);
    const workspace = stored?.workspace ?? this.workspace;

    const result = this.ledger.transaction(() => {
      const ledgerSha256 = this.ledger.recordCommit(commit, state.envelope.brief, workspace);
      const full: CommitWithHash = { ...commit, ledgerSha256, chosenOption, sideQueriesPurged };
      if (stored && !this.ledger.closeLock(lockId, 'committed', JSON.stringify(full))) {
        throw new Error(`Lock "${lockId}" was already decided elsewhere.`);
      }
      return full;
    });

    state.closed = true;
    state.envelope = { ...state.envelope, stage: 'RUN' };
    this.approvalTokens.delete(lockId);
    this.dropQuestions(lockId);
    return result;
  }

  /** Cancels a pending lock without a decision (e.g. the human dismissed it). */
  cancel(lockId: string): boolean {
    const ok = this.ledger.closeLock(lockId, 'cancelled', null);
    const state = this.locks.get(lockId);
    if (state) {
      this.purge(state);
      state.closed = true;
    }
    this.approvalTokens.delete(lockId);
    this.dropQuestions(lockId);
    return ok;
  }

  /**
   * Queues a question from the person (typed in the elicitation form or on the
   * approval page, optionally with a screenshot) for the agent. The lock stays
   * pending; the next `awaitDecision` returns it with status `question` so the
   * agent can answer in its own thread, then wait again. In-process only.
   */
  askAgent(
    lockId: string,
    text: string,
    channel: string,
    image?: { bytes: Uint8Array; mimeType: string }
  ): PersonQuestion {
    const stored = this.ledger.getLock(lockId);
    if (!stored) throw new Error(`Unknown lockId: ${lockId}`);
    if (stored.status !== 'pending') throw new Error(`Lock "${lockId}" is already ${stored.status}.`);
    const trimmed = text.trim().slice(0, 4000);
    if (!trimmed && !image) throw new Error('A question needs text or an image.');
    const q: PersonQuestion = {
      text: trimmed || 'What do you see in this screenshot, and does it change your recommendation?',
      ...(image ? { image: { bytes: image.bytes, mimeType: image.mimeType } } : {}),
      channel,
      askedAtIso: new Date().toISOString(),
    };
    const list = this.questionInbox.get(lockId) ?? [];
    list.push(q);
    this.questionInbox.set(lockId, list.slice(-5));
    return q;
  }

  /** Hands queued questions to the caller and forgets them (images are not kept). */
  private takeQuestions(lockId: string): PersonQuestion[] {
    const list = this.questionInbox.get(lockId) ?? [];
    this.questionInbox.delete(lockId);
    return list;
  }

  private dropQuestions(lockId: string): void {
    for (const q of this.questionInbox.get(lockId) ?? []) q.image?.bytes.fill(0);
    this.questionInbox.delete(lockId);
  }

  /**
   * Blocks until a human decides (or the timeout passes). This is what an agent
   * calls after locking: it gets the human's choice, never makes it.
   */
  async awaitDecision(
    lockId: string,
    opts?: { timeoutMs?: number; pollMs?: number; signal?: AbortSignal }
  ): Promise<AwaitDecisionResult> {
    const timeoutMs = Math.max(0, opts?.timeoutMs ?? 0);
    const pollMs = Math.max(50, opts?.pollMs ?? 500);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const stored = this.ledger.getLock(lockId);
      if (!stored) throw new Error(`Unknown lockId: ${lockId}`);
      if (stored.status !== 'pending') {
        this.loadState(lockId);
        return {
          lockId,
          status: stored.status,
          ...(stored.commit ? { commit: stored.commit } : {}),
        };
      }
      const questions = this.takeQuestions(lockId);
      if (questions.length > 0) {
        return { lockId, status: 'question', questions };
      }
      if (Date.now() >= deadline || opts?.signal?.aborted) {
        return { lockId, status: 'pending' };
      }
      await sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())));
    }
  }
}
