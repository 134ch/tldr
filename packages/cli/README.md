# `@134ch/tldr`

Terminal CLI (`init`, `trim`, `lock`, `ledger`, `connect`, `mcp`) for **TLDR (`Trim · Lock · Decide · Run`)**. Zero external npm dependencies; executes natively on Node `>=22.23` (`strip` TypeScript mode).

## Commands

- **`tldr init [--workspace <slug>] [--region <weur>] [--dir <targetDir>] [--db <sqlitePath>]`**
  Creates `tldr.config.json`, initializes the local SQLite Decision Ledger, and outputs ready-to-paste MCP configuration snippets for Gemini, Claude, and ChatGPT.
- **`tldr trim <text> [--stdin] [--title <title>] [--json]`**
  Distills verbose agent prose or diffs into a 3-line `DecisionBrief` with structured options and speculative chips.
- **`tldr lock <text> [--choose <optionId>] [--ask <question>] [--image <path>] [--audio <path>] [--signer <handle>] [--db <sqlitePath>] [--json]`**
  Enters `LOCK` on a single decision, optionally resolves an in-lock chip/vision/STT clarification with zero main-agent leakage, and commits the chosen option to `SqliteDecisionLedger`.
- **`tldr ledger <list|lookup|export|erase> [--query <q>] [--workspace <w>] [--threshold <n>] [--db <sqlitePath>] [--json]`**
  Inspects committed precedents, exports workspace JSON, or runs GDPR Art. 17 hard deletion.
- **`tldr connect [--workspace <slug>] [--region <weur>] [--channels <csv>] [--dir <targetDir>]`**
  Updates workspace relay region and enabled channels inside `tldr.config.json`.
- **`tldr mcp [--http] [--port <port>] [--host <host>] [--db <sqlitePath>] [--workspace <slug>]`**
  Launches `@134ch/tldr-mcp` over stdio JSON-RPC 2.0 (default) or Streamable HTTP (`--http`, default port `3333`).

## Quickstart

```bash
node packages/cli/src/cli.ts init --workspace my-app --region weur
node packages/cli/src/cli.ts lock "Option A: Redis cache (recommended). Option B: In-memory." --ask "why" --choose 1 --signer "@dev"
node packages/cli/src/cli.ts ledger lookup --query "Redis cache" --workspace my-app
```

## Tests

```bash
node --test packages/cli/test/cli.test.ts
```
