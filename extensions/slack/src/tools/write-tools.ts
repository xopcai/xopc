import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import type { Config } from '@xopcai/xopc/config/schema.js';

import type { SlackRuntimeCaches } from '../state/caches.js';
import {
  isValidSlackId,
  isValidSlackTs,
  parseSlackTarget,
} from '../state/targets.js';
import { slackJsonCall, type SlackAuthIdentity } from '../transport/client.js';
import { sendSlackRichMessage } from '../outbound/outbound-adapter.js';
import { uploadSlackMediaFromUrl } from '../outbound/upload.js';
import { formatSlackOutboundMrkdwn } from '../outbound/format.js';
import { addSlackReaction, removeSlackReaction } from '../outbound/reactions.js';
import type { SlackChartSpec, SlackTableSpec } from '../outbound/blocks.js';
import { assertSlackActionAllowed } from './action-gates.js';

function jsonResult(data: Record<string, unknown>): AgentToolResult<Record<string, unknown>> {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    details: data,
  };
}

export interface SlackWriteToolsDeps {
  getConfig: () => Config;
  getIdentity: (accountId: string) => SlackAuthIdentity | undefined;
  caches: SlackRuntimeCaches;
}

const ChartSpecSchema = Type.Object({
  chartType: Type.Union([
    Type.Literal('line'),
    Type.Literal('bar'),
    Type.Literal('area'),
    Type.Literal('pie'),
  ]),
  title: Type.String(),
  categories: Type.Optional(Type.Array(Type.String())),
  series: Type.Optional(
    Type.Array(
      Type.Object({
        name: Type.String(),
        values: Type.Array(Type.Number()),
      }),
    ),
  ),
  segments: Type.Optional(
    Type.Array(
      Type.Object({
        label: Type.String(),
        value: Type.Number(),
      }),
    ),
  ),
  xLabel: Type.Optional(Type.String()),
  yLabel: Type.Optional(Type.String()),
});

const TableSpecSchema = Type.Object({
  caption: Type.Optional(Type.String()),
  headers: Type.Array(Type.String()),
  rows: Type.Array(Type.Array(Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()]))),
  rowHeaderColumnIndex: Type.Optional(Type.Number()),
});

const SendSlackMessageSchema = Type.Object({
  target: Type.String({
    description: 'Slack destination: channel:C..., user:U..., D..., or Enterprise team:T...:channel:C...',
  }),
  text: Type.Optional(Type.String({ description: 'Markdown message body or media caption.' })),
  threadTs: Type.Optional(Type.String({ description: 'Thread timestamp to reply in.' })),
  replyBroadcast: Type.Optional(Type.Boolean({ description: 'Also broadcast thread reply to the parent channel.' })),
  topLevel: Type.Optional(Type.Boolean({ description: 'Force top-level parent channel message (ignores threadTs).' })),
  mediaUrl: Type.Optional(Type.String({ description: 'Local file path, https URL, or data URL to upload to Slack.' })),
  filename: Type.Optional(Type.String({ description: 'Optional display filename for uploaded media.' })),
  charts: Type.Optional(Type.Array(ChartSpecSchema, { description: 'Native Slack data_visualization chart specs.' })),
  tables: Type.Optional(Type.Array(TableSpecSchema, { description: 'Native Slack data_table specs.' })),
  blocks: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Unknown()), { description: 'Raw Slack Block Kit blocks.' })),
  username: Type.Optional(Type.String({ description: 'Optional custom display name (requires chat:write.customize).' })),
  iconEmoji: Type.Optional(Type.String({ description: 'Optional custom emoji icon like :robot_face:.' })),
  accountId: Type.Optional(Type.String()),
});

const ManageMessageSchema = Type.Object({
  action: Type.Union([
    Type.Literal('edit'),
    Type.Literal('delete'),
    Type.Literal('react'),
    Type.Literal('unreact'),
    Type.Literal('pin'),
    Type.Literal('unpin'),
  ]),
  channelId: Type.String({ description: 'Slack channel/DM ID.' }),
  timestamp: Type.String({ description: 'Target message timestamp (ts).' }),
  text: Type.Optional(Type.String({ description: 'New Markdown text (required for action="edit").' })),
  emoji: Type.Optional(Type.String({ description: 'Emoji shortcode without colons (required for react/unreact).' })),
  accountId: Type.Optional(Type.String()),
});

const ManageConversationSchema = Type.Object({
  action: Type.Union([Type.Literal('open'), Type.Literal('create')]),
  userIds: Type.Optional(
    Type.Array(Type.String(), {
      minItems: 1,
      maxItems: 8,
      description: '1-8 Slack user IDs to open a 1:1 DM or group DM (for action="open").',
    }),
  ),
  name: Type.Optional(Type.String({ description: 'Public channel name (for action="create").' })),
  isPrivate: Type.Optional(Type.Boolean({ description: 'Create as private channel (for action="create").' })),
  accountId: Type.Optional(Type.String()),
});

export function createSlackWriteTools(deps: SlackWriteToolsDeps): AgentTool[] {
  const sendSlackMessageTool: AgentTool<typeof SendSlackMessageSchema, Record<string, unknown>> = {
    name: 'slack_send_message',
    label: 'Slack Send Message',
    description:
      'Send a rich Slack message, file attachment, or native Block Kit chart/table to any Slack channel, DM, or thread.',
    parameters: SendSlackMessageSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof SendSlackMessageSchema>;
      const group = p.mediaUrl ? 'files' : 'messages';
      const { cfg, account, token } = assertSlackActionAllowed({
        cfg: deps.getConfig(),
        accountId: p.accountId,
        group,
        mode: 'write',
      });
      const identity = deps.getIdentity(account.accountId);

      if (p.mediaUrl?.trim()) {
        const parsed = parseSlackTarget(p.target, { defaultKind: 'channel' });
        if (!parsed) throw new Error(`Invalid Slack target: ${p.target}`);
        const res = await uploadSlackMediaFromUrl({
          cfg,
          token,
          accountId: account.accountId,
          teamId: parsed.teamId ?? identity?.teamId,
          proxyUrl: account.proxy,
          targetChannelOrUserId: parsed.id,
          mediaUrl: p.mediaUrl.trim(),
          filenameHint: p.filename,
          maxBytes: account.mediaMaxBytes,
          caption: p.text?.trim() || undefined,
          threadTs: p.topLevel ? undefined : p.threadTs,
          caches: deps.caches,
        });
        return jsonResult({ ok: true, fileId: res.fileId, channelId: res.channelId, followUpTs: res.followUpTs });
      }

      if (!p.text?.trim() && !p.charts?.length && !p.tables?.length && !p.blocks?.length) {
        throw new Error('slack_send_message requires text, mediaUrl, charts, tables, or blocks.');
      }

      const res = await sendSlackRichMessage({
        account,
        token,
        target: p.target,
        text: p.text,
        threadTs: p.threadTs,
        replyBroadcast: p.replyBroadcast,
        topLevel: p.topLevel,
        charts: p.charts as SlackChartSpec[] | undefined,
        tables: p.tables as SlackTableSpec[] | undefined,
        blocks: p.blocks,
        identity:
          p.username || p.iconEmoji
            ? { username: p.username, iconEmoji: p.iconEmoji }
            : undefined,
        teamId: identity?.teamId,
        caches: deps.caches,
      });

      return jsonResult({ ok: true, channelId: res.channelId, ts: res.messageId });
    },
  };

  const manageMessageTool: AgentTool<typeof ManageMessageSchema, Record<string, unknown>> = {
    name: 'slack_manage_message',
    label: 'Slack Manage Message',
    description: 'Edit, delete, add/remove emoji reactions on, or pin/unpin a Slack message.',
    parameters: ManageMessageSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof ManageMessageSchema>;
      const group =
        p.action === 'react' || p.action === 'unreact'
          ? 'reactions'
          : p.action === 'pin' || p.action === 'unpin'
            ? 'pins'
            : 'messages';
      const { account, token } = assertSlackActionAllowed({
        cfg: deps.getConfig(),
        accountId: p.accountId,
        group,
        mode: 'write',
      });
      const parsed = parseSlackTarget(p.channelId, { defaultKind: 'channel' });
      if (!parsed || !isValidSlackId(parsed.id)) throw new Error(`Invalid Slack channelId: ${p.channelId}`);
      if (!isValidSlackTs(p.timestamp)) throw new Error(`Invalid Slack message timestamp: ${p.timestamp}`);

      if (p.action === 'edit') {
        if (!p.text?.trim()) throw new Error('slack_manage_message edit requires text');
        const rendered = formatSlackOutboundMrkdwn(p.text);
        await slackJsonCall(
          'chat.update',
          token,
          { channel: parsed.id, ts: p.timestamp, text: rendered || p.text },
          { proxyUrl: account.proxy, signal },
        );
        return jsonResult({ ok: true, action: 'edit', channelId: parsed.id, ts: p.timestamp });
      }

      if (p.action === 'delete') {
        await slackJsonCall(
          'chat.delete',
          token,
          { channel: parsed.id, ts: p.timestamp },
          { proxyUrl: account.proxy, signal },
        );
        return jsonResult({ ok: true, action: 'delete', channelId: parsed.id, ts: p.timestamp });
      }

      if (p.action === 'react' || p.action === 'unreact') {
        if (!p.emoji?.trim()) throw new Error(`slack_manage_message ${p.action} requires emoji`);
        const ok =
          p.action === 'react'
            ? await addSlackReaction({
                token,
                channelId: parsed.id,
                timestamp: p.timestamp,
                emoji: p.emoji,
                proxyUrl: account.proxy,
              })
            : await removeSlackReaction({
                token,
                channelId: parsed.id,
                timestamp: p.timestamp,
                emoji: p.emoji,
                proxyUrl: account.proxy,
              });
        return jsonResult({ ok, action: p.action, channelId: parsed.id, ts: p.timestamp, emoji: p.emoji });
      }

      if (p.action === 'pin') {
        await slackJsonCall(
          'pins.add',
          token,
          { channel: parsed.id, timestamp: p.timestamp },
          { proxyUrl: account.proxy, signal },
        );
        return jsonResult({ ok: true, action: 'pin', channelId: parsed.id, ts: p.timestamp });
      }

      await slackJsonCall(
        'pins.remove',
        token,
        { channel: parsed.id, timestamp: p.timestamp },
        { proxyUrl: account.proxy, signal },
      );
      return jsonResult({ ok: true, action: 'unpin', channelId: parsed.id, ts: p.timestamp });
    },
  };

  const manageConversationTool: AgentTool<typeof ManageConversationSchema, Record<string, unknown>> = {
    name: 'slack_manage_conversation',
    label: 'Slack Manage Conversation',
    description:
      'Open or reuse a 1:1 DM or group DM (MPIM) with 1-8 Slack user IDs, or create a new channel (when channels.slack.actions.channels is enabled).',
    parameters: ManageConversationSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof ManageConversationSchema>;
      if (p.action === 'open') {
        const { account, token } = assertSlackActionAllowed({
          cfg: deps.getConfig(),
          accountId: p.accountId,
          group: 'messages',
          mode: 'write',
        });
        const users = [...new Set((p.userIds ?? []).map((u) => u.trim().toUpperCase()))].filter((u) =>
          /^[UW][A-Z0-9]+$/.test(u),
        );
        if (users.length < 1 || users.length > 8) {
          throw new Error('Provide 1-8 valid Slack user IDs (U.../W...).');
        }
        const res = await slackJsonCall(
          'conversations.open',
          token,
          { users: users.join(','), return_im: true },
          { proxyUrl: account.proxy, signal },
        );
        const ch = (res.channel ?? {}) as Record<string, unknown>;
        const channelId = typeof ch.id === 'string' ? ch.id : '';
        if (!channelId) throw new Error('Slack conversations.open did not return a channel ID');
        const target = users.length === 1 ? `user:${channelId}` : `channel:${channelId}`;
        return jsonResult({ ok: true, channelId, target, users });
      }

      const { account, token } = assertSlackActionAllowed({
        cfg: deps.getConfig(),
        accountId: p.accountId,
        group: 'channels',
        mode: 'write',
      });
      const name = (p.name ?? '').trim().toLowerCase().replace(/^#/, '');
      if (!name) throw new Error('Channel name is required for action="create".');
      const res = await slackJsonCall(
        'conversations.create',
        token,
        { name, is_private: p.isPrivate === true },
        { proxyUrl: account.proxy, signal },
      );
      const ch = (res.channel ?? {}) as Record<string, unknown>;
      return jsonResult({
        ok: true,
        channelId: ch.id,
        name: ch.name,
        target: typeof ch.id === 'string' ? `channel:${ch.id}` : undefined,
      });
    },
  };

  return [sendSlackMessageTool, manageMessageTool, manageConversationTool];
}
