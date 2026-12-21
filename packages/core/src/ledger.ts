import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  CommitWithHash,
  LockEnvelope,
  DecisionBrief,
  DecisionCommitPayload,
  LedgerDecisionRecord,
  LedgerPrecedent,
} from './index.ts';

import { homedir } from 'node:os';
import { join as joinPath } from 'node:path';

/**
 * Where the CLI and the MCP server keep decisions when no --db is given.
 * One file per person, so a lock made by the MCP server shows up in `tldr pending`.
 * Override with TLDR_DB.
 */
export function defaultLedgerPath(): string {
  return process.env.TLDR_DB?.trim() || joinPath(homedir(), '.tldr', 'ledger.sqlite');
}


const STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'to',
  'of',
  'and',
  'or',
  'in',
  'on',
  'at',
  'for',
  'with',
  'by',
  'from',
  'as',
  'it',
  'its',
  'this',
  'that',
  'we',
  'our',
  'you',
  'your',
  'should',
  'can',
  'could',
  'would',
  'will',
  'do',
  'does',
  'did',
  'have',
  'has',
  'had',
  'not',
  'no',
  'but',
  'if',
  'then',
  'than',
  'into',
  'about',
]);

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stemToken(token: string): string {
  if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith('ed')) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith('es')) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) {
    return token.slice(0, -1);
  }
  return token;
}

function vectorizeText(text: string): Map<string, number> {
  const norm = normalizeText(text);
  const vec = new Map<string, number>();
  if (!norm) return vec;

  const rawWords = norm.split(' ').filter(Boolean);
  const contentWords = rawWords.filter((w) => !STOPWORDS.has(w)).map(stemToken);
  const words = contentWords.length > 0 ? contentWords : rawWords;

  for (const word of words) {
    const key = `w:${word}`;
    vec.set(key, (vec.get(key) ?? 0) + 1.5);
  }

  const joined = words.join(' ');
  if (joined.length >= 3) {
    for (let i = 0; i <= joined.length - 3; i += 1) {
      const gram = joined.slice(i, i + 3);
      if (gram.trim().length < 2) continue;
      const key = `g:${gram}`;
      vec.set(key, (vec.get(key) ?? 0) + 1.0);
    }
  } else if (joined.length > 0) {
    vec.set(`g:${joined}`, 1.0);
  }

  return vec;
}

function cosineSimilarity(
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>
): number {
  let dot = 0;
  let magA = 0;
  let magB = 0;

  for (const val of a.values()) magA += val * val;
  for (const val of b.values()) magB += val * val;
  if (magA === 0 || magB === 0) return 0;

  for (const [key, valA] of a.entries()) {
    const valB = b.get(key);
    if (valB !== undefined) {
      dot += valA * valB;
    }
  }

  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

/**
 * SQLite-backed Semantic Decision Ledger using Node 22 built-in `node:sqlite`.
 * Stores committed decision records per workspace, matches semantic precedents
 * using normalized word + char-3gram cosine similarity, and supports GDPR Art. 17 erasure.
 */
export type LockStatus = 'pending' | 'committed' | 'cancelled';

export interface StoredLock {
  readonly lockId: string;
  readonly workspace: string;
  readonly envelope: LockEnvelope;
  readonly sourceText?: string;
  readonly approvalTokenHash: string;
  readonly status: LockStatus;
  readonly commit?: CommitWithHash;
  readonly createdAtIso: string;
  readonly decidedAtIso?: string;
}

function rowToStoredLock(row: Record<string, unknown>): StoredLock {
  return {
    lockId: String(row.lock_id),
    workspace: String(row.workspace),
    envelope: JSON.parse(String(row.envelope_json)) as LockEnvelope,
    ...(row.source_text != null ? { sourceText: String(row.source_text) } : {}),
    approvalTokenHash: String(row.approval_token_hash),
    status: String(row.status) as LockStatus,
    ...(row.commit_json != null ? { commit: JSON.parse(String(row.commit_json)) as CommitWithHash } : {}),
    createdAtIso: String(row.created_at_iso),
    ...(row.decided_at_iso != null ? { decidedAtIso: String(row.decided_at_iso) } : {}),
  };
}

export interface ChannelPost {
  readonly lockId: string;
  readonly surface: string;
  readonly target: string;
  readonly externalId: string;
  readonly extra?: Record<string, unknown>;
  readonly settled?: boolean;
}

export class SqliteDecisionLedger {
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(dbPath = ':memory:') {
    if (dbPath !== ':memory:' && !dbPath.startsWith('file:') && dbPath.trim() !== '') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    // Several processes (MCP server, CLI, channel gateway) may share one ledger file.
    this.db.exec('PRAGMA busy_timeout = 5000;');
    if (dbPath !== ':memory:' && dbPath.trim() !== '') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS decisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_sha256 TEXT NOT NULL,
        workspace TEXT NOT NULL,
        lock_id TEXT NOT NULL,
        decision_id TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        search_text TEXT NOT NULL,
        selected_option_id TEXT NOT NULL,
        selected_option_label TEXT NOT NULL,
        signer TEXT NOT NULL,
        channel TEXT NOT NULL,
        visual_attachment_sha256 TEXT,
        brief_json TEXT NOT NULL,
        commit_json TEXT NOT NULL,
        committed_at_iso TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_decisions_workspace ON decisions(workspace);
      CREATE INDEX IF NOT EXISTS idx_decisions_sha ON decisions(ledger_sha256);
      CREATE TABLE IF NOT EXISTS locks (
        lock_id TEXT PRIMARY KEY,
        workspace TEXT NOT NULL,
        envelope_json TEXT NOT NULL,
        source_text TEXT,
        approval_token_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        commit_json TEXT,
        created_at_iso TEXT NOT NULL,
        decided_at_iso TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_locks_workspace_status ON locks(workspace, status);
      CREATE TABLE IF NOT EXISTS channel_posts (
        lock_id TEXT NOT NULL,
        surface TEXT NOT NULL,
        target TEXT NOT NULL,
        external_id TEXT NOT NULL,
        extra_json TEXT,
        settled INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (lock_id, surface, target)
      );
    `);
  }

  recordCommit(
    commit: DecisionCommitPayload,
    brief: DecisionBrief,
    workspace = 'default'
  ): string {
    this.assertOpen();
    const chosenOption = brief.options.find((opt) => opt.id === commit.selectedOptionId);
    const selectedOptionLabel = chosenOption?.label ?? commit.selectedOptionId;
    const summary = `${brief.title}: chose "${selectedOptionLabel}" (${chosenOption?.summary ?? brief.lines[0]})`;
    const searchText = `${brief.title} ${brief.lines.join(' ')} ${selectedOptionLabel} ${chosenOption?.summary ?? ''}`.trim();

    const canonical = JSON.stringify({
      workspace,
      lockId: commit.lockId,
      decisionId: commit.decisionId,
      selectedOptionId: commit.selectedOptionId,
      signer: commit.signer,
      channel: commit.channel,
      visualAttachmentSha256: commit.visualAttachmentSha256 ?? null,
      committedAtIso: commit.committedAtIso,
      title: brief.title,
    });
    const ledgerSha256 = createHash('sha256').update(canonical).digest('hex').slice(0, 12);

    this.db
      .prepare(
        `INSERT INTO decisions (
          ledger_sha256,
          workspace,
          lock_id,
          decision_id,
          title,
          summary,
          search_text,
          selected_option_id,
          selected_option_label,
          signer,
          channel,
          visual_attachment_sha256,
          brief_json,
          commit_json,
          committed_at_iso
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ledgerSha256,
        workspace,
        commit.lockId,
        commit.decisionId,
        brief.title,
        summary,
        searchText,
        commit.selectedOptionId,
        selectedOptionLabel,
        commit.signer,
        commit.channel,
        commit.visualAttachmentSha256 ?? null,
        JSON.stringify(brief),
        JSON.stringify(commit),
        commit.committedAtIso
      );

    return ledgerSha256;
  }

  findPrecedent(
    queryText: string,
    threshold = 0.55,
    workspace = 'default'
  ): LedgerPrecedent | undefined {
    this.assertOpen();
    const queryVec = vectorizeText(queryText);
    if (queryVec.size === 0) return undefined;

    const rows = this.db
      .prepare(
        `SELECT ledger_sha256, title, summary, search_text, signer, committed_at_iso
         FROM decisions
         WHERE workspace = ?
         ORDER BY id DESC`
      )
      .all(workspace) as Array<Record<string, unknown>>;

    let bestPrecedent: LedgerPrecedent | undefined;
    let bestScore = -1;

    for (const row of rows) {
      const title = String(row['title'] ?? '');
      const searchText = String(row['search_text'] ?? '');
      const titleScore = cosineSimilarity(queryVec, vectorizeText(title));
      const fullScore = cosineSimilarity(queryVec, vectorizeText(searchText));
      const score = Math.max(titleScore, fullScore);

      if (score >= threshold && score > bestScore) {
        bestScore = score;
        bestPrecedent = {
          precedentId: String(row['ledger_sha256'] ?? ''),
          summary: String(row['summary'] ?? ''),
          committedBy: String(row['signer'] ?? ''),
          committedAtIso: String(row['committed_at_iso'] ?? ''),
          similarityScore: Number(score.toFixed(4)),
        };
      }
    }

    return bestPrecedent;
  }

  listDecisions(workspace?: string): LedgerDecisionRecord[] {
    this.assertOpen();
    const rows =
      workspace !== undefined
        ? (this.db
            .prepare(
              `SELECT ledger_sha256, workspace, lock_id, decision_id, title, summary,
                      selected_option_id, selected_option_label, signer, channel,
                      visual_attachment_sha256, brief_json, commit_json, committed_at_iso
               FROM decisions
               WHERE workspace = ?
               ORDER BY id DESC`
            )
            .all(workspace) as Array<Record<string, unknown>>)
        : (this.db
            .prepare(
              `SELECT ledger_sha256, workspace, lock_id, decision_id, title, summary,
                      selected_option_id, selected_option_label, signer, channel,
                      visual_attachment_sha256, brief_json, commit_json, committed_at_iso
               FROM decisions
               ORDER BY id DESC`
            )
            .all() as Array<Record<string, unknown>>);

    return rows.map((row): LedgerDecisionRecord => {
      const visualSha = row['visual_attachment_sha256'];
      const brief = JSON.parse(String(row['brief_json'] ?? '{}')) as DecisionBrief;
      const commit = JSON.parse(String(row['commit_json'] ?? '{}')) as DecisionCommitPayload;
      return {
        ledgerSha256: String(row['ledger_sha256'] ?? ''),
        workspace: String(row['workspace'] ?? ''),
        lockId: String(row['lock_id'] ?? ''),
        decisionId: String(row['decision_id'] ?? ''),
        title: String(row['title'] ?? ''),
        summary: String(row['summary'] ?? ''),
        selectedOptionId: String(row['selected_option_id'] ?? ''),
        selectedOptionLabel: String(row['selected_option_label'] ?? ''),
        signer: String(row['signer'] ?? ''),
        channel: String(row['channel'] ?? ''),
        ...(typeof visualSha === 'string' && visualSha.length > 0
          ? { visualAttachmentSha256: visualSha }
          : {}),
        committedAtIso: String(row['committed_at_iso'] ?? ''),
        brief,
        commit,
      };
    });
  }

  exportWorkspaceJson(workspace = 'default'): string {
    const decisions = this.listDecisions(workspace);
    return JSON.stringify(
      {
        workspace,
        exportedAtIso: new Date().toISOString(),
        count: decisions.length,
        decisions,
      },
      null,
      2
    );
  }

  /** Persists a pending lock so any process sharing this ledger (CLI, channel gateway, MCP) can see and approve it. */
  saveLock(
    envelope: LockEnvelope,
    workspace: string,
    approvalTokenHash: string,
    sourceText?: string
  ): void {
    this.assertOpen();
    this.db
      .prepare(
        `INSERT INTO locks (lock_id, workspace, envelope_json, source_text, approval_token_hash, status, created_at_iso)
         VALUES (?, ?, ?, ?, ?, 'pending', ?)`
      )
      .run(
        envelope.lockId,
        workspace,
        JSON.stringify(envelope),
        sourceText ?? null,
        approvalTokenHash,
        envelope.createdAtIso
      );
  }

  getLock(lockId: string): StoredLock | undefined {
    this.assertOpen();
    const row = this.db.prepare('SELECT * FROM locks WHERE lock_id = ?').get(lockId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToStoredLock(row) : undefined;
  }

  listLocks(workspace?: string, status?: LockStatus): StoredLock[] {
    this.assertOpen();
    const where: string[] = [];
    const params: string[] = [];
    if (workspace) {
      where.push('workspace = ?');
      params.push(workspace);
    }
    if (status) {
      where.push('status = ?');
      params.push(status);
    }
    const sql = `SELECT * FROM locks ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at_iso DESC LIMIT 200`;
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map(rowToStoredLock);
  }

  /**
   * Atomically moves a lock from pending to committed/cancelled. Returns false if
   * the lock was not pending (already decided by someone else).
   */
  closeLock(lockId: string, status: 'committed' | 'cancelled', commitJson: string | null): boolean {
    this.assertOpen();
    const result = this.db
      .prepare(
        `UPDATE locks SET status = ?, commit_json = ?, decided_at_iso = ?, source_text = NULL
         WHERE lock_id = ? AND status = 'pending'`
      )
      .run(status, commitJson, new Date().toISOString(), lockId);
    return Number(result.changes) === 1;
  }

  /** Records that a lock card was posted to a chat/PR surface (used by the channel gateway). */
  recordChannelPost(post: ChannelPost): void {
    this.assertOpen();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO channel_posts (lock_id, surface, target, external_id, extra_json, settled)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(post.lockId, post.surface, post.target, post.externalId, post.extra ? JSON.stringify(post.extra) : null, post.settled ? 1 : 0);
  }

  listChannelPosts(lockId?: string, onlyUnsettled = false): ChannelPost[] {
    this.assertOpen();
    const where: string[] = [];
    const params: string[] = [];
    if (lockId) {
      where.push('lock_id = ?');
      params.push(lockId);
    }
    if (onlyUnsettled) where.push('settled = 0');
    const rows = this.db
      .prepare(`SELECT * FROM channel_posts ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`)
      .all(...params) as Record<string, unknown>[];
    return rows.map((r) => ({
      lockId: String(r.lock_id),
      surface: String(r.surface),
      target: String(r.target),
      externalId: String(r.external_id),
      ...(r.extra_json != null ? { extra: JSON.parse(String(r.extra_json)) as Record<string, unknown> } : {}),
      settled: Number(r.settled) === 1,
    }));
  }

  markChannelPostSettled(lockId: string, surface: string, target: string): void {
    this.assertOpen();
    this.db
      .prepare('UPDATE channel_posts SET settled = 1 WHERE lock_id = ? AND surface = ? AND target = ?')
      .run(lockId, surface, target);
  }

  /** Runs `fn` inside a single SQLite transaction. */
  transaction<T>(fn: () => T): T {
    this.assertOpen();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  eraseWorkspace(workspace: string): number {
    this.assertOpen();
    this.db
      .prepare('DELETE FROM channel_posts WHERE lock_id IN (SELECT lock_id FROM locks WHERE workspace = ?)')
      .run(workspace);
    this.db.prepare('DELETE FROM locks WHERE workspace = ?').run(workspace);
    const result = this.db
      .prepare('DELETE FROM decisions WHERE workspace = ?')
      .run(workspace);
    const deleted = Number(result.changes);
    if (deleted > 0) {
      this.db.exec('VACUUM');
    }
    return deleted;
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error('SqliteDecisionLedger is closed.');
    }
  }
}
