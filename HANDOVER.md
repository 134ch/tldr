# Handover: tldr (public core app)

Snapshot: 18 Dec 2026, written from the account-wide handover. Private side of the project: `134ch/tldr-hq` (decisions, website, startup dossier). Work happens in the Claude Code project "START".

## What this is

TLDR (Trim, Lock, Decide, Run) is Bach's newest startup idea: decision cards for AI agents inside chat, CLI, MCP and channels. This repo is the public Apache-2.0 core. Website and remote MCP: https://thetldr.app (domain registered 16 Dec 2026).

## Status on 17 Dec 2026 (last check in START)

- Core app is tryable, not production ready. `npm test` passed 39 tests on main. CLI (init, trim, lock, ledger list/lookup/export) and the local stdio MCP server work. Remote MCP at https://thetldr.app/mcp responds.
- Problems found on main: an agent could commit a decision by itself (no real human pause); the README `--choose` example failed (option ids are `opt-1` or `1`); Ask only did keyword matching; channels had no bots or webhook endpoints; remote MCP had no auth; cloud trim (Workers AI) gave generic lines.
- Fix PR: tldr PR #2 (with tldr-hq PR #3). Claims: decisions always need a human, README example works, Ask answers from the proposal, channel bots added, cloud trim fixed, ledger and GDPR form security holes closed. Still open for review on 18 Dec.

## Open items and next steps

1. Bach reviews and merges tldr PR #2 together with tldr-hq PR #3.
2. Before deploy: run the new D1 migration (START offered to run it once Bach agrees).
3. After deploy, thetldr.app/mcp requires a workspace API key. Keys can only be created through the API for now (no website form yet).
4. MCP auth plan: Claude Code and other CLIs use the workspace API key; Claude.ai and ChatGPT use OAuth login where the user pastes the key once. No third-party account needed.

## Rules to keep

- Keep the public repo strictly to Apache-2.0 packages; private material stays in tldr-hq.
- Mark unbuilt features as "Early access" or "Planned" on public pages.

## Key links

- Website preview artifact: https://claude.ai/artifact/PHfL9DwFa6KBmomzJaGnWr
- Open branches: `claude/project-thread-2ndeb5`, `claude/project-thread-9s2ogv`
