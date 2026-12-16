import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
  DecisionBrief,
  DecisionCommitPayload,
  DecisionOption,
  EphemeralQueryMode,
  LockEnvelope
} from '../../core/src/index.ts';
import type { ChannelDecisionAdapter, RenderedChannelMessage } from './index.ts';
import { deterministicHex, truncateText } from './shared.ts';

export interface SlackPlainTextObject {
  readonly type: 'plain_text';
  readonly text: string;
  readonly emoji?: boolean;
}

export interface SlackMrkdwnTextObject {
  readonly type: 'mrkdwn';
  readonly text: string;
}

export interface SlackButtonElement {
  readonly type: 'button';
  readonly action_id: string;
  readonly text: SlackPlainTextObject;
  readonly value: string;
  readonly style?: 'primary' | 'danger';
}

export interface SlackHeaderBlock {
  readonly type: 'header';
  readonly block_id?: string;
  readonly text: SlackPlainTextObject;
}

export interface SlackSectionBlock {
  readonly type: 'section';
  readonly block_id?: string;
  readonly text: SlackMrkdwnTextObject;
  readonly fields?: readonly SlackMrkdwnTextObject[];
}

export interface SlackContextBlock {
  readonly type: 'context';
  readonly block_id?: string;
  readonly elements: readonly (SlackMrkdwnTextObject | SlackPlainTextObject)[];
}

export interface SlackActionsBlock {
  readonly type: 'actions';
  readonly block_id: string;
  readonly elements: readonly SlackButtonElement[];
}

export type SlackBlock =
  | SlackHeaderBlock
  | SlackSectionBlock
  | SlackContextBlock
  | SlackActionsBlock;

export interface SlackPostMessagePayload {
  readonly method: 'chat.postMessage';
  readonly channel: string;
  readonly text: string;
  readonly blocks: readonly SlackBlock[];
  readonly metadata: {
    readonly event_type: 'tldr_lock_card';
    readonly event_payload: {
      readonly lockId: string;
      readonly decisionId: string;
      readonly stage: LockEnvelope['stage'];
    };
  };
}

export interface SlackPostEphemeralPayload {
  readonly method: 'chat.postEphemeral';
  readonly channel: string;
  readonly user: string;
  readonly text: string;
  readonly blocks: readonly SlackBlock[];
  readonly thread_ts?: string;
}

export interface SlackChatUpdatePayload {
  readonly method: 'chat.update';
  readonly channel: string;
  readonly ts: string;
  readonly text: string;
  readonly blocks: readonly SlackBlock[];
}

export interface SlackEphemeralReplyInput {
  readonly channel: string;
  readonly user: string;
  readonly lockId: string;
  readonly query: string;
  readonly answer: string;
  readonly mode?: EphemeralQueryMode;
  readonly threadTs?: string;
  readonly attachmentSha256?: string;
}

export interface SlackRenderedMessage extends RenderedChannelMessage {
  readonly surface: 'slack';
  readonly channel: string;
  readonly ts: string;
  readonly payload: SlackPostMessagePayload;
}

export interface SlackVerifyOptions {
  readonly maxAgeSeconds?: number;
  readonly nowSeconds?: number;
}

export interface SlackAdapterOptions {
  readonly defaultChannel?: string;
  readonly transport?: (
    payload: SlackPostMessagePayload | SlackChatUpdatePayload
  ) => Promise<void> | void;
}

interface SlackPublishedRecord {
  readonly envelope: LockEnvelope;
  readonly channel: string;
  readonly payload: SlackPostMessagePayload;
}

/**
 * Verifies Slack's `X-Slack-Signature` (`v0=<hex>`) against `v0:<timestamp>:<rawBody>`
 * using HMAC-SHA256 and `crypto.timingSafeEqual`.
 */
export function verifySlackSignature(
  signingSecret: string,
  timestamp: string,
  rawBody: string | Uint8Array,
  signatureHeader: string,
  options?: SlackVerifyOptions
): boolean {
  if (!signingSecret || !timestamp || !signatureHeader) {
    return false;
  }
  if (!/^\d+$/.test(timestamp)) {
    return false;
  }
  if (options?.maxAgeSeconds !== undefined) {
    const parsedTs = Number.parseInt(timestamp, 10);
    const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (!Number.isFinite(parsedTs) || Math.abs(now - parsedTs) > options.maxAgeSeconds) {
      return false;
    }
  }
  if (!signatureHeader.startsWith('v0=')) {
    return false;
  }

  const hmac = createHmac('sha256', signingSecret);
  hmac.update(`v0:${timestamp}:`);
  hmac.update(rawBody);
  const expected = `v0=${hmac.digest('hex')}`;

  const expectedBytes = Buffer.from(expected, 'utf8');
  const providedBytes = Buffer.from(signatureHeader, 'utf8');
  if (expectedBytes.length !== providedBytes.length) {
    return false;
  }
  return timingSafeEqual(expectedBytes, providedBytes);
}

function deterministicSlackTs(channel: string, lockId: string): string {
  const digits = BigInt(`0x${deterministicHex(`slack:${channel}:${lockId}`, 14)}`).toString(10);
  const padded = digits.padStart(12, '0');
  const sec = `1700${padded.slice(0, 6)}`;
  const micro = padded.slice(6, 12);
  return `${sec}.${micro}`;
}

function formatOptionSummary(option: DecisionOption, index: number): string {
  const letter = String.fromCharCode(65 + index);
  const badges: string[] = [];
  if (option.recommended) badges.push('Recommended');
  if (option.reversible !== undefined) {
    badges.push(option.reversible ? 'Reversible' : 'Irreversible');
  }
  const suffix = badges.length > 0 ? ` _(${badges.join(' · ')})_` : '';
  return `• *${letter}. ${option.label}*${suffix} — ${option.summary}`;
}

export class SlackBlockKitAdapter implements ChannelDecisionAdapter {
  readonly surface = 'slack' as const;
  private readonly defaultChannel: string;
  private readonly transport:
    | ((payload: SlackPostMessagePayload | SlackChatUpdatePayload) => Promise<void> | void)
    | undefined;
  private readonly published = new Map<string, SlackPublishedRecord>();
  private readonly committed = new Map<string, SlackChatUpdatePayload>();

  constructor(options?: SlackAdapterOptions) {
    this.defaultChannel = options?.defaultChannel ?? 'general';
    this.transport = options?.transport;
  }

  buildLockMessage(envelope: LockEnvelope, targetChannelId: string): SlackPostMessagePayload {
    const { brief, lockId, stage, agentRunId, precedentMatch } = envelope;
    const optionLines = brief.options.map((opt, idx) => formatOptionSummary(opt, idx));

    const bodyParts = [
      brief.lines.map((line) => `> ${line}`).join('\n'),
      '',
      optionLines.join('\n')
    ];

    if (precedentMatch) {
      const pct = Math.round(precedentMatch.similarityScore * 100);
      bodyParts.push(
        '',
        `_Precedent match (${pct}%):_ ${precedentMatch.summary} (by ${precedentMatch.committedBy})`
      );
    }

    const optionButtons: SlackButtonElement[] = brief.options.map((opt, idx) => {
      const letter = String.fromCharCode(65 + idx);
      const labelText = opt.recommended ? `${letter} · ${opt.label} ★` : `${letter} · ${opt.label}`;
      const button: SlackButtonElement = {
        type: 'button',
        action_id: truncateText(`tldr_decide:${lockId}:${opt.id}`, 255),
        text: {
          type: 'plain_text',
          text: truncateText(labelText, 75),
          emoji: true
        },
        value: JSON.stringify({
          lockId,
          decisionId: brief.decisionId,
          optionId: opt.id
        }),
        ...(opt.recommended ? { style: 'primary' as const } : {})
      };
      return button;
    });

    const blocks: SlackBlock[] = [
      {
        type: 'header',
        block_id: `tldr_header_${lockId}`,
        text: {
          type: 'plain_text',
          text: truncateText(`TLDR Lock · ${brief.title}`, 150),
          emoji: true
        }
      },
      {
        type: 'section',
        block_id: `tldr_brief_${lockId}`,
        text: {
          type: 'mrkdwn',
          text: bodyParts.join('\n')
        },
        fields: [
          { type: 'mrkdwn', text: `*Lock ID:*\n\`${lockId}\`` },
          { type: 'mrkdwn', text: `*Stage / Run:*\n\`${stage}\` · \`${agentRunId}\`` }
        ]
      },
      {
        type: 'actions',
        block_id: `tldr_decide_${lockId}`,
        elements: optionButtons
      }
    ];

    if (brief.chips.length > 0) {
      const chipButtons: SlackButtonElement[] = brief.chips.slice(0, 5).map((chip) => ({
        type: 'button',
        action_id: truncateText(`tldr_chip:${lockId}:${chip.id}`, 255),
        text: {
          type: 'plain_text',
          text: truncateText(chip.label, 75),
          emoji: true
        },
        value: JSON.stringify({
          lockId,
          chipId: chip.id
        })
      }));

      blocks.push({
        type: 'actions',
        block_id: `tldr_chips_${lockId}`,
        elements: chipButtons
      });
    }

    blocks.push({
      type: 'context',
      block_id: `tldr_ctx_${lockId}`,
      elements: [
        {
          type: 'mrkdwn',
          text: 'Clarify via chips above without leaking side-queries to the paused agent.'
        }
      ]
    });

    return {
      method: 'chat.postMessage',
      channel: targetChannelId,
      text: `[TLDR ${stage}] ${brief.title} (${lockId})`,
      blocks,
      metadata: {
        event_type: 'tldr_lock_card',
        event_payload: {
          lockId,
          decisionId: brief.decisionId,
          stage
        }
      }
    };
  }

  buildEphemeralReply(input: SlackEphemeralReplyInput): SlackPostEphemeralPayload {
    const modeLabel =
      input.mode === 'stt'
        ? 'Push-to-Talk STT (0 B audio retained)'
        : input.mode === 'vision'
          ? 'Screenshot Vision (purged on commit)'
          : 'Speculative Cache';

    const details = [`*Query:* ${input.query}`, `*Answer:* ${input.answer}`];
    if (input.attachmentSha256) {
      details.push(`*Attachment SHA-256:* \`${input.attachmentSha256}\``);
    }

    const blocks: SlackBlock[] = [
      {
        type: 'section',
        block_id: `tldr_ephemeral_${input.lockId}`,
        text: {
          type: 'mrkdwn',
          text: details.join('\n')
        }
      },
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: `Ephemeral reply only visible to <@${input.user}> · ${modeLabel} · Lock \`${input.lockId}\` · 0 leaked to main agent`
          }
        ]
      }
    ];

    return {
      method: 'chat.postEphemeral',
      channel: input.channel,
      user: input.user,
      text: `[TLDR Ephemeral · ${input.lockId}] ${input.answer}`,
      blocks,
      ...(input.threadTs !== undefined ? { thread_ts: input.threadTs } : {})
    };
  }

  buildCommittedUpdate(
    message: RenderedChannelMessage,
    commit: DecisionCommitPayload,
    options?: { readonly channel?: string; readonly brief?: DecisionBrief; readonly chosenLabel?: string }
  ): SlackChatUpdatePayload {
    const record = this.published.get(message.externalMessageId);
    const channel = options?.channel ?? record?.channel ?? this.defaultChannel;
    const brief = options?.brief ?? record?.envelope.brief;
    const chosenOption = brief?.options.find((opt) => opt.id === commit.selectedOptionId);
    const chosenLabel =
      options?.chosenLabel ??
      (chosenOption ? `${chosenOption.label} (\`${commit.selectedOptionId}\`)` : `\`${commit.selectedOptionId}\``);
    const headerTitle = brief ? `✓ Committed · ${brief.title}` : `✓ Decision Committed · ${commit.decisionId}`;

    const summaryLines = [
      `*Chosen Option:* ${chosenLabel}`,
      `*Signed By:* \`${commit.signer}\` via \`${commit.channel}\``,
      `*Committed At:* ${commit.committedAtIso}`
    ];
    if (commit.visualAttachmentSha256) {
      summaryLines.push(`*Visual Attachment SHA-256:* \`${commit.visualAttachmentSha256}\``);
    }

    const blocks: SlackBlock[] = [
      {
        type: 'header',
        block_id: `tldr_committed_header_${commit.lockId}`,
        text: {
          type: 'plain_text',
          text: truncateText(headerTitle, 150),
          emoji: true
        }
      },
      {
        type: 'section',
        block_id: `tldr_committed_body_${commit.lockId}`,
        text: {
          type: 'mrkdwn',
          text: summaryLines.join('\n')
        }
      },
      {
        type: 'context',
        block_id: `tldr_committed_ctx_${commit.lockId}`,
        elements: [
          {
            type: 'mrkdwn',
            text: `Lock \`${commit.lockId}\` settled · Stage: \`RUN\` · Ephemeral side-queries purged`
          }
        ]
      }
    ];

    return {
      method: 'chat.update',
      channel,
      ts: message.externalMessageId,
      text: `✓ Committed ${chosenLabel} by ${commit.signer} for lock ${commit.lockId}`,
      blocks
    };
  }

  async publishLockCard(
    envelope: LockEnvelope,
    targetChannelId: string
  ): Promise<SlackRenderedMessage> {
    const payload = this.buildLockMessage(envelope, targetChannelId);
    const ts = deterministicSlackTs(targetChannelId, envelope.lockId);
    this.published.set(ts, { envelope, channel: targetChannelId, payload });
    if (this.transport) {
      await this.transport(payload);
    }
    return {
      surface: 'slack',
      externalMessageId: ts,
      lockId: envelope.lockId,
      channel: targetChannelId,
      ts,
      payload
    };
  }

  async updateCommittedCard(
    message: RenderedChannelMessage,
    commit: DecisionCommitPayload
  ): Promise<void> {
    const payload = this.buildCommittedUpdate(message, commit);
    this.committed.set(message.externalMessageId, payload);
    if (this.transport) {
      await this.transport(payload);
    }
  }

  getPublishedPayload(externalMessageId: string): SlackPostMessagePayload | undefined {
    return this.published.get(externalMessageId)?.payload;
  }

  getCommittedPayload(externalMessageId: string): SlackChatUpdatePayload | undefined {
    return this.committed.get(externalMessageId);
  }
}
