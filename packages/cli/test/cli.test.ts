import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { CLI_COMMANDS } from '../src/index.ts';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '../..');
const CLI_ENTRY = path.join(PACKAGE_ROOT, 'src/cli.ts');

const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const SAMPLE_PROPOSAL = [
  'Settle database migration strategy for production orders table.',
  'Option A: Expand-and-contract zero-downtime backfill (reversible, zero table lock, recommended).',
  'Option B: In-place ALTER TABLE with maintenance window (blocks writes for 4 minutes).'
].join('\n');

interface CliRunResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runCliSubprocess(
  args: readonly string[],
  opts: { cwd?: string; stdinText?: string } = {}
): Promise<CliRunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
      cwd: opts.cwd ?? REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => outChunks.push(c));
    child.stderr.on('data', (c: Buffer) => errChunks.push(c));

    child.once('error', reject);
    child.once('exit', (code) => {
      resolve({
        code,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8')
      });
    });

    if (opts.stdinText !== undefined) {
      child.stdin.write(opts.stdinText);
    }
    child.stdin.end();
  });
}

test('CLI_COMMANDS contract preserves core commands and documents full CLI surface', () => {
  const names = CLI_COMMANDS.map((c) => c.name);
  assert.ok(names.includes('init'));
  assert.ok(names.includes('connect'));
  assert.ok(names.includes('lock'));
  assert.ok(names.includes('trim'));
  assert.ok(names.includes('ledger'));
  assert.ok(names.includes('mcp'));
});

test('tldr init creates tldr.config.json, initializes SQLite ledger, and outputs Gemini/Claude/ChatGPT MCP instructions', async () => {
  const tempDir = mkdtempSync(path.join(tmpdir(), 'tldr-cli-init-'));

  try {
    const res = await runCliSubprocess(
      ['init', '--workspace', 'acme-sec', '--region', 'weur', '--dir', tempDir],
      { cwd: tempDir }
    );
    assert.equal(res.code, 0, res.stderr);

    const configPath = path.join(tempDir, 'tldr.config.json');
    const ledgerPath = path.join(tempDir, 'tldr-ledger.sqlite');
    assert.equal(existsSync(configPath), true);
    assert.equal(existsSync(ledgerPath), true);

    const cfg = JSON.parse(readFileSync(configPath, 'utf8')) as {
      workspace: string;
      region: string;
      ledgerPath: string;
    };
    assert.equal(cfg.workspace, 'acme-sec');
    assert.equal(cfg.region, 'weur');
    assert.equal(cfg.ledgerPath, './tldr-ledger.sqlite');

    assert.match(res.stdout, /Gemini/i);
    assert.match(res.stdout, /Claude/i);
    assert.match(res.stdout, /ChatGPT/i);
    assert.match(res.stdout, /@134ch\/tldr-mcp/);
    assert.match(res.stdout, /http:\/\/127\.0\.0\.1:3333\/mcp/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('tldr trim supports positional text and --stdin with JSON output', async () => {
  const resPos = await runCliSubprocess(['trim', SAMPLE_PROPOSAL, '--json']);
  assert.equal(resPos.code, 0, resPos.stderr);
  const briefPos = JSON.parse(resPos.stdout) as {
    title: string;
    lines: string[];
    options: Array<{ id: string }>;
    chips: Array<{ id: string }>;
  };
  assert.equal(briefPos.lines.length, 3);
  assert.ok(briefPos.options.length >= 2);
  assert.equal(briefPos.chips.length, 3);

  const resStdin = await runCliSubprocess(['trim', '--stdin', '--json'], {
    stdinText: SAMPLE_PROPOSAL
  });
  assert.equal(resStdin.code, 0, resStdin.stderr);
  const briefStdin = JSON.parse(resStdin.stdout) as { lines: string[]; options: Array<{ id: string }> };
  assert.equal(briefStdin.lines.length, 3);
  assert.ok(briefStdin.options.length >= 2);
});

test('tldr lock --ask --choose and tldr ledger (list, lookup, export, erase) full lifecycle', async () => {
  const tempDir = mkdtempSync(path.join(tmpdir(), 'tldr-cli-flow-'));
  const dbPath = path.join(tempDir, 'flow.sqlite');
  const pngPath = path.join(tempDir, 'shot.png');
  const pngBytes = Buffer.from(SAMPLE_PNG_BASE64, 'base64');
  writeFileSync(pngPath, pngBytes);
  const expectedSha = createHash('sha256').update(pngBytes).digest('hex');

  try {
    // Init workspace first so config is picked up cleanly
    const initRes = await runCliSubprocess(
      ['init', '--workspace', 'orders-team', '--db', dbPath, '--dir', tempDir],
      { cwd: tempDir }
    );
    assert.equal(initRes.code, 0, initRes.stderr);

    // 1. lock with --ask and --choose 1
    const lockRes1 = await runCliSubprocess(
      [
        'lock',
        SAMPLE_PROPOSAL,
        '--ask',
        'why',
        '--choose',
        '1',
        '--signer',
        '@alice',
        '--db',
        dbPath,
        '--json'
      ],
      { cwd: tempDir }
    );
    assert.equal(lockRes1.code, 0, lockRes1.stderr);
    const lockData1 = JSON.parse(lockRes1.stdout) as {
      stage: string;
      inquiry: { sideQueriesLeakedToMainAgent: number; stage: string };
      commit: { signer: string; ledgerSha256: string; sideQueriesPurged: number };
    };
    assert.equal(lockData1.stage, 'RUN');
    assert.equal(lockData1.inquiry.sideQueriesLeakedToMainAgent, 0);
    assert.equal(lockData1.inquiry.stage, 'LOCK');
    assert.equal(lockData1.commit.signer, '@alice');
    assert.equal(lockData1.commit.sideQueriesPurged, 1);
    assert.match(lockData1.commit.ledgerSha256, /^[a-f0-9]{12}$/);

    // 2. lock with --image attachment
    const lockRes2 = await runCliSubprocess(
      [
        'lock',
        SAMPLE_PROPOSAL,
        '--image',
        pngPath,
        '--choose',
        'recommended',
        '--signer',
        '@bob',
        '--db',
        dbPath,
        '--json'
      ],
      { cwd: tempDir }
    );
    assert.equal(lockRes2.code, 0, lockRes2.stderr);
    const lockData2 = JSON.parse(lockRes2.stdout) as {
      inquiry: { attachmentSha256: string; bufferZeroed: boolean };
      commit: { visualAttachmentSha256: string };
    };
    assert.equal(lockData2.inquiry.bufferZeroed, true);
    assert.equal(lockData2.inquiry.attachmentSha256, expectedSha);
    assert.equal(lockData2.commit.visualAttachmentSha256, expectedSha);

    // 3. ledger list
    const listRes = await runCliSubprocess(
      ['ledger', 'list', '--workspace', 'orders-team', '--db', dbPath, '--json'],
      { cwd: tempDir }
    );
    assert.equal(listRes.code, 0, listRes.stderr);
    const listData = JSON.parse(listRes.stdout) as { count: number };
    assert.equal(listData.count, 2);

    // 4. ledger lookup
    const lookupRes = await runCliSubprocess(
      [
        'ledger',
        'lookup',
        '--query',
        'database migration strategy orders table',
        '--workspace',
        'orders-team',
        '--threshold',
        '0.3',
        '--db',
        dbPath
      ],
      { cwd: tempDir }
    );
    assert.equal(lookupRes.code, 0, lookupRes.stderr);
    const lookupData = JSON.parse(lookupRes.stdout) as { found: boolean; precedent: unknown };
    assert.equal(lookupData.found, true);
    assert.ok(lookupData.precedent);

    // 5. ledger export
    const exportRes = await runCliSubprocess(
      ['ledger', 'export', '--workspace', 'orders-team', '--db', dbPath],
      { cwd: tempDir }
    );
    assert.equal(exportRes.code, 0, exportRes.stderr);
    const exportJson = JSON.parse(exportRes.stdout) as unknown;
    assert.ok(exportJson);

    // 6. ledger erase (GDPR Art. 17)
    const eraseRes = await runCliSubprocess(
      ['ledger', 'erase', '--workspace', 'orders-team', '--db', dbPath, '--json'],
      { cwd: tempDir }
    );
    assert.equal(eraseRes.code, 0, eraseRes.stderr);
    const eraseData = JSON.parse(eraseRes.stdout) as { deletedCount: number };
    assert.equal(eraseData.deletedCount, 2);

    const listAfterRes = await runCliSubprocess(
      ['ledger', 'list', '--workspace', 'orders-team', '--db', dbPath, '--json'],
      { cwd: tempDir }
    );
    assert.equal(listAfterRes.code, 0, listAfterRes.stderr);
    assert.equal((JSON.parse(listAfterRes.stdout) as { count: number }).count, 0);

    // 7. mcp --help
    const mcpHelpRes = await runCliSubprocess(['mcp', '--help'], { cwd: tempDir });
    assert.equal(mcpHelpRes.code, 0);
    assert.match(mcpHelpRes.stderr, /--http/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
