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

## Only a person can decide

An agent can lock a decision and wait for it. It cannot make it.

- `tldr_lock_decision` returns the card and a `lockId`. The agent then calls `tldr_await_decision`, which returns `pending` until a person has chosen, then the choice and who made it.
- `tldr_decide_commit` needs a one-time approval token. The token is only sent to the decision card (in the tool result's `_meta`, which hosts give to the card UI, not to the model), and the tool is marked `visibility: ["app"]` so MCP Apps hosts hide it from the model. Without the token the call fails.
- Where there is no card, the person decides somewhere the agent can't reach: the MCP client's own prompt (MCP elicitation, used automatically when the client supports it), the approval link the local HTTP server prints to its terminal, `tldr decide <lockId>` in a terminal, or a Slack / Telegram / Discord button or a `/tldr choose b` comment on a GitHub PR or GitLab MR (see [Channels](#channels-slack-telegram-discord-github-gitlab)).
- Decisions are stored as pending locks in the SQLite ledger, so every surface that shares the ledger file sees the same state. A lock can be decided once; the proposal text kept for answering questions is deleted on commit.

What this does not stop: an agent that has a shell on the same machine can still run `tldr decide` itself or edit the ledger file. If your agent has a shell, run TLDR (or at least the ledger) where the agent can't write, or use the Cloud Relay.

### Asking questions inside a lock

`tldr_ask_in_lock` and `--ask` answer from the original proposal text. A question about "option A" or "the second one" is answered from what the proposal says about that option. If the proposal does not cover the question, the answer says so instead of guessing.

To use an LLM for these answers, set `TLDR_ASK_MODEL=anthropic` and `ANTHROPIC_API_KEY` before starting the MCP server (optional `TLDR_ASK_MODEL_ID`, default `claude-haiku-5-5`). The model only sees the brief and the proposal text. Without these variables nothing leaves your machine.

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

## Install and use (free, self-hosted)

Everything below runs on your machine. No account, no API key. Needs **Node.js >= 22.23.5**.

**Which clients work?** TLDR's free server runs on your computer, so it works with agents that run on your computer: **Claude Code**, Claude Desktop and other local MCP clients (Gemini CLI, Antigravity). **Claude.ai, ChatGPT and Gemini in the browser run in the provider's cloud and cannot reach your laptop.** For those, either tunnel the local server (see the ChatGPT section below) or use TLDR Cloud.

### Claude Code, step by step

```text
# 1. Install the plugin (once). Inside Claude Code:
/plugin marketplace add 134ch/tldr
/plugin install tldr@tldr
```

The plugin adds the `tldr` skill (tells Claude when to stop and ask) and the local TLDR MCP server (the decision tools). No account, no key.

Prefer no plugin? `git clone https://github.com/134ch/tldr ~/tldr` and `claude mcp add tldr --scope user -- node ~/tldr/packages/mcp/src/server.ts`.

2. **Optional with the plugin, needed without it: tell Claude when to use TLDR.** The plugin skill already does this. Without the plugin, Claude Code reads `CLAUDE.md` (in your project root, or `~/.claude/CLAUDE.md` for every project). Paste:

   ```text
   When you need me to choose between options, call tldr_lock_decision,
   then tldr_await_decision, and wait for my answer. Never choose for me.
   ```

   (`CLAUDE.md` is only for Claude Code. Claude.ai and ChatGPT have no such file: put the same text in the project or custom instructions there.)

3. **Try it.** In Claude Code type: `Use TLDR to ask me: Redis or JWT for sessions?`
   Claude calls `tldr_lock_decision`, then `tldr_await_decision`, and stops.

4. **Answer.** If your client supports MCP elicitation it asks you directly. Otherwise, in a second terminal:

   ```bash
   node ~/tldr/packages/cli/src/cli.ts pending
   node ~/tldr/packages/cli/src/cli.ts decide <lockId>
   # Decided: Redis index (signed cli-user, ledger 40a4684f2c78). The agent will continue.
   ```

   Claude gets your choice and carries on.

   **Not sure yet?** In the Claude Code form, type in *Ask first* and Accept: nothing is decided, Claude answers in the chat, and the form comes back. Add a *Note* to send extra instructions with your choice (it is saved with the decision). To show a screenshot, press Esc, paste it in the chat and ask: Claude reads it with its own vision, answers, and asks again. On the `/approve` page in `--http` mode you can also paste or attach a screenshot (PNG, JPEG or WebP, up to 5 MB) under *Ask the agent first*. Images go only to your agent and are not stored. With `--http` mode you can also decide in the browser at the `/approve/<lockId>?t=...` link the server prints.

Decisions are saved in `~/.tldr/ledger.sqlite` (override with `TLDR_DB` or `--db`). The CLI and the MCP server share that file, so decisions persist across restarts and `tldr pending` sees what the MCP server locked. Look back with `node ~/tldr/packages/cli/src/cli.ts ledger list`.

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

Run directly with Node 22 via [`packages/cli/src/cli.ts`](packages/cli/src/cli.ts) (or via the `tldr` bin when linked/installed). Omitting `--relay` runs **100% locally** against your own SQLite ledger (default `~/.tldr/ledger.sqlite`) with zero external network calls.

### Local-First Mode (Apache-2.0, Zero Cloud Egress)

```bash
# 1. Initialize workspace config (tldr.config.json) & print Remote + Local MCP instructions
node packages/cli/src/cli.ts init --workspace acme-eng --region weur

# 2. Trim verbose prose or diff text from arguments or stdin
node packages/cli/src/cli.ts trim "Option A: Redis session index (2ms revoke). Option B: Stateless JWT (15m TTL)."
cat proposal.txt | node packages/cli/src/cli.ts trim --stdin

# 3. Lock a decision, ask a side-question, and pick an option yourself
#    --choose takes a letter (a), a number (1), option-a, the option id (opt-1) or the label
node packages/cli/src/cli.ts lock "Option A: Redis index. Option B: Stateless JWT." \
  --ask "Does Option A break mobile refresh tokens?" \
  --choose a \
  --signer @lead \
  --db ./tldr-ledger.sqlite \
  --json

# 3b. Or lock without choosing: the decision waits for a person
node packages/cli/src/cli.ts lock "Option A: Roll back now. Option B: Patch forward." --db ./tldr-ledger.sqlite
node packages/cli/src/cli.ts pending --db ./tldr-ledger.sqlite             # what is waiting
node packages/cli/src/cli.ts decide <lockId> --db ./tldr-ledger.sqlite      # a person picks (interactive)
node packages/cli/src/cli.ts wait <lockId> --db ./tldr-ledger.sqlite        # a script blocks until they do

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
  --choose a \
  --signer @lead \
  --json
node packages/cli/src/cli.ts ledger list --workspace acme-eng --relay https://thetldr.app --json
```

---

## Connecting TLDR to Claude, ChatGPT, and Gemini (MCP Apps `SEP-1865`)

Choose either the **Zero-Install Remote Open-Core MCP** (`https://thetldr.app/mcp`) or the **Local Apache-2.0 Stdio / HTTP MCP** (`packages/mcp/src/server.ts`). Both render the host-adaptive `ui://tldr/decision-card` (`claude` warm parchment/terracotta, `chatgpt` crisp monochrome, `gemini` Google cobalt) via `hostTheme` / `?host=claude|chatgpt|gemini` and `ui/initialize` context detection.

### Option A — Hosted remote MCP (`https://thetldr.app/mcp`, TLDR Cloud early access)

The hosted server needs a workspace key (`tldr_wk_...`). Every call is scoped to that workspace.

| Client | Configuration |
| --- | --- |
| **Claude** (web / desktop custom connector) | Add connector URL `https://thetldr.app/mcp`. Claude opens a TLDR page where you paste your workspace key once (OAuth 2.1). |
| **Claude Code** | `claude mcp add --transport http tldr https://thetldr.app/mcp --header "Authorization: Bearer tldr_wk_..."` |
| **ChatGPT** (Developer Mode connector) | Add connector URL `https://thetldr.app/mcp` and choose OAuth. Same key page as Claude. |
| **Gemini** (Gemini CLI / Antigravity) | `"httpUrl": "https://thetldr.app/mcp"` with `"headers": {"Authorization": "Bearer tldr_wk_..."}` in `mcpServers.tldr` |

```json
{
  "mcpServers": {
    "tldr": {
      "httpUrl": "https://thetldr.app/mcp",
      "headers": { "Authorization": "Bearer tldr_wk_..." }
    }
  }
}
```

No key yet? Run the local server below; it needs no account.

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
claude mcp add tldr --scope user -- node /ABSOLUTE/PATH/TO/tldr/packages/mcp/src/server.ts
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
  2. `tldr_lock_decision` — Lock the agent on one decision (accepts `rawText` or structured `title`/`lines`/`options`, plus optional `notify` targets such as `slack:C0123` or `github:owner/repo#12`) attached to `ui://tldr/decision-card`.
  3. `tldr_ask_in_lock` — Answer `chip`, `stt` (`base64Audio`), or `vision` (`base64Image`) questions inside the lock, from the proposal text, without adding them to the agent's context.
  4. `tldr_await_decision` — The agent waits here until a person decides. Returns `pending`, `committed` (with the option and signer) or `cancelled`.
  5. `tldr_decide_commit` — Card only. Commits the person's click; requires the approval token the card receives.
  6. `tldr_ledger_manage` — Run `lookup`, `list`, `export` (Art. 20), or `erase` (Art. 17) on the workspace ledger.

Run the local server with `--db <path>` (the CLI's `tldr mcp` does this from `tldr.config.json`) so `tldr decide` and the channel gateway see the same decisions. In `--http` mode, `GET /approve/<lockId>?t=<token>` is the approval page; its link is printed to the server's terminal for each new decision.


---

## Channels (Slack, Telegram, Discord, GitHub, GitLab)

`tldr channels serve` runs a small bot gateway next to your MCP server. It posts every waiting decision to your chat or PR, takes the click or comment back through the platform's signed webhook, commits it as that person, and updates the card everywhere once someone decides.

```bash
TLDR_SLACK_BOT_TOKEN=xoxb-... TLDR_SLACK_SIGNING_SECRET=... TLDR_SLACK_CHANNEL=C0123 \
TLDR_TELEGRAM_BOT_TOKEN=123:abc TLDR_TELEGRAM_SECRET_TOKEN=... TLDR_TELEGRAM_CHAT_ID=-100123 \
node packages/cli/src/cli.ts channels serve --port 8787 --db ./tldr-ledger.sqlite
```

Set only the channels you use. Webhook URLs to give each platform (expose the port over HTTPS, for example with `cloudflared tunnel --url http://127.0.0.1:8787`):

| Channel | Variables | Webhook URL |
| --- | --- | --- |
| Slack | `TLDR_SLACK_BOT_TOKEN` (scope `chat:write`), `TLDR_SLACK_SIGNING_SECRET`, `TLDR_SLACK_CHANNEL` | Interactivity Request URL: `https://<host>/slack/interactions` |
| Telegram | `TLDR_TELEGRAM_BOT_TOKEN`, `TLDR_TELEGRAM_SECRET_TOKEN`, `TLDR_TELEGRAM_CHAT_ID`, optional `TLDR_TELEGRAM_ALLOWED_USER_IDS` | `setWebhook` to `https://<host>/telegram/webhook` with the same `secret_token` |
| Discord | `TLDR_DISCORD_BOT_TOKEN`, `TLDR_DISCORD_PUBLIC_KEY`, `TLDR_DISCORD_CHANNEL_ID` | Interactions Endpoint URL: `https://<host>/discord/interactions` |
| GitHub PRs | `TLDR_GITHUB_TOKEN` (issues + statuses write), `TLDR_GITHUB_WEBHOOK_SECRET` | Repo webhook, event "Issue comments": `https://<host>/github/webhook` |
| GitLab MRs | `TLDR_GITLAB_TOKEN` (api), `TLDR_GITLAB_WEBHOOK_TOKEN`, optional `TLDR_GITLAB_URL` | Project webhook, "Comments": `https://<host>/gitlab/webhook` |

Slack, Telegram and Discord get every decision in the default channel. GitHub and GitLab only get decisions the agent targets with `notify: ["github:owner/repo#12"]` or `notify: ["gitlab:group/project!7"]`; people decide there by commenting `/tldr choose b`. Only repo collaborators (GitHub) or Developer+ members (GitLab) are counted, and a `tldr/decision` commit status turns green when the decision is made.

---

## Security & GDPR Controls

- **Zero Audio/Image Disk Persistence**: `EphemeralSttEngine` and `EphemeralVisionEngine` process raw `Uint8Array` buffers in memory and zero-fill every byte inside `finally {}` (`purgeEphemeralBuffer`).
- **Zero Context Leakage**: Side-queries during `LOCK` never mutate the parent agent transcript (`sideQueriesLeakedToMainAgent === 0`) and are purged upon `DECIDE`.
- **Signed Async Callbacks**: the channel gateway rejects any Slack (HMAC-SHA256), GitHub (HMAC-SHA256), Discord (Ed25519), Telegram (secret token) or GitLab (token) webhook that is not signed by the platform, using constant-time comparison.
- **Human-only commits**: see [Only a person can decide](#only-a-person-can-decide).
- **Right to Erasure & Portability**: `SqliteDecisionLedger.eraseWorkspace(workspace)` (GDPR Art. 17) hard-deletes all workspace rows, and `exportWorkspaceJson(workspace)` (Art. 20) produces portable JSON exports.

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
