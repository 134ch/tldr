# `@134ch/tldr`

Terminal CLI (`init`, `connect`, `trim`, `lock`, `ledger`, `mcp`) for **TLDR (`Trim · Lock · Decide · Run`)**. Zero external npm dependencies; executes natively on Node `>=22.23` (`strip` TypeScript mode) in either **100% Local Apache-2.0 SQLite mode** or **Open-Core Cloud Relay mode (`--relay`)**.

## Commands

- **`tldr init [--workspace <slug>] [--region <weur>] [--dir <targetDir>] [--db <sqlitePath>] [--relay <url>] [--api-key <key>] [--json]`**
  Creates `tldr.config.json`, initializes the local SQLite Decision Ledger, and prints ready-to-paste setup instructions for BOTH Zero-Install Remote Cloud MCP (`https://thetldr.app/mcp`) and Local Apache-2.0 Stdio/HTTP MCP (`node .../packages/mcp/src/server.ts`) for Claude and Gemini.
- **`tldr connect [--workspace <slug>] [--relay https://thetldr.app] [--api-key <key>] [--region <weur>] [--channels <csv>] [--dir <targetDir>] [--json]`**
  Writes or updates `tldr.config.json` with `relay_endpoint`, `mcp_url` (`<relay>/mcp`), `api_key`, region, and enabled channels.
- **`tldr trim <text> [--stdin] [--title <title>] [--workspace <slug>] [--relay <url>] [--api-key <key>] [--json]`**
  Distills verbose agent prose or diffs into a 3-line `DecisionBrief` with structured options and speculative chips (locally or via `POST <relay>/api/v1/trim`).
- **`tldr lock <text> [--choose <optionId>] [--ask <question>] [--image <path>] [--audio <path>] [--signer <handle>] [--db <sqlitePath>] [--relay <url>] [--api-key <key>] [--json]`**
  Enters `LOCK` on a single decision, optionally resolves an in-lock chip/vision/STT clarification with zero main-agent leakage, and commits the chosen option to local SQLite or `<relay>/api/v1/locks*`.
- **`tldr ledger <list|lookup|export|erase> [--query <q>] [--workspace <w>] [--threshold <n>] [--db <sqlitePath>] [--relay <url>] [--api-key <key>] [--json]`**
  Inspects committed precedents, exports workspace JSON, or runs GDPR Art. 17 hard deletion against local SQLite or `<relay>/api/v1/ledger`.
- **`tldr mcp [--http] [--port <port>] [--host <host>] [--db <sqlitePath>] [--workspace <slug>]`**
  Launches `@134ch/tldr-mcp` over stdio JSON-RPC 2.0 (default) or Streamable HTTP (`--http`, default port `3333`, this computer only).

## Quickstart

### Local 100% Apache-2.0 SQLite Mode
```bash
node packages/cli/src/cli.ts init --workspace my-app --region weur
node packages/cli/src/cli.ts lock "Option A: Redis cache (recommended). Option B: In-memory." --ask "why" --choose 1 --signer "@dev"
node packages/cli/src/cli.ts ledger lookup --query "Redis cache" --workspace my-app
```

### Open-Core Cloud Relay Mode
```bash
node packages/cli/src/cli.ts connect --workspace my-app --relay https://thetldr.app --api-key tldr_wk_...
node packages/cli/src/cli.ts lock "Option A: Redis cache (recommended). Option B: In-memory." --ask "why" --choose 1 --signer "@dev"
node packages/cli/src/cli.ts ledger list --workspace my-app
```

When `--relay` is passed explicitly or `relay_endpoint` is configured in `tldr.config.json`, `trim`, `lock`, and `ledger` call `<relay>/api/v1/*` with `Authorization: Bearer <apiKey>` and `X-TLDR-Workspace`. When omitted, local SQLite execution runs offline with zero external network calls.

## Tests

```bash
node --test packages/cli/test/cli.test.ts
```
