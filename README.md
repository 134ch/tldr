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

## Open-Source Packages (`134ch/tldr`)

- [`packages/core/`](packages/core/) (`@134ch/tldr-core`) — `TRIM / LOCK / DECIDE / RUN` state machine, protocol envelope types, and Semantic Decision Ledger contracts.
- [`packages/stt-vision/`](packages/stt-vision/) (`@134ch/tldr-stt-vision`) — Provider-agnostic Push-to-Talk ASR and Screenshot Vision VLM interfaces with zero-retention ephemeral buffer purging.
- [`packages/mcp/`](packages/mcp/) (`@134ch/tldr-mcp`) — `MCP Apps (SEP-1865)` server contracts and `ui://tldr/decision-card` tool schema for Claude, ChatGPT, and VS Code.
- [`packages/cli/`](packages/cli/) (`@134ch/tldr`) — Terminal CLI command definitions (`init`, `connect`, `lock`) with local clipboard image and mic capture hooks.
- [`packages/channels/`](packages/channels/) (`@134ch/tldr-channels`) — Native channel adapter contracts for Slack Block Kit, Discord Components, Telegram Bot, GitHub PRs, and GitLab MRs.

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
