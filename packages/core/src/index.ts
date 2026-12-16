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
}

export interface DecisionCommitPayload {
  readonly lockId: string;
  readonly decisionId: string;
  readonly selectedOptionId: string;
  readonly signer: string;
  readonly channel: string;
  readonly visualAttachmentSha256?: string;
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
