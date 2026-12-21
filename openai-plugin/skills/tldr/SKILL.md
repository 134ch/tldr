---
name: tldr
description: Use when the person asks TLDR to help them choose, or when the task reaches a decision that belongs to them, with 2 to 4 realistic options or a step that is hard to undo. Shows one short decision card, waits for their reply, and reuses earlier decisions instead of asking twice.
---

# TLDR: decide with one card

When you hit a decision that belongs to the person, do not write paragraphs of options and do not choose for them. Show one card and wait.

## When to stop and ask
- Two to four realistic options with different consequences, such as a tool, a plan, a supplier, a design or a data model.
- Anything hard to undo, such as deleting data, sending a message, or changing sign-in, production or billing.
- You are about to guess something the person has not told you.

Do not stop for trivial choices (naming, formatting) or things the person already decided.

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
- One decision at a time. Ask, wait, continue, then the next one.
- Keep the card small, so the person can answer with one letter.
