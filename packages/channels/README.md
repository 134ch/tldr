# `@134ch/tldr-channels`

Cross-channel Lock Card adapters, webhook verifiers, ephemeral side-query formatters, and committed-update payload builders for **TLDR (`Trim · Lock · Decide · Run`)**.

Zero external npm dependencies — built for native Node.js v22 TypeScript execution (`node:crypto`, `node:test`).

## Supported Surfaces

- **Slack (`src/slack.ts`)** — `SlackBlockKitAdapter` (`header`, `section`, `context`, `actions` buttons; `buildEphemeralReply` for `chat.postEphemeral`; `buildCommittedUpdate` for `chat.update`) + `verifySlackSignature(signingSecret, timestamp, rawBody, signatureHeader)`
- **GitHub PR (`src/github-pr.ts`)** — `GitHubPrGateAdapter` (Markdown PR comment + inline SVG status badges; `tldr/decision` Check Run payload transitioning `in_progress` -> `completed` / `success`; in-place PR comment commit update) + `verifyGitHubSignature(secret, rawBody, signatureHeader)`
- **GitLab MR (`src/gitlab-mr.ts`)** — `GitLabMrGateAdapter` (MR note card + external pipeline commit status transitioning `pending` -> `success` + ephemeral inquiry notes) + `verifyGitLabToken(expectedToken, headerToken)`
- **Telegram (`src/telegram.ts`)** — `TelegramInlineAdapter` (`sendMessage` with `reply_markup.inline_keyboard` callback buttons bounded to 64 UTF-8 bytes, voice-note inquiry caption reply builder with zero audio retention, `answerCallbackQuery`, and `editMessageText` commit payload)
- **Discord (`src/discord.ts`)** — `DiscordComponentsAdapter` (Embed + ActionRow Buttons `type: 1` / `type: 2`, `flags: 64` ephemeral interaction response builder, and `type: 7` `UPDATE_MESSAGE` committed embed builder)

## Bot gateway (`src/gateway.ts`)

`ChannelGateway` turns the renderers into working bots: it posts each pending decision from the shared SQLite ledger, verifies the platform's webhook signature (Slack HMAC, Discord Ed25519, Telegram secret token, GitHub HMAC, GitLab token), commits the click or `/tldr choose b` comment as that person, and edits every posted card once the decision is made. Run it with `tldr channels serve`; the environment variables and webhook URLs are listed in the [main README](../../README.md#channels-slack-telegram-discord-github-gitlab).

## Quick Usage

```ts
import {
  SlackBlockKitAdapter,
  GitHubPrGateAdapter,
  GitLabMrGateAdapter,
  TelegramInlineAdapter,
  DiscordComponentsAdapter,
  verifySlackSignature,
  verifyGitHubSignature,
  verifyGitLabToken
} from './src/index.ts';
```

All adapters implement `ChannelDecisionAdapter` (`publishLockCard` and `updateCommittedCard`) deterministically in memory and accept an optional `transport` callback for live API delivery.

## Running Tests

```bash
node --test packages/channels/test/channels.test.ts
```
