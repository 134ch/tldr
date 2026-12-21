---
name: tldr
description: Use when you reach a real fork the person must decide (architecture, data model, dependency, destructive or hard-to-undo step, or any choice with 2-4 plausible options), or when the person asks TLDR to help them choose. Presents one short decision card, waits for the person, and reuses earlier decisions instead of asking twice.
---

# TLDR: decide with one card, not a wall of text

When you hit a decision that belongs to the person, do not write paragraphs of options and do not choose for them.

Pick the mode by looking at your tools:
- **You have `tldr_lock_decision`** (Claude Code and other local clients, or TLDR Cloud): follow "Steps with the TLDR tools".
- **You don't** (Claude or ChatGPT chat): follow "Steps in chat". Do not mention missing tools or ask the person to install anything.

## When to stop and ask
- Two to four plausible options with different consequences (store, library, schema, API shape).
- Anything hard to undo: dropping data, force-pushing, touching auth, production or billing.
- You are about to guess something the person has not told you.

Do not stop for trivial choices (naming, formatting) or things the person already decided.

## Steps with the TLDR tools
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

## Steps in chat
1. **Check earlier decisions.** Look in this chat and in any `tldr-decisions.md` among the project files or attachments. If one matches and still applies, use it and say so in one line. Do not ask again.
2. **Show one card and end your turn.** Write it in the person's language, in this shape:

   > **Decision needed: Pick a session store**
   > Login sessions need to be revocable.
   >
   > **A. Redis session index (recommended):** instant sign-out everywhere, one more service to run.
   > **B. Stateless JWT:** no extra service, sign-out waits up to 15 minutes.
   >
   > Reply with a letter. You can add a note, or ask me something first.

   Use 2 to 4 options and at most one recommendation. Keep the context to 3 short lines. Put each option on its own line. If the app gives you a tool that shows tappable choices, use it for the options. Write nothing after the card, and do not start on any option.
3. **Read the reply.**
   - A letter or a clear choice: go to step 4. If it carries a note, follow it.
   - A question or a screenshot: answer it briefly, then show the options again. A question is not a choice.
   - "You choose" or similar: take the recommended option and say that you did.
   - Unclear: ask which letter they mean. Do not guess.
4. **Confirm in one line, then continue** with that option: `Decided: A. Redis session index. Note: keep the TTL at 24h.`
5. **Keep a log when they want one.** Chats do not remember decisions from other chats. When the person asks to save the decisions, or the work is finished and at least one decision was made, offer the log once. If they want it, create `tldr-decisions.md` as a file they can download, or show it as text if you cannot create files. Include the entries from any earlier `tldr-decisions.md` they gave you, then add the new ones:

   ```markdown
   ## 2026-01-31: Pick a session store
   - Chosen: A. Redis session index
   - Not chosen: B. Stateless JWT
   - Note: keep the TTL at 24h
   ```

   Tell them to add the file to their project so that new chats in it can read it. Never say a decision is saved unless you made the file. Leave out passwords, keys and other secrets.

## Rules
- Never call `tldr_decide_commit`. It is for the person only.
- One decision at a time. Ask, wait, continue, then the next one.
- Keep the card small. The point is that the person can decide in one click.
