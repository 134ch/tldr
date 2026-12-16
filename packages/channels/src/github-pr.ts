import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
  DecisionBrief,
  DecisionCommitPayload,
  EphemeralQueryMode,
  LockEnvelope
} from '../../core/src/index.ts';
import type { ChannelDecisionAdapter, RenderedChannelMessage } from './index.ts';
import { deterministicHex, deterministicNumericId, escapeHtml } from './shared.ts';

export type GitHubCheckStatus = 'queued' | 'in_progress' | 'completed';
export type GitHubCheckConclusion =
  | 'success'
  | 'failure'
  | 'neutral'
  | 'cancelled'
  | 'skipped'
  | 'timed_out'
  | 'action_required';

export interface GitHubCheckRunPayload {
  readonly method: 'POST' | 'PATCH';
  readonly path: string;
  readonly name: 'tldr/decision';
  readonly head_sha: string;
  readonly external_id: string;
  readonly status: GitHubCheckStatus;
  readonly conclusion?: GitHubCheckConclusion;
  readonly started_at?: string;
  readonly completed_at?: string;
  readonly output: {
    readonly title: string;
    readonly summary: string;
    readonly text: string;
  };
}

export interface GitHubPrCommentPayload {
  readonly method: 'POST';
  readonly path: string;
  readonly repository: string;
  readonly prNumber: number;
  readonly lockId: string;
  readonly body: string;
  readonly statusBadgeSvg: string;
}

export interface GitHubPrCommentUpdatePayload {
  readonly method: 'PATCH';
  readonly path: string;
  readonly repository: string;
  readonly commentId: number;
  readonly lockId: string;
  readonly body: string;
  readonly statusBadgeSvg: string;
}

export interface GitHubPrRenderedMessage extends RenderedChannelMessage {
  readonly surface: 'github-pr';
  readonly repository: string;
  readonly prNumber: number;
  readonly commentId: number;
  readonly headSha: string;
  readonly comment: GitHubPrCommentPayload;
  readonly checkRun: GitHubCheckRunPayload;
}

export interface GitHubPrAdapterOptions {
  readonly defaultRepository?: string;
  readonly defaultHeadSha?: string;
  readonly transport?: (
    payload:
      | GitHubPrCommentPayload
      | GitHubPrCommentUpdatePayload
      | GitHubCheckRunPayload
  ) => Promise<void> | void;
}

interface GitHubPrPublishedRecord {
  readonly envelope: LockEnvelope;
  readonly repository: string;
  readonly prNumber: number;
  readonly commentId: number;
  readonly headSha: string;
  readonly comment: GitHubPrCommentPayload;
}

interface ParsedGitHubTarget {
  readonly repository: string;
  readonly prNumber: number;
  readonly headSha: string | undefined;
}

/**
 * Verifies GitHub's `X-Hub-Signature-256` header (`sha256=<hex>`) using
 * HMAC-SHA256 and `crypto.timingSafeEqual`.
 */
export function verifyGitHubSignature(
  secret: string,
  rawBody: string | Uint8Array,
  signatureHeader: string
): boolean {
  if (!secret || !signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }

  const expected = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const expectedBytes = Buffer.from(expected, 'utf8');
  const providedBytes = Buffer.from(signatureHeader, 'utf8');
  if (expectedBytes.length !== providedBytes.length) {
    return false;
  }
  return timingSafeEqual(expectedBytes, providedBytes);
}

function parseGitHubTarget(
  targetChannelId: string,
  defaultRepository: string,
  lockId: string,
  defaultHeadSha?: string
): ParsedGitHubTarget {
  let remaining = targetChannelId.trim();
  let explicitSha: string | undefined = defaultHeadSha;

  const atIndex = remaining.indexOf('@');
  if (atIndex !== -1) {
    const maybeSha = remaining.slice(atIndex + 1).trim();
    if (maybeSha.length > 0) {
      explicitSha = maybeSha;
    }
    remaining = remaining.slice(0, atIndex).trim();
  }

  let repository = defaultRepository;
  let prNumberPart = remaining;

  const hashIndex = remaining.indexOf('#');
  if (hashIndex !== -1) {
    const maybeRepo = remaining.slice(0, hashIndex).trim();
    if (maybeRepo.length > 0) {
      repository = maybeRepo;
    }
    prNumberPart = remaining.slice(hashIndex + 1).trim();
  }

  const digitMatch = /\d+/.exec(prNumberPart);
  const prNumber = digitMatch
    ? Number.parseInt(digitMatch[0], 10)
    : deterministicNumericId(`gh-pr:${targetChannelId}:${lockId}`, 1, 9_999);

  return {
    repository,
    prNumber,
    headSha: explicitSha
  };
}

function resolveHeadSha(
  repository: string,
  prNumber: number,
  lockId: string,
  explicitSha?: string
): string {
  if (explicitSha && explicitSha.length > 0) {
    return explicitSha;
  }
  return deterministicHex(`gh-head:${repository}#${prNumber}:${lockId}`, 40);
}

export class GitHubPrGateAdapter implements ChannelDecisionAdapter {
  readonly surface = 'github-pr' as const;
  private readonly defaultRepository: string;
  private readonly defaultHeadSha: string | undefined;
  private readonly transport:
    | ((
        payload:
          | GitHubPrCommentPayload
          | GitHubPrCommentUpdatePayload
          | GitHubCheckRunPayload
      ) => Promise<void> | void)
    | undefined;
  private readonly published = new Map<string, GitHubPrPublishedRecord>();
  private readonly committedComments = new Map<string, GitHubPrCommentUpdatePayload>();
  private readonly checkRuns = new Map<string, GitHubCheckRunPayload>();

  constructor(options?: GitHubPrAdapterOptions) {
    this.defaultRepository = options?.defaultRepository ?? '134ch/tldr';
    this.defaultHeadSha = options?.defaultHeadSha;
    this.transport = options?.transport;
  }

  renderStatusBadgeSvg(status: 'in_progress' | 'success', label?: string): string {
    const leftText = 'tldr/decision';
    const rightText =
      label ?? (status === 'success' ? 'passing · committed' : 'in_progress · locked');
    const rightColor = status === 'success' ? '#1f883d' : '#d97706';

    const leftWidth = leftText.length * 7 + 16;
    const rightWidth = rightText.length * 7 + 16;
    const totalWidth = leftWidth + rightWidth;
    const leftX = Math.round(leftWidth / 2);
    const rightX = Math.round(leftWidth + rightWidth / 2);

    const safeLeft = escapeHtml(leftText);
    const safeRight = escapeHtml(rightText);

    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="20" role="img" aria-label="${safeLeft}: ${safeRight}">`,
      `<linearGradient id="tldr-bg" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>`,
      `<clipPath id="tldr-clip"><rect width="${totalWidth}" height="20" rx="3" fill="#fff"/></clipPath>`,
      `<g clip-path="url(#tldr-clip)">`,
      `<rect width="${leftWidth}" height="20" fill="#24292f"/>`,
      `<rect x="${leftWidth}" width="${rightWidth}" height="20" fill="${rightColor}"/>`,
      `<rect width="${totalWidth}" height="20" fill="url(#tldr-bg)"/>`,
      `</g>`,
      `<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">`,
      `<text x="${leftX}" y="14">${safeLeft}</text>`,
      `<text x="${rightX}" y="14">${safeRight}</text>`,
      `</g>`,
      `</svg>`
    ].join('');
  }

  buildLockComment(envelope: LockEnvelope, targetChannelId: string): GitHubPrCommentPayload {
    const target = parseGitHubTarget(
      targetChannelId,
      this.defaultRepository,
      envelope.lockId,
      this.defaultHeadSha
    );
    const { brief, lockId, stage, agentRunId, precedentMatch } = envelope;
    const statusBadgeSvg = this.renderStatusBadgeSvg('in_progress');
    const badgeUrl = `https://img.shields.io/badge/tldr%2Fdecision-in__progress-d97706.svg`;

    const optionsMarkdown = brief.options
      .map((opt, idx) => {
        const letter = String.fromCharCode(65 + idx);
        const tags: string[] = [];
        if (opt.recommended) tags.push('**Recommended**');
        if (opt.reversible !== undefined) {
          tags.push(opt.reversible ? 'Reversible' : 'Irreversible');
        }
        const tagText = tags.length > 0 ? ` (${tags.join(' · ')})` : '';
        return `| \`${letter}\` | **${opt.label}**${tagText} | ${opt.summary} | \`/tldr decide ${lockId} ${opt.id}\` |`;
      })
      .join('\n');

    const sections: string[] = [
      `<!-- tldr-lock:${lockId} -->`,
      `![tldr/decision](${badgeUrl})`,
      '',
      `### TLDR Decision Lock · ${brief.title}`,
      '',
      `- **Lock ID:** \`${lockId}\` · **Decision:** \`${brief.decisionId}\` · **Stage:** \`${stage}\` · **Run:** \`${agentRunId}\``,
      '',
      brief.lines.map((line) => `> ${line}`).join('\n'),
      '',
      '| Choice | Option | Impact | Action |',
      '| :--- | :--- | :--- | :--- |',
      optionsMarkdown
    ];

    if (precedentMatch) {
      const pct = Math.round(precedentMatch.similarityScore * 100);
      sections.push(
        '',
        `> **Precedent (${pct}% match):** ${precedentMatch.summary} — committed by \`${precedentMatch.committedBy}\``
      );
    }

    if (brief.chips.length > 0) {
      sections.push(
        '',
        '<details>',
        '<summary>Ephemeral speculative drill-downs (0 leaked to main agent)</summary>',
        '',
        ...brief.chips.map((chip) => `- **${chip.label}:** ${chip.cachedAnswer}`),
        '</details>'
      );
    }

    return {
      method: 'POST',
      path: `/repos/${target.repository}/issues/${target.prNumber}/comments`,
      repository: target.repository,
      prNumber: target.prNumber,
      lockId,
      body: sections.join('\n'),
      statusBadgeSvg
    };
  }

  buildCheckRunInProgress(
    envelope: LockEnvelope,
    options?: { readonly repository?: string; readonly headSha?: string; readonly targetChannelId?: string }
  ): GitHubCheckRunPayload {
    const parsed = options?.targetChannelId
      ? parseGitHubTarget(
          options.targetChannelId,
          options.repository ?? this.defaultRepository,
          envelope.lockId,
          options.headSha ?? this.defaultHeadSha
        )
      : {
          repository: options?.repository ?? this.defaultRepository,
          prNumber: 1,
          headSha: options?.headSha ?? this.defaultHeadSha
        };
    const headSha = resolveHeadSha(
      parsed.repository,
      parsed.prNumber,
      envelope.lockId,
      parsed.headSha
    );

    return {
      method: 'POST',
      path: `/repos/${parsed.repository}/check-runs`,
      name: 'tldr/decision',
      head_sha: headSha,
      external_id: envelope.lockId,
      status: 'in_progress',
      started_at: envelope.createdAtIso,
      output: {
        title: `Awaiting human decision · ${envelope.brief.title}`,
        summary: envelope.brief.lines.join(' '),
        text: `Lock \`${envelope.lockId}\` paused in stage \`${envelope.stage}\`. Commit one of ${envelope.brief.options.length} options to unlock merge.`
      }
    };
  }

  buildCheckRunSuccess(
    commit: DecisionCommitPayload,
    options?: {
      readonly repository?: string;
      readonly headSha?: string;
      readonly checkRunId?: number;
      readonly brief?: DecisionBrief;
      readonly chosenLabel?: string;
    }
  ): GitHubCheckRunPayload {
    const record = Array.from(this.published.values()).find(
      (item) => item.envelope.lockId === commit.lockId
    );
    const repository = options?.repository ?? record?.repository ?? this.defaultRepository;
    const headSha = resolveHeadSha(
      repository,
      record?.prNumber ?? 1,
      commit.lockId,
      options?.headSha ?? record?.headSha
    );
    const brief = options?.brief ?? record?.envelope.brief;
    const chosenOption = brief?.options.find((opt) => opt.id === commit.selectedOptionId);
    const chosenLabel =
      options?.chosenLabel ?? (chosenOption ? chosenOption.label : commit.selectedOptionId);
    const checkPath =
      options?.checkRunId !== undefined
        ? `/repos/${repository}/check-runs/${options.checkRunId}`
        : `/repos/${repository}/check-runs`;

    return {
      method: options?.checkRunId !== undefined ? 'PATCH' : 'POST',
      path: checkPath,
      name: 'tldr/decision',
      head_sha: headSha,
      external_id: commit.lockId,
      status: 'completed',
      conclusion: 'success',
      completed_at: commit.committedAtIso,
      output: {
        title: `Decision committed · ${chosenLabel}`,
        summary: `Signed by ${commit.signer} via ${commit.channel} at ${commit.committedAtIso}.`,
        text: `Lock \`${commit.lockId}\` settled on option \`${commit.selectedOptionId}\` (${chosenLabel}). Merge gate \`tldr/decision\` is passing.`
      }
    };
  }

  buildCommittedComment(
    message: RenderedChannelMessage,
    commit: DecisionCommitPayload,
    options?: { readonly repository?: string; readonly brief?: DecisionBrief; readonly chosenLabel?: string }
  ): GitHubPrCommentUpdatePayload {
    const record = this.published.get(message.externalMessageId);
    const repository = options?.repository ?? record?.repository ?? this.defaultRepository;
    const brief = options?.brief ?? record?.envelope.brief;
    const chosenOption = brief?.options.find((opt) => opt.id === commit.selectedOptionId);
    const chosenLabel =
      options?.chosenLabel ??
      (chosenOption ? `${chosenOption.label} (\`${commit.selectedOptionId}\`)` : `\`${commit.selectedOptionId}\``);
    const parsedCommentId = Number.parseInt(message.externalMessageId, 10);
    const commentId =
      record?.commentId ??
      (Number.isFinite(parsedCommentId)
        ? parsedCommentId
        : deterministicNumericId(`gh-comment:${commit.lockId}`));

    const statusBadgeSvg = this.renderStatusBadgeSvg('success', 'passing');
    const badgeUrl = `https://img.shields.io/badge/tldr%2Fdecision-passing-1f883d.svg`;

    const lines = [
      `<!-- tldr-lock:${commit.lockId} -->`,
      `![tldr/decision](${badgeUrl})`,
      '',
      `### ✓ TLDR Decision Committed${brief ? ` · ${brief.title}` : ''}`,
      '',
      `- **Selected Option:** ${chosenLabel}`,
      `- **Signer:** \`${commit.signer}\` via \`${commit.channel}\``,
      `- **Committed At:** \`${commit.committedAtIso}\``,
      `- **Check Run:** \`tldr/decision\` -> \`completed\` / \`success\``
    ];
    if (commit.visualAttachmentSha256) {
      lines.push(`- **Visual Attachment SHA-256:** \`${commit.visualAttachmentSha256}\``);
    }

    return {
      method: 'PATCH',
      path: `/repos/${repository}/issues/comments/${commentId}`,
      repository,
      commentId,
      lockId: commit.lockId,
      body: lines.join('\n'),
      statusBadgeSvg
    };
  }

  buildEphemeralNote(input: {
    readonly lockId: string;
    readonly query: string;
    readonly answer: string;
    readonly mode?: EphemeralQueryMode;
  }): string {
    return [
      `<details>`,
      `<summary>TLDR Ephemeral Side-Query (${input.mode ?? 'chip'}) · Lock ${input.lockId} · 0 leaked to main agent</summary>`,
      '',
      `**Query:** ${input.query}`,
      `**Answer:** ${input.answer}`,
      `</details>`
    ].join('\n');
  }

  async publishLockCard(
    envelope: LockEnvelope,
    targetChannelId: string
  ): Promise<GitHubPrRenderedMessage> {
    const target = parseGitHubTarget(
      targetChannelId,
      this.defaultRepository,
      envelope.lockId,
      this.defaultHeadSha
    );
    const headSha = resolveHeadSha(
      target.repository,
      target.prNumber,
      envelope.lockId,
      target.headSha
    );
    const comment = this.buildLockComment(envelope, targetChannelId);
    const checkRun = this.buildCheckRunInProgress(envelope, {
      repository: target.repository,
      headSha,
      targetChannelId
    });
    const commentId = deterministicNumericId(
      `gh-comment:${target.repository}#${target.prNumber}:${envelope.lockId}`
    );
    const externalMessageId = String(commentId);

    this.published.set(externalMessageId, {
      envelope,
      repository: target.repository,
      prNumber: target.prNumber,
      commentId,
      headSha,
      comment
    });
    this.checkRuns.set(envelope.lockId, checkRun);

    if (this.transport) {
      await this.transport(comment);
      await this.transport(checkRun);
    }

    return {
      surface: 'github-pr',
      externalMessageId,
      lockId: envelope.lockId,
      repository: target.repository,
      prNumber: target.prNumber,
      commentId,
      headSha,
      comment,
      checkRun
    };
  }

  async updateCommittedCard(
    message: RenderedChannelMessage,
    commit: DecisionCommitPayload
  ): Promise<void> {
    const updatedComment = this.buildCommittedComment(message, commit);
    const completedCheckRun = this.buildCheckRunSuccess(commit);

    this.committedComments.set(message.externalMessageId, updatedComment);
    this.checkRuns.set(commit.lockId, completedCheckRun);

    if (this.transport) {
      await this.transport(updatedComment);
      await this.transport(completedCheckRun);
    }
  }

  getCheckRun(lockId: string): GitHubCheckRunPayload | undefined {
    return this.checkRuns.get(lockId);
  }

  getPublishedComment(externalMessageId: string): GitHubPrCommentPayload | undefined {
    return this.published.get(externalMessageId)?.comment;
  }

  getCommittedComment(externalMessageId: string): GitHubPrCommentUpdatePayload | undefined {
    return this.committedComments.get(externalMessageId);
  }
}
