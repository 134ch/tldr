import type { DecisionCommitPayload, LockEnvelope } from '../../core/src/index.ts';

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

export { SlackBlockKitAdapter, verifySlackSignature } from './slack.ts';
export type {
  SlackPlainTextObject,
  SlackMrkdwnTextObject,
  SlackButtonElement,
  SlackHeaderBlock,
  SlackSectionBlock,
  SlackContextBlock,
  SlackActionsBlock,
  SlackBlock,
  SlackPostMessagePayload,
  SlackPostEphemeralPayload,
  SlackChatUpdatePayload,
  SlackEphemeralReplyInput,
  SlackRenderedMessage,
  SlackVerifyOptions,
  SlackAdapterOptions
} from './slack.ts';

export { GitHubPrGateAdapter, verifyGitHubSignature } from './github-pr.ts';
export type {
  GitHubCheckStatus,
  GitHubCheckConclusion,
  GitHubCheckRunPayload,
  GitHubPrCommentPayload,
  GitHubPrCommentUpdatePayload,
  GitHubPrRenderedMessage,
  GitHubPrAdapterOptions
} from './github-pr.ts';

export { GitLabMrGateAdapter, verifyGitLabToken } from './gitlab-mr.ts';
export type {
  GitLabPipelineStatusState,
  GitLabMrNotePayload,
  GitLabMrNoteUpdatePayload,
  GitLabPipelineStatusPayload,
  GitLabEphemeralNotePayload,
  GitLabMrRenderedMessage,
  GitLabMrAdapterOptions
} from './gitlab-mr.ts';

export { TelegramInlineAdapter } from './telegram.ts';
export type {
  TelegramInlineKeyboardButton,
  TelegramInlineKeyboardMarkup,
  TelegramSendMessagePayload,
  TelegramVoiceInquiryReplyPayload,
  TelegramCallbackQueryAnswerPayload,
  TelegramEditMessageTextPayload,
  TelegramVoiceInquiryInput,
  TelegramRenderedMessage,
  TelegramAdapterOptions
} from './telegram.ts';

export {
  DiscordComponentsAdapter,
  DISCORD_COLOR_LOCK,
  DISCORD_COLOR_COMMITTED,
  DISCORD_COLOR_EPHEMERAL
} from './discord.ts';
export type {
  DiscordEmbedField,
  DiscordEmbed,
  DiscordButtonComponent,
  DiscordActionRowComponent,
  DiscordCreateMessagePayload,
  DiscordEphemeralInteractionResponse,
  DiscordUpdateMessageInteractionResponse,
  DiscordEditMessagePayload,
  DiscordEphemeralResponseInput,
  DiscordRenderedMessage,
  DiscordAdapterOptions
} from './discord.ts';

export {
  ChannelGateway,
  gatewayOptionsFromEnv,
  parseCommentCommand,
  parseNotifyTarget,
  runChannelGateway,
  verifyDiscordSignature
} from './gateway.ts';
export type { GatewayOptions, GatewayRequest, GatewayResponse } from './gateway.ts';
