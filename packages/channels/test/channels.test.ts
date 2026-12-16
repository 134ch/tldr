import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import type { DecisionCommitPayload, LockEnvelope } from '../../core/src/index.ts';
import {
  DISCORD_COLOR_COMMITTED,
  DISCORD_COLOR_LOCK,
  DiscordComponentsAdapter,
  GitHubPrGateAdapter,
  GitLabMrGateAdapter,
  SlackBlockKitAdapter,
  TelegramInlineAdapter,
  verifyGitHubSignature,
  verifyGitLabToken,
  verifySlackSignature
} from '../src/index.ts';
import type { ChannelDecisionAdapter, ChannelSurface, RenderedChannelMessage } from '../src/index.ts';

function makeEnvelope(overrides?: Partial<LockEnvelope>): LockEnvelope {
  return {
    lockId: 'lock_auth_412',
    stage: 'LOCK',
    agentRunId: 'run_edge_01',
    createdAtIso: '2026-12-16T10:30:00.000Z',
    brief: {
      decisionId: 'dec_auth_session',
      title: 'Choose session revocation backing store',
      lines: [
        'Refactor src/auth/session.ts without breaking mobile refresh tokens.',
        'Global revocation latency target is < 5 ms across edge regions.',
        '2 files touched; schema migration is not required for Option A.'
      ],
      options: [
        {
          id: 'opt-redis',
          label: 'Redis Session Index',
          summary: '~2 ms edge lookup with immediate global revoke',
          recommended: true,
          reversible: true
        },
        {
          id: 'opt-jwt',
          label: '15-min Stateless JWT',
          summary: 'Zero store lookup; revocation waits until TTL expires',
          recommended: false,
          reversible: true
        },
        {
          id: 'opt-pg',
          label: 'Postgres Session Table',
          summary: 'Single ACID table; adds ~12 ms per verified request',
          recommended: false,
          reversible: false
        }
      ],
      chips: [
        {
          id: 'why',
          label: 'Why Redis?',
          cachedAnswer: 'Edge revocation completes in < 2 ms without loading primary Postgres.'
        },
        {
          id: 'impact',
          label: 'Code impact',
          cachedAnswer: 'Modifies src/auth/session.ts and src/middleware/verify.ts only.'
        }
      ]
    },
    precedentMatch: {
      precedentId: 'prec_198',
      summary: 'Used Redis index for billing session revoke in PR #198',
      committedBy: '@lead',
      committedAtIso: '2026-11-28T09:15:00.000Z',
      similarityScore: 0.87
    },
    ...overrides
  };
}

function makeCommit(
  lockId: string,
  channel: ChannelSurface,
  overrides?: Partial<DecisionCommitPayload>
): DecisionCommitPayload {
  return {
    lockId,
    decisionId: 'dec_auth_session',
    selectedOptionId: 'opt-redis',
    signer: '@alice',
    channel,
    committedAtIso: '2026-12-16T10:32:00.000Z',
    ...overrides
  };
}

test('index re-exports all 5 adapter classes and 3 webhook verifiers', () => {
  const adapters: ChannelDecisionAdapter[] = [
    new SlackBlockKitAdapter(),
    new GitHubPrGateAdapter(),
    new GitLabMrGateAdapter(),
    new TelegramInlineAdapter(),
    new DiscordComponentsAdapter()
  ];
  assert.deepEqual(
    adapters.map((a) => a.surface),
    ['slack', 'github-pr', 'gitlab-mr', 'telegram', 'discord']
  );
  assert.equal(typeof verifySlackSignature, 'function');
  assert.equal(typeof verifyGitHubSignature, 'function');
  assert.equal(typeof verifyGitLabToken, 'function');
});

test('SlackBlockKitAdapter builds Block Kit lock card, chat.postEphemeral, and chat.update commit', async () => {
  const sent: unknown[] = [];
  const adapter = new SlackBlockKitAdapter({
    transport: (payload) => {
      sent.push(payload);
    }
  });
  const envelope = makeEnvelope();

  const rendered = await adapter.publishLockCard(envelope, 'C0123DEPLOY');
  assert.equal(rendered.surface, 'slack');
  assert.equal(rendered.lockId, envelope.lockId);
  assert.match(rendered.externalMessageId, /^1700\d{6}\.\d{6}$/);

  const post = adapter.getPublishedPayload(rendered.externalMessageId);
  assert.ok(post);
  assert.equal(post.method, 'chat.postMessage');
  assert.equal(post.channel, 'C0123DEPLOY');

  const header = post.blocks.find((b) => b.type === 'header');
  const section = post.blocks.find((b) => b.type === 'section');
  const actionsBlocks = post.blocks.filter((b) => b.type === 'actions');
  assert.ok(header && header.type === 'header');
  assert.match(header.text.text, /Choose session revocation backing store/);
  assert.ok(section && section.type === 'section');
  assert.match(section.text.text, /Precedent match \(87%\)/);
  assert.equal(actionsBlocks.length, 2);

  const decisionActions = actionsBlocks[0];
  assert.ok(decisionActions && decisionActions.type === 'actions');
  assert.equal(decisionActions.elements.length, 3);
  assert.equal(decisionActions.elements[0]?.style, 'primary');
  assert.equal(decisionActions.elements[1]?.style, undefined);
  assert.equal(decisionActions.elements[0]?.action_id, 'tldr_decide:lock_auth_412:opt-redis');

  const ephemeral = adapter.buildEphemeralReply({
    channel: 'C0123DEPLOY',
    user: 'U99ALICE',
    lockId: envelope.lockId,
    query: 'Why Redis?',
    answer: 'Edge revocation completes in < 2 ms without loading primary Postgres.',
    mode: 'chip',
    threadTs: rendered.externalMessageId,
    attachmentSha256: 'abc123def456'
  });
  assert.equal(ephemeral.method, 'chat.postEphemeral');
  assert.equal(ephemeral.channel, 'C0123DEPLOY');
  assert.equal(ephemeral.user, 'U99ALICE');
  assert.equal(ephemeral.thread_ts, rendered.externalMessageId);
  assert.match(JSON.stringify(ephemeral.blocks), /0 leaked to main agent/);
  assert.match(JSON.stringify(ephemeral.blocks), /abc123def456/);

  const commit = makeCommit(envelope.lockId, 'slack', {
    visualAttachmentSha256: 'deadbeef1234'
  });
  await adapter.updateCommittedCard(rendered, commit);
  const committed = adapter.getCommittedPayload(rendered.externalMessageId);
  assert.ok(committed);
  assert.equal(committed.method, 'chat.update');
  assert.equal(committed.channel, 'C0123DEPLOY');
  assert.equal(committed.ts, rendered.externalMessageId);
  assert.equal(
    committed.blocks.some((b) => b.type === 'actions'),
    false
  );
  assert.match(committed.text, /Redis Session Index/);
  assert.match(JSON.stringify(committed.blocks), /deadbeef1234/);
  assert.equal(sent.length, 2);
});

test('verifySlackSignature validates HMAC-SHA256 signatures and rejects invalid/expired payloads', () => {
  const secret = 'slack_signing_secret_xyz';
  const timestamp = '1734345000';
  const rawBody = JSON.stringify({ type: 'block_actions', user: { id: 'U123' } });
  const sig = `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${rawBody}`).digest('hex')}`;

  assert.equal(verifySlackSignature(secret, timestamp, rawBody, sig), true);
  assert.equal(verifySlackSignature(secret, timestamp, Buffer.from(rawBody, 'utf8'), sig), true);
  assert.equal(verifySlackSignature(secret, timestamp, rawBody, sig.replace(/.$/, '0')), false);
  assert.equal(verifySlackSignature('wrong-secret', timestamp, rawBody, sig), false);
  assert.equal(verifySlackSignature(secret, timestamp, `${rawBody} `, sig), false);
  assert.equal(verifySlackSignature(secret, 'not-a-timestamp', rawBody, sig), false);
  assert.equal(verifySlackSignature(secret, timestamp, rawBody, 'v1=1234'), false);
  assert.equal(verifySlackSignature('', timestamp, rawBody, sig), false);

  // Replay window checks when maxAgeSeconds is explicitly supplied
  assert.equal(
    verifySlackSignature(secret, timestamp, rawBody, sig, {
      maxAgeSeconds: 300,
      nowSeconds: 1734345100
    }),
    true
  );
  assert.equal(
    verifySlackSignature(secret, timestamp, rawBody, sig, {
      maxAgeSeconds: 300,
      nowSeconds: 1734346000
    }),
    false
  );
});

test('GitHubPrGateAdapter renders Markdown PR comment + SVG badges and transitions Check Run in_progress -> success', async () => {
  const emitted: unknown[] = [];
  const adapter = new GitHubPrGateAdapter({
    transport: (payload) => {
      emitted.push(payload);
    }
  });
  const envelope = makeEnvelope();

  const rendered = await adapter.publishLockCard(envelope, '134ch/tldr#412@abc123456789');
  assert.equal(rendered.surface, 'github-pr');
  assert.equal(rendered.repository, '134ch/tldr');
  assert.equal(rendered.prNumber, 412);
  assert.equal(rendered.headSha, 'abc123456789');
  assert.equal(rendered.comment.method, 'POST');
  assert.equal(rendered.comment.path, '/repos/134ch/tldr/issues/412/comments');
  assert.match(rendered.comment.statusBadgeSvg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(rendered.comment.statusBadgeSvg, /tldr\/decision/);
  assert.match(rendered.comment.body, /<!-- tldr-lock:lock_auth_412 -->/);
  assert.match(rendered.comment.body, /<details>/);

  const initialCheck = adapter.getCheckRun(envelope.lockId);
  assert.ok(initialCheck);
  assert.equal(initialCheck.name, 'tldr/decision');
  assert.equal(initialCheck.status, 'in_progress');
  assert.equal(initialCheck.conclusion, undefined);
  assert.equal(initialCheck.head_sha, 'abc123456789');

  const ephemeralMd = adapter.buildEphemeralNote({
    lockId: envelope.lockId,
    query: 'Code impact?',
    answer: '2 files only.',
    mode: 'chip'
  });
  assert.match(ephemeralMd, /0 leaked to main agent/);

  const commit = makeCommit(envelope.lockId, 'github-pr', {
    visualAttachmentSha256: 'feedface0011'
  });
  await adapter.updateCommittedCard(rendered, commit);

  const updatedCheck = adapter.getCheckRun(envelope.lockId);
  assert.ok(updatedCheck);
  assert.equal(updatedCheck.name, 'tldr/decision');
  assert.equal(updatedCheck.status, 'completed');
  assert.equal(updatedCheck.conclusion, 'success');
  assert.equal(updatedCheck.completed_at, commit.committedAtIso);

  const updatedComment = adapter.getCommittedComment(rendered.externalMessageId);
  assert.ok(updatedComment);
  assert.equal(updatedComment.method, 'PATCH');
  assert.match(updatedComment.body, /TLDR Decision Committed/);
  assert.match(updatedComment.body, /feedface0011/);
  assert.match(updatedComment.statusBadgeSvg, /passing/);
  assert.equal(emitted.length, 4);
});

test('verifyGitHubSignature validates X-Hub-Signature-256 HMAC-SHA256 and rejects tampered payloads', () => {
  const secret = 'gh_webhook_secret_987';
  const payload = JSON.stringify({ action: 'created', issue: { number: 412 } });
  const header = `sha256=${createHmac('sha256', secret).update(payload).digest('hex')}`;

  assert.equal(verifyGitHubSignature(secret, payload, header), true);
  assert.equal(verifyGitHubSignature(secret, Buffer.from(payload, 'utf8'), header), true);
  assert.equal(verifyGitHubSignature(secret, `${payload}!`, header), false);
  assert.equal(verifyGitHubSignature('other', payload, header), false);
  assert.equal(verifyGitHubSignature(secret, payload, 'sha1=deadbeef'), false);
  assert.equal(verifyGitHubSignature(secret, payload, 'sha256=short'), false);
  assert.equal(verifyGitHubSignature('', payload, header), false);
});

test('GitLabMrGateAdapter creates MR note + pending commit status and transitions to success, plus verifyGitLabToken', async () => {
  const adapter = new GitLabMrGateAdapter();
  const envelope = makeEnvelope();

  const rendered = await adapter.publishLockCard(envelope, '134ch/platform!88@deadbeef99');
  assert.equal(rendered.surface, 'gitlab-mr');
  assert.equal(rendered.projectPath, '134ch/platform');
  assert.equal(rendered.mergeRequestIid, 88);
  assert.equal(rendered.note.path, '/projects/134ch%2Fplatform/merge_requests/88/notes');
  assert.match(rendered.note.body, /Pipeline Gate.*tldr\/decision/);

  const pending = adapter.getPipelineStatus(envelope.lockId);
  assert.ok(pending);
  assert.equal(pending.state, 'pending');
  assert.equal(pending.name, 'tldr/decision');
  assert.equal(pending.path, '/projects/134ch%2Fplatform/statuses/deadbeef99');

  const ephemeral = adapter.buildEphemeralNote({
    targetChannelId: '134ch/platform!88',
    lockId: envelope.lockId,
    query: 'Any migration?',
    answer: 'No schema migration needed.',
    discussionId: 'disc_7'
  });
  assert.equal(ephemeral.ephemeral, true);
  assert.equal(ephemeral.sideQueriesLeakedToMainAgent, 0);
  assert.match(ephemeral.path, /discussions\/disc_7\/notes$/);

  await adapter.updateCommittedCard(rendered, makeCommit(envelope.lockId, 'gitlab-mr'));
  const success = adapter.getPipelineStatus(envelope.lockId);
  assert.ok(success);
  assert.equal(success.state, 'success');
  assert.equal(success.name, 'tldr/decision');

  const updatedNote = adapter.getCommittedNote(rendered.externalMessageId);
  assert.ok(updatedNote);
  assert.equal(updatedNote.method, 'PUT');
  assert.match(updatedNote.body, /tldr\/decision.*success/);

  assert.equal(verifyGitLabToken('gl_secret_token_abc', 'gl_secret_token_abc'), true);
  assert.equal(verifyGitLabToken('gl_secret_token_abc', 'gl_secret_token_abd'), false);
  assert.equal(verifyGitLabToken('gl_secret_token_abc', 'short'), false);
  assert.equal(verifyGitLabToken('', 'gl_secret_token_abc'), false);
});

test('TelegramInlineAdapter builds inline_keyboard, voice inquiry caption reply, and editMessageText commit', async () => {
  const adapter = new TelegramInlineAdapter();
  const envelope = makeEnvelope({
    lockId: 'lock_very_long_identifier_for_telegram_callback_data_boundary_check_123456',
    brief: {
      ...makeEnvelope().brief,
      title: 'Deploy <canary> & verify 99.9% SLA'
    }
  });

  const rendered = await adapter.publishLockCard(envelope, '-100192837465');
  assert.equal(rendered.surface, 'telegram');
  assert.equal(rendered.payload.method, 'sendMessage');
  assert.equal(rendered.payload.parse_mode, 'HTML');
  assert.match(rendered.payload.text, /&lt;canary&gt; &amp; verify/);

  const keyboard = rendered.payload.reply_markup.inline_keyboard;
  assert.equal(keyboard.length, 4); // 3 option rows + 1 chip row
  for (const row of keyboard) {
    for (const btn of row) {
      assert.ok(
        Buffer.byteLength(btn.callback_data, 'utf8') <= 64,
        `callback_data exceeded 64 bytes: ${btn.callback_data}`
      );
    }
  }

  const voiceReply = adapter.buildVoiceInquiryReply({
    chatId: '-100192837465',
    lockId: envelope.lockId,
    transcript: 'Does Option A log mobile users out?',
    answer: 'No — legacy refresh tokens fall back cleanly.',
    purgedAudioBytes: 48_000,
    replyToMessageId: 555,
    includeBackButton: true
  });
  assert.equal(voiceReply.method, 'sendMessage');
  assert.equal(voiceReply.reply_to_message_id, 555);
  assert.equal(voiceReply.purgedAudioBytes, 48_000);
  assert.equal(voiceReply.sideQueriesLeakedToMainAgent, 0);
  assert.ok(voiceReply.caption.length <= 1024);
  assert.match(voiceReply.caption, /48000 B purged, 0 B retained/);
  assert.ok(voiceReply.reply_markup?.inline_keyboard[0]?.[0]?.callback_data.startsWith('tldr:b:'));

  const cbAck = adapter.buildCallbackQueryAnswer('cbq_1', 'Loaded chip answer');
  assert.equal(cbAck.method, 'answerCallbackQuery');

  await adapter.updateCommittedCard(rendered, makeCommit(envelope.lockId, 'telegram'));
  const edited = adapter.getCommittedEdit(rendered.externalMessageId);
  assert.ok(edited);
  assert.equal(edited.method, 'editMessageText');
  assert.equal(edited.chat_id, '-100192837465');
  assert.equal(edited.message_id, rendered.messageId);
  assert.deepEqual(edited.reply_markup.inline_keyboard, []);
  assert.match(edited.text, /Committed/);
});

test('DiscordComponentsAdapter builds Embed + ActionRow buttons, flags: 64 ephemeral, and type: 7 UPDATE_MESSAGE', async () => {
  const adapter = new DiscordComponentsAdapter();
  const envelope = makeEnvelope();

  const rendered = await adapter.publishLockCard(envelope, '987654321012345678');
  assert.equal(rendered.surface, 'discord');
  assert.match(rendered.externalMessageId, /^\d{18,}$/);

  const msg = adapter.getPublishedPayload(rendered.externalMessageId);
  assert.ok(msg);
  assert.equal(msg.embeds[0].color, DISCORD_COLOR_LOCK);
  assert.equal(msg.components.length, 2);

  const actionRow = msg.components[0];
  assert.ok(actionRow);
  assert.equal(actionRow.type, 1);
  assert.equal(actionRow.components.length, 3);
  assert.equal(actionRow.components[0]?.type, 2);
  assert.equal(actionRow.components[0]?.style, 1);
  assert.equal(actionRow.components[1]?.type, 2);
  assert.equal(actionRow.components[1]?.style, 2);
  assert.equal(actionRow.components[0]?.custom_id, 'tldr:decide:lock_auth_412:opt-redis');

  const ephemeral = adapter.buildEphemeralResponse({
    lockId: envelope.lockId,
    query: 'Why Redis?',
    answer: 'Edge revocation completes in < 2 ms.',
    mode: 'vision',
    attachmentSha256: 'cafe0001'
  });
  assert.equal(ephemeral.type, 4);
  assert.equal(ephemeral.data.flags, 64);
  assert.match(ephemeral.data.embeds[0].footer.text, /flags: 64/);
  assert.match(JSON.stringify(ephemeral.data.embeds), /cafe0001/);

  const commit = makeCommit(envelope.lockId, 'discord');
  await adapter.updateCommittedCard(rendered, commit);

  const updateInteraction = adapter.getCommittedUpdate(rendered.externalMessageId);
  assert.ok(updateInteraction);
  assert.equal(updateInteraction.type, 7);
  assert.equal(updateInteraction.data.embeds[0].color, DISCORD_COLOR_COMMITTED);
  assert.deepEqual(updateInteraction.data.components, []);
  assert.equal(updateInteraction.data.embeds[0].fields[0]?.value, 'Committed ✓');

  const restEdit = adapter.getCommittedMessageEdit(rendered.externalMessageId);
  assert.ok(restEdit);
  assert.equal(restEdit.method, 'PATCH');
  assert.equal(restEdit.messageId, rendered.externalMessageId);
});

test('all 5 adapters are deterministic across independent instances', async () => {
  const envelope = makeEnvelope();

  const slackA = await new SlackBlockKitAdapter().publishLockCard(envelope, 'C1');
  const slackB = await new SlackBlockKitAdapter().publishLockCard(envelope, 'C1');
  assert.deepEqual(slackA, slackB);

  const ghA = await new GitHubPrGateAdapter().publishLockCard(envelope, '134ch/tldr#412');
  const ghB = await new GitHubPrGateAdapter().publishLockCard(envelope, '134ch/tldr#412');
  assert.deepEqual(ghA, ghB);

  const glA = await new GitLabMrGateAdapter().publishLockCard(envelope, '134ch/tldr!42');
  const glB = await new GitLabMrGateAdapter().publishLockCard(envelope, '134ch/tldr!42');
  assert.deepEqual(glA, glB);

  const tgA = await new TelegramInlineAdapter().publishLockCard(envelope, '-1001');
  const tgB = await new TelegramInlineAdapter().publishLockCard(envelope, '-1001');
  assert.deepEqual(tgA, tgB);

  const dcA = await new DiscordComponentsAdapter().publishLockCard(envelope, '123456');
  const dcB = await new DiscordComponentsAdapter().publishLockCard(envelope, '123456');
  assert.deepEqual(dcA, dcB);
});

test('updateCommittedCard works cleanly even when given a minimal RenderedChannelMessage', async () => {
  const commit = makeCommit('lock_detached_1', 'slack');
  const minimalMsg: RenderedChannelMessage = {
    surface: 'slack',
    externalMessageId: '1700000001.000001',
    lockId: 'lock_detached_1'
  };

  const slack = new SlackBlockKitAdapter({ defaultChannel: 'C_FALLBACK' });
  await slack.updateCommittedCard(minimalMsg, commit);
  assert.equal(slack.getCommittedPayload(minimalMsg.externalMessageId)?.channel, 'C_FALLBACK');

  const github = new GitHubPrGateAdapter({ defaultRepository: '134ch/tldr' });
  await github.updateCommittedCard({ ...minimalMsg, surface: 'github-pr', externalMessageId: '42' }, commit);
  assert.equal(github.getCheckRun(commit.lockId)?.conclusion, 'success');

  const gitlab = new GitLabMrGateAdapter({ defaultProjectPath: '134ch/tldr' });
  await gitlab.updateCommittedCard({ ...minimalMsg, surface: 'gitlab-mr', externalMessageId: '42' }, commit);
  assert.equal(gitlab.getPipelineStatus(commit.lockId)?.state, 'success');

  const telegram = new TelegramInlineAdapter({ defaultChatId: '-10099' });
  await telegram.updateCommittedCard({ ...minimalMsg, surface: 'telegram', externalMessageId: '77' }, commit);
  assert.equal(telegram.getCommittedEdit('77')?.chat_id, '-10099');

  const discord = new DiscordComponentsAdapter({ defaultChannelId: '999888' });
  await discord.updateCommittedCard({ ...minimalMsg, surface: 'discord', externalMessageId: '123456789012345678' }, commit);
  assert.equal(discord.getCommittedUpdate('123456789012345678')?.type, 7);
});
