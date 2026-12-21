<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/tldr-wordmark-dark.svg">
    <img src="assets/tldr-wordmark.svg" alt="TLDR" width="320">
  </picture>
</p>

<h3 align="center">Your agent wrote 800 words. You needed one click.</h3>

<p align="center">
  Coding agents bury the decision you need to make inside a long reply.<br>
  TLDR puts it on a short card with 2 to 4 options, and your agent waits until you pick one.
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#tldr-vs-askuserquestion">Compare</a> ·
  <a href="#use-it-with-your-tools">Your tools</a> ·
  <a href="#roadmap">Roadmap</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="https://thetldr.app">Website</a>
</p>

## Install

TLDR is a free Claude Code plugin. Run these 2 commands inside Claude Code:

```text
/plugin marketplace add 134ch/tldr
/plugin install tldr@tldr
```

Or from your shell:

```bash
claude plugin marketplace add 134ch/tldr && claude plugin install tldr@tldr
```

Then try it:

```text
Use TLDR to ask me: Redis or JWT for sessions?
```

You need Claude Code and **Node.js 22.23.5 or newer**. You don't need an account or an API key. For Claude Desktop, ChatGPT, Gemini, Slack or GitHub, see [Use it with your tools](#use-it-with-your-tools).

<p align="center">
  <img src="assets/decision-page.png" alt="A TLDR decision in the browser: three session store options with Redis recommended, a note field, and a box to ask the agent first" width="520">
</p>
<p align="center"><sub>The browser version of the card. In Claude Code it is a form in your terminal.</sub></p>

## Why we built it

When an agent asks you something at the end of a long reply, it is easy to skim, say "sounds good", and find out later what you agreed to. TLDR separates the decision from the reply and holds the agent until you answer.

With TLDR installed:

- You can ask a question or paste a screenshot first. The card stays open until you choose.
- Each decision is saved with your name, the time and any note. The plugin has your agent check that log before it asks you something similar.
- Options that are hard to undo can carry a label, such as a migration that drops a column.
- You can answer in the terminal, the browser, Slack, Discord, Telegram, or in a pull request comment.

## How it works

1. **Trim.** Your agent reaches a choice you should make and writes it up as a short card.
2. **Lock.** It waits. You can ask it questions in the meantime.
3. **Decide.** You choose an option. The recommended one is already selected, and you can add a note.
4. **Run.** Your agent gets your choice and carries on.

In Claude Code the card is a form in your terminal:

| You want to | Do this |
| --- | --- |
| Go with the recommendation | Accept the form |
| Pick something else | Change *Your choice*, then Accept |
| Ask a question first | Type it in *Ask first* and Accept. Your agent answers and the form comes back |
| Add an instruction | Type it in *Note*. It is saved with the decision |
| Show a screenshot | Press Esc, paste it in the chat and ask. Your agent answers, then asks again |

The plugin tells Claude to ask about things like schema changes, new dependencies and anything hard to undo, and to skip naming and formatting. You don't need to edit `CLAUDE.md`.

## TLDR vs AskUserQuestion

Claude Code already has a built-in question prompt. It works well for small questions, and it stays installed next to TLDR.

| | AskUserQuestion | TLDR |
| --- | --- | --- |
| Ask something before deciding | Text typed in "Other" is sent as your answer | *Ask first* keeps the decision open |
| Screenshots | Text only | Paste one and your agent reads it |
| Where you can answer | The session that asked | Terminal, browser, Slack, Discord, Telegram, GitHub, GitLab |
| Next session | Nothing carried over | Agent checks the decision log first |
| Record | The chat transcript | Name, time, note and a SHA-256 receipt in SQLite |

## Use it with your tools

| Tool | How to connect |
| --- | --- |
| **Claude Code** | [Install the plugin](#install) |
| **Claude Desktop, Gemini CLI, Antigravity** | Clone the repo and add the local MCP server. [Setup](#connect-other-ai-apps) |
| **ChatGPT, Claude.ai** | They run in the cloud, so put a tunnel in front of the local server, or use TLDR Cloud early access. [Setup](#connect-other-ai-apps) |
| **Slack, Discord, Telegram** | Run the bot gateway with your own bot. [Setup](#connect-slack-discord-telegram-github-and-gitlab) |
| **GitHub PRs, GitLab MRs** | Same gateway. Comment `/tldr choose a` to decide. [Setup](#connect-slack-discord-telegram-github-and-gitlab) |
| **Any terminal or script** | Use the CLI. [Commands](#use-the-command-line) |

Everything except the plugin starts with a clone. There is nothing to `npm install`:

```bash
git clone https://github.com/134ch/tldr ~/tldr
```

### Connect other AI apps

<details>
<summary><b>Claude Desktop, Gemini, ChatGPT, and the hosted server</b></summary>

<br>

Outside Claude Code there is no plugin to tell the agent when to ask, so add this to your project or custom instructions:

```text
When you need me to choose between options, call tldr_lock_decision,
then tldr_await_decision, and wait for my answer. Never choose for me.
```

No form on screen? Decide from a second terminal with `node ~/tldr/packages/cli/src/cli.ts pending` and `decide <lockId>`. In `--http` mode, open the `/approve/...` link the server prints.

Choose either the **Zero-Install Remote Open-Core MCP** (`https://thetldr.app/mcp`) or the **Local Apache-2.0 Stdio / HTTP MCP** (`packages/mcp/src/server.ts`). Both render the host-adaptive `ui://tldr/decision-card` (`claude` warm parchment/terracotta, `chatgpt` crisp monochrome, `gemini` Google cobalt) via `hostTheme` / `?host=claude|chatgpt|gemini` and `ui/initialize` context detection.

### Option A: Hosted remote MCP (`https://thetldr.app/mcp`, TLDR Cloud early access)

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

### Option B: Local Apache-2.0 Stdio & Self-Hosted HTTP MCP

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
- `POST http://127.0.0.1:3333/mcp`: Streamable HTTP JSON-RPC 2.0 endpoint (`initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`)
- `GET http://127.0.0.1:3333/ui/decision-card`: Interactive host-adaptive `SEP-1865` HTML Decision Card (`ui://tldr/decision-card`, accepts `?host=claude|chatgpt|gemini|auto`)
- `GET http://127.0.0.1:3333/health`: Readiness & health JSON (`{"ok":true,...}`)

To connect ChatGPT Developer Mode to your local server instead of `https://thetldr.app/mcp`, expose port `3333` over HTTPS (for example `cloudflared tunnel --url http://127.0.0.1:3333` or `ngrok http 3333`) and configure the connector URL as `https://<your-tunnel-host>/mcp`.

### Exposed MCP Tools & UI Resource

- **UI Resource (`SEP-1865`)**: `ui://tldr/decision-card` (`text/html;profile=mcp-app`) rendered via `renderDecisionCardHtml({ hostTheme })`
- **Tools**:
  1. `tldr_trim`: Distill verbose text into a 3-line `DecisionBrief` with options & speculative chips.
  2. `tldr_lock_decision`: Lock the agent on one decision (accepts `rawText` or structured `title`/`lines`/`options`, plus optional `notify` targets such as `slack:C0123` or `github:owner/repo#12`) attached to `ui://tldr/decision-card`.
  3. `tldr_ask_in_lock`: Answer `chip`, `stt` (`base64Audio`), or `vision` (`base64Image`) questions inside the lock, from the proposal text, without adding them to the agent's context.
  4. `tldr_await_decision`: The agent waits here until a person decides. Returns `pending`, `committed` (with the option and signer) or `cancelled`.
  5. `tldr_decide_commit`: Card only. Commits the person's click; requires the approval token the card receives.
  6. `tldr_ledger_manage`: Run `lookup`, `list`, `export` (Art. 20), or `erase` (Art. 17) on the workspace ledger.

Run the local server with `--db <path>` (the CLI's `tldr mcp` does this from `tldr.config.json`) so `tldr decide` and the channel gateway see the same decisions. In `--http` mode, `GET /approve/<lockId>?t=<token>` is the approval page; its link is printed to the server's terminal for each new decision.

</details>

### Connect Slack, Discord, Telegram, GitHub and GitLab

<details>
<summary><b>Run the bot gateway</b></summary>

<br>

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

To hold a merge until someone decides, make `tldr/decision` a required status check in your branch rules.

</details>

### Use the command line

<details>
<summary><b>All CLI commands</b></summary>

<br>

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

</details>

## Only you can approve

TLDR's tools let an agent ask for a decision and wait for it. They don't let it approve one: that takes a one-time token sent to the card and never to the model, or a person answering in the form, the terminal or a connected channel.

One limit to know: an agent with a shell on your machine could run `tldr decide` itself or edit the decision file. If that matters to you, keep TLDR and its file somewhere the agent can't write.

## Privacy

TLDR runs on your machine and sends nothing out by default. It only talks to the network if you connect a channel, use the hosted server, set your own speech or image endpoint, or turn on model-written answers with `TLDR_ASK_MODEL`. Your AI agent still talks to its own provider as usual, including any question or screenshot you send it.

Decisions are saved in `~/.tldr/ledger.sqlite`. Set `TLDR_DB` to move it.

<details>
<summary><b>Security and GDPR details</b></summary>

<br>

- **Images and audio are not saved**: `EphemeralSttEngine` and `EphemeralVisionEngine` process raw `Uint8Array` buffers in memory and zero-fill every byte inside `finally {}` (`purgeEphemeralBuffer`).
- **Card questions stay in the card**: quick questions answered inside a card come from the proposal text and are deleted when you decide. Questions you send with *Ask first* go to your agent, because it is the one answering.
- **Signed Async Callbacks**: the channel gateway rejects any Slack (HMAC-SHA256), GitHub (HMAC-SHA256), Discord (Ed25519), Telegram (secret token) or GitLab (token) webhook that is not signed by the platform, using constant-time comparison.
- **Human-only commits**: see [Only you can approve](#only-you-can-approve).
- **Right to Erasure & Portability**: `SqliteDecisionLedger.eraseWorkspace(workspace)` (GDPR Art. 17) hard-deletes all workspace rows, and `exportWorkspaceJson(workspace)` (Art. 20) produces portable JSON exports.

To let a model write the answers inside a card, set `TLDR_ASK_MODEL=anthropic` and `ANTHROPIC_API_KEY` before starting the server (optional `TLDR_ASK_MODEL_ID`, default `claude-haiku-5-5`). It sees only the card and the proposal text.

</details>

## Roadmap

<p align="center">
  <img src="assets/roadmap.png" alt="TLDR roadmap in three stages: shipped, next, and TLDR Cloud" width="900">
</p>

Everything under Shipped is in this repo today. The items under Next have no date yet.

- **Shipped, free:** Claude Code plugin, ask first, notes and screenshots, a decision log your agent checks first, Slack, Discord and Telegram bots, GitHub and GitLab checks.
- **Next, free:** npm package, a skill for Claude.ai chats.
- **TLDR Cloud, early access:** hosted for you, one-click apps, one decision log for the team, voice questions. [Join the waitlist](https://thetldr.app/#cloud).

Want something moved up? [Open an issue](https://github.com/134ch/tldr/issues).

## FAQ

**Is it really free?** Yes. Everything in this repo is Apache-2.0. TLDR Cloud will be for teams who want it hosted.

**Which models does it work with?** Any of them. TLDR sits between your agent and you.

**Does it replace AskUserQuestion?** No. Both stay available, and the plugin tells Claude when to use TLDR.

**Is it on npm?** Not yet. The plugin installs straight from GitHub, and the rest runs from a clone.

**Can I use voice?** Not out of the box in the free version. To transcribe audio you need your own speech endpoint or TLDR Cloud early access.

**How do I update or remove it?** Run `claude plugin update tldr@tldr` or `claude plugin uninstall tldr@tldr`.

## Contributing

```bash
git clone https://github.com/134ch/tldr && cd tldr
npm test
```

There are no runtime dependencies and no build step. Tests use Node's built-in runner.

| Package | What it does |
| --- | --- |
| [`packages/core`](packages/core/) | Turns long text into a decision, holds the lock, saves the result in SQLite |
| [`packages/mcp`](packages/mcp/) | MCP server and decision card for Claude, ChatGPT and Gemini |
| [`packages/cli`](packages/cli/) | The `tldr` command: `trim`, `lock`, `pending`, `decide`, `ledger`, `channels serve` |
| [`packages/channels`](packages/channels/) | Slack, Discord, Telegram, GitHub and GitLab |
| [`packages/stt-vision`](packages/stt-vision/) | In-memory image and audio handling. Transcription needs your own speech endpoint |

## License

[Apache-2.0](LICENSE). You can use it at work, fork it, or ship it in your own product.
