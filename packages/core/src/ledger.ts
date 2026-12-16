import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  DecisionBrief,
  DecisionCommitPayload,
  LedgerDecisionRecord,
  LedgerPrecedent,
} from './index.ts';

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
export class SqliteDecisionLedger {
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(dbPath = ':memory:') {
    if (dbPath !== ':memory:' && !dbPath.startsWith('file:') && dbPath.trim() !== '') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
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

  eraseWorkspace(workspace: string): number {
    this.assertOpen();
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
