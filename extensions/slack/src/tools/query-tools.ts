import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import type { Config } from '@xopcai/xopc/config/schema.js';

import type { SlackRuntimeCaches } from '../state/caches.js';
import {
  isValidSlackId,
  isValidSlackTs,
  parseSlackTarget,
  parseSlackTimestampBound,
} from '../state/targets.js';
import { slackJsonCall, type SlackAuthIdentity } from '../transport/client.js';
import {
  extractSlackMessageTextWithTables,
  resolveSlackUserProfile,
} from '../inbound/history-seeder.js';
import {
  downloadSlackFile,
  formatSlackFilePlaceholder,
  type SlackFileObject,
} from '../inbound/media-download.js';
import { assertSlackActionAllowed, assertSlackChannelReadable } from './action-gates.js';

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function jsonResult(data: Record<string, unknown>): AgentToolResult<Record<string, unknown>> {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    details: data,
  };
}

export interface SlackQueryToolsDeps {
  getConfig: () => Config;
  getIdentity: (accountId: string) => SlackAuthIdentity | undefined;
  caches: SlackRuntimeCaches;
}

const ListChannelsSchema = Type.Object({
  types: Type.Optional(
    Type.Array(
      Type.Union([
        Type.Literal('public_channel'),
        Type.Literal('private_channel'),
        Type.Literal('mpim'),
        Type.Literal('im'),
      ]),
      { description: 'Conversation types to list. Defaults to ["public_channel", "private_channel"].' },
    ),
  ),
  includeArchived: Type.Optional(Type.Boolean({ description: 'Include archived channels (default false).' })),
  limit: Type.Optional(Type.Number({ minimum: 1, maximum: 1000, description: 'Page size (default 200, max 1000).' })),
  pageToken: Type.Optional(Type.String({ description: 'Pagination cursor from previous nextPageToken.' })),
  readAs: Type.Optional(Type.Union([Type.Literal('bot'), Type.Literal('user')])),
  teamId: Type.Optional(Type.String({ description: 'Workspace ID (required for detached Enterprise Grid calls).' })),
  accountId: Type.Optional(Type.String()),
});

const ReadMessagesSchema = Type.Object({
  channelId: Type.String({ description: 'Slack channel/DM ID (e.g. C01234567, D01234567) or channel:<id>.' }),
  threadTs: Type.Optional(Type.String({ description: 'Optional thread root timestamp to read thread replies.' })),
  before: Type.Optional(Type.String({ description: 'Upper bound Slack ts or ISO-8601 date.' })),
  after: Type.Optional(Type.String({ description: 'Lower bound Slack ts or ISO-8601 date.' })),
  limit: Type.Optional(Type.Number({ minimum: 1, maximum: 200, description: 'Max messages to return (default 50).' })),
  pageToken: Type.Optional(Type.String({ description: 'Pagination cursor from previous nextPageToken.' })),
  readAs: Type.Optional(Type.Union([Type.Literal('bot'), Type.Literal('user')])),
  accountId: Type.Optional(Type.String()),
});

const SearchMessagesSchema = Type.Object({
  query: Type.String({ description: 'Slack search query (supports Slack modifiers like in:#general from:@alice).' }),
  sort: Type.Optional(Type.Union([Type.Literal('score'), Type.Literal('timestamp')])),
  sortDir: Type.Optional(Type.Union([Type.Literal('asc'), Type.Literal('desc')])),
  count: Type.Optional(Type.Number({ minimum: 1, maximum: 100, description: 'Results per page (default 20).' })),
  page: Type.Optional(Type.Number({ minimum: 1, maximum: 100 })),
  accountId: Type.Optional(Type.String()),
});

const DownloadFileSchema = Type.Object({
  fileId: Type.String({ description: 'Slack file ID (e.g. F0123456789) from message or placeholder.' }),
  channelId: Type.Optional(Type.String({ description: 'Expected channel ID where the file was shared.' })),
  threadTs: Type.Optional(Type.String({ description: 'Optional thread timestamp restriction.' })),
  accountId: Type.Optional(Type.String()),
});

const MemberInfoSchema = Type.Object({
  userId: Type.String({ description: 'Slack user ID (e.g. U0123456789).' }),
  accountId: Type.Optional(Type.String()),
});

const EmojiListSchema = Type.Object({
  limit: Type.Optional(Type.Number({ minimum: 1, maximum: 100 })),
  prefix: Type.Optional(Type.String({ description: 'Optional shortcode prefix filter.' })),
  accountId: Type.Optional(Type.String()),
});

const ListPinsSchema = Type.Object({
  channelId: Type.String({ description: 'Slack channel ID.' }),
  accountId: Type.Optional(Type.String()),
});

export function createSlackQueryTools(deps: SlackQueryToolsDeps): AgentTool[] {
  const listChannelsTool: AgentTool<typeof ListChannelsSchema, Record<string, unknown>> = {
    name: 'slack_list_channels',
    label: 'Slack List Channels',
    description:
      'List Slack conversations (public/private channels, group DMs, or DMs) visible to the configured Slack account. Returns stable channel IDs, names, topics, purposes, and pagination cursor.',
    parameters: ListChannelsSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof ListChannelsSchema>;
      const { account, token } = assertSlackActionAllowed({
        cfg: deps.getConfig(),
        accountId: p.accountId,
        group: 'channelInfo',
        mode: 'read',
        readAs: p.readAs,
      });
      const identity = deps.getIdentity(account.accountId);
      const types = p.types?.length ? p.types : ['public_channel', 'private_channel'];
      const limit = Math.min(1000, Math.max(1, p.limit ?? 200));

      const res = await slackJsonCall(
        'conversations.list',
        token,
        {
          types: types.join(','),
          exclude_archived: p.includeArchived !== true,
          limit,
          ...(p.pageToken ? { cursor: p.pageToken } : {}),
          ...(p.teamId ? { team_id: p.teamId } : {}),
        },
        { proxyUrl: account.proxy, signal },
      );

      const rawChannels = Array.isArray(res.channels) ? res.channels : [];
      const channels = rawChannels
        .map((item) => {
          const ch = asRecord(item);
          const id = asString(ch.id);
          if (!id) return null;
          try {
            assertSlackChannelReadable({
              account,
              channelId: id,
              teamId: p.teamId ?? identity?.teamId,
              isEnterpriseInstall: identity?.isEnterpriseInstall,
            });
          } catch {
            return null;
          }
          const type =
            ch.is_im === true
              ? 'im'
              : ch.is_mpim === true
                ? 'mpim'
                : ch.is_private === true || ch.is_group === true
                  ? 'private_channel'
                  : 'public_channel';
          return {
            id,
            name: asString(ch.name),
            type,
            isMember: ch.is_member === true || type === 'im',
            isArchived: ch.is_archived === true,
            topic: asString(asRecord(ch.topic).value),
            purpose: asString(asRecord(ch.purpose).value),
            ...(asString(ch.user) ? { userId: asString(ch.user) } : {}),
          };
        })
        .filter((c): c is NonNullable<typeof c> => c !== null);

      const nextPageToken = asString(asRecord(res.response_metadata).next_cursor);
      return jsonResult({
        ok: true,
        teamId: p.teamId ?? identity?.teamId,
        channels,
        ...(nextPageToken ? { nextPageToken } : {}),
      });
    },
  };

  const readMessagesTool: AgentTool<typeof ReadMessagesSchema, Record<string, unknown>> = {
    name: 'slack_read_messages',
    label: 'Slack Read Messages',
    description:
      'Read recent or bounded Slack messages from a channel, DM, or thread. Hydrates author profiles and mentioned user names, converts pasted tables to TSV, and lists attached Slack file IDs.',
    parameters: ReadMessagesSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof ReadMessagesSchema>;
      const { account, token } = assertSlackActionAllowed({
        cfg: deps.getConfig(),
        accountId: p.accountId,
        group: 'messages',
        mode: 'read',
        readAs: p.readAs,
      });
      const parsed = parseSlackTarget(p.channelId, { defaultKind: 'channel' });
      if (!parsed || !isValidSlackId(parsed.id)) {
        throw new Error(`Invalid Slack channelId: ${p.channelId}`);
      }
      if (p.threadTs && !isValidSlackTs(p.threadTs)) {
        throw new Error(`Invalid Slack threadTs: ${p.threadTs}`);
      }

      const identity = deps.getIdentity(account.accountId);
      const teamId = parsed.teamId ?? identity?.teamId;
      assertSlackChannelReadable({
        account,
        channelId: parsed.id,
        teamId,
        isEnterpriseInstall: identity?.isEnterpriseInstall,
      });

      const latest = parseSlackTimestampBound(p.before);
      const oldest = parseSlackTimestampBound(p.after);
      const limit = Math.min(200, Math.max(1, p.limit ?? 50));

      const res = p.threadTs
        ? await slackJsonCall(
            'conversations.replies',
            token,
            {
              channel: parsed.id,
              ts: p.threadTs,
              limit,
              ...(latest ? { latest } : {}),
              ...(oldest ? { oldest } : {}),
              ...(p.pageToken ? { cursor: p.pageToken } : {}),
            },
            { proxyUrl: account.proxy, signal },
          )
        : await slackJsonCall(
            'conversations.history',
            token,
            {
              channel: parsed.id,
              limit,
              ...(latest ? { latest } : {}),
              ...(oldest ? { oldest } : {}),
              ...(p.pageToken ? { cursor: p.pageToken } : {}),
            },
            { proxyUrl: account.proxy, signal },
          );

      const rawMessages = Array.isArray(res.messages) ? (res.messages as Array<Record<string, unknown>>) : [];

      // Collect unique authors & mentioned user IDs to hydrate names once
      const userIdSet = new Set<string>();
      const mentionRe = /<@([UW][A-Z0-9]+)(?:\|[^>]+)?>/g;
      for (const m of rawMessages) {
        const author = asString(m.user);
        if (author) userIdSet.add(author);
        const text = asString(m.text) ?? '';
        for (const match of text.matchAll(mentionRe)) {
          if (match[1]) userIdSet.add(match[1].toUpperCase());
        }
      }

      const userProfiles: Record<string, { display_name?: string; real_name?: string; name?: string }> = {};
      const uidList = [...userIdSet].slice(0, 40);
      for (let i = 0; i < uidList.length; i += 4) {
        const batch = uidList.slice(i, i + 4);
        const results = await Promise.all(
          batch.map((userId) =>
            resolveSlackUserProfile({
              token,
              userId,
              accountId: account.accountId,
              teamId,
              proxyUrl: account.proxy,
              caches: deps.caches,
            }),
          ),
        );
        results.forEach((prof, idx) => {
          if (prof) {
            userProfiles[batch[idx]!] = {
              display_name: prof.displayName,
              real_name: prof.realName,
              name: prof.name,
            };
          }
        });
      }

      const messages = rawMessages.map((m) => {
        const user = asString(m.user);
        const files = Array.isArray(m.files)
          ? (m.files as SlackFileObject[]).map((f) => ({
              id: f.id,
              name: f.name ?? f.title,
              mimetype: f.mimetype,
              size: f.size,
              placeholder: formatSlackFilePlaceholder(f),
            }))
          : undefined;
        return {
          ts: asString(m.ts),
          thread_ts: asString(m.thread_ts),
          reply_count: typeof m.reply_count === 'number' ? m.reply_count : undefined,
          user,
          bot_id: asString(m.bot_id),
          user_profile: user ? userProfiles[user] : undefined,
          text: extractSlackMessageTextWithTables(m),
          ...(files?.length ? { files } : {}),
        };
      });

      const nextPageToken = asString(asRecord(res.response_metadata).next_cursor);
      return jsonResult({
        ok: true,
        channelId: parsed.id,
        ...(p.threadTs ? { threadTs: p.threadTs } : {}),
        messages,
        userProfiles,
        ...(nextPageToken ? { nextPageToken } : {}),
      });
    },
  };

  const searchMessagesTool: AgentTool<typeof SearchMessagesSchema, Record<string, unknown>> = {
    name: 'slack_search_messages',
    label: 'Slack Search Messages',
    description:
      'Search Slack messages across the workspace using Slack search syntax (e.g. "in:#engineering deploy"). Requires a configured Slack userToken (xoxp-) with search:read scope.',
    parameters: SearchMessagesSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof SearchMessagesSchema>;
      const { account } = assertSlackActionAllowed({
        cfg: deps.getConfig(),
        accountId: p.accountId,
        group: 'search',
        mode: 'read',
      });
      if (!account.userToken) {
        return jsonResult({
          ok: false,
          error: 'user_token_required',
          message:
            'Slack workspace-wide search.messages requires channels.slack.userToken (xoxp-) with search:read scope. Without userToken, use slack_list_channels followed by slack_read_messages instead.',
        });
      }

      const res = await slackJsonCall(
        'search.messages',
        account.userToken,
        {
          query: p.query,
          sort: p.sort ?? 'timestamp',
          sort_dir: p.sortDir ?? 'desc',
          count: Math.min(100, Math.max(1, p.count ?? 20)),
          ...(p.page ? { page: p.page } : {}),
        },
        { proxyUrl: account.proxy, signal },
      );

      const messagesObj = asRecord(res.messages);
      const matches = Array.isArray(messagesObj.matches) ? messagesObj.matches : [];
      const results = matches.map((raw) => {
        const m = asRecord(raw);
        const ch = asRecord(m.channel);
        return {
          ts: asString(m.ts),
          channelId: asString(ch.id),
          channelName: asString(ch.name),
          user: asString(m.user),
          username: asString(m.username),
          text: asString(m.text),
          permalink: asString(m.permalink),
        };
      });

      return jsonResult({
        ok: true,
        query: p.query,
        total: typeof messagesObj.total === 'number' ? messagesObj.total : results.length,
        results,
      });
    },
  };

  const downloadFileTool: AgentTool<typeof DownloadFileSchema, Record<string, unknown>> = {
    name: 'slack_download_file',
    label: 'Slack Download File',
    description:
      'Download a Slack file attachment by fileId into local storage after verifying channel share membership and size limits.',
    parameters: DownloadFileSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof DownloadFileSchema>;
      const { account, token } = assertSlackActionAllowed({
        cfg: deps.getConfig(),
        accountId: p.accountId,
        group: 'files',
        mode: 'read',
      });
      const fileId = p.fileId.trim().toUpperCase();
      if (!isValidSlackId(fileId)) {
        throw new Error(`Invalid Slack fileId: ${p.fileId}`);
      }

      const info = await slackJsonCall('files.info', token, { file: fileId }, { proxyUrl: account.proxy, signal });
      const file = asRecord(info.file) as SlackFileObject & {
        channels?: string[];
        groups?: string[];
        ims?: string[];
        shares?: Record<string, unknown>;
      };

      if (p.channelId) {
        const parsed = parseSlackTarget(p.channelId, { defaultKind: 'channel' });
        if (!parsed) throw new Error(`Invalid channelId: ${p.channelId}`);
        assertSlackChannelReadable({ account, channelId: parsed.id });
        const sharedChannels = new Set<string>([
          ...(Array.isArray(file.channels) ? file.channels : []),
          ...(Array.isArray(file.groups) ? file.groups : []),
          ...(Array.isArray(file.ims) ? file.ims : []),
        ]);
        const shares = asRecord(file.shares);
        for (const bucket of ['public', 'private']) {
          for (const chId of Object.keys(asRecord(shares[bucket]))) {
            sharedChannels.add(chId);
          }
        }
        if (sharedChannels.size > 0 && !sharedChannels.has(parsed.id)) {
          throw new Error(`Slack file ${fileId} is not shared in channel ${parsed.id}`);
        }
      }

      const downloaded = await downloadSlackFile({
        file,
        token,
        maxBytes: account.mediaMaxBytes,
        proxyUrl: account.proxy,
        signal,
      });

      const content: AgentToolResult<Record<string, unknown>>['content'] = [
        {
          type: 'text',
          text: JSON.stringify(
            {
              ok: true,
              fileId: downloaded.fileId,
              name: downloaded.name,
              mimeType: downloaded.mimeType,
              size: downloaded.size,
              uri: downloaded.attachment.uri,
            },
            null,
            2,
          ),
        },
      ];
      if (downloaded.isImage) {
        content.push({
          type: 'image',
          data: downloaded.buffer.toString('base64'),
          mimeType: downloaded.mimeType,
        });
      }

      return {
        content,
        details: {
          ok: true,
          fileId: downloaded.fileId,
          name: downloaded.name,
          mimeType: downloaded.mimeType,
          size: downloaded.size,
          uri: downloaded.attachment.uri,
        },
      };
    },
  };

  const memberInfoTool: AgentTool<typeof MemberInfoSchema, Record<string, unknown>> = {
    name: 'slack_member_info',
    label: 'Slack Member Info',
    description: 'Look up profile details (display name, real name, title, timezone) for a Slack user ID.',
    parameters: MemberInfoSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof MemberInfoSchema>;
      const { account, token } = assertSlackActionAllowed({
        cfg: deps.getConfig(),
        accountId: p.accountId,
        group: 'memberInfo',
        mode: 'read',
      });
      const userId = p.userId.trim().toUpperCase().replace(/^<@|>$/g, '');
      if (!isValidSlackId(userId)) throw new Error(`Invalid Slack userId: ${p.userId}`);
      const profile = await resolveSlackUserProfile({
        token,
        userId,
        accountId: account.accountId,
        teamId: deps.getIdentity(account.accountId)?.teamId,
        proxyUrl: account.proxy,
        caches: deps.caches,
      });
      if (!profile) {
        return jsonResult({ ok: false, error: 'user_not_found', userId });
      }
      return jsonResult({ ok: true, user: profile });
    },
  };

  const emojiListTool: AgentTool<typeof EmojiListSchema, Record<string, unknown>> = {
    name: 'slack_emoji_list',
    label: 'Slack Emoji List',
    description: 'List custom workspace Slack emoji shortcodes and aliases.',
    parameters: EmojiListSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof EmojiListSchema>;
      const { account, token } = assertSlackActionAllowed({
        cfg: deps.getConfig(),
        accountId: p.accountId,
        group: 'emojiList',
        mode: 'read',
      });
      const res = await slackJsonCall('emoji.list', token, {}, { proxyUrl: account.proxy, signal });
      const rawMap = asRecord(res.emoji);
      const prefix = p.prefix?.trim().toLowerCase();
      const limit = Math.min(100, Math.max(1, p.limit ?? 100));
      const emojis = Object.entries(rawMap)
        .filter(([name]) => !prefix || name.toLowerCase().startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(0, limit)
        .map(([name, val]) => {
          const aliasMatch = typeof val === 'string' && val.startsWith('alias:') ? val.slice(6) : undefined;
          return {
            name,
            identifier: name,
            ...(aliasMatch ? { aliasOf: aliasMatch } : {}),
          };
        });
      return jsonResult({ ok: true, emojis });
    },
  };

  const listPinsTool: AgentTool<typeof ListPinsSchema, Record<string, unknown>> = {
    name: 'slack_list_pins',
    label: 'Slack List Pins',
    description: 'List pinned messages in a Slack channel.',
    parameters: ListPinsSchema,
    async execute(_id, rawParams, signal) {
      const p = rawParams as Static<typeof ListPinsSchema>;
      const { account, token } = assertSlackActionAllowed({
        cfg: deps.getConfig(),
        accountId: p.accountId,
        group: 'pins',
        mode: 'read',
      });
      const parsed = parseSlackTarget(p.channelId, { defaultKind: 'channel' });
      if (!parsed) throw new Error(`Invalid Slack channelId: ${p.channelId}`);
      assertSlackChannelReadable({ account, channelId: parsed.id });

      const res = await slackJsonCall('pins.list', token, { channel: parsed.id }, { proxyUrl: account.proxy, signal });
      const items = Array.isArray(res.items) ? res.items : [];
      const pins = items.map((raw) => {
        const item = asRecord(raw);
        const msg = asRecord(item.message);
        return {
          type: asString(item.type),
          created: item.created,
          createdBy: asString(item.created_by),
          ts: asString(msg.ts),
          user: asString(msg.user),
          text: extractSlackMessageTextWithTables(msg),
          permalink: asString(msg.permalink),
        };
      });
      return jsonResult({ ok: true, channelId: parsed.id, pins });
    },
  };

  return [
    listChannelsTool,
    readMessagesTool,
    searchMessagesTool,
    downloadFileTool,
    memberInfoTool,
    emojiListTool,
    listPinsTool,
  ];
}
