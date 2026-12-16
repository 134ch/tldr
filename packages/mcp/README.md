# `@134ch/tldr-mcp`

Model Context Protocol (`2025-03-26` + `MCP Apps SEP-1865`) server, interactive `ui://tldr/decision-card` renderer, and lock-decision toolset for **TLDR (`Trim · Lock · Decide · Run`)**.

## Transports

- **Stdio JSON-RPC 2.0 (default)** — For Claude Desktop, Claude Code, Gemini CLI, and Antigravity `mcp_config.json`:
  ```bash
  node packages/mcp/src/server.ts --db ./tldr-ledger.sqlite --workspace default
  ```
- **Streamable HTTP (`--http`)** — Serves `POST /mcp` (JSON-RPC 2.0 with CORS), `GET /health`, and `GET /ui/decision-card`:
  ```bash
  node packages/mcp/src/server.ts --http --port 3333 --db ./tldr-ledger.sqlite
  ```

## MCP Tools & UI Resource

- **UI Resource (`SEP-1865`)**: `ui://tldr/decision-card` (`mimeType: text/html;profile=mcp-app`) — Self-contained HTML/CSS/JS Lock Card with 1-click `postMessage` `tools/call` (`tldr_decide_commit`), speculative chips, Push-to-Talk STT, and `Ctrl+V` screenshot paste (`tldr_ask_in_lock`).
- **`tldr_trim`**: Distills raw prose or diffs into a 3-line `DecisionBrief` with options and speculative chips.
- **`tldr_lock_decision`**: Accepts `rawText` or structured `{ decisionId, title, lines, options }` and returns `LockEnvelope` + `_meta.ui.resourceUri: 'ui://tldr/decision-card'`.
- **`tldr_ask_in_lock`**: Answers `chip`, `stt` (`base64Audio`), or `vision` (`base64Image`) side-queries inside `LOCK` with zero main-thread leak and immediate `Uint8Array` zeroing.
- **`tldr_decide_commit`**: Signs human choice, purges ephemeral queries, writes SHA-256 precedent to SQLite, and transitions to `RUN`.
- **`tldr_ledger_manage`**: Runs `lookup`, `list`, `export`, or GDPR Art. 17 `erase` on `SqliteDecisionLedger`.

## Client Snippets

### Gemini CLI / Antigravity (`mcp_config.json`)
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

### Claude Desktop / Claude Code
```bash
claude mcp add tldr -- node packages/mcp/src/server.ts --workspace default
```

### ChatGPT (Streamable HTTP)
```bash
node packages/mcp/src/server.ts --http --port 3333
# Connect MCP endpoint: http://127.0.0.1:3333/mcp
```

## Tests

```bash
node --test packages/mcp/test/mcp.test.ts
```
