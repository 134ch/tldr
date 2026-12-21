export type DecisionStage = 'TRIM' | 'LOCK' | 'DECIDE' | 'RUN';

export type EphemeralQueryMode = 'chip' | 'stt' | 'vision';

export interface DecisionOption {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly recommended?: boolean;
  readonly reversible?: boolean;
}

export interface SpeculativeChip {
  readonly id: string;
  readonly label: string;
  readonly cachedAnswer: string;
}

export interface DecisionBrief {
  readonly decisionId: string;
  readonly title: string;
  readonly lines: readonly [string, string, string];
  readonly options: readonly DecisionOption[];
  readonly chips: readonly SpeculativeChip[];
}

export interface LockEnvelope {
  readonly lockId: string;
  readonly stage: DecisionStage;
  readonly agentRunId: string;
  readonly brief: DecisionBrief;
  readonly createdAtIso: string;
  readonly precedentMatch?: LedgerPrecedent;
  /**
   * Where to post this decision besides the card, e.g. "slack:C0123", "telegram:-100123",
   * "discord:1234", "github:owner/repo#12", "gitlab:group/project!7".
   */
  readonly notify?: readonly string[];
}

export interface DecisionCommitPayload {
  readonly lockId: string;
  readonly decisionId: string;
  readonly selectedOptionId: string;
  readonly signer: string;
  readonly channel: string;
  readonly visualAttachmentSha256?: string;
  /** Optional free-text note the person added while deciding. */
  readonly note?: string;
  readonly committedAtIso: string;
}

export interface LedgerPrecedent {
  readonly precedentId: string;
  readonly summary: string;
  readonly committedBy: string;
  readonly committedAtIso: string;
  readonly similarityScore: number;
}

export interface DecisionRuntime {
  trim(rawProse: string): Promise<DecisionBrief>;
  lock(brief: DecisionBrief, agentRunId: string): Promise<LockEnvelope>;
  decide(
    lockId: string,
    selectedOptionId: string,
    signer: string,
    channel: string,
    visualAttachmentSha256?: string
  ): Promise<DecisionCommitPayload>;
}

export interface EphemeralInquiryAnswer {
  readonly lockId: string;
  readonly mode: EphemeralQueryMode;
  readonly query: string;
  readonly answer: string;
  readonly stage: 'LOCK';
  readonly sideQueriesLeakedToMainAgent: 0;
  readonly attachmentSha256?: string;
}

export type CommitWithHash = DecisionCommitPayload & {
  readonly ledgerSha256: string;
  readonly chosenOption: DecisionOption;
  readonly sideQueriesPurged: number;
};

export interface LedgerDecisionRecord {
  readonly ledgerSha256: string;
  readonly workspace: string;
  readonly lockId: string;
  readonly decisionId: string;
  readonly title: string;
  readonly summary: string;
  readonly selectedOptionId: string;
  readonly selectedOptionLabel: string;
  readonly signer: string;
  readonly channel: string;
  readonly visualAttachmentSha256?: string;
  readonly committedAtIso: string;
  readonly brief: DecisionBrief;
  readonly commit: DecisionCommitPayload;
}

export { trimProposal } from './trim.ts';
export type { TrimProposalOptions } from './trim.ts';
export { SqliteDecisionLedger, defaultLedgerPath } from './ledger.ts';
export { TldrDecisionRuntime, hashApprovalToken } from './runtime.ts';
export type { TldrRuntimeOptions, LockOptions, AwaitDecisionResult, PersonQuestion } from './runtime.ts';
export type { StoredLock, LockStatus, ChannelPost } from './ledger.ts';
export { findOption, resolveOption, findOptionsMentioned } from './options.ts';
export { answerGrounded, buildAskContext, createAnthropicAnswerer } from './ask.ts';
export type { AskContext, AskAnswerFn, AnthropicAnswererOptions } from './ask.ts';
