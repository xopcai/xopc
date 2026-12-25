import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import type { Config } from '@xopcai/xopc/config/schema.js';
import { loadEnterpriseMedia } from '@xopcai/xopc/channels/enterprise/media.js';

import {
  DEFAULT_DISCORD_ACCOUNT_ID,
  resolveDiscordAccount,
  type ResolvedDiscordAccount,
} from '../state/accounts.js';
import {
  addDiscordReaction,
  DISCORD_SNOWFLAKE_RE,
  discordRestCall,
  openDiscordDmChannel,
  removeDiscordReaction,
  sendDiscordMediaMessage,
  sendDiscordTextMessage,
} from '../transport/rest-client.js';

function jsonResult(data: Record<string, unknown>): AgentToolResult<Record<string, unknown>> {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], details: data };
}

function assertDiscordAction(
  cfg: Config,
  accountId: string | undefined,
  action: keyof ResolvedDiscordAccount['actions'],
): { account: ResolvedDiscordAccount; token: string } {
  const account = resolveDiscordAccount(cfg, accountId ?? DEFAULT_DISCORD_ACCOUNT_ID);
  if (!account.enabled || !account.configured || !account.botToken) {
    throw new Error(`Discord account "${account.accountId}" is not configured or enabled.`);
  }
  if (!account.actions[action]) {
    throw new Error(`Discord action "${action}" is disabled via channels.discord.actions.${action}.`);
  }
  return { account, token: account.botToken };
}

function extractSnowflake(raw: string): string {
  const clean = raw
    .trim()
    .replace(/^discord:/i, '')
    .replace(/^(?:channel|group|user|direct|dm):/i, '')
    .replace(/^<[@#]!?(\d+)>$/, '$1');
  if (!DISCORD_SNOWFLAKE_RE.test(clean)) {
    throw new Error(`Invalid Discord snowflake ID: "${raw}"`);
  }
  return clean;
}

const ListGuildsSchema = Type.Object({
  limit: Type.Optional(Type.Number({ minimum: 1, maximum: 200 })),
  accountId: Type.Optional(Type.String()),
});

const ListChannelsSchema = Type.Object({
  guildId: Type.String({ description: 'Discord server (guild) snowflake ID.' }),
  accountId: Type.Optional(Type.String()),
});

const ReadMessagesSchema = Type.Object({
  channelId: Type.String({ description: 'Discord channel/DM/thread snowflake ID.' }),
  limit: Type.Optional(Type.Number({ minimum: 1, maximum: 100 })),
  before: Type.Optional(Type.String({ description: 'Message ID upper bound.' })),
  after: Type.Optional(Type.String({ description: 'Message ID lower bound.' })),
  around: Type.Optional(Type.String({ description: 'Message ID midpoint.' })),
  accountId: Type.Optional(Type.String()),
});

const ListThreadsSchema = Type.Object({
  guildId: Type.String({ description: 'Discord server (guild) snowflake ID.' }),
  accountId: Type.Optional(Type.String()),
});

const ListPinsSchema = Type.Object({
  channelId: Type.String(),
  accountId: Type.Optional(Type.String()),
});

const MemberInfoSchema = Type.Object({
  userId: Type.String(),
  guildId: Type.Optional(Type.String({ description: 'Optional guild ID to include server nickname & roles.' })),
  accountId: Type.Optional(Type.String()),
});

const SendMessageSchema = Type.Object({
  target: Type.String({ description: 'Discord channel ID (channel:<id>) or user ID (user:<id>) for DM.' }),
  text: Type.Optional(Type.String()),
  replyToId: Type.Optional(Type.String()),
  mediaUrl: Type.Optional(Type.String()),
  filename: Type.Optional(Type.String()),
  embeds: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Unknown()))),
  components: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Unknown()))),
  pollQuestion: Type.Optional(Type.String()),
  pollAnswers: Type.Optional(Type.Array(Type.String(), { minItems: 2, maxItems: 10 })),
  pollDurationHours: Type.Optional(Type.Number({ minimum: 1, maximum: 168 })),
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
  channelId: Type.String(),
  messageId: Type.String(),
  text: Type.Optional(Type.String()),
  emoji: Type.Optional(Type.String()),
  accountId: Type.Optional(Type.String()),
});

const ManageThreadSchema = Type.Object({
  action: Type.Union([Type.Literal('create'), Type.Literal('archive'), Type.Literal('unarchive')]),
  channelId: Type.String({ description: 'Parent channel ID (for create) or thread ID (for archive/unarchive).' }),
  name: Type.Optional(Type.String({ description: 'Thread name (required for create).' })),
  messageId: Type.Optional(Type.String({ description: 'Optional message ID to start thread from.' })),
  accountId: Type.Optional(Type.String()),
});

export function createDiscordAgentTools(getConfig: () => Config): AgentTool[] {
  const listGuilds: AgentTool<typeof ListGuildsSchema, Record<string, unknown>> = {
    name: 'discord_list_guilds',
    label: 'Discord List Servers',
    description: 'List Discord servers (guilds) the bot has joined.',
    parameters: ListGuildsSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof ListGuildsSchema>;
      const { token } = assertDiscordAction(getConfig(), p.accountId, 'guildInfo');
      const limit = Math.min(200, Math.max(1, p.limit ?? 100));
      const guilds = await discordRestCall<Array<Record<string, unknown>>>({
        token,
        method: 'GET',
        path: `/users/@me/guilds?limit=${limit}`,
        signal,
      });
      return jsonResult({
        ok: true,
        guilds: (Array.isArray(guilds) ? guilds : []).map((g) => ({ id: g.id, name: g.name })),
      });
    },
  };

  const listChannels: AgentTool<typeof ListChannelsSchema, Record<string, unknown>> = {
    name: 'discord_list_channels',
    label: 'Discord List Channels',
    description: 'List channels in a Discord server (guild).',
    parameters: ListChannelsSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof ListChannelsSchema>;
      const { token } = assertDiscordAction(getConfig(), p.accountId, 'channelInfo');
      const guildId = extractSnowflake(p.guildId);
      const channels = await discordRestCall<Array<Record<string, unknown>>>({
        token,
        method: 'GET',
        path: `/guilds/${guildId}/channels`,
        signal,
      });
      return jsonResult({
        ok: true,
        guildId,
        channels: (Array.isArray(channels) ? channels : []).map((c) => ({
          id: c.id,
          name: c.name,
          type: c.type,
          topic: c.topic,
          parentId: c.parent_id,
        })),
      });
    },
  };

  const readMessages: AgentTool<typeof ReadMessagesSchema, Record<string, unknown>> = {
    name: 'discord_read_messages',
    label: 'Discord Read Messages',
    description: 'Read recent or paginated messages from a Discord channel, DM, or thread.',
    parameters: ReadMessagesSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof ReadMessagesSchema>;
      const { token } = assertDiscordAction(getConfig(), p.accountId, 'messages');
      const channelId = extractSnowflake(p.channelId);
      const qs = new URLSearchParams({ limit: String(Math.min(100, Math.max(1, p.limit ?? 50))) });
      if (p.before) qs.set('before', extractSnowflake(p.before));
      if (p.after) qs.set('after', extractSnowflake(p.after));
      if (p.around) qs.set('around', extractSnowflake(p.around));

      const messages = await discordRestCall<Array<Record<string, unknown>>>({
        token,
        method: 'GET',
        path: `/channels/${channelId}/messages?${qs.toString()}`,
        signal,
      });

      return jsonResult({
        ok: true,
        channelId,
        messages: (Array.isArray(messages) ? messages : []).map((m) => {
          const author = (m.author ?? {}) as Record<string, unknown>;
          return {
            id: m.id,
            timestamp: m.timestamp,
            authorId: author.id,
            authorName: author.global_name ?? author.username,
            content: m.content,
            attachments: Array.isArray(m.attachments)
              ? (m.attachments as Array<Record<string, unknown>>).map((a) => ({
                  id: a.id,
                  filename: a.filename,
                  contentType: a.content_type,
                  size: a.size,
                  url: a.url,
                }))
              : undefined,
          };
        }),
      });
    },
  };

  const listThreads: AgentTool<typeof ListThreadsSchema, Record<string, unknown>> = {
    name: 'discord_list_threads',
    label: 'Discord List Threads',
    description: 'List active threads in a Discord server.',
    parameters: ListThreadsSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof ListThreadsSchema>;
      const { token } = assertDiscordAction(getConfig(), p.accountId, 'threads');
      const guildId = extractSnowflake(p.guildId);
      const res = await discordRestCall<{ threads?: Array<Record<string, unknown>> }>({
        token,
        method: 'GET',
        path: `/guilds/${guildId}/threads/active`,
        signal,
      });
      return jsonResult({
        ok: true,
        guildId,
        threads: (res?.threads ?? []).map((t) => ({
          id: t.id,
          name: t.name,
          parentId: t.parent_id,
          messageCount: t.message_count,
        })),
      });
    },
  };

  const listPins: AgentTool<typeof ListPinsSchema, Record<string, unknown>> = {
    name: 'discord_list_pins',
    label: 'Discord List Pins',
    description: 'List pinned messages in a Discord channel.',
    parameters: ListPinsSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof ListPinsSchema>;
      const { token } = assertDiscordAction(getConfig(), p.accountId, 'pins');
      const channelId = extractSnowflake(p.channelId);
      const pins = await discordRestCall<Array<Record<string, unknown>>>({
        token,
        method: 'GET',
        path: `/channels/${channelId}/pins`,
        signal,
      });
      return jsonResult({
        ok: true,
        channelId,
        pins: (Array.isArray(pins) ? pins : []).map((m) => ({
          id: m.id,
          authorId: (m.author as Record<string, unknown> | undefined)?.id,
          content: m.content,
          timestamp: m.timestamp,
        })),
      });
    },
  };

  const memberInfo: AgentTool<typeof MemberInfoSchema, Record<string, unknown>> = {
    name: 'discord_member_info',
    label: 'Discord Member Info',
    description: 'Look up a Discord user or server member profile.',
    parameters: MemberInfoSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof MemberInfoSchema>;
      const { token } = assertDiscordAction(getConfig(), p.accountId, 'memberInfo');
      const userId = extractSnowflake(p.userId);
      const path = p.guildId
        ? `/guilds/${extractSnowflake(p.guildId)}/members/${userId}`
        : `/users/${userId}`;
      const info = await discordRestCall<Record<string, unknown>>({ token, method: 'GET', path, signal });
      return jsonResult({ ok: true, user: info });
    },
  };

  const sendMessage: AgentTool<typeof SendMessageSchema, Record<string, unknown>> = {
    name: 'discord_send_message',
    label: 'Discord Send Message',
    description: 'Send a Discord message, file attachment, embeds, interactive components, or poll.',
    parameters: SendMessageSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof SendMessageSchema>;
      const cfg = getConfig();
      const group = p.pollQuestion ? 'polls' : p.mediaUrl ? 'files' : 'messages';
      const { account, token } = assertDiscordAction(cfg, p.accountId, group);

      const isUserTarget = /^user:/i.test(p.target.trim()) || /^<@!?\d+>$/.test(p.target.trim());
      const rawId = extractSnowflake(p.target);
      const channelId = isUserTarget ? await openDiscordDmChannel(token, rawId) : rawId;

      if (p.mediaUrl?.trim()) {
        const media = await loadEnterpriseMedia(cfg, p.mediaUrl.trim(), {
          filenameHint: p.filename,
          maxBytes: account.mediaMaxBytes,
        });
        const id = await sendDiscordMediaMessage({
          token,
          channelId,
          media,
          caption: p.text,
          replyToId: p.replyToId ? extractSnowflake(p.replyToId) : undefined,
          textChunkLimit: account.textChunkLimit,
          signal,
        });
        return jsonResult({ ok: true, channelId, messageId: id });
      }

      const poll =
        p.pollQuestion && p.pollAnswers?.length
          ? {
              question: { text: p.pollQuestion },
              answers: p.pollAnswers.map((a) => ({ poll_media: { text: a } })),
              duration: p.pollDurationHours ?? 24,
              allow_multiselect: false,
            }
          : undefined;

      const id = await sendDiscordTextMessage({
        token,
        channelId,
        text: p.text ?? '',
        replyToId: p.replyToId ? extractSnowflake(p.replyToId) : undefined,
        textChunkLimit: account.textChunkLimit,
        embeds: p.embeds,
        components: p.components,
        poll,
        signal,
      });
      return jsonResult({ ok: true, channelId, messageId: id });
    },
  };

  const manageMessage: AgentTool<typeof ManageMessageSchema, Record<string, unknown>> = {
    name: 'discord_manage_message',
    label: 'Discord Manage Message',
    description: 'Edit, delete, react/unreact, or pin/unpin a Discord message.',
    parameters: ManageMessageSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof ManageMessageSchema>;
      const group =
        p.action === 'react' || p.action === 'unreact'
          ? 'reactions'
          : p.action === 'pin' || p.action === 'unpin'
            ? 'pins'
            : 'messages';
      const { token } = assertDiscordAction(getConfig(), p.accountId, group);
      const channelId = extractSnowflake(p.channelId);
      const messageId = extractSnowflake(p.messageId);

      if (p.action === 'edit') {
        if (!p.text?.trim()) throw new Error('discord_manage_message edit requires text');
        await discordRestCall({
          token,
          method: 'PATCH',
          path: `/channels/${channelId}/messages/${messageId}`,
          body: { content: p.text, allowed_mentions: { parse: [], replied_user: false } },
          signal,
        });
        return jsonResult({ ok: true, action: 'edit', channelId, messageId });
      }
      if (p.action === 'delete') {
        await discordRestCall({ token, method: 'DELETE', path: `/channels/${channelId}/messages/${messageId}`, signal });
        return jsonResult({ ok: true, action: 'delete', channelId, messageId });
      }
      if (p.action === 'react' || p.action === 'unreact') {
        if (!p.emoji?.trim()) throw new Error(`discord_manage_message ${p.action} requires emoji`);
        const ok =
          p.action === 'react'
            ? await addDiscordReaction(token, channelId, messageId, p.emoji.trim())
            : await removeDiscordReaction(token, channelId, messageId, p.emoji.trim());
        return jsonResult({ ok, action: p.action, channelId, messageId, emoji: p.emoji });
      }
      if (p.action === 'pin') {
        await discordRestCall({ token, method: 'PUT', path: `/channels/${channelId}/pins/${messageId}`, signal });
        return jsonResult({ ok: true, action: 'pin', channelId, messageId });
      }
      await discordRestCall({ token, method: 'DELETE', path: `/channels/${channelId}/pins/${messageId}`, signal });
      return jsonResult({ ok: true, action: 'unpin', channelId, messageId });
    },
  };

  const manageThread: AgentTool<typeof ManageThreadSchema, Record<string, unknown>> = {
    name: 'discord_manage_thread',
    label: 'Discord Manage Thread',
    description: 'Create, archive, or unarchive a Discord thread.',
    parameters: ManageThreadSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof ManageThreadSchema>;
      const { token } = assertDiscordAction(getConfig(), p.accountId, 'threads');
      const channelId = extractSnowflake(p.channelId);

      if (p.action === 'create') {
        if (!p.name?.trim()) throw new Error('discord_manage_thread create requires name');
        const path = p.messageId
          ? `/channels/${channelId}/messages/${extractSnowflake(p.messageId)}/threads`
          : `/channels/${channelId}/threads`;
        const res = await discordRestCall<Record<string, unknown>>({
          token,
          method: 'POST',
          path,
          body: { name: p.name.trim().slice(0, 100), ...(p.messageId ? {} : { type: 11 }) },
          signal,
        });
        return jsonResult({ ok: true, threadId: res.id, name: res.name });
      }

      await discordRestCall({
        token,
        method: 'PATCH',
        path: `/channels/${channelId}`,
        body: { archived: p.action === 'archive' },
        signal,
      });
      return jsonResult({ ok: true, action: p.action, threadId: channelId });
    },
  };

  return [
    listGuilds,
    listChannels,
    readMessages,
    listThreads,
    listPins,
    memberInfo,
    sendMessage,
    manageMessage,
    manageThread,
  ];
}
