<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/tldr-wordmark-dark.svg">
    <img src="assets/tldr-wordmark.svg" alt="TLDR" width="240">
  </picture>
</p>

# TLDR

TLDR is a Claude Code plugin that makes an agent stop and wait for a person at decision points. The agent sends 2 to 4 options, you answer in a form, and the answer is saved in a local SQLite log that the agent can search later.

Everything runs on your computer. Claude Code starts and stops TLDR for you, so there is nothing to host or keep running. You need Node.js 22.23.5 or newer. License: Apache-2.0. For a visual demo, see [thetldr.app](https://thetldr.app).

**On this page:** [Quick start](#quick-start) · [Answer a decision](#answer-a-decision) · [Claude and ChatGPT chat](#use-tldr-in-claude-or-chatgpt-chat) · [What happens under the hood](#what-happens-under-the-hood) · [Other clients](#other-clients) · [Configuration](#configuration) · [Limits](#known-limits) · [Roadmap](#roadmap) · [Contributing](#contributing)

## Quick start

Using something else? See the [quickstart by client](docs/quickstart.md) for Claude chat, ChatGPT, Claude Desktop, Gemini, Slack and the CLI.

1. Install the plugin inside Claude Code:

   ```text
   /plugin marketplace add 134ch/tldr
   /plugin install tldr@tldr
   ```

2. Ask for a decision, to check that it works:

   ```text
   Use TLDR to ask me: Redis or JWT for sessions?
   ```

3. Claude Code shows a form with content like this, and Claude waits:

   ```text
   Decision needed: Pick a session store
   Login sessions need to be revocable.
   This touches src/auth/session.ts only.
   You can switch later, but users would sign in again.

   A. Redis session index (recommended): 2 ms lookup, instant sign-out everywhere.
   B. Stateless JWT: No extra service, sign-out waits up to 15 minutes.

   Your choice:                      A. Redis session index
   Ask first (optional):
   Note with your choice (optional):
   ```

After that you don't need to mention TLDR. The plugin includes a [skill file](skills/tldr/SKILL.md) that tells Claude when to ask: schema changes, new dependencies, deletes, and anything touching auth, production or billing. It also tells Claude to skip naming and formatting. Edit that file in a fork if you want different rules.

To update, run `claude plugin update tldr@tldr`. To remove it, run `claude plugin uninstall tldr@tldr`.

## Answer a decision

| You want to | In the Claude Code form |
| --- | --- |
| Take the recommended option | Accept. It is already selected |
| Take another option | Change **Your choice**, then Accept |
| Ask something first | Fill in **Ask first** and Accept. Nothing is decided. Claude replies in the chat and the form comes back |
| Send an instruction with your choice | Fill in **Note**. Claude receives it and it is saved with the decision |
| Show a screenshot | Press Esc, paste the image in the chat and ask. Claude replies, then asks again |

If your client can't show forms, answer from a second terminal. This needs a [clone of the repo](#other-clients):

```bash
node ~/tldr/packages/cli/src/cli.ts pending
node ~/tldr/packages/cli/src/cli.ts decide <LOCK_ID>
```

The browser page is for other clients. The plugin doesn't open it. Start TLDR from a clone with `node ~/tldr/packages/mcp/src/server.ts --http`, and it prints a link for each decision:

<img src="assets/decision-page.png" alt="Browser page for one decision, with fields for name and note, three options, and a box to ask the agent first" width="420">

## Use TLDR in Claude or ChatGPT chat

In a chat, TLDR is a skill: a set of instructions that runs inside Claude or ChatGPT. Nothing runs on your computer, so it keeps working when your laptop is off, and there is no account or key.

| App | How to add it |
| --- | --- |
| **Claude** (web, desktop, mobile) | On the web or desktop app, open [Plugins](https://claude.ai/customize/plugins), choose **Add > Add marketplace**, enter `134ch/tldr`, then add **tldr** |
| **ChatGPT Business, Enterprise, Edu** | Download [tldr-skill.zip](https://github.com/134ch/tldr/raw/main/assets/tldr-skill.zip). In ChatGPT, open **Plugins > Skills > Create > Upload from your computer**. Your admin may need to allow it |
| **ChatGPT on other plans** | Skill upload isn't offered there yet. Create a project and paste the text of [SKILL.md](skills/tldr/SKILL.md) into its instructions |

Then ask: `Use TLDR to ask me: Redis or JWT for sessions?` You get a card with options and reply with a letter, a note or a question.

The chat version is lighter than the Claude Code plugin:

- **Nothing technical stops the model.** The skill tells it to wait for you. In Claude Code, your answer goes straight to TLDR and the model can't fill it in.
- **It doesn't remember between chats by itself.** Ask it to save the decisions and it makes a `tldr-decisions.md` file. Add that file to your Claude or ChatGPT project, and new chats in the project can read it.
- **It is separate from the log on your computer.** Syncing the two is [planned](#roadmap).

## What happens under the hood

The agent calls 3 tools: one to look for an earlier decision, one to open the new decision and one to wait for your answer. Your answer goes from the form straight to TLDR, so the model can't fill it in.

In the diagram, TLDR is a small program on your computer. Its technical name is a local MCP server, which is how Claude Code connects to tools.

```mermaid
sequenceDiagram
    participant A as Agent
    participant T as TLDR (on your computer)
    participant P as You
    A->>T: tldr_ledger_manage (lookup)
    T-->>A: earlier decision, if one is similar
    A->>T: tldr_lock_decision (title, options)
    T-->>A: lockId
    A->>T: tldr_await_decision (lockId)
    T->>P: form, browser page, chat or PR comment
    opt You ask first
        P->>T: question
        T-->>A: status "question"
        A->>P: answer in the chat
        A->>T: tldr_await_decision (lockId)
    end
    P->>T: choice and note
    T->>T: save to SQLite
    T-->>A: status "committed", choice and note
```

Every saved decision has the options, your choice, your note, the time and a short ID made from a SHA-256 hash. It also records who answered. From the Claude Code form that is always `human`, because the form doesn't ask for your name. To read the log, run `node ~/tldr/packages/cli/src/cli.ts ledger list`.

Claude Code's built-in `AskUserQuestion` still works next to TLDR. It has no separate question field and no decision log, which are the 2 reasons this project exists.

## Other clients

Apart from the plugin and TLDR Cloud, everything here runs from a clone of the repo. There is no `npm install` step.

```bash
git clone https://github.com/134ch/tldr ~/tldr
```

| Client | What to run |
| --- | --- |
| Claude Desktop, Gemini CLI, Antigravity | TLDR on your computer, added to the app's MCP config |
| Claude and ChatGPT chat | Nothing on your computer. [Add the skill](#use-tldr-in-claude-or-chatgpt-chat) |
| Slack, Discord, Telegram, GitHub pull requests (PRs), GitLab merge requests (MRs) | The gateway, `node packages/cli/src/cli.ts channels serve`, with your own bot or token |
| Scripts and CI | The CLI |

<details>
<summary><b>Claude Desktop, Gemini, and TLDR Cloud</b></summary>

<br>

Outside Claude Code there is no plugin to tell the agent when to ask, so add this to your project or custom instructions:

```text
When you need me to choose between options, call tldr_lock_decision,
then tldr_await_decision, and wait for my answer. Never choose for me.
```

No form on screen? Decide from a second terminal with `node ~/tldr/packages/cli/src/cli.ts pending` and `decide <lockId>`. In `--http` mode, open the `/approve/...` link the server prints.

There are 2 ways to connect. **TLDR Cloud**: we host it, and you need a workspace key. **On your computer**: free, no account.

### Option A: TLDR Cloud (early access)

TLDR Cloud needs a workspace key (`tldr_wk_...`). Every call is scoped to that workspace.

| Client | Configuration |
| --- | --- |
| **Claude** (web / desktop custom connector) | Add connector URL `https://thetldr.app/mcp`. Claude opens a TLDR page where you paste your workspace key once (OAuth 2.1). |
| **Claude Code** | `claude mcp add --transport http tldr https://thetldr.app/mcp --header "Authorization: Bearer tldr_wk_..."` |
| **ChatGPT** (custom MCP server) | Under **Plugins**, choose **Add custom MCP server**, enter `https://thetldr.app/mcp` and choose OAuth. Same key page as Claude. TLDR has to save decisions, and ChatGPT allows that for custom servers on Business, Enterprise and Edu. |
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

No key yet? Use Option B, which needs no account.

### Option B: On your computer (free)

Start TLDR with `npm run mcp` (stdio) or `node packages/mcp/src/server.ts`. Replace `/ABSOLUTE/PATH/TO/tldr` below with your local clone path (or use `npx -y @134ch/tldr-mcp` once published).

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

#### 3. Browser approval page (`--http`)

If your client can't show forms, start TLDR with `--http` and answer in a browser on the same computer:

```bash
node packages/mcp/src/server.ts --http --port 3333
# or:
npm run mcp -- --http --port 3333
```

Endpoints:
- `POST http://127.0.0.1:3333/mcp`: Streamable HTTP JSON-RPC 2.0 endpoint (`initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`)
- `GET http://127.0.0.1:3333/ui/decision-card`: Interactive host-adaptive `SEP-1865` HTML Decision Card (`ui://tldr/decision-card`, accepts `?host=claude|chatgpt|gemini|auto`)
- `GET http://127.0.0.1:3333/health`: Readiness & health JSON (`{"ok":true,...}`)

This mode has no login, so it only answers programs on this computer. It refuses public addresses, tunnels and other websites. For Claude or ChatGPT chat, [add the skill](#use-tldr-in-claude-or-chatgpt-chat) instead.

### Exposed MCP Tools & UI Resource

- **UI Resource (`SEP-1865`)**: `ui://tldr/decision-card` (`text/html;profile=mcp-app`) rendered via `renderDecisionCardHtml({ hostTheme })`
- **Tools**:
  1. `tldr_trim`: Distill verbose text into a 3-line `DecisionBrief` with options and suggested questions.
  2. `tldr_lock_decision`: Lock the agent on one decision (accepts `rawText` or structured `title`/`lines`/`options`, plus optional `notify` targets such as `slack:C0123` or `github:owner/repo#12`) attached to `ui://tldr/decision-card`.
  3. `tldr_ask_in_lock`: Answer `chip`, `stt` (`base64Audio`), or `vision` (`base64Image`) questions inside the lock, from the proposal text, without adding them to the agent's context.
  4. `tldr_await_decision`: The agent waits here until a person decides. Returns `pending`, `committed` (with the option and signer) or `cancelled`.
  5. `tldr_decide_commit`: Card only. Commits the person's click; requires the approval token the card receives.
  6. `tldr_ledger_manage`: Run `lookup`, `list`, `export` (Art. 20), or `erase` (Art. 17) on the workspace ledger.

Run the local server with `--db <path>` (the CLI's `tldr mcp` does this from `tldr.config.json`) so `tldr decide` and the channel gateway see the same decisions. In `--http` mode, `GET /approve/<lockId>?t=<token>` is the approval page; its link is printed to the server's terminal for each new decision.

</details>

<details>
<summary><b>Run the bot gateway</b></summary>

<br>

`node packages/cli/src/cli.ts channels serve` runs a small bot gateway next to TLDR on your computer. It posts every waiting decision to your chat or PR, takes the click or comment back through the platform's signed webhook, commits it as that person, and updates the card everywhere once someone decides.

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

To hold a merge until someone decides, make `tldr/decision` a required status check in your branch rules. A required check blocks every pull request that has no TLDR decision, so use it only on branches where each one needs a decision.

</details>

<details>
<summary><b>All CLI commands</b></summary>

<br>

Run directly with Node 22 via [`packages/cli/src/cli.ts`](packages/cli/src/cli.ts) (or via the `tldr` bin when linked/installed). Omitting `--relay` runs **100% locally** against your own SQLite ledger (default `~/.tldr/ledger.sqlite`) with zero external network calls.

### On your computer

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

### With TLDR Cloud

TLDR Cloud needs a workspace key (`tldr_wk_...`). Keys go to teams from the [waitlist](https://thetldr.app/#cloud). With a key, connect the CLI like this:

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

## Configuration

| Variable | What it does | Default |
| --- | --- | --- |
| `TLDR_DB` | Path of the decision log | `~/.tldr/ledger.sqlite` |
| `TLDR_ASK_MODEL` | Set to `anthropic` to let a model answer questions inside a card. Needs `ANTHROPIC_API_KEY` | Off |
| `TLDR_ASK_MODEL_ID` | Model for those answers | `claude-haiku-5-5` |

All your projects share one log by default. Set `TLDR_DB` to a different path to keep a project separate.

The gateway has its own variables, listed under **Run the bot gateway** above.

By default TLDR makes no network calls. It does when you run the gateway, use `--relay` or TLDR Cloud, or set `TLDR_ASK_MODEL`. Your agent still sends its own traffic to its provider, including any question or screenshot you give it.

<details>
<summary><b>Security and GDPR details</b></summary>

<br>

- **Images and audio are not saved**: `EphemeralSttEngine` and `EphemeralVisionEngine` process raw `Uint8Array` buffers in memory and zero-fill every byte inside `finally {}` (`purgeEphemeralBuffer`).
- **Card questions stay in the card**: quick questions answered inside a card come from the proposal text and are deleted when you decide. Questions you send with *Ask first* go to your agent, because it is the one answering.
- **Verified webhooks**: the gateway rejects any request that fails the platform's check. Slack, GitHub and Discord sign requests. Telegram and GitLab send a secret token.
- **Human-only commits**: see [Who can approve](#who-can-approve).
- **Right to Erasure & Portability**: `SqliteDecisionLedger.eraseWorkspace(workspace)` (GDPR Art. 17) hard-deletes all workspace rows, and `exportWorkspaceJson(workspace)` (Art. 20) produces portable JSON exports.

To let a model write the answers inside a card, set `TLDR_ASK_MODEL=anthropic` and `ANTHROPIC_API_KEY` before starting the server (optional `TLDR_ASK_MODEL_ID`, default `claude-haiku-5-5`). It sees only the card and the proposal text.

</details>

## Who can approve

The agent has no tool that approves a decision. It does have a tool that can erase the log, so keep an export if you need a permanent record. `tldr_decide_commit` needs a one-time token that goes to the card's UI and is left out of what the model sees. The other ways to answer are the client's form, the CLI, the browser page and verified webhooks from a chat app, GitHub or GitLab. The local version has no login, so `--http` only answers this computer. It refuses public addresses and requests that come through a tunnel or proxy.

> [!WARNING]
> An agent with a shell on the same machine can run the CLI's `decide` command or edit the SQLite file. If you need to rule that out, run TLDR where the agent can't write.

## Known limits

- Audio isn't transcribed out of the box. `packages/stt-vision` accepts audio, and you have to connect your own speech endpoint in code.
- Screenshots are read by your agent, through the chat or the browser page. The image box inside the MCP card only checks the file.
- On GitHub and GitLab you answer with a comment, `/tldr choose a`. The `tldr/decision` check applies to one commit, so a new push needs a new decision.
- There is no npm package yet.

## Roadmap

```mermaid
flowchart LR
    subgraph done["Done, in this repo"]
        direction TB
        d1["Claude Code plugin"] ~~~ d5["Skill for Claude and<br>ChatGPT chat"] ~~~ d2["Ask first, notes, screenshots"] ~~~ d3["Searchable decision log"] ~~~ d4["Slack, Discord, Telegram,<br>GitHub, GitLab gateway"]
    end
    subgraph next["Next, no date yet"]
        direction TB
        n1["npm package"]
    end
    subgraph cloud["TLDR Cloud, early access"]
        direction TB
        c1["Shared team log"] ~~~ c2["One-click chat apps"] ~~~ c3["Voice questions"]
    end
    subgraph ent["Enterprise, planned"]
        direction TB
        e1["Sync between your computer,<br>remote machines, chat<br>and channels like Slack"] ~~~ e2["Secure tunnel run by us,<br>with login"]
    end
    done ==> next
    done -.-> cloud
    cloud -.-> ent
```

TLDR Cloud is the hosted version, and it has a [waitlist](https://thetldr.app/#cloud). The Slack, Discord and Telegram gateway in this repo works today with your own bot. The Enterprise sync isn't built yet. It would keep one decision log across all of those places. To ask for something else, [open an issue](https://github.com/134ch/tldr/issues).

## Contributing

```bash
git clone https://github.com/134ch/tldr && cd tldr
npm test
```

The tests use Node's built-in runner, and there is no build step.

| Package | What it does |
| --- | --- |
| [`packages/core`](packages/core/) | Turns long text into a decision, holds the lock, saves the result in SQLite |
| [`packages/mcp`](packages/mcp/) | The local program Claude Code starts, and the decision card |
| [`packages/cli`](packages/cli/) | The `tldr` command: `trim`, `lock`, `pending`, `decide`, `ledger`, `channels serve` |
| [`packages/channels`](packages/channels/) | Slack, Discord, Telegram, GitHub and GitLab |
| [`packages/stt-vision`](packages/stt-vision/) | In-memory image and audio handling. Transcription needs your own speech endpoint |

## License

[Apache-2.0](LICENSE)
