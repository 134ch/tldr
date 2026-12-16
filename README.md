<p align="center">
  <img src="assets/tldr-wordmark.svg" alt="TLDR" width="360">
</p>
<p align="center"><b>Trim · Lock · Decide · Run</b> — decision cards for AI agents, inside chat.</p>
<p align="center"><a href="https://thetldr.app">Website</a> · <a href="https://thetldr.app/mcp">Remote MCP</a> · <a href="LICENSE">Apache-2.0</a></p>

# TLDR — Trim · Lock · Decide · Run

**Transactional LLM Decision Runtime** (Apache 2.0)

Stop reading 1,000-word chatbot walls and typing follow-up paragraphs. **TLDR** turns verbose AI agent outputs, PR diffs, and blocking tool forks into single-focus, zero-type decision cards across **Gemini, Claude & ChatGPT (`MCP Apps SEP-1865`)**, **Terminal CLI**, **Slack**, **Discord**, **Telegram**, **GitHub PRs**, and **GitLab MRs**.

Zero external npm runtime dependencies — runs natively on **Node.js `>= 22.23.5`** (`node:sqlite`, `node:crypto`, `node:http`, and native TypeScript type-stripping).

---

## Core Execution Loop

```text
  [1. TRIM] ──▶ [2. LOCK] ──▶ [3. DECIDE] ──▶ [4. RUN]
```

1. **Trim** — Distills raw agent prose, option lists, or code diffs into a 3-line `DecisionBrief` with 2–4 structured options (`recommended: true` on the primary choice) and pre-computed `why` / `impact` / `reversibility` speculative chips.
2. **Lock** — Pauses the parent agent on **one** decision node at a time (`LockEnvelope`, matching prior decisions in the SQLite Decision Ledger). Humans probe context inside the card via **1-Click speculative chips**, **Push-to-Talk Speech-to-Text (`EphemeralSttEngine`)**, or **`Ctrl+V` Screenshot Paste/Drop (`EphemeralVisionEngine`)** — with `sideQueriesLeakedToMainAgent === 0` and immediate `Uint8Array` zero-filling.
3. **Decide** — Commits a single atomic choice signed by a human reviewer (`DecisionCommitPayload` + 12-char SHA-256 ledger digest), purging ephemeral side-queries on commit.
4. **Run** — Delivers the clean commit payload back to the paused agent or CI merge gate (`tldr/decision: success`) and updates native channel surfaces in place.

---

## Open-Source Packages (`134ch/tldr`)

| Package | Directory | Responsibility |
| --- | --- | --- |
| **`@134ch/tldr-core`** | [`packages/core/`](packages/core/) | `TRIM / LOCK / DECIDE / RUN` state machine (`TldrDecisionRuntime`), deterministic `trimProposal` distiller, and `SqliteDecisionLedger` (cosine + char-3gram precedent matching, JSON export, GDPR Art. 17 erasure). |
| **`@134ch/tldr-stt-vision`** | [`packages/stt-vision/`](packages/stt-vision/) | `EphemeralSttEngine` (Push-to-Talk ASR + WAV/RIFF parsing) and `EphemeralVisionEngine` (PNG `IHDR` / JPEG / WebP inspection + SHA-256) with `finally`-guaranteed `purgeEphemeralBuffer` (`0 B` retained). |
| **`@134ch/tldr-mcp`** | [`packages/mcp/`](packages/mcp/) | `MCP Apps (SEP-1865)` server (`ui://tldr/decision-card`) with host-adaptive `Claude` / `ChatGPT` / `Gemini` card themes supporting **Stdio JSON-RPC 2.0** and **Streamable HTTP** (`--http --port 3333`) across 5 interactive decision & ledger tools. |
| **`@134ch/tldr`** | [`packages/cli/`](packages/cli/) | Terminal CLI (`tldr`) with `init`, `connect`, `trim`, `lock`, `ledger`, and `mcp` subcommands supporting both 100% local SQLite execution and optional `--relay https://thetldr.app` cloud relay sync. |
| **`@134ch/tldr-channels`** | [`packages/channels/`](packages/channels/) | Native channel renderers, state transitions, and cryptographic webhook verifiers (`timingSafeEqual` HMAC-SHA256 / token) for **Slack**, **GitHub PRs**, **GitLab MRs**, **Telegram**, and **Discord**. |

---

## Quick Start & Testing

Requires **Node.js `>= 22.23.5`** (no `npm install` needed for runtime dependencies).

```bash
git clone https://github.com/134ch/tldr.git
cd tldr
npm test
```

`npm test` runs Node's built-in test runner across all five package unit suites and the full end-to-end integration test:

```bash
node --test 'packages/*/test/*.test.ts' 'test/*.test.ts'
```

---

## CLI Usage (`@134ch/tldr`)

Run directly with Node 22 via [`packages/cli/src/cli.ts`](packages/cli/src/cli.ts) (or via the `tldr` bin when linked/installed). Omitting `--relay` runs **100% locally** against your own SQLite ledger with zero external network calls.

### Local-First Mode (Apache-2.0, Zero Cloud Egress)

```bash
# 1. Initialize workspace config (tldr.config.json) & print Remote + Local MCP instructions
node packages/cli/src/cli.ts init --workspace acme-eng --region weur

# 2. Trim verbose prose or diff text from arguments or stdin
node packages/cli/src/cli.ts trim "Option A: Redis session index (2ms revoke). Option B: Stateless JWT (15m TTL)."
cat proposal.txt | node packages/cli/src/cli.ts trim --stdin

# 3. Lock a decision, run an isolated side-question, and commit an option
node packages/cli/src/cli.ts lock "Option A: Redis index. Option B: Stateless JWT." \
  --ask "Does Option A break mobile refresh tokens?" \
  --choose option-a \
  --signer @lead \
  --db ./tldr-ledger.sqlite \
  --json

# 4. Query, export, or GDPR-erase the local SQLite Decision Ledger
node packages/cli/src/cli.ts ledger list --workspace acme-eng --db ./tldr-ledger.sqlite
node packages/cli/src/cli.ts ledger lookup --query "Redis session revocation" --db ./tldr-ledger.sqlite
node packages/cli/src/cli.ts ledger export --workspace acme-eng --db ./tldr-ledger.sqlite
node packages/cli/src/cli.ts ledger erase --workspace acme-eng --db ./tldr-ledger.sqlite

# 5. Launch the local MCP server (stdio by default, or Streamable HTTP)
node packages/cli/src/cli.ts mcp
node packages/cli/src/cli.ts mcp --http --port 3333 --db ./tldr-ledger.sqlite
```

### Open-Core Cloud Relay Mode (`--relay https://thetldr.app`)

Provision an API key (`tldr_wk_...`) at [`https://thetldr.app/access.html`](https://thetldr.app/access.html) to sync decisions across EU-jurisdiction D1 (`tldr-cloud-eu`), Workers AI STT/Vision, and enterprise team channels:

```bash
# 1. Bind workspace to the hosted Cloud Relay (writes relay_endpoint, mcp_url, and api_key to tldr.config.json)
node packages/cli/src/cli.ts connect \
  --workspace acme-eng \
  --relay https://thetldr.app \
  --api-key tldr_wk_your_workspace_key \
  --region weur

# 2. Trim, Lock + Ask + Decide, or inspect the shared Ledger through the Cloud Relay
node packages/cli/src/cli.ts trim "Option A: Redis index. Option B: Stateless JWT." --relay https://thetldr.app --json
node packages/cli/src/cli.ts lock "Option A: Redis index. Option B: Stateless JWT." \
  --relay https://thetldr.app \
  --ask "Does Option A break mobile refresh tokens?" \
  --choose option-a \
  --signer @lead \
  --json
node packages/cli/src/cli.ts ledger list --workspace acme-eng --relay https://thetldr.app --json
```

---

## Connecting TLDR to Claude, ChatGPT, and Gemini (MCP Apps `SEP-1865`)

Choose either the **Zero-Install Remote Open-Core MCP** (`https://thetldr.app/mcp`) or the **Local Apache-2.0 Stdio / HTTP MCP** (`packages/mcp/src/server.ts`). Both render the host-adaptive `ui://tldr/decision-card` (`claude` warm parchment/terracotta, `chatgpt` crisp monochrome, `gemini` Google cobalt) via `hostTheme` / `?host=claude|chatgpt|gemini` and `ui/initialize` context detection.

### Option A — Zero-Install Remote Open-Core MCP (`https://thetldr.app/mcp`)

| Client | Configuration |
| --- | --- |
| **Claude** (Web / Desktop / Code) | Add Remote MCP Connector URL `https://thetldr.app/mcp`, or run `claude mcp add --transport http tldr https://thetldr.app/mcp` |
| **ChatGPT** (Developer Mode / Remote MCP) | Add MCP Connector URL `https://thetldr.app/mcp` (Streamable HTTP JSON-RPC 2.0 + `SEP-1865` UI) |
| **Gemini** (Gemini CLI / Antigravity `mcp_config.json`) | Configure `"httpUrl": "https://thetldr.app/mcp"` (or `"url": "https://thetldr.app/mcp"`) in `mcpServers.tldr` |

Example Gemini / Antigravity remote entry:

```json
{
  "mcpServers": {
    "tldr": {
      "httpUrl": "https://thetldr.app/mcp"
    }
  }
}
```

### Option B — Local Apache-2.0 Stdio & Self-Hosted HTTP MCP

Start the local MCP server directly via `npm run mcp` (stdio) or `node packages/mcp/src/server.ts`. Replace `/ABSOLUTE/PATH/TO/tldr` below with your local clone path (or use `npx -y @134ch/tldr-mcp` once published).

#### 1. Gemini (Gemini CLI / Antigravity `mcp_config.json`)

Add to `~/.gemini/settings.json` (Gemini CLI) or `~/.gemini/antigravity/mcp_config.json` (Antigravity):

```json
{
  "mcpServers": {
    "tldr": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/tldr/packages/mcp/src/server.ts"],
      "env": {
        "TLDR_WORKSPACE": "default"
      }
    }
  }
}
```

#### 2. Claude (Claude Desktop / Claude Code)

**Claude Desktop** (`claude_desktop_config.json`) or **Claude Code** (`.mcp.json`):

```json
{
  "mcpServers": {
    "tldr": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/tldr/packages/mcp/src/server.ts"]
    }
  }
}
```

Or register in Claude Code with one command:

```bash
claude mcp add tldr -- node /ABSOLUTE/PATH/TO/tldr/packages/mcp/src/server.ts
```

#### 3. ChatGPT (Local Streamable HTTP `--http --port 3333`)

Launch TLDR's built-in local Streamable HTTP MCP server (`node:http` with CORS enabled for web MCP hosts):

```bash
node packages/mcp/src/server.ts --http --port 3333
# or:
npm run mcp -- --http --port 3333
```

Endpoints exposed:
- `POST http://127.0.0.1:3333/mcp` — Streamable HTTP JSON-RPC 2.0 endpoint (`initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`)
- `GET http://127.0.0.1:3333/ui/decision-card` — Interactive host-adaptive `SEP-1865` HTML Decision Card (`ui://tldr/decision-card`, accepts `?host=claude|chatgpt|gemini|auto`)
- `GET http://127.0.0.1:3333/health` — Readiness & health JSON (`{"ok":true,...}`)

To connect ChatGPT Developer Mode to your local server instead of `https://thetldr.app/mcp`, expose port `3333` over HTTPS (for example `cloudflared tunnel --url http://127.0.0.1:3333` or `ngrok http 3333`) and configure the connector URL as `https://<your-tunnel-host>/mcp`.

### Exposed MCP Tools & UI Resource

- **UI Resource (`SEP-1865`)**: `ui://tldr/decision-card` (`text/html;profile=mcp-app`) rendered via `renderDecisionCardHtml({ hostTheme })`
- **Tools**:
  1. `tldr_trim` — Distill verbose text into a 3-line `DecisionBrief` with options & speculative chips.
  2. `tldr_lock_decision` — Create a single-focus `LockEnvelope` (accepts `rawText` or structured `title`/`lines`/`options`) attached to `ui://tldr/decision-card`.
  3. `tldr_ask_in_lock` — Answer ephemeral `chip`, `stt` (`base64Audio`), or `vision` (`base64Image`) side-queries inside the lock with zero main-agent leakage and immediate buffer zeroing.
  4. `tldr_decide_commit` — Commit the human's chosen option, purge side-queries, and record the SHA-256 precedent in the SQLite / D1 Decision Ledger.
  5. `tldr_ledger_manage` — Run `lookup`, `list`, `export` (Art. 20), or `erase` (Art. 17) on the workspace ledger.


---

## Security & GDPR Controls

- **Zero Audio/Image Disk Persistence**: `EphemeralSttEngine` and `EphemeralVisionEngine` process raw `Uint8Array` buffers in memory and zero-fill every byte inside `finally {}` (`purgeEphemeralBuffer`).
- **Zero Context Leakage**: Side-queries during `LOCK` never mutate the parent agent transcript (`sideQueriesLeakedToMainAgent === 0`) and are purged upon `DECIDE`.
- **Signed Async Callbacks**: `SlackBlockKitAdapter`, `GitHubPrGateAdapter`, and `GitLabMrGateAdapter` verify webhook HMAC-SHA256 signatures and tokens with constant-time `node:crypto.timingSafeEqual`.
- **Right to Erasure & Portability**: `SqliteDecisionLedger.eraseWorkspace(workspace)` (GDPR Art. 17) hard-deletes all workspace rows, and `exportWorkspaceJson(workspace)` (Art. 20) produces portable JSON exports.

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
