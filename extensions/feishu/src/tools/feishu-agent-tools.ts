import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';

import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelOutboundAdapter } from '@xopcai/xopc/channels/plugin-types.js';

import { resolveFeishuAccount } from '../state/accounts.js';
import { feishuObservedCache } from '../state/observed-cache.js';
import { createFeishuClient } from '../transport/client/client.js';
import {
  addReactionFeishu,
  editMessageFeishu,
  listPinsFeishu,
  listReactionsFeishu,
  pinMessageFeishu,
  removeReactionFeishu,
  unpinMessageFeishu,
} from '../outbound/actions.js';
import { feishuWhoAmI } from './tools.js';

export interface FeishuToolDeps {
  getConfig: () => Config | undefined;
  getOutbound: () => ChannelOutboundAdapter | undefined;
}

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function requireFeishuConfigAndClient(deps: FeishuToolDeps, accountId?: string) {
  const cfg = deps.getConfig();
  if (!cfg) throw new Error('Feishu plugin is not initialized.');
  const resolvedId = accountId?.trim() || 'default';
  const account = resolveFeishuAccount(cfg, resolvedId);
  if (!account.configured) {
    throw new Error(`Feishu account "${resolvedId}" is not configured.`);
  }
  const { api } = createFeishuClient(account);
  return { cfg, accountId: resolvedId, account, api };
}

const ListChatsSchema = Type.Object({
  pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  accountId: Type.Optional(Type.String()),
});

const ReadMessagesSchema = Type.Object({
  chatId: Type.Optional(Type.String({ description: 'Observed Feishu chat ID (oc_... or open_id).' })),
  messageId: Type.Optional(Type.String({ description: 'Optional specific Feishu message ID (om_...) to fetch via API.' })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
  accountId: Type.Optional(Type.String()),
});

const SendMessageSchema = Type.Object({
  to: Type.String({ description: 'Target Feishu chat ID (oc_...) or user open_id (ou_...).' }),
  text: Type.Optional(Type.String({ description: 'Message text or media caption.' })),
  mediaUrl: Type.Optional(Type.String({ description: 'Optional local file path, data URL, or HTTPS URL to attach.' })),
  mediaType: Type.Optional(Type.Union([Type.Literal('photo'), Type.Literal('document'), Type.Literal('audio'), Type.Literal('video')])),
  replyToId: Type.Optional(Type.String({ description: 'Optional message ID (om_...) to reply to.' })),
  threadId: Type.Optional(Type.String({ description: 'Optional Feishu thread ID.' })),
  accountId: Type.Optional(Type.String()),
});

const ManageMessageSchema = Type.Object({
  action: Type.Union([
    Type.Literal('edit'),
    Type.Literal('react_add'),
    Type.Literal('react_remove'),
    Type.Literal('react_list'),
    Type.Literal('pin'),
    Type.Literal('unpin'),
    Type.Literal('list_pins'),
  ]),
  messageId: Type.Optional(Type.String({ description: 'Feishu message ID (om_...).' })),
  chatId: Type.Optional(Type.String({ description: 'Feishu chat ID (required for list_pins).' })),
  text: Type.Optional(Type.String({ description: 'New content for edit.' })),
  emojiType: Type.Optional(Type.String({ description: 'Feishu emoji_type (e.g. "THUMBSUP").' })),
  reactionId: Type.Optional(Type.String({ description: 'Reaction ID for react_remove.' })),
  accountId: Type.Optional(Type.String()),
});

const GetUserSchema = Type.Object({
  userId: Type.String({ description: 'Feishu user ID (open_id / union_id / user_id).' }),
  userIdType: Type.Optional(Type.Union([Type.Literal('open_id'), Type.Literal('union_id'), Type.Literal('user_id')])),
  accountId: Type.Optional(Type.String()),
});

const WorkspaceResourcesSchema = Type.Object({
  kind: Type.Union([Type.Literal('drive'), Type.Literal('wiki'), Type.Literal('bitable')]),
  pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
  accountId: Type.Optional(Type.String()),
});

const WhoAmISchema = Type.Object({
  accountId: Type.Optional(Type.String()),
});

export function createFeishuAgentTools(deps: FeishuToolDeps): AgentTool<any, any>[] {
  const listChatsTool: AgentTool<typeof ListChatsSchema, Record<string, unknown>> = {
    name: 'feishu_list_chats',
    label: 'Feishu List Chats',
    description: 'List Feishu/Lark group chats that the bot belongs to.',
    parameters: ListChatsSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof ListChatsSchema>;
      const { api } = requireFeishuConfigAndClient(deps, p.accountId);
      const res = await api.im.v1.chat.list({ params: { page_size: p.pageSize ?? 20 } });
      const items = (res.data as { items?: unknown[] } | undefined)?.items ?? [];
      const details = { ok: true, count: items.length, chats: items };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const readMessagesTool: AgentTool<typeof ReadMessagesSchema, Record<string, unknown>> = {
    name: 'feishu_read_messages',
    label: 'Feishu Read Messages',
    description:
      'Fetch a specific Feishu message by messageId or read recent messages observed by the bot in a chat.',
    parameters: ReadMessagesSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof ReadMessagesSchema>;
      const accountId = p.accountId?.trim() || 'default';
      if (p.messageId) {
        const { api } = requireFeishuConfigAndClient(deps, accountId);
        const res = await api.im.message.get({ path: { message_id: p.messageId } });
        const details = { ok: true, message: res.data ?? res };
        return { content: [{ type: 'text', text: jsonText(details) }], details };
      }
      if (!p.chatId) {
        throw new Error('Provide either messageId or chatId.');
      }
      const messages = feishuObservedCache.read(accountId, p.chatId, p.limit ?? 20);
      const details = { ok: true, accountId, chatId: p.chatId, count: messages.length, messages };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const sendMessageTool: AgentTool<typeof SendMessageSchema, Record<string, unknown>> = {
    name: 'feishu_send_message',
    label: 'Feishu Send Message',
    description: 'Send a Feishu/Lark text, Markdown, or media message to a chat or user.',
    parameters: SendMessageSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof SendMessageSchema>;
      const cfg = deps.getConfig();
      const outbound = deps.getOutbound();
      if (!cfg || !outbound) throw new Error('Feishu outbound adapter is unavailable.');
      const accountId = p.accountId?.trim() || 'default';

      if (p.mediaUrl) {
        if (!outbound.sendMedia) throw new Error('Feishu sendMedia is unavailable.');
        const res = await outbound.sendMedia({
          cfg,
          to: p.to,
          text: p.text ?? '',
          mediaUrl: p.mediaUrl,
          mediaType: p.mediaType,
          replyToId: p.replyToId,
          threadId: p.threadId,
          accountId,
        });
        if (!res.success) throw new Error(res.error || 'Feishu media send failed');
        const details = { ok: true, to: p.to, messageId: res.messageId, kind: 'media' };
        return { content: [{ type: 'text', text: jsonText(details) }], details };
      }

      if (!p.text) throw new Error('Provide text or mediaUrl.');
      if (!outbound.sendText) throw new Error('Feishu sendText is unavailable.');
      const res = await outbound.sendText({
        cfg,
        to: p.to,
        text: p.text,
        replyToId: p.replyToId,
        threadId: p.threadId,
        accountId,
      });
      if (!res.success) throw new Error(res.error || 'Feishu text send failed');
      const details = { ok: true, to: p.to, messageId: res.messageId, kind: 'text' };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const manageMessageTool: AgentTool<typeof ManageMessageSchema, Record<string, unknown>> = {
    name: 'feishu_manage_message',
    label: 'Feishu Manage Message',
    description: 'Edit a Feishu message, add/remove/list emoji reactions, or pin/unpin/list pinned messages.',
    parameters: ManageMessageSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof ManageMessageSchema>;
      const cfg = deps.getConfig();
      if (!cfg) throw new Error('Feishu plugin is not initialized.');
      const accountId = p.accountId?.trim() || 'default';

      if (p.action === 'list_pins') {
        if (!p.chatId) throw new Error('list_pins requires chatId');
        const res = await listPinsFeishu({ cfg, accountId, chatId: p.chatId });
        const details = { ok: true, action: p.action, result: res };
        return { content: [{ type: 'text', text: jsonText(details) }], details };
      }

      if (!p.messageId) throw new Error(`${p.action} requires messageId`);
      let result: unknown;
      if (p.action === 'edit') {
        if (!p.text) throw new Error('edit requires text');
        result = await editMessageFeishu({ cfg, accountId, messageId: p.messageId, text: p.text });
      } else if (p.action === 'react_add') {
        if (!p.emojiType) throw new Error('react_add requires emojiType');
        result = await addReactionFeishu({ cfg, accountId, messageId: p.messageId, emojiType: p.emojiType });
      } else if (p.action === 'react_remove') {
        if (!p.reactionId) throw new Error('react_remove requires reactionId');
        result = await removeReactionFeishu({ cfg, accountId, messageId: p.messageId, reactionId: p.reactionId });
      } else if (p.action === 'react_list') {
        result = await listReactionsFeishu({ cfg, accountId, messageId: p.messageId, emojiType: p.emojiType });
      } else if (p.action === 'pin') {
        result = await pinMessageFeishu({ cfg, accountId, messageId: p.messageId });
      } else if (p.action === 'unpin') {
        result = await unpinMessageFeishu({ cfg, accountId, messageId: p.messageId });
      }

      const details = { ok: true, action: p.action, messageId: p.messageId, result };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const getUserTool: AgentTool<typeof GetUserSchema, Record<string, unknown>> = {
    name: 'feishu_get_user',
    label: 'Feishu Get User',
    description: 'Look up a Feishu/Lark user profile by open_id, union_id, or user_id.',
    parameters: GetUserSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof GetUserSchema>;
      const { api } = requireFeishuConfigAndClient(deps, p.accountId);
      const res = await api.contact.user.get({
        path: { user_id: p.userId },
        params: { user_id_type: p.userIdType ?? 'open_id' },
      });
      const details = { ok: true, user: res.data?.user ?? res.data ?? res };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const workspaceResourcesTool: AgentTool<typeof WorkspaceResourcesSchema, Record<string, unknown>> = {
    name: 'feishu_list_workspace_resources',
    label: 'Feishu List Workspace Resources',
    description: 'List Feishu Drive files, Wiki spaces, or Bitable apps accessible to the bot.',
    parameters: WorkspaceResourcesSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof WorkspaceResourcesSchema>;
      const { api } = requireFeishuConfigAndClient(deps, p.accountId);
      const pageSize = p.pageSize ?? 20;
      const res =
        p.kind === 'drive'
          ? await api.drive.v1.file.list({ params: { page_size: pageSize } })
          : p.kind === 'wiki'
            ? await api.wiki.v2.space.list({ params: { page_size: pageSize } })
            : await api.bitable.v1.app.list({ params: { page_size: pageSize } });
      const data = res.data as Record<string, unknown> | undefined;
      const items = (data?.items ?? data?.files ?? []) as unknown[];
      const details = { ok: true, kind: p.kind, count: items.length, items };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const whoamiTool: AgentTool<typeof WhoAmISchema, Record<string, unknown>> = {
    name: 'feishu_whoami',
    label: 'Feishu WhoAmI & Scopes Probe',
    description: 'Verify Feishu app credentials and probe granted IM, Drive, Wiki, and Bitable API scopes.',
    parameters: WhoAmISchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof WhoAmISchema>;
      const cfg = deps.getConfig();
      if (!cfg) throw new Error('Feishu plugin is not initialized.');
      const result = await feishuWhoAmI({ cfg, accountId: p.accountId });
      return { content: [{ type: 'text', text: jsonText(result) }], details: result as unknown as Record<string, unknown> };
    },
  };

  return [
    listChatsTool,
    readMessagesTool,
    sendMessageTool,
    manageMessageTool,
    getUserTool,
    workspaceResourcesTool,
    whoamiTool,
  ];
}
