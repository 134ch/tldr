import type {
  DecisionBrief,
  DecisionCommitPayload,
  EphemeralQueryMode,
  LockEnvelope
} from '../../core/src/index.ts';
import type { ChannelDecisionAdapter, RenderedChannelMessage } from './index.ts';
import { deterministicSnowflake, truncateText } from './shared.ts';

export const DISCORD_COLOR_LOCK = 0xf59e0b;
export const DISCORD_COLOR_COMMITTED = 0x23a55a;
export const DISCORD_COLOR_EPHEMERAL = 0x5865f2;

export interface DiscordEmbedField {
  readonly name: string;
  readonly value: string;
  readonly inline?: boolean;
}

export interface DiscordEmbed {
  readonly title: string;
  readonly description: string;
  readonly color: number;
  readonly fields: readonly DiscordEmbedField[];
  readonly footer: { readonly text: string };
  readonly timestamp?: string;
}

export interface DiscordButtonComponent {
  readonly type: 2;
  readonly style: 1 | 2 | 3 | 4;
  readonly label: string;
  readonly custom_id: string;
}

export interface DiscordActionRowComponent {
  readonly type: 1;
  readonly components: readonly DiscordButtonComponent[];
}

export interface DiscordCreateMessagePayload {
  readonly method: 'POST';
  readonly path: string;
  readonly channelId: string;
  readonly embeds: readonly [DiscordEmbed];
  readonly components: readonly DiscordActionRowComponent[];
}

export interface DiscordEphemeralInteractionResponse {
  readonly type: 4;
  readonly data: {
    readonly flags: 64;
    readonly content: string;
    readonly embeds: readonly [DiscordEmbed];
  };
}

export interface DiscordUpdateMessageInteractionResponse {
  readonly type: 7;
  readonly data: {
    readonly embeds: readonly [DiscordEmbed];
    readonly components: readonly [];
  };
}

export interface DiscordEditMessagePayload {
  readonly method: 'PATCH';
  readonly path: string;
  readonly channelId: string;
  readonly messageId: string;
  readonly embeds: readonly [DiscordEmbed];
  readonly components: readonly [];
}

export interface DiscordEphemeralResponseInput {
  readonly lockId: string;
  readonly query: string;
  readonly answer: string;
  readonly mode?: EphemeralQueryMode;
  readonly attachmentSha256?: string;
}

export interface DiscordRenderedMessage extends RenderedChannelMessage {
  readonly surface: 'discord';
  readonly channelId: string;
  readonly messageId: string;
  readonly payload: DiscordCreateMessagePayload;
}

export interface DiscordAdapterOptions {
  readonly defaultChannelId?: string;
  readonly transport?: (
    payload: DiscordCreateMessagePayload | DiscordEditMessagePayload
  ) => Promise<void> | void;
}

interface DiscordPublishedRecord {
  readonly envelope: LockEnvelope;
  readonly channelId: string;
  readonly messageId: string;
  readonly payload: DiscordCreateMessagePayload;
}

export class DiscordComponentsAdapter implements ChannelDecisionAdapter {
  readonly surface = 'discord' as const;
  private readonly defaultChannelId: string;
  private readonly transport:
    | ((
        payload: DiscordCreateMessagePayload | DiscordEditMessagePayload
      ) => Promise<void> | void)
    | undefined;
  private readonly published = new Map<string, DiscordPublishedRecord>();
  private readonly committedResponses = new Map<string, DiscordUpdateMessageInteractionResponse>();
  private readonly committedEdits = new Map<string, DiscordEditMessagePayload>();

  constructor(options?: DiscordAdapterOptions) {
    this.defaultChannelId = options?.defaultChannelId ?? '0';
    this.transport = options?.transport;
  }

  buildLockMessage(envelope: LockEnvelope, targetChannelId: string): DiscordCreateMessagePayload {
    const { brief, lockId, stage, agentRunId, precedentMatch } = envelope;

    const optionFields: DiscordEmbedField[] = brief.options.map((opt, idx) => {
      const letter = String.fromCharCode(65 + idx);
      const tags: string[] = [];
      if (opt.recommended) tags.push('Recommended');
      if (opt.reversible !== undefined) {
        tags.push(opt.reversible ? 'Reversible' : 'Irreversible');
      }
      const suffix = tags.length > 0 ? ` (${tags.join(' · ')})` : '';
      return {
        name: truncateText(`${letter}. ${opt.label}${suffix}`, 256),
        value: truncateText(opt.summary, 1024),
        inline: false
      };
    });

    const fields: DiscordEmbedField[] = [
      {
        name: 'Lock Status',
        value: `\`${stage}\` · Awaiting human click`,
        inline: true
      },
      {
        name: 'Lock / Run ID',
        value: `\`${lockId}\` · \`${agentRunId}\``,
        inline: true
      },
      ...optionFields
    ];

    if (precedentMatch) {
      const pct = Math.round(precedentMatch.similarityScore * 100);
      fields.push({
        name: `Precedent Match (${pct}%)`,
        value: truncateText(
          `${precedentMatch.summary} (by ${precedentMatch.committedBy})`,
          1024
        ),
        inline: false
      });
    }

    const embed: DiscordEmbed = {
      title: truncateText(`TLDR Lock · ${brief.title}`, 256),
      description: truncateText(brief.lines.join('\n'), 4096),
      color: DISCORD_COLOR_LOCK,
      fields,
      footer: { text: 'TLDR · Trim · Lock · Decide · Run' },
      timestamp: envelope.createdAtIso
    };

    const optionButtons: DiscordButtonComponent[] = brief.options.slice(0, 5).map((opt, idx) => {
      const letter = String.fromCharCode(65 + idx);
      const label = opt.recommended ? `${letter} · ${opt.label} ★` : `${letter} · ${opt.label}`;
      return {
        type: 2,
        style: opt.recommended ? 1 : 2,
        label: truncateText(label, 80),
        custom_id: truncateText(`tldr:decide:${lockId}:${opt.id}`, 100)
      };
    });

    const components: DiscordActionRowComponent[] = [
      {
        type: 1,
        components: optionButtons
      }
    ];

    if (brief.chips.length > 0) {
      const chipButtons: DiscordButtonComponent[] = brief.chips.slice(0, 5).map((chip) => ({
        type: 2,
        style: 2,
        label: truncateText(chip.label, 80),
        custom_id: truncateText(`tldr:chip:${lockId}:${chip.id}`, 100)
      }));
      components.push({
        type: 1,
        components: chipButtons
      });
    }

    return {
      method: 'POST',
      path: `/channels/${targetChannelId}/messages`,
      channelId: targetChannelId,
      embeds: [embed],
      components
    };
  }

  buildEphemeralResponse(
    input: DiscordEphemeralResponseInput
  ): DiscordEphemeralInteractionResponse {
    const modeLabel =
      input.mode === 'stt'
        ? 'Push-to-Talk STT (0 B retained)'
        : input.mode === 'vision'
          ? 'Screenshot Vision (purged on commit)'
          : 'Speculative Cache';

    const fields: DiscordEmbedField[] = [
      { name: 'Query', value: truncateText(input.query, 1024), inline: false },
      { name: 'Answer', value: truncateText(input.answer, 1024), inline: false }
    ];
    if (input.attachmentSha256) {
      fields.push({
        name: 'Attachment SHA-256',
        value: `\`${input.attachmentSha256}\``,
        inline: false
      });
    }

    const embed: DiscordEmbed = {
      title: truncateText(`Ephemeral Inquiry · ${input.lockId}`, 256),
      description: `${modeLabel} · Only visible to you · 0 side-queries leaked to main agent.`,
      color: DISCORD_COLOR_EPHEMERAL,
      fields,
      footer: { text: 'TLDR Ephemeral Drawer · flags: 64' }
    };

    return {
      type: 4,
      data: {
        flags: 64,
        content: truncateText(input.answer, 2000),
        embeds: [embed]
      }
    };
  }

  private buildCommittedEmbed(
    message: RenderedChannelMessage,
    commit: DecisionCommitPayload,
    options?: { readonly brief?: DecisionBrief; readonly chosenLabel?: string }
  ): DiscordEmbed {
    const record = this.published.get(message.externalMessageId);
    const brief = options?.brief ?? record?.envelope.brief;
    const chosenOption = brief?.options.find((opt) => opt.id === commit.selectedOptionId);
    const chosenLabel =
      options?.chosenLabel ??
      (chosenOption ? `${chosenOption.label} (\`${commit.selectedOptionId}\`)` : `\`${commit.selectedOptionId}\``);

    const fields: DiscordEmbedField[] = [
      { name: 'Status', value: 'Committed ✓', inline: true },
      { name: 'Selected Option', value: truncateText(chosenLabel, 1024), inline: true },
      {
        name: 'Signer',
        value: `\`${commit.signer}\` via \`${commit.channel}\``,
        inline: true
      }
    ];
    if (commit.visualAttachmentSha256) {
      fields.push({
        name: 'Visual Attachment SHA-256',
        value: `\`${commit.visualAttachmentSha256}\``,
        inline: false
      });
    }

    return {
      title: truncateText(
        brief ? `✓ Committed · ${brief.title}` : `✓ Decision Committed · ${commit.decisionId}`,
        256
      ),
      description: `Lock \`${commit.lockId}\` settled. Agent execution unlocked (stage \`RUN\`).`,
      color: DISCORD_COLOR_COMMITTED,
      fields,
      footer: { text: 'TLDR · Side-queries purged on commit' },
      timestamp: commit.committedAtIso
    };
  }

  buildCommittedUpdateResponse(
    message: RenderedChannelMessage,
    commit: DecisionCommitPayload,
    options?: { readonly brief?: DecisionBrief; readonly chosenLabel?: string }
  ): DiscordUpdateMessageInteractionResponse {
    return {
      type: 7,
      data: {
        embeds: [this.buildCommittedEmbed(message, commit, options)],
        components: []
      }
    };
  }

  buildCommittedMessageEdit(
    message: RenderedChannelMessage,
    commit: DecisionCommitPayload,
    options?: {
      readonly channelId?: string;
      readonly brief?: DecisionBrief;
      readonly chosenLabel?: string;
    }
  ): DiscordEditMessagePayload {
    const record = this.published.get(message.externalMessageId);
    const channelId = options?.channelId ?? record?.channelId ?? this.defaultChannelId;

    return {
      method: 'PATCH',
      path: `/channels/${channelId}/messages/${message.externalMessageId}`,
      channelId,
      messageId: message.externalMessageId,
      embeds: [this.buildCommittedEmbed(message, commit, options)],
      components: []
    };
  }

  async publishLockCard(
    envelope: LockEnvelope,
    targetChannelId: string
  ): Promise<DiscordRenderedMessage> {
    const payload = this.buildLockMessage(envelope, targetChannelId);
    const messageId = deterministicSnowflake(`discord:${targetChannelId}:${envelope.lockId}`);

    this.published.set(messageId, {
      envelope,
      channelId: targetChannelId,
      messageId,
      payload
    });

    if (this.transport) {
      await this.transport(payload);
    }

    return {
      surface: 'discord',
      externalMessageId: messageId,
      lockId: envelope.lockId,
      channelId: targetChannelId,
      messageId,
      payload
    };
  }

  async updateCommittedCard(
    message: RenderedChannelMessage,
    commit: DecisionCommitPayload
  ): Promise<void> {
    const interactionUpdate = this.buildCommittedUpdateResponse(message, commit);
    const editPayload = this.buildCommittedMessageEdit(message, commit);

    this.committedResponses.set(message.externalMessageId, interactionUpdate);
    this.committedEdits.set(message.externalMessageId, editPayload);

    if (this.transport) {
      await this.transport(editPayload);
    }
  }

  getPublishedPayload(externalMessageId: string): DiscordCreateMessagePayload | undefined {
    return this.published.get(externalMessageId)?.payload;
  }

  getCommittedUpdate(
    externalMessageId: string
  ): DiscordUpdateMessageInteractionResponse | undefined {
    return this.committedResponses.get(externalMessageId);
  }

  getCommittedMessageEdit(externalMessageId: string): DiscordEditMessagePayload | undefined {
    return this.committedEdits.get(externalMessageId);
  }
}
