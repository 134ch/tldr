---
name: tldr
description: Use when you reach a real fork the person must decide (architecture, data model, dependency, destructive or hard-to-undo step, or any choice with 2-4 plausible options). Presents one short decision card, waits for the person, and reuses earlier decisions instead of asking twice.
---

# TLDR: decide with one card, not a wall of text

When you hit a decision that belongs to the person, do not write paragraphs of options and do not choose for them. Use the TLDR tools.

## When to stop and ask
- Two to four plausible options with different consequences (store, library, schema, API shape).
- Anything hard to undo: dropping data, force-pushing, touching auth, production or billing.
- You are about to guess something the person has not told you.

Do not stop for trivial choices (naming, formatting) or things the person already decided.

## Steps
1. **Check precedent first.** Call `tldr_ledger_manage` with action `lookup` and a short query describing the decision. If a matching earlier decision exists and still applies, use it and say so in one line. Do not ask again.
2. **Lock.** Call `tldr_lock_decision` with:
   - `title`: the question, one line, starting with a verb ("Pick a session store").
   - `lines`: up to 3 short lines of context.
   - `options`: 2 to 4. Each has a short `label` (no commas, under 40 characters), a one-line `summary` with the tradeoff, and `recommended: true` on at most one. Put the safest reversible option first when unsure.
3. **Wait.** Call `tldr_await_decision` with the `lockId`. Do not continue the task, and do not choose for the person. What it returns:
   - `pending`: call it again.
   - `question`: the person asked something before deciding (maybe with a screenshot attached as an image). Answer it in a short reply, grounded in this task, then call `tldr_await_decision` again.
   - `paused`: the person closed the form to talk to you, often to paste a screenshot. End your turn. When they write, answer (read any image they pasted), then call `tldr_await_decision` again so they can choose.
   - `committed`: go to step 5. If it carries a `note`, follow it.
4. **Tell the person how to answer** if they do not see a prompt: run `node ${CLAUDE_PLUGIN_ROOT}/packages/cli/src/cli.ts pending` and then `decide <lockId>` (or `tldr pending` if the CLI is linked) in a second terminal.
5. **Continue** with the option returned. Mention the choice (and note, if any) in one line.

If the person asks a question in the chat while a decision is open, answer it, then call `tldr_await_decision` again. The lock stays open until they choose.

## Rules
- Never call `tldr_decide_commit`. It is for the person only.
- One decision at a time. Lock, wait, continue, then the next one.
- Keep the card small. The point is that the person can decide in one click.
