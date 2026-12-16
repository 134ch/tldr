# `@134ch/tldr-core`

Apache-2.0 transactional decision runtime, deterministic proposal distiller, and SQLite Semantic Decision Ledger for **TLDR (`Trim · Lock · Decide · Run`)**.

- Zero external npm dependencies (runs natively on Node 22 via `--experimental-strip-types` / type stripping and built-in `node:sqlite` + `node:crypto`).
- **Deterministic Distiller (`trimProposal`)**: converts prose, option lists (`Option A/B`, `1./2.`, `-`), or unified code diffs into a 3-line `DecisionBrief`, 2–4 `DecisionOption`s (with 1 `recommended: true`), and 3 `SpeculativeChip`s (`why`, `impact`, `reversibility`).
- **Transactional Runtime (`TldrDecisionRuntime`)**: enforces `TRIM -> LOCK -> DECIDE -> RUN`, keeps `askInLock` side-channel queries (`chip`, `stt`, `vision`) isolated with `sideQueriesLeakedToMainAgent: 0`, and purges ephemeral queries upon `decide()`.
- **Semantic Decision Ledger (`SqliteDecisionLedger`)**: stores committed decisions with 12-char SHA-256 commit hashes, matches precedents via normalized word + char-3gram cosine similarity, exports workspace JSON, and performs GDPR Art. 17 hard deletion via `eraseWorkspace()`.

## Exports

- Types: `DecisionStage`, `EphemeralQueryMode`, `DecisionOption`, `SpeculativeChip`, `DecisionBrief`, `LockEnvelope`, `DecisionCommitPayload`, `LedgerPrecedent`, `DecisionRuntime`, `EphemeralInquiryAnswer`, `CommitWithHash`, `LedgerDecisionRecord`, `TrimProposalOptions`, `TldrRuntimeOptions`
- Functions & Classes: `trimProposal`, `SqliteDecisionLedger`, `TldrDecisionRuntime`

## Test

```bash
node --test packages/core/test/core.test.ts
```
