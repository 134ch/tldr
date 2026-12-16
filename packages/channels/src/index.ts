import type { DecisionCommitPayload, LockEnvelope } from '../../core/src/index.js';

export type ChannelSurface =
  | 'slack'
  | 'discord'
  | 'telegram'
  | 'github-pr'
  | 'gitlab-mr';

export interface RenderedChannelMessage {
  readonly surface: ChannelSurface;
  readonly externalMessageId: string;
  readonly lockId: string;
}

export interface ChannelDecisionAdapter {
  readonly surface: ChannelSurface;
  publishLockCard(envelope: LockEnvelope, targetChannelId: string): Promise<RenderedChannelMessage>;
  updateCommittedCard(
    message: RenderedChannelMessage,
    commit: DecisionCommitPayload
  ): Promise<void>;
}
