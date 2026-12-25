import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';

import type { Config } from '@xopcai/xopc/config/schema.js';
import { loadEnterpriseMedia } from '@xopcai/xopc/channels/enterprise/media.js';

import {
  DEFAULT_WECOM_ACCOUNT_ID,
  listWeComAccountIds,
  resolveWeComAccount,
} from '../state/accounts.js';
import type { WeComRuntimeCaches } from '../state/caches.js';
import type { WeComWsClient } from '../transport/ws-client.js';

export interface WeComToolDeps {
  getConfig: () => Config;
  getClient: (accountId: string) => WeComWsClient | undefined;
  caches: WeComRuntimeCaches;
}

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function parseTarget(to: string): { target: string; isGroup: boolean } {
  if (to.startsWith('group:')) {
    const target = to.slice('group:'.length).trim();
    if (!target) throw new Error('Invalid WeCom group target');
    return { target, isGroup: true };
  }
  if (to.startsWith('user:')) {
    const target = to.slice('user:'.length).trim();
    if (!target) throw new Error('Invalid WeCom user target');
    return { target, isGroup: false };
  }
  const trimmed = to.trim();
  if (!trimmed) throw new Error('Missing WeCom target');
  return { target: trimmed, isGroup: false };
}

const SendMessageSchema = Type.Object({
  to: Type.String({ description: 'Target chat: "user:<userid>" or "group:<chatid>".' }),
  text: Type.Optional(Type.String({ description: 'Markdown content to send.' })),
  mediaUrl: Type.Optional(Type.String({ description: 'Optional local path, data URL, or HTTPS URL to attach.' })),
  mediaFileName: Type.Optional(Type.String()),
  replyId: Type.Optional(Type.String({ description: 'Optional active WeCom callback req_id for group reply.' })),
  accountId: Type.Optional(Type.String()),
});

const ReadObservedSchema = Type.Object({
  chatId: Type.String({ description: 'Observed chat key: "user:<userid>" or "group:<chatid>".' }),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
  accountId: Type.Optional(Type.String()),
});

const ConnectionStatusSchema = Type.Object({
  accountId: Type.Optional(Type.String()),
});

export function createWeComAgentTools(deps: WeComToolDeps): AgentTool<any, any>[] {
  const sendMessageTool: AgentTool<typeof SendMessageSchema, Record<string, unknown>> = {
    name: 'wecom_send_message',
    label: 'WeCom Send Message',
    description:
      'Send a WeCom Markdown message or media attachment to a user ("user:<userid>") or group ("group:<chatid>").',
    parameters: SendMessageSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof SendMessageSchema>;
      const accountId = p.accountId?.trim() || DEFAULT_WECOM_ACCOUNT_ID;
      const cfg = deps.getConfig();
      const account = resolveWeComAccount(cfg, accountId);
      const client = deps.getClient(accountId);
      if (!account.configured || !client || !client.isConnected()) {
        throw new Error(`WeCom account "${accountId}" is not connected.`);
      }
      if (!account.actions.messages) throw new Error('WeCom messages action is disabled by config.');
      const { target, isGroup } = parseTarget(p.to);
      const chatKey = `${isGroup ? 'group' : 'user'}:${target}`;
      const replyId = p.replyId?.trim() || deps.caches.getActiveReplyId(accountId, chatKey);

      let messageId = '';
      if (p.mediaUrl) {
        if (!account.actions.files) throw new Error('WeCom files action is disabled by config.');
        const media = await loadEnterpriseMedia(cfg, p.mediaUrl, {
          filenameHint: p.mediaFileName,
          maxBytes: account.mediaMaxBytes,
        });
        messageId = await client.sendMedia(target, isGroup, media, p.text, replyId, account.textChunkLimit);
      } else if (p.text) {
        messageId = await client.sendMarkdown(target, isGroup, p.text, replyId, account.textChunkLimit);
      } else {
        throw new Error('Provide at least one of text or mediaUrl.');
      }

      const details = { ok: true, to: p.to, messageId };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const readObservedTool: AgentTool<typeof ReadObservedSchema, Record<string, unknown>> = {
    name: 'wecom_read_observed_messages',
    label: 'WeCom Read Observed Messages',
    description: 'Read recent messages observed by the WeCom AI Bot in a user or group conversation.',
    parameters: ReadObservedSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof ReadObservedSchema>;
      const accountId = p.accountId?.trim() || DEFAULT_WECOM_ACCOUNT_ID;
      const messages = deps.caches.readObserved(accountId, p.chatId, p.limit ?? 20);
      const details = { accountId, chatId: p.chatId, count: messages.length, messages };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const connectionStatusTool: AgentTool<typeof ConnectionStatusSchema, Record<string, unknown>> = {
    name: 'wecom_connection_status',
    label: 'WeCom Connection Status',
    description: 'Inspect configured WeCom AI Bot accounts, WebSocket connection health, and streaming settings.',
    parameters: ConnectionStatusSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof ConnectionStatusSchema>;
      const cfg = deps.getConfig();
      const ids = p.accountId ? [p.accountId] : listWeComAccountIds(cfg);
      const accounts = ids.map((id) => {
        const account = resolveWeComAccount(cfg, id);
        if (!account.actions.status) throw new Error('WeCom status action is disabled by config.');
        const client = deps.getClient(id);
        return {
          accountId: id,
          enabled: account.enabled,
          configured: account.configured,
          connected: Boolean(client?.isConnected()),
          streamingEnabled: account.streaming.enabled,
        };
      });
      const details = { ok: true, accounts };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  return [sendMessageTool, readObservedTool, connectionStatusTool];
}
