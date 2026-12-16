# TLDR — Trim · Lock · Decide · Run

**Transactional LLM Decision Runtime** (Apache 2.0)

Stop reading 1,000-word chatbot walls and typing follow-up paragraphs. **TLDR** turns verbose AI agent outputs, PR diffs, and blocking tool forks into single-focus, zero-type decision cards across **Claude & ChatGPT (`MCP Apps SEP-1865`)**, **Terminal CLI**, **Slack**, **Discord**, **Telegram**, **GitHub PRs**, and **GitLab MRs**.

---

## Core Execution Loop

```text
  [1. TRIM] ──▶ [2. LOCK] ──▶ [3. DECIDE] ──▶ [4. RUN]
```

1. **Trim** — Distills raw agent prose or code diffs into a 3-line decision brief with structured options and a recommended choice.
2. **Lock** — Pauses the parent agent on **one** decision node at a time. Humans clarify context inside the card via **1-Click speculative chips**, **Push-to-Talk Speech-to-Text**, or **`Ctrl+V` Screenshot Paste/Drop**—without polluting the main thread or jumping to unrelated questions.
3. **Decide** — Commits a single atomic choice signed by a human reviewer.
4. **Run** — Wakes the paused agent or CI merge gate (`tldr/decision: passing`) and logs the precedent into the Semantic Decision Ledger.

---

## Repository Structure (`134ch/tldr`)

- [`apps/web/`](apps/web/) — Phase 1 Website Frontend, Tri-Modal Interactive Playground, Cloud/Enterprise Onboarding (`access.html`), and GDPR Compliance & DPA Portal (`gdpr.html`).
- `packages/core/` *(Phase 2)* — `TRIM / LOCK / DECIDE / RUN` state machine, speculative context pre-fetcher, and Semantic Decision Ledger.
- `packages/mcp/` *(Phase 2)* — `MCP Apps (SEP-1865)` server rendering interactive decision cards natively inside Claude, ChatGPT, and VS Code.
- `packages/cli/` *(Phase 2)* — Terminal TUI with hotkey Push-to-Talk mic and clipboard screenshot attach (`npx @134ch/tldr init`).
- `packages/channels/` *(Phase 2)* — Native adapters for Slack Block Kit, Discord Components v2, Telegram Inline Keyboards (`editMessageText`), GitHub PR checks, and GitLab MR bots.

---

## Local Frontend Preview

```bash
npm run dev
# Serves apps/web on http://127.0.0.1:4321
```

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
