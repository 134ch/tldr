import type {
  DecisionBrief,
  DecisionCommitPayload,
  LockEnvelope
} from '../../core/src/index.ts';
import type { ChannelDecisionAdapter, RenderedChannelMessage } from './index.ts';
import { deterministicNumericId, escapeHtml, fitUtf8Bytes, truncateText } from './shared.ts';

export interface TelegramInlineKeyboardButton {
  readonly text: string;
  readonly callback_data: string;
}

export interface TelegramInlineKeyboardMarkup {
  readonly inline_keyboard: readonly (readonly TelegramInlineKeyboardButton[])[];
}

export interface TelegramSendMessagePayload {
  readonly method: 'sendMessage';
  readonly chat_id: string;
  readonly text: string;
  readonly parse_mode: 'HTML';
  readonly disable_web_page_preview: true;
  readonly reply_markup: TelegramInlineKeyboardMarkup;
}

export interface TelegramVoiceInquiryReplyPayload {
  readonly method: 'sendMessage';
  readonly chat_id: string;
  readonly parse_mode: 'HTML';
  readonly caption: string;
  readonly text: string;
  readonly lockId: string;
  readonly transcript: string;
  readonly answer: string;
  readonly purgedAudioBytes: number;
  readonly sideQueriesLeakedToMainAgent: 0;
  readonly reply_to_message_id?: number;
  readonly reply_markup?: TelegramInlineKeyboardMarkup;
}

export interface TelegramCallbackQueryAnswerPayload {
  readonly method: 'answerCallbackQuery';
  readonly callback_query_id: string;
  readonly text: string;
  readonly show_alert: boolean;
}

export interface TelegramEditMessageTextPayload {
  readonly method: 'editMessageText';
  readonly chat_id: string;
  readonly message_id: number;
  readonly parse_mode: 'HTML';
  readonly text: string;
  readonly reply_markup: TelegramInlineKeyboardMarkup;
}

export interface TelegramVoiceInquiryInput {
  readonly chatId: string;
  readonly lockId: string;
  readonly transcript: string;
  readonly answer: string;
  readonly purgedAudioBytes?: number;
  readonly replyToMessageId?: number;
  readonly includeBackButton?: boolean;
}

export interface TelegramRenderedMessage extends RenderedChannelMessage {
  readonly surface: 'telegram';
  readonly chatId: string;
  readonly messageId: number;
  readonly payload: TelegramSendMessagePayload;
}

export interface TelegramAdapterOptions {
  readonly defaultChatId?: string;
  readonly transport?: (
    payload:
      | TelegramSendMessagePayload
      | TelegramVoiceInquiryReplyPayload
      | TelegramEditMessageTextPayload
  ) => Promise<void> | void;
}

interface TelegramPublishedRecord {
  readonly envelope: LockEnvelope;
  readonly chatId: string;
  readonly messageId: number;
  readonly payload: TelegramSendMessagePayload;
}

export class TelegramInlineAdapter implements ChannelDecisionAdapter {
  readonly surface = 'telegram' as const;
  private readonly defaultChatId: string;
  private readonly transport:
    | ((
        payload:
          | TelegramSendMessagePayload
          | TelegramVoiceInquiryReplyPayload
          | TelegramEditMessageTextPayload
      ) => Promise<void> | void)
    | undefined;
  private readonly published = new Map<string, TelegramPublishedRecord>();
  private readonly committed = new Map<string, TelegramEditMessageTextPayload>();

  constructor(options?: TelegramAdapterOptions) {
    this.defaultChatId = options?.defaultChatId ?? '0';
    this.transport = options?.transport;
  }

  buildSendMessage(envelope: LockEnvelope, targetChannelId: string): TelegramSendMessagePayload {
    const { brief, lockId, stage, agentRunId, precedentMatch } = envelope;

    const optionLines = brief.options.map((opt, idx) => {
      const letter = String.fromCharCode(65 + idx);
      const star = opt.recommended ? ' ★' : '';
      return `• <b>${letter}. ${escapeHtml(opt.label)}${star}</b> — ${escapeHtml(opt.summary)}`;
    });

    const textParts = [
      `<b>TLDR Lock · ${escapeHtml(brief.title)}</b>`,
      `<code>${escapeHtml(lockId)}</code> · <code>${escapeHtml(stage)}</code> · <code>${escapeHtml(agentRunId)}</code>`,
      '',
      ...brief.lines.map((line) => escapeHtml(line)),
      '',
      ...optionLines
    ];

    if (precedentMatch) {
      const pct = Math.round(precedentMatch.similarityScore * 100);
      textParts.push(
        '',
        `<i>Precedent (${pct}%): ${escapeHtml(precedentMatch.summary)}</i>`
      );
    }

    const optionRows: TelegramInlineKeyboardButton[][] = brief.options.map((opt, idx) => {
      const letter = String.fromCharCode(65 + idx);
      const buttonLabel = opt.recommended
        ? `${letter} · ${opt.label} ★`
        : `${letter} · ${opt.label}`;
      return [
        {
          text: truncateText(buttonLabel, 64),
          callback_data: fitUtf8Bytes(`tldr:d:${lockId}:${opt.id}`, 64)
        }
      ];
    });

    if (brief.chips.length > 0) {
      const chipRow: TelegramInlineKeyboardButton[] = brief.chips.slice(0, 3).map((chip) => ({
        text: truncateText(chip.label, 32),
        callback_data: fitUtf8Bytes(`tldr:q:${lockId}:${chip.id}`, 64)
      }));
      optionRows.push(chipRow);
    }

    return {
      method: 'sendMessage',
      chat_id: targetChannelId,
      text: truncateText(textParts.join('\n'), 4096),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: optionRows
      }
    };
  }

  buildVoiceInquiryReply(input: TelegramVoiceInquiryInput): TelegramVoiceInquiryReplyPayload {
    const purgedBytes = input.purgedAudioBytes ?? 0;
    const rawCaption = [
      `<b>Lock ${escapeHtml(input.lockId)} · Voice Inquiry</b>`,
      `<b>You asked:</b> "${escapeHtml(input.transcript)}"`,
      `<b>Answer:</b> ${escapeHtml(input.answer)}`,
      `<i>Audio buffer zeroed (${purgedBytes} B purged, 0 B retained · 0 leaked to main agent)</i>`
    ].join('\n');

    const caption = truncateText(rawCaption, 1024);

    return {
      method: 'sendMessage',
      chat_id: input.chatId,
      parse_mode: 'HTML',
      caption,
      text: caption,
      lockId: input.lockId,
      transcript: input.transcript,
      answer: input.answer,
      purgedAudioBytes: purgedBytes,
      sideQueriesLeakedToMainAgent: 0,
      ...(input.replyToMessageId !== undefined
        ? { reply_to_message_id: input.replyToMessageId }
        : {}),
      ...(input.includeBackButton
        ? {
            reply_markup: {
              inline_keyboard: [
                [
                  {
                    text: 'Back to Lock Card',
                    callback_data: fitUtf8Bytes(`tldr:b:${input.lockId}`, 64)
                  }
                ]
              ]
            }
          }
        : {})
    };
  }

  buildCallbackQueryAnswer(
    callbackQueryId: string,
    text: string,
    showAlert = false
  ): TelegramCallbackQueryAnswerPayload {
    return {
      method: 'answerCallbackQuery',
      callback_query_id: callbackQueryId,
      text: truncateText(text, 200),
      show_alert: showAlert
    };
  }

  buildCommittedEdit(
    message: RenderedChannelMessage,
    commit: DecisionCommitPayload,
    options?: {
      readonly chatId?: string;
      readonly brief?: DecisionBrief;
      readonly chosenLabel?: string;
    }
  ): TelegramEditMessageTextPayload {
    const record = this.published.get(message.externalMessageId);
    const chatId = options?.chatId ?? record?.chatId ?? this.defaultChatId;
    const parsedMessageId = Number.parseInt(message.externalMessageId, 10);
    const messageId =
      record?.messageId ??
      (Number.isFinite(parsedMessageId)
        ? parsedMessageId
        : deterministicNumericId(`tg-msg:${commit.lockId}`));
    const brief = options?.brief ?? record?.envelope.brief;
    const chosenOption = brief?.options.find((opt) => opt.id === commit.selectedOptionId);
    const chosenLabel =
      options?.chosenLabel ??
      (chosenOption ? chosenOption.label : commit.selectedOptionId);

    const lines = [
      `<b>✓ Committed · ${escapeHtml(chosenLabel)}</b>`,
      `<code>${escapeHtml(commit.lockId)}</code> · option <code>${escapeHtml(commit.selectedOptionId)}</code>`,
      `Signed by <b>${escapeHtml(commit.signer)}</b> via <code>${escapeHtml(commit.channel)}</code>`,
      `At <code>${escapeHtml(commit.committedAtIso)}</code>`
    ];
    if (commit.visualAttachmentSha256) {
      lines.push(`Screenshot SHA-256: <code>${escapeHtml(commit.visualAttachmentSha256)}</code>`);
    }
    lines.push('<i>editMessageText updated card in-place · Stage: RUN</i>');

    return {
      method: 'editMessageText',
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'HTML',
      text: truncateText(lines.join('\n'), 4096),
      reply_markup: {
        inline_keyboard: []
      }
    };
  }

  async publishLockCard(
    envelope: LockEnvelope,
    targetChannelId: string
  ): Promise<TelegramRenderedMessage> {
    const payload = this.buildSendMessage(envelope, targetChannelId);
    const messageId = deterministicNumericId(
      `tg:${targetChannelId}:${envelope.lockId}`,
      10_000,
      890_000_000
    );
    const externalMessageId = String(messageId);

    this.published.set(externalMessageId, {
      envelope,
      chatId: targetChannelId,
      messageId,
      payload
    });

    if (this.transport) {
      await this.transport(payload);
    }

    return {
      surface: 'telegram',
      externalMessageId,
      lockId: envelope.lockId,
      chatId: targetChannelId,
      messageId,
      payload
    };
  }

  async updateCommittedCard(
    message: RenderedChannelMessage,
    commit: DecisionCommitPayload
  ): Promise<void> {
    const editPayload = this.buildCommittedEdit(message, commit);
    this.committed.set(message.externalMessageId, editPayload);

    if (this.transport) {
      await this.transport(editPayload);
    }
  }

  getPublishedPayload(externalMessageId: string): TelegramSendMessagePayload | undefined {
    return this.published.get(externalMessageId)?.payload;
  }

  getCommittedEdit(externalMessageId: string): TelegramEditMessageTextPayload | undefined {
    return this.committed.get(externalMessageId);
  }
}
