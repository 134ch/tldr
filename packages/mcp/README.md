# `@134ch/tldr-mcp`

Model Context Protocol (`2025-03-26` + `MCP Apps SEP-1865`) server, host-adaptive `ui://tldr/decision-card` renderer, and lock-decision toolset for **TLDR (`Trim · Lock · Decide · Run`)**.

## Transports

- **Stdio JSON-RPC 2.0 (default)** — For Claude Desktop, Claude Code, Gemini CLI, and Antigravity `mcp_config.json`:
  ```bash
  node packages/mcp/src/server.ts --db ./tldr-ledger.sqlite --workspace default
  ```
- **Streamable HTTP (`--http`)** — Serves `POST /mcp` (JSON-RPC 2.0), `GET /health`, and `GET /ui/decision-card` to this computer only. There is no login, so public addresses, tunnels and other websites are refused:
  ```bash
  node packages/mcp/src/server.ts --http --port 3333 --db ./tldr-ledger.sqlite
  ```
- **Zero-Install Open-Core Cloud MCP**: Connect directly to `https://thetldr.app/mcp` in Claude, ChatGPT, or Gemini.

## Host-Adaptive `ui://tldr/decision-card` (`SEP-1865`)

`renderDecisionCardHtml({ hostTheme })`, `GET /ui/decision-card?host=claude|chatgpt|gemini|auto`, and `resources/read` (`ui://tldr/decision-card?hostTheme=...`) render self-contained HTML/CSS/JS that adapts dynamically via `SEP-1865` `ui/initialize` / `hostContext` (and a standalone host switcher pill):

- **Claude (`data-theme="claude"`)**: `#FAF9F5` parchment paper, `#F3F1EA` tray, `#C96442` terracotta accent/recommended border & keycap.
- **ChatGPT (`data-theme="chatgpt"`)**: `#FFFFFF` paper, `#F4F4F4` tray, `#0D0D0D` charcoal-black accent & keycap.
- **Gemini (`data-theme="gemini"`)**: `#FFFFFF` paper, `#F0F4F9` tray, `#0B57D0` cobalt accent & `#D3E3FD` recommended highlight.
- **Uncropped Vision Inspection**: Pasted screenshots and themed SVG diagnostic previews (`viewBox="0 0 640 340"`) render with `object-fit: contain` (click to expand) and immediately zero-fill `Uint8Array` media buffers.

## MCP Tools & UI Resource

- **UI Resource (`SEP-1865`)**: `ui://tldr/decision-card` (`mimeType: text/html;profile=mcp-app`) — Self-contained HTML/CSS/JS Lock Card with 1-click `postMessage` `tools/call` (`tldr_decide_commit`), speculative chips, Push-to-Talk STT, `Ctrl+V` screenshot paste, and themed Sample SVG preview (`tldr_ask_in_lock`).
- **`tldr_trim`**: Distills raw prose or diffs into a 3-line `DecisionBrief` with options and speculative chips.
- **`tldr_lock_decision`**: Accepts `rawText` or structured `{ decisionId, title, lines, options }` and returns `LockEnvelope` + `_meta.ui.resourceUri: 'ui://tldr/decision-card'`.
- **`tldr_ask_in_lock`**: Answers `chip`, `stt` (`base64Audio`), or `vision` (`base64Image`) side-queries inside `LOCK` with zero main-thread leak and immediate `Uint8Array` zeroing.
- **`tldr_await_decision`**: The agent waits here for the person's choice (`pending` / `committed` / `cancelled`). Uses MCP elicitation to ask the person directly when the client supports it (stdio).
- **`tldr_decide_commit`**: Card only (`_meta.ui.visibility: ["app"]`). Commits the person's click; requires the one-time approval token that only the card receives in the lock result's `_meta`. Purges ephemeral queries, writes the SHA-256 precedent to SQLite, and transitions to `RUN`.

In `--http` mode the server also serves `GET/POST /approve/<lockId>?t=<token>`, a plain approval page whose link is printed to the server's terminal for every new decision.
- **`tldr_ledger_manage`**: Runs `lookup`, `list`, `export`, or GDPR Art. 17 `erase` on `SqliteDecisionLedger`.

## Client Snippets

### Remote Open-Core Cloud MCP (`https://thetldr.app/mcp`)

- **Claude Code**: `claude mcp add --transport http tldr https://thetldr.app/mcp`
- **ChatGPT**: Add Remote MCP connector URL `https://thetldr.app/mcp`
- **Gemini CLI / Antigravity**:
  ```json
  {
    "mcpServers": {
      "tldr-cloud": {
        "httpUrl": "https://thetldr.app/mcp",
        "headers": { "X-TLDR-Workspace": "default" }
      }
    }
  }
  ```

### Local Apache-2.0 Stdio / HTTP MCP

#### Gemini CLI / Antigravity (`mcp_config.json`)
```json
{
  "mcpServers": {
    "tldr": {
      "command": "node",
      "args": ["packages/mcp/src/server.ts", "--workspace", "default"]
    }
  }
}
```

#### Claude Desktop / Claude Code
```bash
claude mcp add tldr -- node packages/mcp/src/server.ts --workspace default
```

Claude and ChatGPT chats can't use local TLDR. [Add the skill](../../README.md#use-tldr-in-claude-or-chatgpt-chat) there instead.

## Tests

```bash
node --test packages/mcp/test/mcp.test.ts
```
