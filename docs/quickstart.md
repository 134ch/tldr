# Quickstart by client

Pick the app you already use. Chat apps come first because they need nothing on your computer. Every section ends with one test prompt, so you know it works:

```text
Use TLDR to ask me: Redis or JWT for sessions?
```

| You use | Time | Needs | Section |
| --- | --- | --- | --- |
| Claude (web, desktop, mobile) | 1 min | Nothing | [Claude chat](#claude-chat) |
| ChatGPT | 2 min | Nothing | [ChatGPT chat](#chatgpt-chat) |
| Claude Code | 1 min | Nothing | [Claude Code](#claude-code) |
| Claude Desktop, Gemini CLI, Antigravity | 5 min | A clone of this repo and Node.js | [Local MCP server](#claude-desktop-gemini-cli-antigravity) |
| Slack, Discord, Telegram, GitHub, GitLab | 15 min | Your own bot or token | [Chat apps and pull requests](#slack-discord-telegram-github-gitlab) |
| Scripts and CI | 5 min | A clone of this repo | [CLI](#scripts-and-ci) |

In chat apps TLDR is a skill, so the model is told to wait for you. Nothing technical stops it. Only the Claude Code plugin and the MCP clients below keep your answer away from the model. See [the README](../README.md#use-tldr-in-claude-or-chatgpt-chat) for the full list of differences.

## Claude chat

1. Open [Plugins](https://claude.ai/customize/plugins) on the web or desktop app.
2. Choose **Add > Add marketplace**, enter `134ch/tldr`, then add **tldr**.
3. Start a chat and send the test prompt. You get a card with options. Reply with a letter, a note or a question.

Decisions are not remembered between chats. Ask Claude to save them, add the resulting `tldr-decisions.md` to your Claude project, and new chats in that project can read it.

## ChatGPT chat

| Plan | Steps |
| --- | --- |
| Business, Enterprise, Edu | Download [tldr-skill.zip](https://github.com/134ch/tldr/raw/main/assets/tldr-skill.zip). In ChatGPT open **Plugins > Skills > Create > Upload from your computer**. Your admin may need to allow it. |
| Other plans | Create a project and paste the text of [SKILL.md](../skills/tldr/SKILL.md) into its instructions. |

Then send the test prompt in that project.

## Claude Code

```text
/plugin marketplace add 134ch/tldr
/plugin install tldr@tldr
```

Send the test prompt. Claude Code shows a form and Claude waits. After that the plugin's skill decides when to ask, so you don't need to mention TLDR. Update with `claude plugin update tldr@tldr`, remove with `claude plugin uninstall tldr@tldr`.

## Claude Desktop, Gemini CLI, Antigravity

These clients have no plugin, so you run the MCP server from a clone and tell the agent when to use it.

```bash
git clone https://github.com/134ch/tldr ~/tldr
```

Add the server to the client's MCP config. Use the absolute path of your clone.

| Client | Config file |
| --- | --- |
| Claude Desktop | `claude_desktop_config.json` |
| Gemini CLI | `~/.gemini/settings.json` |
| Antigravity | `~/.gemini/antigravity/mcp_config.json` |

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

Then add this to the client's custom or project instructions:

```text
When you need me to choose between options, call tldr_lock_decision,
then tldr_await_decision, and wait for my answer. Never choose for me.
```

If the client can't show the form, answer from a second terminal:

```bash
node ~/tldr/packages/cli/src/cli.ts pending
node ~/tldr/packages/cli/src/cli.ts decide <LOCK_ID>
```

Or start the server with `--http --port 3333` and open the `/approve/...` link it prints. That mode only answers this computer.

## Slack, Discord, Telegram, GitHub, GitLab

Run the gateway with your own bot or token. It reads these environment variables, and starts only the channels whose variables are all set:

| Channel | Variables |
| --- | --- |
| Slack | `TLDR_SLACK_SIGNING_SECRET`, `TLDR_SLACK_BOT_TOKEN`, optional `TLDR_SLACK_CHANNEL` |
| Telegram | `TLDR_TELEGRAM_BOT_TOKEN`, optional `TLDR_TELEGRAM_SECRET_TOKEN`, `TLDR_TELEGRAM_CHAT_ID`, `TLDR_TELEGRAM_ALLOWED_USER_IDS` |
| Discord | `TLDR_DISCORD_PUBLIC_KEY`, `TLDR_DISCORD_BOT_TOKEN`, optional `TLDR_DISCORD_CHANNEL_ID` |
| GitHub | `TLDR_GITHUB_WEBHOOK_SECRET`, `TLDR_GITHUB_TOKEN` |
| GitLab | `TLDR_GITLAB_WEBHOOK_TOKEN`, `TLDR_GITLAB_TOKEN`, optional `TLDR_GITLAB_URL` |

```bash
node packages/cli/src/cli.ts channels serve --port 8787
```

The chat apps must reach the gateway over public HTTPS, and the gateway checks each platform's signature. On GitHub and GitLab you answer with a comment such as `/tldr choose a`. See [packages/channels](../packages/channels) for each platform's webhook setup.

## Scripts and CI

```bash
node packages/cli/src/cli.ts lock "Option A: Roll back now. Option B: Patch forward." --db ./tldr-ledger.sqlite
node packages/cli/src/cli.ts wait <lockId> --db ./tldr-ledger.sqlite
```

`wait` blocks until a person runs `decide <lockId>`.
