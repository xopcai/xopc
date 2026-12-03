import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelPluginInitOptions } from '@xopcai/xopc/channels/plugin-types.js';
import type { MessageBus } from '@xopcai/xopc/infra/bus/index.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import {
  resolveSlackAccount,
  resolveSlackPairingKey,
  resolveSlackWriteToken,
} from '../state/accounts.js';
import type { SlackRuntimeCaches } from '../state/caches.js';
import { formatSlackInboundChatId } from '../state/targets.js';
import { slackJsonCall, type SlackAuthIdentity } from '../transport/client.js';
import { handleSlackClarifyCallback } from '../approvals/clarify-cards.js';
import { handleSlackExecApprovalAction } from '../approvals/exec-approvals.js';
import { setSlackSuggestedPrompts } from './assistant-view.js';
import { agentViewMarkerKey } from './assistant-view.js';

const log = createLogger('SlackInteractivity');

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

async function postEphemeralResponseUrl(responseUrl: string, text: string): Promise<void> {
  if (!responseUrl) return;
  try {
    const parsed = new URL(responseUrl);
    if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.slack.com')) return;
    const res = await fetch(parsed.href, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ response_type: 'ephemeral', replace_original: false, text }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    await res.body?.cancel().catch(() => undefined);
  } catch {
    // Best-effort ephemeral notice
  }
}

/**
 * Publish a safe, informative App Home tab view when a workspace member opens Home.
 */
export async function handleSlackAppHomeOpened(params: {
  event: Record<string, unknown>;
  accountId: string;
  identity: SlackAuthIdentity;
  appId?: string;
  getConfig: () => Config;
  caches: SlackRuntimeCaches;
}): Promise<void> {
  const tab = asString(params.event.tab);
  const userId = asString(params.event.user);
  const channelId = asString(params.event.channel);
  const account = resolveSlackAccount(params.getConfig(), params.accountId);
  const token = resolveSlackWriteToken(account);
  if (!token || !userId) return;

  // When a user opens the Messages tab, probe threadless suggested prompts to detect Agent View.
  if (tab === 'messages' && channelId) {
    const res = await setSlackSuggestedPrompts({
      token,
      channelId,
      proxyUrl: account.proxy,
    });
    if (res.agentViewDetected) {
      params.caches.markAgentViewApp(agentViewMarkerKey(account.accountId, params.identity.teamId, params.appId));
    }
    return;
  }

  if (tab !== 'home') return;

  const slashHint =
    account.slashCommand.enabled && !account.nativeCommands
      ? `• Run \`/${account.slashCommand.name} /help\` in any allowed channel or DM`
      : account.nativeCommands
        ? '• Use native slash commands like `/help`, `/new`, `/model`, `/stop`'
        : '• Mention the bot in any invited channel or send a DM in the Messages tab';

  const view = {
    type: 'home',
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: 'xopc AI Assistant', emoji: true },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text:
            '*Connected and ready.*\n' +
            '• Send a direct message in the *Messages* tab (files, images, and audio clips supported)\n' +
            '• Invite and `@mention` me in a channel to start a threaded conversation\n' +
            `${slashHint}`,
        },
      },
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: `Workspace: \`${params.identity.teamName ?? params.identity.teamId}\` · Transport: \`${account.mode}\``,
          },
        ],
      },
    ],
  };

  await slackJsonCall(
    'views.publish',
    token,
    { user_id: userId, view },
    { proxyUrl: account.proxy },
  ).catch((err) => log.debug({ userId, err }, 'Slack App Home views.publish failed'));
}

/**
 * Unified handler for Slack interactive payloads (`block_actions`, `view_submission`,
 * `view_closed`, `shortcut`, `message_action`).
 */
export async function handleSlackInteractivePayload(params: {
  payload: Record<string, unknown>;
  accountId: string;
  identity: SlackAuthIdentity;
  getConfig: () => Config;
  bus: MessageBus;
  host: NonNullable<ChannelPluginInitOptions['host']>;
}): Promise<void> {
  const { payload, accountId, identity, getConfig, bus, host } = params;
  const cfg = getConfig();
  const account = resolveSlackAccount(cfg, accountId);
  const token = resolveSlackWriteToken(account);

  const type = asString(payload.type);
  const user = asRecord(payload.user);
  const actorUserId = asString(user.id);
  const team = asRecord(payload.team);
  const teamId = asString(team.id) || identity.teamId;
  const responseUrl = asString(payload.response_url);

  if (type === 'block_actions') {
    const actions = Array.isArray(payload.actions) ? payload.actions : [];
    const channel = asRecord(payload.channel);
    const channelId = asString(channel.id);
    const message = asRecord(payload.message);
    const messageTs = asString(message.ts);
    const threadTs = asString(message.thread_ts) || undefined;
    const originalBlocks = Array.isArray(message.blocks)
      ? (message.blocks as Array<Record<string, unknown>>)
      : undefined;

    for (const rawAction of actions) {
      const action = asRecord(rawAction);
      const actionId = asString(action.action_id);
      const blockId = asString(action.block_id) || undefined;
      const value =
        asString(action.value) ||
        asString(asRecord(action.selected_option).value) ||
        asString(action.selected_user) ||
        asString(action.selected_channel) ||
        asString(action.selected_date);
      const selectedLabel =
        asString(asRecord(action.text).text) ||
        asString(asRecord(asRecord(action.selected_option).text).text) ||
        value;

      // 1. Native Exec Approval buttons
      const approvalRes = await handleSlackExecApprovalAction({
        actionId,
        actorUserId,
        actorTeamId: teamId,
      });
      if (approvalRes.handled) {
        if (approvalRes.ephemeralMessage) {
          await postEphemeralResponseUrl(responseUrl, approvalRes.ephemeralMessage);
        }
        continue;
      }

      // 2. Clarify / ask_user interactive buttons
      const clarifyHandled = await handleSlackClarifyCallback({
        callbackData: value || actionId,
        actorUserId,
        channelId,
        messageTs,
        originalBlocks,
        actionBlockId: blockId,
        token,
        proxyUrl: account.proxy,
        selectedLabel,
      });
      if (clarifyHandled) continue;

      // 3. Generic interactive action -> route compact redacted interaction event to session
      if (channelId && actorUserId) {
        const isDirect = channelId.startsWith('D');
        const chatId = formatSlackInboundChatId({
          channelId,
          isDirect,
          teamId,
          isEnterpriseInstall: identity.isEnterpriseInstall,
        });
        const dmScope =
          cfg.session?.dmScope === 'per-channel-peer' ? 'per-channel-peer' : ('per-account-channel-peer' as const);
        const { conversationId } = host.resolveRoute({
          config: { ...cfg, session: { ...cfg.session, dmScope } },
          channel: 'slack',
          accountId,
          peerKind: isDirect ? 'direct' : 'group',
          peerId: chatId,
          threadId: threadTs,
        });
        const scope = JSON.stringify([accountId, resolveSlackPairingKey(account)]);
        const id = `action:${channelId}:${messageTs || Date.now()}:${actionId}`;
        await bus.publishInbound(
          {
            channel: 'slack',
            sender_id: actorUserId,
            chat_id: chatId,
            content: `[Slack interaction] user=<@${actorUserId}> action_id=${actionId} value=${value || selectedLabel}`,
            metadata: {
              conversationId,
              accountId,
              messageId: id,
              isGroup: !isDirect,
              slackChannelId: channelId,
              slackTeamId: teamId,
              ...(threadTs ? { threadId: threadTs } : {}),
            },
          },
          { scope, id },
        );
      }
    }
    return;
  }

  if (type === 'view_submission' || type === 'view_closed') {
    const view = asRecord(payload.view);
    const callbackId = asString(view.callback_id);
    const privateMetaRaw = asString(view.private_metadata);
    let privateMeta: Record<string, unknown> = {};
    try {
      if (privateMetaRaw) privateMeta = asRecord(JSON.parse(privateMetaRaw));
    } catch {
      // plain string private_metadata
    }
    const stateValues = asRecord(asRecord(view.state).values);
    const summaryEntries: string[] = [];
    for (const [bId, fields] of Object.entries(stateValues)) {
      for (const [aId, rawVal] of Object.entries(asRecord(fields))) {
        const v = asRecord(rawVal);
        const extracted =
          asString(v.value) ||
          asString(asRecord(v.selected_option).value) ||
          asString(v.selected_date);
        if (extracted) summaryEntries.push(`${bId}.${aId}=${extracted}`);
      }
    }
    const targetChannel = asString(privateMeta.channelId);
    if (targetChannel && actorUserId) {
      const isDirect = targetChannel.startsWith('D');
      const chatId = formatSlackInboundChatId({
        channelId: targetChannel,
        isDirect,
        teamId,
        isEnterpriseInstall: identity.isEnterpriseInstall,
      });
      const dmScope =
        cfg.session?.dmScope === 'per-channel-peer' ? 'per-channel-peer' : ('per-account-channel-peer' as const);
      const { conversationId } = host.resolveRoute({
        config: { ...cfg, session: { ...cfg.session, dmScope } },
        channel: 'slack',
        accountId,
        peerKind: isDirect ? 'direct' : 'group',
        peerId: chatId,
        threadId: asString(privateMeta.threadTs) || undefined,
      });
      const scope = JSON.stringify([accountId, resolveSlackPairingKey(account)]);
      const id = `modal:${callbackId}:${Date.now()}`;
      await bus.publishInbound(
        {
          channel: 'slack',
          sender_id: actorUserId,
          chat_id: chatId,
          content: `[Slack modal ${type}] callback_id=${callbackId} inputs={${summaryEntries.join(', ')}}`,
          metadata: {
            conversationId,
            accountId,
            messageId: id,
            isGroup: !isDirect,
            slackChannelId: targetChannel,
            slackTeamId: teamId,
          },
        },
        { scope, id },
      );
    }
    return;
  }

  if (type === 'shortcut' || type === 'message_action') {
    const callbackId = asString(payload.callback_id);
    const channel = asRecord(payload.channel);
    const channelId = asString(channel.id);
    const msg = asRecord(payload.message);
    const msgText = asString(msg.text);
    const threadTs = asString(msg.thread_ts) || asString(msg.ts) || undefined;
    if (!actorUserId) return;

    const targetId = channelId || actorUserId;
    const isDirect = !channelId || channelId.startsWith('D');
    const chatId = formatSlackInboundChatId({
      channelId: targetId,
      isDirect,
      teamId,
      isEnterpriseInstall: identity.isEnterpriseInstall,
    });
    const dmScope =
      cfg.session?.dmScope === 'per-channel-peer' ? 'per-channel-peer' : ('per-account-channel-peer' as const);
    const { conversationId } = host.resolveRoute({
      config: { ...cfg, session: { ...cfg.session, dmScope } },
      channel: 'slack',
      accountId,
      peerKind: isDirect ? 'direct' : 'group',
      peerId: chatId,
      threadId: channelId ? threadTs : undefined,
    });
    const scope = JSON.stringify([accountId, resolveSlackPairingKey(account)]);
    const id = `shortcut:${callbackId}:${Date.now()}`;
    await bus.publishInbound(
      {
        channel: 'slack',
        sender_id: actorUserId,
        chat_id: chatId,
        content:
          type === 'message_action' && msgText
            ? `[Slack message shortcut: ${callbackId}]\nSelected message: ${msgText}`
            : `[Slack shortcut: ${callbackId}]`,
        metadata: {
          conversationId,
          accountId,
          messageId: id,
          isGroup: !isDirect,
          slackChannelId: channelId || undefined,
          slackTeamId: teamId,
          ...(channelId && threadTs ? { threadId: threadTs } : {}),
        },
      },
      { scope, id },
    );
  }
}
