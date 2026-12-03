import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelPluginInitOptions } from '@xopcai/xopc/channels/plugin-types.js';
import type { MessageBus } from '@xopcai/xopc/infra/bus/index.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import {
  resolveSlackAccount,
  resolveSlackPairingKey,
} from '../state/accounts.js';
import type { SlackRuntimeCaches } from '../state/caches.js';
import { formatSlackInboundChatId } from '../state/targets.js';
import type { SlackAuthIdentity } from '../transport/client.js';
import { evaluateSlackInboundAccess } from './access-control.js';
import { resolveSlackExecApprovalByCommand } from '../approvals/exec-approvals.js';
import { truncateSlackText } from '../outbound/format.js';

const log = createLogger('SlackSlashCommands');

const MAX_RESPONSE_URL_CALLS = 5;

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

export interface SlackSlashResponseBudget {
  remaining: number;
  post: (body: { text: string; blocks?: Array<Record<string, unknown>>; response_type?: 'ephemeral' | 'in_channel' }) => Promise<boolean>;
}

function createResponseUrlBudget(responseUrl: string | undefined, defaultType: 'ephemeral' | 'in_channel'): SlackSlashResponseBudget {
  let remaining = MAX_RESPONSE_URL_CALLS;
  return {
    get remaining() {
      return remaining;
    },
    async post(body) {
      if (!responseUrl || remaining <= 0) return false;
      let parsed: URL;
      try {
        parsed = new URL(responseUrl);
      } catch {
        return false;
      }
      if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.slack.com')) {
        return false;
      }
      remaining -= 1;
      const res = await fetch(parsed.href, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          response_type: body.response_type ?? defaultType,
          text: body.text,
          ...(body.blocks?.length ? { blocks: body.blocks } : {}),
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      await res.body?.cancel().catch(() => undefined);
      return res.ok;
    },
  };
}

/**
 * Render an adaptive Slack option menu for slash command arguments matching OpenClaw's
 * priority rules: 3-5 short options -> overflow; 1-2 options -> buttons; 6-100 -> static_select.
 */
export function buildSlackSlashOptionMenuBlocks(params: {
  title: string;
  actionPrefix: string;
  options: Array<{ label: string; value: string }>;
}): Array<Record<string, unknown>> {
  const { title, actionPrefix, options } = params;
  if (options.length === 0) return [];

  if (options.length <= 2 || options.some((o) => o.value.length > 75)) {
    return [
      {
        type: 'section',
        text: { type: 'mrkdwn', text: `*${title}*` },
      },
      {
        type: 'actions',
        elements: options.slice(0, 25).map((opt, idx) => ({
          type: 'button',
          action_id: `${actionPrefix}:${idx}`,
          text: { type: 'plain_text', text: truncateSlackText(opt.label, 75), emoji: true },
          value: opt.value.slice(0, 2000),
        })),
      },
    ];
  }

  if (options.length >= 3 && options.length <= 5 && options.every((o) => o.label.length <= 40)) {
    return [
      {
        type: 'section',
        text: { type: 'mrkdwn', text: `*${title}*` },
        accessory: {
          type: 'overflow',
          action_id: `${actionPrefix}:overflow`,
          options: options.map((opt) => ({
            text: { type: 'plain_text', text: truncateSlackText(opt.label, 75), emoji: true },
            value: opt.value.slice(0, 75),
          })),
        },
      },
    ];
  }

  // 6-100 options (chunked at 100 per static_select)
  const blocks: Array<Record<string, unknown>> = [
    { type: 'section', text: { type: 'mrkdwn', text: `*${title}*` } },
  ];
  for (let i = 0; i < options.length; i += 100) {
    const slice = options.slice(i, i + 100);
    blocks.push({
      type: 'actions',
      elements: [
        {
          type: 'static_select',
          action_id: `${actionPrefix}:select:${Math.floor(i / 100)}`,
          placeholder: { type: 'plain_text', text: 'Choose an option…' },
          options: slice.map((opt) => ({
            text: { type: 'plain_text', text: truncateSlackText(opt.label, 75), emoji: true },
            value: opt.value.slice(0, 75),
          })),
        },
      ],
    });
  }
  return blocks;
}

export async function handleSlackSlashCommand(params: {
  payload: Record<string, unknown>;
  accountId: string;
  identity: SlackAuthIdentity;
  getConfig: () => Config;
  bus: MessageBus;
  host: NonNullable<ChannelPluginInitOptions['host']>;
  caches: SlackRuntimeCaches;
  onStopChannelThread?: (channelId: string, threadTs?: string) => void;
}): Promise<{ ackText?: string }> {
  const cfg = params.getConfig();
  const account = resolveSlackAccount(cfg, params.accountId);
  const rawCommand = asString(params.payload.command).replace(/^\/+/, '').toLowerCase();
  const text = asString(params.payload.text);
  const userId = asString(params.payload.user_id);
  const channelId = asString(params.payload.channel_id);
  const channelName = asString(params.payload.channel_name);
  const teamId = asString(params.payload.team_id) || params.identity.teamId;
  const responseUrl = asString(params.payload.response_url);

  const responseType = account.slashCommand.ephemeral ? 'ephemeral' : 'in_channel';
  const responder = createResponseUrlBudget(responseUrl, responseType);

  const isSingleCommand = account.slashCommand.enabled && rawCommand === account.slashCommand.name.toLowerCase();
  if (!isSingleCommand && !account.nativeCommands) {
    await responder.post({ text: `Slash command \`/${rawCommand}\` is not enabled.` });
    return {};
  }

  const channelType: 'im' | 'mpim' | 'channel' | 'group' =
    channelName === 'directmessage' || channelId.startsWith('D')
      ? 'im'
      : channelName.startsWith('mpdm-')
        ? 'mpim'
        : channelId.startsWith('G')
          ? 'group'
          : 'channel';

  const access = evaluateSlackInboundAccess({
    cfg,
    account,
    channelId,
    channelType,
    channelName,
    senderId: userId,
    teamId,
    isEnterpriseInstall: params.identity.isEnterpriseInstall,
    isBotSender: false,
    caches: params.caches,
  });

  if (!access.allowed) {
    const errText =
      access.reason === 'channel-disabled' || access.reason === 'channel-not-in-allowlist'
        ? 'This channel is not allowed.'
        : 'You are not authorized to use this command here.';
    await responder.post({ text: errText, response_type: 'ephemeral' });
    return {};
  }

  // Normalize command + args: `/xopc /reset` -> `/reset`, `/agentstatus` -> `/status`
  let normalizedBody: string;
  if (isSingleCommand) {
    normalizedBody = text || '/help';
  } else if (rawCommand === 'agentstatus') {
    normalizedBody = text ? `/status ${text}` : '/status';
  } else {
    normalizedBody = text ? `/${rawCommand} ${text}` : `/${rawCommand}`;
  }

  // Handle Slack-native fast utility commands directly via response_url
  if (normalizedBody === '/whoami') {
    await responder.post({
      text: `Slack user: \`${userId}\` | Workspace: \`${teamId}\` | Channel: \`${channelId}\` | Account: \`${account.accountId}\``,
    });
    return {};
  }

  if (normalizedBody.startsWith('/approve')) {
    const [, approvalId, decisionRaw] = normalizedBody.split(/\s+/);
    const decision = decisionRaw?.toLowerCase();
    if (!approvalId || (decision !== 'approve' && decision !== 'deny')) {
      await responder.post({ text: 'Usage: `/approve <id> <approve|deny>`' });
      return {};
    }
    const res = resolveSlackExecApprovalByCommand({
      id: approvalId,
      approved: decision === 'approve',
      actorUserId: userId,
      actorTeamId: teamId,
    });
    await responder.post({ text: res.message });
    return {};
  }

  if (normalizedBody === '/stop') {
    params.onStopChannelThread?.(channelId);
    await responder.post({ text: 'Stopping active run in this channel…' });
    // Also forward `/stop` to inbound bus so xopc command handler cancels session run
  }

  const isDirect = channelType === 'im';
  const chatId = formatSlackInboundChatId({
    channelId,
    isDirect,
    teamId,
    isEnterpriseInstall: params.identity.isEnterpriseInstall,
  });

  const dmScope =
    cfg.session?.dmScope === 'per-channel-peer' ? 'per-channel-peer' : ('per-account-channel-peer' as const);
  const { conversationId } = params.host.resolveRoute({
    config: { ...cfg, session: { ...cfg.session, dmScope } },
    channel: 'slack',
    accountId: account.accountId,
    peerKind: isDirect ? 'direct' : 'group',
    peerId: chatId,
  });

  const scope = JSON.stringify([account.accountId, resolveSlackPairingKey(account)]);
  const messageId = `slash:${channelId}:${Date.now()}`;

  log.info({ accountId: account.accountId, command: rawCommand, channelId, userId }, `Dispatching Slack slash command /${rawCommand}`);

  await params.bus.publishInbound(
    {
      channel: 'slack',
      sender_id: userId,
      chat_id: chatId,
      content: normalizedBody,
      metadata: {
        conversationId,
        accountId: account.accountId,
        messageId,
        isGroup: !isDirect,
        slackChannelId: channelId,
        slackTeamId: teamId,
        slackSlashCommand: rawCommand,
      },
    },
    { scope, id: messageId },
  );

  return {};
}
