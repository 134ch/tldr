import { createHash, timingSafeEqual } from 'node:crypto';
import type {
  DecisionBrief,
  DecisionCommitPayload,
  EphemeralQueryMode,
  LockEnvelope
} from '../../core/src/index.ts';
import type { ChannelDecisionAdapter, RenderedChannelMessage } from './index.ts';
import { deterministicHex, deterministicNumericId } from './shared.ts';

export type GitLabPipelineStatusState =
  | 'pending'
  | 'running'
  | 'success'
  | 'failed'
  | 'canceled';

export interface GitLabMrNotePayload {
  readonly method: 'POST';
  readonly path: string;
  readonly projectPath: string;
  readonly mergeRequestIid: number;
  readonly lockId: string;
  readonly body: string;
}

export interface GitLabMrNoteUpdatePayload {
  readonly method: 'PUT';
  readonly path: string;
  readonly projectPath: string;
  readonly mergeRequestIid: number;
  readonly noteId: number;
  readonly lockId: string;
  readonly body: string;
}

export interface GitLabPipelineStatusPayload {
  readonly method: 'POST';
  readonly path: string;
  readonly projectPath: string;
  readonly sha: string;
  readonly state: GitLabPipelineStatusState;
  readonly name: 'tldr/decision';
  readonly context: 'tldr/decision';
  readonly description: string;
  readonly target_url?: string;
}

export interface GitLabEphemeralNotePayload {
  readonly method: 'POST';
  readonly path: string;
  readonly lockId: string;
  readonly ephemeral: true;
  readonly sideQueriesLeakedToMainAgent: 0;
  readonly body: string;
}

export interface GitLabMrRenderedMessage extends RenderedChannelMessage {
  readonly surface: 'gitlab-mr';
  readonly projectPath: string;
  readonly mergeRequestIid: number;
  readonly noteId: number;
  readonly sha: string;
  readonly note: GitLabMrNotePayload;
  readonly pipelineStatus: GitLabPipelineStatusPayload;
}

export interface GitLabMrAdapterOptions {
  readonly defaultProjectPath?: string;
  readonly defaultSha?: string;
  readonly targetBaseUrl?: string;
  readonly transport?: (
    payload:
      | GitLabMrNotePayload
      | GitLabMrNoteUpdatePayload
      | GitLabPipelineStatusPayload
  ) => Promise<void> | void;
}

interface GitLabMrPublishedRecord {
  readonly envelope: LockEnvelope;
  readonly projectPath: string;
  readonly mergeRequestIid: number;
  readonly noteId: number;
  readonly sha: string;
  readonly note: GitLabMrNotePayload;
}

interface ParsedGitLabTarget {
  readonly projectPath: string;
  readonly mergeRequestIid: number;
  readonly sha: string | undefined;
}

/**
 * Verifies GitLab's `X-Gitlab-Token` webhook secret using SHA-256 normalization
 * and `crypto.timingSafeEqual` so token lengths are not leaked by timing.
 */
export function verifyGitLabToken(expectedToken: string, headerToken: string): boolean {
  if (!expectedToken || !headerToken) {
    return false;
  }
  const expectedDigest = createHash('sha256').update(expectedToken, 'utf8').digest();
  const providedDigest = createHash('sha256').update(headerToken, 'utf8').digest();
  return timingSafeEqual(expectedDigest, providedDigest);
}

function parseGitLabTarget(
  targetChannelId: string,
  defaultProjectPath: string,
  lockId: string,
  defaultSha?: string
): ParsedGitLabTarget {
  let remaining = targetChannelId.trim();
  let explicitSha: string | undefined = defaultSha;

  const atIndex = remaining.indexOf('@');
  if (atIndex !== -1) {
    const maybeSha = remaining.slice(atIndex + 1).trim();
    if (maybeSha.length > 0) {
      explicitSha = maybeSha;
    }
    remaining = remaining.slice(0, atIndex).trim();
  }

  let projectPath = defaultProjectPath;
  let mrPart = remaining;

  const bangIndex = remaining.indexOf('!');
  if (bangIndex !== -1) {
    const maybeProject = remaining.slice(0, bangIndex).trim();
    if (maybeProject.length > 0) {
      projectPath = maybeProject;
    }
    mrPart = remaining.slice(bangIndex + 1).trim();
  }

  const digitMatch = /\d+/.exec(mrPart);
  const mergeRequestIid = digitMatch
    ? Number.parseInt(digitMatch[0], 10)
    : deterministicNumericId(`gl-mr:${targetChannelId}:${lockId}`, 1, 9_999);

  return {
    projectPath,
    mergeRequestIid,
    sha: explicitSha
  };
}

function resolveCommitSha(
  projectPath: string,
  mergeRequestIid: number,
  lockId: string,
  explicitSha?: string
): string {
  if (explicitSha && explicitSha.length > 0) {
    return explicitSha;
  }
  return deterministicHex(`gl-sha:${projectPath}!${mergeRequestIid}:${lockId}`, 40);
}

export class GitLabMrGateAdapter implements ChannelDecisionAdapter {
  readonly surface = 'gitlab-mr' as const;
  private readonly defaultProjectPath: string;
  private readonly defaultSha: string | undefined;
  private readonly targetBaseUrl: string | undefined;
  private readonly transport:
    | ((
        payload:
          | GitLabMrNotePayload
          | GitLabMrNoteUpdatePayload
          | GitLabPipelineStatusPayload
      ) => Promise<void> | void)
    | undefined;
  private readonly published = new Map<string, GitLabMrPublishedRecord>();
  private readonly committedNotes = new Map<string, GitLabMrNoteUpdatePayload>();
  private readonly pipelineStatuses = new Map<string, GitLabPipelineStatusPayload>();

  constructor(options?: GitLabMrAdapterOptions) {
    this.defaultProjectPath = options?.defaultProjectPath ?? '134ch/tldr';
    this.defaultSha = options?.defaultSha;
    this.targetBaseUrl = options?.targetBaseUrl;
    this.transport = options?.transport;
  }

  buildMrNote(envelope: LockEnvelope, targetChannelId: string): GitLabMrNotePayload {
    const target = parseGitLabTarget(
      targetChannelId,
      this.defaultProjectPath,
      envelope.lockId,
      this.defaultSha
    );
    const encodedProject = encodeURIComponent(target.projectPath);
    const { brief, lockId, stage, agentRunId, precedentMatch } = envelope;

    const optionRows = brief.options
      .map((opt, idx) => {
        const letter = String.fromCharCode(65 + idx);
        const badges: string[] = [];
        if (opt.recommended) badges.push('**Recommended**');
        if (opt.reversible !== undefined) {
          badges.push(opt.reversible ? 'Reversible' : 'Irreversible');
        }
        const badgeStr = badges.length > 0 ? ` (${badges.join(' · ')})` : '';
        return `| \`${letter}\` | **${opt.label}**${badgeStr} | ${opt.summary} | \`/tldr decide ${lockId} ${opt.id}\` |`;
      })
      .join('\n');

    const lines = [
      `<!-- tldr-lock:${lockId} -->`,
      `### TLDR Decision Lock · ${brief.title}`,
      '',
      `- **Lock ID:** \`${lockId}\` · **Decision:** \`${brief.decisionId}\` · **Stage:** \`${stage}\` · **Run:** \`${agentRunId}\``,
      `- **Pipeline Gate:** \`tldr/decision\` (\`pending\`)`,
      '',
      brief.lines.map((line) => `> ${line}`).join('\n'),
      '',
      '| Choice | Option | Summary | Command |',
      '| :--- | :--- | :--- | :--- |',
      optionRows
    ];

    if (precedentMatch) {
      const pct = Math.round(precedentMatch.similarityScore * 100);
      lines.push(
        '',
        `> **Precedent (${pct}% match):** ${precedentMatch.summary} (by \`${precedentMatch.committedBy}\`)`
      );
    }

    if (brief.chips.length > 0) {
      lines.push(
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
      path: `/projects/${encodedProject}/merge_requests/${target.mergeRequestIid}/notes`,
      projectPath: target.projectPath,
      mergeRequestIid: target.mergeRequestIid,
      lockId,
      body: lines.join('\n')
    };
  }

  buildPipelineStatusPending(
    envelope: LockEnvelope,
    options?: { readonly projectPath?: string; readonly sha?: string; readonly targetChannelId?: string }
  ): GitLabPipelineStatusPayload {
    const parsed = options?.targetChannelId
      ? parseGitLabTarget(
          options.targetChannelId,
          options.projectPath ?? this.defaultProjectPath,
          envelope.lockId,
          options.sha ?? this.defaultSha
        )
      : {
          projectPath: options?.projectPath ?? this.defaultProjectPath,
          mergeRequestIid: 1,
          sha: options?.sha ?? this.defaultSha
        };
    const sha = resolveCommitSha(
      parsed.projectPath,
      parsed.mergeRequestIid,
      envelope.lockId,
      parsed.sha
    );
    const encodedProject = encodeURIComponent(parsed.projectPath);

    return {
      method: 'POST',
      path: `/projects/${encodedProject}/statuses/${sha}`,
      projectPath: parsed.projectPath,
      sha,
      state: 'pending',
      name: 'tldr/decision',
      context: 'tldr/decision',
      description: `Waiting for human decision on lock ${envelope.lockId} (${envelope.brief.title})`,
      ...(this.targetBaseUrl !== undefined
        ? { target_url: `${this.targetBaseUrl}/locks/${envelope.lockId}` }
        : {})
    };
  }

  buildPipelineStatusSuccess(
    commit: DecisionCommitPayload,
    options?: {
      readonly projectPath?: string;
      readonly sha?: string;
      readonly brief?: DecisionBrief;
      readonly chosenLabel?: string;
    }
  ): GitLabPipelineStatusPayload {
    const record = Array.from(this.published.values()).find(
      (item) => item.envelope.lockId === commit.lockId
    );
    const projectPath = options?.projectPath ?? record?.projectPath ?? this.defaultProjectPath;
    const sha = resolveCommitSha(
      projectPath,
      record?.mergeRequestIid ?? 1,
      commit.lockId,
      options?.sha ?? record?.sha
    );
    const brief = options?.brief ?? record?.envelope.brief;
    const chosenOption = brief?.options.find((opt) => opt.id === commit.selectedOptionId);
    const chosenLabel =
      options?.chosenLabel ?? (chosenOption ? chosenOption.label : commit.selectedOptionId);
    const encodedProject = encodeURIComponent(projectPath);

    return {
      method: 'POST',
      path: `/projects/${encodedProject}/statuses/${sha}`,
      projectPath,
      sha,
      state: 'success',
      name: 'tldr/decision',
      context: 'tldr/decision',
      description: `Committed ${chosenLabel} by ${commit.signer} (${commit.lockId})`,
      ...(this.targetBaseUrl !== undefined
        ? { target_url: `${this.targetBaseUrl}/locks/${commit.lockId}` }
        : {})
    };
  }

  buildCommittedMrNote(
    message: RenderedChannelMessage,
    commit: DecisionCommitPayload,
    options?: {
      readonly projectPath?: string;
      readonly mergeRequestIid?: number;
      readonly brief?: DecisionBrief;
      readonly chosenLabel?: string;
    }
  ): GitLabMrNoteUpdatePayload {
    const record = this.published.get(message.externalMessageId);
    const projectPath = options?.projectPath ?? record?.projectPath ?? this.defaultProjectPath;
    const mergeRequestIid = options?.mergeRequestIid ?? record?.mergeRequestIid ?? 1;
    const parsedNoteId = Number.parseInt(message.externalMessageId, 10);
    const noteId =
      record?.noteId ??
      (Number.isFinite(parsedNoteId)
        ? parsedNoteId
        : deterministicNumericId(`gl-note:${commit.lockId}`));
    const brief = options?.brief ?? record?.envelope.brief;
    const chosenOption = brief?.options.find((opt) => opt.id === commit.selectedOptionId);
    const chosenLabel =
      options?.chosenLabel ??
      (chosenOption ? `${chosenOption.label} (\`${commit.selectedOptionId}\`)` : `\`${commit.selectedOptionId}\``);
    const encodedProject = encodeURIComponent(projectPath);

    const lines = [
      `<!-- tldr-lock:${commit.lockId} -->`,
      `### ✓ TLDR Decision Committed${brief ? ` · ${brief.title}` : ''}`,
      '',
      `- **Selected Option:** ${chosenLabel}`,
      `- **Signer:** \`${commit.signer}\` via \`${commit.channel}\``,
      `- **Committed At:** \`${commit.committedAtIso}\``,
      `- **Pipeline Gate:** \`tldr/decision\` -> \`success\``
    ];
    if (commit.visualAttachmentSha256) {
      lines.push(`- **Visual Attachment SHA-256:** \`${commit.visualAttachmentSha256}\``);
    }

    return {
      method: 'PUT',
      path: `/projects/${encodedProject}/merge_requests/${mergeRequestIid}/notes/${noteId}`,
      projectPath,
      mergeRequestIid,
      noteId,
      lockId: commit.lockId,
      body: lines.join('\n')
    };
  }

  buildEphemeralNote(input: {
    readonly targetChannelId: string;
    readonly lockId: string;
    readonly query: string;
    readonly answer: string;
    readonly mode?: EphemeralQueryMode;
    readonly discussionId?: string;
  }): GitLabEphemeralNotePayload {
    const target = parseGitLabTarget(
      input.targetChannelId,
      this.defaultProjectPath,
      input.lockId,
      this.defaultSha
    );
    const encodedProject = encodeURIComponent(target.projectPath);
    const basePath = input.discussionId
      ? `/projects/${encodedProject}/merge_requests/${target.mergeRequestIid}/discussions/${input.discussionId}/notes`
      : `/projects/${encodedProject}/merge_requests/${target.mergeRequestIid}/notes`;

    return {
      method: 'POST',
      path: basePath,
      lockId: input.lockId,
      ephemeral: true,
      sideQueriesLeakedToMainAgent: 0,
      body: [
        `<details>`,
        `<summary>TLDR Ephemeral Inquiry (${input.mode ?? 'chip'}) · Lock ${input.lockId} · 0 leaked to main agent</summary>`,
        '',
        `**Query:** ${input.query}`,
        `**Answer:** ${input.answer}`,
        `</details>`
      ].join('\n')
    };
  }

  async publishLockCard(
    envelope: LockEnvelope,
    targetChannelId: string
  ): Promise<GitLabMrRenderedMessage> {
    const target = parseGitLabTarget(
      targetChannelId,
      this.defaultProjectPath,
      envelope.lockId,
      this.defaultSha
    );
    const sha = resolveCommitSha(
      target.projectPath,
      target.mergeRequestIid,
      envelope.lockId,
      target.sha
    );
    const note = this.buildMrNote(envelope, targetChannelId);
    const pipelineStatus = this.buildPipelineStatusPending(envelope, {
      projectPath: target.projectPath,
      sha,
      targetChannelId
    });
    const noteId = deterministicNumericId(
      `gl-note:${target.projectPath}!${target.mergeRequestIid}:${envelope.lockId}`
    );
    const externalMessageId = String(noteId);

    this.published.set(externalMessageId, {
      envelope,
      projectPath: target.projectPath,
      mergeRequestIid: target.mergeRequestIid,
      noteId,
      sha,
      note
    });
    this.pipelineStatuses.set(envelope.lockId, pipelineStatus);

    if (this.transport) {
      await this.transport(note);
      await this.transport(pipelineStatus);
    }

    return {
      surface: 'gitlab-mr',
      externalMessageId,
      lockId: envelope.lockId,
      projectPath: target.projectPath,
      mergeRequestIid: target.mergeRequestIid,
      noteId,
      sha,
      note,
      pipelineStatus
    };
  }

  async updateCommittedCard(
    message: RenderedChannelMessage,
    commit: DecisionCommitPayload
  ): Promise<void> {
    const updatedNote = this.buildCommittedMrNote(message, commit);
    const successStatus = this.buildPipelineStatusSuccess(commit);

    this.committedNotes.set(message.externalMessageId, updatedNote);
    this.pipelineStatuses.set(commit.lockId, successStatus);

    if (this.transport) {
      await this.transport(updatedNote);
      await this.transport(successStatus);
    }
  }

  getPipelineStatus(lockId: string): GitLabPipelineStatusPayload | undefined {
    return this.pipelineStatuses.get(lockId);
  }

  getPublishedNote(externalMessageId: string): GitLabMrNotePayload | undefined {
    return this.published.get(externalMessageId)?.note;
  }

  getCommittedNote(externalMessageId: string): GitLabMrNoteUpdatePayload | undefined {
    return this.committedNotes.get(externalMessageId);
  }
}
