import { createHmac, createPublicKey, timingSafeEqual, verify as cryptoVerify } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  SqliteDecisionLedger,
  TldrDecisionRuntime,
  type CommitWithHash,
  type LockEnvelope,
  type StoredLock
} from '../../core/src/index.ts';
import { DiscordComponentsAdapter } from './discord.ts';
import { GitHubPrGateAdapter, verifyGitHubSignature } from './github-pr.ts';
import { GitLabMrGateAdapter, verifyGitLabToken } from './gitlab-mr.ts';
import type { RenderedChannelMessage } from './index.ts';
import { SlackBlockKitAdapter, verifySlackSignature } from './slack.ts';
import { TelegramInlineAdapter } from './telegram.ts';

/**
 * The channel gateway is the "bot" half of TLDR channels. It:
 *  1. posts every pending decision to Slack / Telegram / Discord / GitHub PRs / GitLab MRs,
 *  2. receives the platform's signed webhook when a person clicks or comments,
 *  3. commits the decision as that person (the agent never can), and
 *  4. updates the posted cards once a decision is made anywhere.
 *
 * It shares the SQLite ledger with the MCP server and CLI, so a decision made on
 * any surface unblocks the waiting agent.
 */
export interface GatewayOptions {
  readonly runtime: TldrDecisionRuntime;
  readonly slack?: { readonly signingSecret: string; readonly botToken: string; readonly defaultChannel?: string };
  readonly telegram?: {
    readonly botToken: string;
    readonly secretToken?: string;
    readonly defaultChatId?: string;
    /** If set, only these Telegram user ids may decide. */
    readonly allowedUserIds?: readonly string[];
  };
  readonly discord?: { readonly publicKey: string; readonly botToken: string; readonly defaultChannelId?: string };
  readonly github?: { readonly webhookSecret: string; readonly token: string; readonly apiBase?: string };
  readonly gitlab?: { readonly webhookToken: string; readonly token: string; readonly baseUrl?: string };
  readonly fetchImpl?: typeof fetch;
  readonly log?: (message: string) => void;
}

export interface GatewayRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly rawBody: string;
}

export interface GatewayResponse {
  readonly status: number;
  readonly headers?: Record<string, string>;
  readonly body: string;
}

type Surface = 'slack' | 'telegram' | 'discord' | 'github' | 'gitlab';

interface Target {
  readonly surface: Surface;
  readonly target: string;
}

const json = (status: number, body: unknown): GatewayResponse => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});
const text = (status: number, body = ''): GatewayResponse => ({
  status,
  headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  body
});

/** Parses "slack:C123", "github:owner/repo#12" etc. */
export function parseNotifyTarget(raw: string): Target | undefined {
  const m = /^(slack|telegram|discord|github|gitlab):(.+)$/i.exec(raw.trim());
  if (!m) return undefined;
  const surface = (m[1] as string).toLowerCase() as Surface;
  const target = (m[2] as string).trim();
  if (surface === 'github' && !/^[\w.-]+\/[\w.-]+#\d+$/.test(target)) return undefined;
  if (surface === 'gitlab' && !/^[\w./-]+!\d+$/.test(target)) return undefined;
  return { surface, target };
}

/**
 * Parses a PR/MR comment command. Supported forms:
 *   /tldr decide <lockId> <option>
 *   /tldr choose <option>        (the newest pending decision on that PR/MR)
 *   /tldr <option>
 */
export function parseCommentCommand(body: string): { lockId?: string; option: string } | undefined {
  for (const line of body.split('\n')) {
    const t = line.trim();
    let m = /^\/tldr\s+decide\s+(lock-[A-Za-z0-9]+)\s+(\S+)/i.exec(t);
    if (m) return { lockId: m[1] as string, option: m[2] as string };
    m = /^\/tldr\s+(?:choose|pick)\s+(\S+)/i.exec(t);
    if (m) return { option: m[1] as string };
    m = /^\/tldr\s+([A-Da-d1-4])\b/.exec(t);
    if (m) return { option: m[1] as string };
  }
  return undefined;
}

/** Verifies a Discord interaction (Ed25519 over timestamp + body). */
export function verifyDiscordSignature(
  publicKeyHex: string,
  timestamp: string,
  rawBody: string,
  signatureHex: string
): boolean {
  try {
    const key = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(publicKeyHex, 'hex').toString('base64url') },
      format: 'jwk'
    });
    return cryptoVerify(null, Buffer.from(timestamp + rawBody, 'utf8'), key, Buffer.from(signatureHex, 'hex'));
  } catch {
    return false;
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

function header(headers: GatewayRequest['headers'], name: string): string {
  return headers[name.toLowerCase()] ?? '';
}

function asMessage(surface: RenderedChannelMessage['surface'], externalMessageId: string, lockId: string): RenderedChannelMessage {
  return { surface, externalMessageId, lockId };
}

export class ChannelGateway {
  private readonly runtime: TldrDecisionRuntime;
  private readonly ledger: SqliteDecisionLedger;
  private readonly opts: GatewayOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly log: (m: string) => void;
  private readonly slackAdapter = new SlackBlockKitAdapter();
  private readonly telegramAdapter = new TelegramInlineAdapter();
  private readonly discordAdapter = new DiscordComponentsAdapter();
  private readonly githubAdapter = new GitHubPrGateAdapter();
  private readonly gitlabAdapter = new GitLabMrGateAdapter();
  private syncChain: Promise<void> = Promise.resolve();

  constructor(opts: GatewayOptions) {
    this.opts = opts;
    this.runtime = opts.runtime;
    this.ledger = opts.runtime.ledger;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.log = opts.log ?? (() => {});
  }

  /** Which surfaces are configured (have credentials). */
  enabledSurfaces(): Surface[] {
    const out: Surface[] = [];
    if (this.opts.slack) out.push('slack');
    if (this.opts.telegram) out.push('telegram');
    if (this.opts.discord) out.push('discord');
    if (this.opts.github) out.push('github');
    if (this.opts.gitlab) out.push('gitlab');
    return out;
  }

  private targetsFor(lock: LockEnvelope): Target[] {
    const enabled = new Set(this.enabledSurfaces());
    const explicit = (lock.notify ?? []).map(parseNotifyTarget).filter((t): t is Target => Boolean(t));
    const targets: Target[] = explicit.length > 0 ? explicit : [];
    if (explicit.length === 0) {
      if (this.opts.slack?.defaultChannel) targets.push({ surface: 'slack', target: this.opts.slack.defaultChannel });
      if (this.opts.telegram?.defaultChatId) targets.push({ surface: 'telegram', target: this.opts.telegram.defaultChatId });
      if (this.opts.discord?.defaultChannelId) targets.push({ surface: 'discord', target: this.opts.discord.defaultChannelId });
    }
    return targets.filter((t) => enabled.has(t.surface));
  }

  // ---------------------------------------------------------------- outbound

  private async api(
    url: string,
    init: { method: string; headers: Record<string, string>; body?: unknown }
  ): Promise<Record<string, unknown>> {
    const res = await this.fetchImpl(url, {
      method: init.method,
      headers: { 'Content-Type': 'application/json', ...init.headers },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {})
    });
    const raw = await res.text();
    let data: Record<string, unknown> = {};
    try {
      data = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      data = { raw };
    }
    if (!res.ok || data.ok === false) {
      throw new Error(`${init.method} ${url.replace(/bot[^/]+/, 'bot***')} failed (${res.status}): ${raw.slice(0, 300)}`);
    }
    return data;
  }

  private slackCall(method: string, body: Record<string, unknown>) {
    return this.api(`https://slack.com/api/${method}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.opts.slack!.botToken}` },
      body
    });
  }

  private telegramCall(method: string, body: Record<string, unknown>) {
    return this.api(`https://api.telegram.org/bot${this.opts.telegram!.botToken}/${method}`, {
      method: 'POST',
      headers: {},
      body
    });
  }

  private discordCall(method: string, path: string, body?: Record<string, unknown>) {
    return this.api(`https://discord.com/api/v10${path}`, {
      method,
      headers: { Authorization: `Bot ${this.opts.discord!.botToken}` },
      ...(body ? { body } : {})
    });
  }

  private githubCall(method: string, path: string, body?: Record<string, unknown>) {
    const base = (this.opts.github!.apiBase ?? 'https://api.github.com').replace(/\/+$/, '');
    return this.api(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.opts.github!.token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'tldr-channel-gateway'
      },
      ...(body ? { body } : {})
    });
  }

  private gitlabCall(method: string, path: string, body?: Record<string, unknown>) {
    const base = (this.opts.gitlab!.baseUrl ?? 'https://gitlab.com').replace(/\/+$/, '');
    return this.api(`${base}/api/v4${path}`, {
      method,
      headers: { 'PRIVATE-TOKEN': this.opts.gitlab!.token },
      ...(body ? { body } : {})
    });
  }

  private async postCard(lock: LockEnvelope, t: Target): Promise<void> {
    const { lockId } = lock;
    switch (t.surface) {
      case 'slack': {
        const { method: _m, metadata: _md, ...payload } = this.slackAdapter.buildLockMessage(lock, t.target);
        const res = await this.slackCall('chat.postMessage', payload as unknown as Record<string, unknown>);
        this.ledger.recordChannelPost({
          lockId,
          surface: 'slack',
          target: t.target,
          externalId: String(res.ts),
          extra: { channel: String(res.channel ?? t.target) }
        });
        return;
      }
      case 'telegram': {
        const { method: _m, ...payload } = this.telegramAdapter.buildSendMessage(lock, t.target);
        const res = await this.telegramCall('sendMessage', payload as unknown as Record<string, unknown>);
        const result = res.result as { message_id?: number } | undefined;
        this.ledger.recordChannelPost({
          lockId,
          surface: 'telegram',
          target: t.target,
          externalId: String(result?.message_id ?? '')
        });
        return;
      }
      case 'discord': {
        const p = this.discordAdapter.buildLockMessage(lock, t.target);
        const res = await this.discordCall('POST', `/channels/${encodeURIComponent(t.target)}/messages`, {
          embeds: p.embeds,
          components: p.components
        });
        this.ledger.recordChannelPost({ lockId, surface: 'discord', target: t.target, externalId: String(res.id) });
        return;
      }
      case 'github': {
        const [repo, pr] = t.target.split('#') as [string, string];
        const comment = this.githubAdapter.buildLockComment(lock, t.target);
        const body =
          `${comment.body}\n\nReply with \`/tldr choose <letter>\` (for example \`/tldr choose a\`) to decide. ` +
          'Only people with write access are counted.';
        const created = await this.githubCall('POST', `/repos/${repo}/issues/${pr}/comments`, { body });
        let sha = '';
        try {
          const pull = await this.githubCall('GET', `/repos/${repo}/pulls/${pr}`);
          sha = String((pull.head as { sha?: string } | undefined)?.sha ?? '');
          if (sha) {
            await this.githubCall('POST', `/repos/${repo}/statuses/${sha}`, {
              state: 'pending',
              context: 'tldr/decision',
              description: `Waiting for a decision: ${lock.brief.title}`.slice(0, 140)
            });
          }
        } catch (err) {
          this.log(`[tldr-gateway] github status skipped: ${(err as Error).message}`);
        }
        this.ledger.recordChannelPost({
          lockId,
          surface: 'github',
          target: t.target,
          externalId: String(created.id),
          extra: { sha }
        });
        return;
      }
      case 'gitlab': {
        const [project, mr] = t.target.split('!') as [string, string];
        const enc = encodeURIComponent(project);
        const note = this.gitlabAdapter.buildMrNote(lock, t.target);
        const body = `${note.body}\n\nReply with \`/tldr choose <letter>\` (for example \`/tldr choose a\`) to decide.`;
        const created = await this.gitlabCall('POST', `/projects/${enc}/merge_requests/${mr}/notes`, { body });
        let sha = '';
        try {
          const mrData = await this.gitlabCall('GET', `/projects/${enc}/merge_requests/${mr}`);
          sha = String(mrData.sha ?? '');
          if (sha) {
            await this.gitlabCall('POST', `/projects/${enc}/statuses/${sha}`, {
              state: 'pending',
              name: 'tldr/decision',
              description: `Waiting for a decision: ${lock.brief.title}`.slice(0, 140)
            });
          }
        } catch (err) {
          this.log(`[tldr-gateway] gitlab status skipped: ${(err as Error).message}`);
        }
        this.ledger.recordChannelPost({
          lockId,
          surface: 'gitlab',
          target: t.target,
          externalId: String(created.id),
          extra: { sha }
        });
        return;
      }
    }
  }

  private async settleCard(stored: StoredLock, post: { surface: string; target: string; externalId: string; extra?: Record<string, unknown> }): Promise<void> {
    const commit = stored.commit;
    const brief = stored.envelope.brief;
    const lockId = stored.lockId;
    const cancelledText = `Dismissed without a decision: ${brief.title}`;
    switch (post.surface) {
      case 'slack': {
        const channel = String(post.extra?.channel ?? post.target);
        if (commit) {
          const { method: _m, ...payload } = this.slackAdapter.buildCommittedUpdate(asMessage('slack', post.externalId, lockId), commit, { channel, brief });
          await this.slackCall('chat.update', payload as unknown as Record<string, unknown>);
        } else {
          await this.slackCall('chat.update', { channel, ts: post.externalId, text: cancelledText, blocks: [] });
        }
        return;
      }
      case 'telegram': {
        if (commit) {
          const { method: _m, ...payload } = this.telegramAdapter.buildCommittedEdit(asMessage('telegram', post.externalId, lockId), commit, { chatId: post.target, brief });
          await this.telegramCall('editMessageText', payload as unknown as Record<string, unknown>);
        } else {
          await this.telegramCall('editMessageText', { chat_id: post.target, message_id: Number(post.externalId), text: cancelledText });
        }
        return;
      }
      case 'discord': {
        if (commit) {
          const resp = this.discordAdapter.buildCommittedUpdateResponse(asMessage('discord', post.externalId, lockId), commit, { brief });
          await this.discordCall('PATCH', `/channels/${post.target}/messages/${post.externalId}`, resp.data as unknown as Record<string, unknown>);
        } else {
          await this.discordCall('PATCH', `/channels/${post.target}/messages/${post.externalId}`, { content: cancelledText, embeds: [], components: [] });
        }
        return;
      }
      case 'github': {
        const [repo] = post.target.split('#') as [string];
        const body = commit
          ? this.githubAdapter.buildCommittedComment(asMessage('github-pr', post.externalId, lockId), commit, { repository: repo, brief }).body
          : cancelledText;
        await this.githubCall('PATCH', `/repos/${repo}/issues/comments/${post.externalId}`, { body });
        const sha = String(post.extra?.sha ?? '');
        if (sha) {
          await this.githubCall('POST', `/repos/${repo}/statuses/${sha}`, {
            state: commit ? 'success' : 'failure',
            context: 'tldr/decision',
            description: (commit ? `Decided: ${commit.chosenOption.label} by ${commit.signer}` : 'Dismissed').slice(0, 140)
          });
        }
        return;
      }
      case 'gitlab': {
        const [project, mr] = post.target.split('!') as [string, string];
        const enc = encodeURIComponent(project);
        const body = commit
          ? this.gitlabAdapter.buildCommittedMrNote(asMessage('gitlab-mr', post.externalId, lockId), commit, { projectPath: project, mergeRequestIid: Number(mr), brief }).body
          : cancelledText;
        await this.gitlabCall('PUT', `/projects/${enc}/merge_requests/${mr}/notes/${post.externalId}`, { body });
        const sha = String(post.extra?.sha ?? '');
        if (sha) {
          await this.gitlabCall('POST', `/projects/${enc}/statuses/${sha}`, {
            state: commit ? 'success' : 'failed',
            name: 'tldr/decision',
            description: (commit ? `Decided: ${commit.chosenOption.label} by ${commit.signer}` : 'Dismissed').slice(0, 140)
          });
        }
        return;
      }
    }
  }

  /** Posts new pending decisions and updates cards for decided ones. Safe to call repeatedly. */
  syncOnce(): Promise<void> {
    // Runs are serialized so two syncs never post the same card twice.
    this.syncChain = this.syncChain.then(() => this.doSync()).catch((err) => {
      this.log(`[tldr-gateway] sync error: ${(err as Error).message}`);
    });
    return this.syncChain;
  }

  private async doSync(): Promise<void> {
    {
      for (const stored of this.runtime.listPending()) {
        const posted = new Set(this.ledger.listChannelPosts(stored.lockId).map((p) => `${p.surface}:${p.target}`));
        for (const t of this.targetsFor(stored.envelope)) {
          if (posted.has(`${t.surface}:${t.target}`)) continue;
          try {
            await this.postCard(stored.envelope, t);
            this.log(`[tldr-gateway] posted ${stored.lockId} to ${t.surface}:${t.target}`);
          } catch (err) {
            // Record a failed post so we do not retry forever; the error is logged.
            this.ledger.recordChannelPost({ lockId: stored.lockId, surface: t.surface, target: t.target, externalId: '', settled: true });
            this.log(`[tldr-gateway] could not post ${stored.lockId} to ${t.surface}:${t.target}: ${(err as Error).message}`);
          }
        }
      }
      for (const post of this.ledger.listChannelPosts(undefined, true)) {
        const stored = this.ledger.getLock(post.lockId);
        if (!stored || stored.status === 'pending') continue;
        try {
          await this.settleCard(stored, post);
        } catch (err) {
          this.log(`[tldr-gateway] could not update ${post.surface} card for ${post.lockId}: ${(err as Error).message}`);
        }
        this.ledger.markChannelPostSettled(post.lockId, post.surface, post.target);
      }
    }
  }

  private async commit(lockId: string, option: string, signer: string, channel: string): Promise<CommitWithHash> {
    const commit = await this.runtime.decide(lockId, option, signer, channel);
    this.log(`[tldr-gateway] ${signer} decided ${lockId}: ${commit.chosenOption.label} (${channel})`);
    // Update every card for this lock right away (not only the one that was clicked).
    void this.syncOnce().catch(() => {});
    return commit;
  }

  // ---------------------------------------------------------------- inbound

  async handle(req: GatewayRequest): Promise<GatewayResponse> {
    if (req.method === 'GET' && req.path === '/health') {
      return json(200, { ok: true, surfaces: this.enabledSurfaces(), pending: this.runtime.listPending().length });
    }
    if (req.method !== 'POST') return text(404, 'Not found');
    try {
      switch (req.path) {
        case '/slack/interactions':
          return await this.handleSlack(req);
        case '/telegram/webhook':
          return await this.handleTelegram(req);
        case '/discord/interactions':
          return await this.handleDiscord(req);
        case '/github/webhook':
          return await this.handleGitHub(req);
        case '/gitlab/webhook':
          return await this.handleGitLab(req);
        default:
          return text(404, 'Not found');
      }
    } catch (err) {
      this.log(`[tldr-gateway] ${req.path} error: ${(err as Error).message}`);
      return text(500, 'Internal error');
    }
  }

  private async handleSlack(req: GatewayRequest): Promise<GatewayResponse> {
    const cfg = this.opts.slack;
    if (!cfg) return text(404, 'Slack not configured');
    const ok = verifySlackSignature(
      cfg.signingSecret,
      header(req.headers, 'x-slack-request-timestamp'),
      req.rawBody,
      header(req.headers, 'x-slack-signature'),
      { maxAgeSeconds: 300 }
    );
    if (!ok) return text(401, 'Bad signature');

    const payloadRaw = new URLSearchParams(req.rawBody).get('payload');
    if (!payloadRaw) return text(400, 'No payload');
    const payload = JSON.parse(payloadRaw) as {
      type?: string;
      user?: { id?: string; username?: string; name?: string };
      actions?: Array<{ action_id?: string }>;
      response_url?: string;
    };
    const action = payload.actions?.[0]?.action_id ?? '';
    const user = payload.user ?? {};
    const signer = `slack:${user.username ?? user.name ?? user.id ?? 'unknown'}`;

    const decideMatch = /^tldr_decide:(lock-[A-Za-z0-9]+):(.+)$/.exec(action);
    if (decideMatch) {
      try {
        await this.commit(decideMatch[1] as string, decideMatch[2] as string, signer, 'slack');
      } catch (err) {
        await this.slackRespond(payload.response_url, (err as Error).message);
      }
      return text(200);
    }
    const chipMatch = /^tldr_chip:(lock-[A-Za-z0-9]+):(.+)$/.exec(action);
    if (chipMatch) {
      try {
        const ans = await this.runtime.askInLock(chipMatch[1] as string, 'chip', chipMatch[2] as string);
        await this.slackRespond(payload.response_url, ans.answer);
      } catch (err) {
        await this.slackRespond(payload.response_url, (err as Error).message);
      }
      return text(200);
    }
    return text(200);
  }

  private async slackRespond(responseUrl: string | undefined, message: string): Promise<void> {
    if (!responseUrl || !/^https:\/\/hooks\.slack\.com\//.test(responseUrl)) return;
    await this.fetchImpl(responseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ response_type: 'ephemeral', replace_original: false, text: message })
    }).catch(() => undefined);
  }

  private async handleTelegram(req: GatewayRequest): Promise<GatewayResponse> {
    const cfg = this.opts.telegram;
    if (!cfg) return text(404, 'Telegram not configured');
    if (cfg.secretToken && !safeEqual(header(req.headers, 'x-telegram-bot-api-secret-token'), cfg.secretToken)) {
      return text(401, 'Bad secret');
    }
    const update = JSON.parse(req.rawBody) as {
      callback_query?: { id: string; data?: string; from?: { id?: number; username?: string; first_name?: string } };
      message?: { text?: string; chat?: { id?: number }; from?: { id?: number; username?: string } };
    };
    const cq = update.callback_query;
    if (cq?.data) {
      const fromId = String(cq.from?.id ?? '');
      if (cfg.allowedUserIds && cfg.allowedUserIds.length > 0 && !cfg.allowedUserIds.includes(fromId)) {
        await this.telegramCall('answerCallbackQuery', { callback_query_id: cq.id, text: 'You are not allowed to decide this.', show_alert: true });
        return text(200);
      }
      const signer = `telegram:${cq.from?.username ?? fromId}`;
      const [, kind, lockId, rest] = /^tldr:([dqb]):(lock-[A-Za-z0-9]+):?(.*)$/.exec(cq.data) ?? [];
      try {
        if (kind === 'd' && lockId && rest) {
          const c = await this.commit(lockId, rest.split(':')[0] as string, signer, 'telegram');
          await this.telegramCall('answerCallbackQuery', { callback_query_id: cq.id, text: `Decided: ${c.chosenOption.label}` });
        } else if (kind === 'q' && lockId && rest) {
          const ans = await this.runtime.askInLock(lockId, 'chip', rest.split(':')[0] as string);
          await this.telegramCall('answerCallbackQuery', { callback_query_id: cq.id, text: ans.answer.slice(0, 200), show_alert: true });
        } else {
          await this.telegramCall('answerCallbackQuery', { callback_query_id: cq.id });
        }
      } catch (err) {
        await this.telegramCall('answerCallbackQuery', { callback_query_id: cq.id, text: (err as Error).message.slice(0, 200), show_alert: true }).catch(() => undefined);
      }
    }
    return text(200);
  }

  private async handleDiscord(req: GatewayRequest): Promise<GatewayResponse> {
    const cfg = this.opts.discord;
    if (!cfg) return text(404, 'Discord not configured');
    const ok = verifyDiscordSignature(
      cfg.publicKey,
      header(req.headers, 'x-signature-timestamp'),
      req.rawBody,
      header(req.headers, 'x-signature-ed25519')
    );
    if (!ok) return text(401, 'Bad signature');
    const interaction = JSON.parse(req.rawBody) as {
      type: number;
      data?: { custom_id?: string };
      member?: { user?: { id?: string; username?: string } };
      user?: { id?: string; username?: string };
    };
    if (interaction.type === 1) return json(200, { type: 1 });
    if (interaction.type !== 3) return json(200, { type: 4, data: { content: 'Unsupported interaction.', flags: 64 } });

    const customId = interaction.data?.custom_id ?? '';
    const who = interaction.member?.user ?? interaction.user ?? {};
    const signer = `discord:${who.username ?? who.id ?? 'unknown'}`;
    const d = /^tldr:decide:(lock-[A-Za-z0-9]+):(.+)$/.exec(customId);
    if (d) {
      try {
        const commit = await this.commit(d[1] as string, d[2] as string, signer, 'discord');
        const stored = this.ledger.getLock(commit.lockId);
        const resp = this.discordAdapter.buildCommittedUpdateResponse(asMessage('discord', '', commit.lockId), commit, stored ? { brief: stored.envelope.brief } : undefined);
        for (const p of this.ledger.listChannelPosts(commit.lockId)) {
          if (p.surface === 'discord') this.ledger.markChannelPostSettled(p.lockId, p.surface, p.target);
        }
        return json(200, resp);
      } catch (err) {
        return json(200, { type: 4, data: { content: (err as Error).message, flags: 64 } });
      }
    }
    const c = /^tldr:chip:(lock-[A-Za-z0-9]+):(.+)$/.exec(customId);
    if (c) {
      try {
        const ans = await this.runtime.askInLock(c[1] as string, 'chip', c[2] as string);
        return json(200, { type: 4, data: { content: ans.answer.slice(0, 1900), flags: 64 } });
      } catch (err) {
        return json(200, { type: 4, data: { content: (err as Error).message, flags: 64 } });
      }
    }
    return json(200, { type: 6 });
  }

  /** Finds the newest pending lock posted on a given PR/MR target. */
  private pendingLockForTarget(surface: Surface, target: string): string | undefined {
    const pending = new Set(this.runtime.listPending().map((p) => p.lockId));
    const posts = this.ledger.listChannelPosts().filter((p) => p.surface === surface && p.target === target && pending.has(p.lockId));
    return posts.at(-1)?.lockId;
  }

  private async handleGitHub(req: GatewayRequest): Promise<GatewayResponse> {
    const cfg = this.opts.github;
    if (!cfg) return text(404, 'GitHub not configured');
    if (!verifyGitHubSignature(cfg.webhookSecret, req.rawBody, header(req.headers, 'x-hub-signature-256'))) {
      return text(401, 'Bad signature');
    }
    if (header(req.headers, 'x-github-event') !== 'issue_comment') return text(200, 'ignored');
    const ev = JSON.parse(req.rawBody) as {
      action?: string;
      comment?: { body?: string; user?: { login?: string; type?: string }; author_association?: string };
      issue?: { number?: number; pull_request?: unknown };
      repository?: { full_name?: string };
    };
    if (ev.action !== 'created' || !ev.issue?.pull_request || ev.comment?.user?.type === 'Bot') return text(200, 'ignored');
    const cmd = parseCommentCommand(ev.comment?.body ?? '');
    if (!cmd) return text(200, 'ignored');
    const assoc = ev.comment?.author_association ?? '';
    if (!['OWNER', 'MEMBER', 'COLLABORATOR'].includes(assoc)) return text(200, 'commenter cannot decide');
    const target = `${ev.repository?.full_name}#${ev.issue.number}`;
    const lockId = cmd.lockId ?? this.pendingLockForTarget('github', target);
    if (!lockId) return text(200, 'no pending decision');
    await this.commit(lockId, cmd.option, `github:${ev.comment?.user?.login ?? 'unknown'}`, 'github-pr');
    return text(200, 'decided');
  }

  private async handleGitLab(req: GatewayRequest): Promise<GatewayResponse> {
    const cfg = this.opts.gitlab;
    if (!cfg) return text(404, 'GitLab not configured');
    if (!verifyGitLabToken(cfg.webhookToken, header(req.headers, 'x-gitlab-token'))) {
      return text(401, 'Bad token');
    }
    const ev = JSON.parse(req.rawBody) as {
      object_kind?: string;
      user?: { username?: string };
      project?: { path_with_namespace?: string };
      object_attributes?: { note?: string; noteable_type?: string };
      merge_request?: { iid?: number };
    };
    if (ev.object_kind !== 'note' || ev.object_attributes?.noteable_type !== 'MergeRequest') return text(200, 'ignored');
    const cmd = parseCommentCommand(ev.object_attributes?.note ?? '');
    if (!cmd) return text(200, 'ignored');
    const project = ev.project?.path_with_namespace ?? '';
    const target = `${project}!${ev.merge_request?.iid}`;
    const lockId = cmd.lockId ?? this.pendingLockForTarget('gitlab', target);
    if (!lockId) return text(200, 'no pending decision');
    // Check the commenter can push to the project (Developer = 30 or higher).
    try {
      const members = await this.gitlabCall('GET', `/projects/${encodeURIComponent(project)}/members/all?query=${encodeURIComponent(ev.user?.username ?? '')}`);
      const list = (Array.isArray(members) ? members : Object.values(members)) as Array<{ username?: string; access_level?: number }>;
      const me = list.find((m) => m.username === ev.user?.username);
      if (!me || (me.access_level ?? 0) < 30) return text(200, 'commenter cannot decide');
    } catch {
      return text(200, 'could not verify commenter');
    }
    await this.commit(lockId, cmd.option, `gitlab:${ev.user?.username ?? 'unknown'}`, 'gitlab-mr');
    return text(200, 'decided');
  }

  // ---------------------------------------------------------------- server

  async listen(port = 8787, host = '127.0.0.1', pollMs = 2000): Promise<{ server: Server; url: string; close(): Promise<void> }> {
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.byteLength;
        if (size <= 1024 * 1024) chunks.push(c);
      });
      req.on('end', () => {
        const headers: Record<string, string | undefined> = {};
        for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(',') : v;
        const path = new URL(req.url ?? '/', 'http://x').pathname;
        this.handle({ method: req.method ?? 'GET', path, headers, rawBody: Buffer.concat(chunks).toString('utf8') })
          .then((out) => {
            res.writeHead(out.status, out.headers ?? {});
            res.end(out.body);
          })
          .catch(() => {
            res.writeHead(500);
            res.end();
          });
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve());
    });
    const timer = setInterval(() => {
      void this.syncOnce().catch((err) => this.log(`[tldr-gateway] sync error: ${(err as Error).message}`));
    }, pollMs);
    void this.syncOnce();
    const addr = server.address() as AddressInfo;
    return {
      server,
      url: `http://${host}:${addr.port}`,
      close: () =>
        new Promise<void>((resolve) => {
          clearInterval(timer);
          server.close(() => resolve());
        })
    };
  }
}

/** Builds gateway options from environment variables (see packages/channels/README.md). */
export function gatewayOptionsFromEnv(env: Record<string, string | undefined>, runtime: TldrDecisionRuntime): GatewayOptions {
  const list = (v?: string) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);
  const allowed = list(env.TLDR_TELEGRAM_ALLOWED_USER_IDS);
  return {
    runtime,
    ...(env.TLDR_SLACK_SIGNING_SECRET && env.TLDR_SLACK_BOT_TOKEN
      ? {
          slack: {
            signingSecret: env.TLDR_SLACK_SIGNING_SECRET,
            botToken: env.TLDR_SLACK_BOT_TOKEN,
            ...(env.TLDR_SLACK_CHANNEL ? { defaultChannel: env.TLDR_SLACK_CHANNEL } : {})
          }
        }
      : {}),
    ...(env.TLDR_TELEGRAM_BOT_TOKEN
      ? {
          telegram: {
            botToken: env.TLDR_TELEGRAM_BOT_TOKEN,
            ...(env.TLDR_TELEGRAM_SECRET_TOKEN ? { secretToken: env.TLDR_TELEGRAM_SECRET_TOKEN } : {}),
            ...(env.TLDR_TELEGRAM_CHAT_ID ? { defaultChatId: env.TLDR_TELEGRAM_CHAT_ID } : {}),
            ...(allowed ? { allowedUserIds: allowed } : {})
          }
        }
      : {}),
    ...(env.TLDR_DISCORD_PUBLIC_KEY && env.TLDR_DISCORD_BOT_TOKEN
      ? {
          discord: {
            publicKey: env.TLDR_DISCORD_PUBLIC_KEY,
            botToken: env.TLDR_DISCORD_BOT_TOKEN,
            ...(env.TLDR_DISCORD_CHANNEL_ID ? { defaultChannelId: env.TLDR_DISCORD_CHANNEL_ID } : {})
          }
        }
      : {}),
    ...(env.TLDR_GITHUB_WEBHOOK_SECRET && env.TLDR_GITHUB_TOKEN
      ? { github: { webhookSecret: env.TLDR_GITHUB_WEBHOOK_SECRET, token: env.TLDR_GITHUB_TOKEN } }
      : {}),
    ...(env.TLDR_GITLAB_WEBHOOK_TOKEN && env.TLDR_GITLAB_TOKEN
      ? {
          gitlab: {
            webhookToken: env.TLDR_GITLAB_WEBHOOK_TOKEN,
            token: env.TLDR_GITLAB_TOKEN,
            ...(env.TLDR_GITLAB_URL ? { baseUrl: env.TLDR_GITLAB_URL } : {})
          }
        }
      : {})
  };
}

/** Entry point for `tldr channels serve`. */
export async function runChannelGateway(opts: {
  dbPath: string;
  workspace: string;
  port: number;
  host: string;
  env: Record<string, string | undefined>;
  log: (m: string) => void;
}): Promise<void> {
  const ledger = new SqliteDecisionLedger(opts.dbPath);
  const runtime = new TldrDecisionRuntime({ ledger, workspace: opts.workspace });
  const gateway = new ChannelGateway({ ...gatewayOptionsFromEnv(opts.env, runtime), log: opts.log });
  const surfaces = gateway.enabledSurfaces();
  if (surfaces.length === 0) {
    opts.log('No channel is configured. Set e.g. TLDR_SLACK_BOT_TOKEN + TLDR_SLACK_SIGNING_SECRET + TLDR_SLACK_CHANNEL. See packages/channels/README.md.');
  }
  const handle = await gateway.listen(opts.port, opts.host);
  opts.log(`[tldr-gateway] listening on ${handle.url} for ${surfaces.join(', ') || 'no surfaces'} (ledger ${opts.dbPath}, workspace ${opts.workspace})`);
  opts.log('[tldr-gateway] webhook paths: /slack/interactions /telegram/webhook /discord/interactions /github/webhook /gitlab/webhook');
  await new Promise<void>((resolve) => {
    const stop = () => {
      handle.close().finally(() => {
        ledger.close();
        resolve();
      });
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
}
