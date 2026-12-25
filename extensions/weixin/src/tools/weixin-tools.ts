import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';

import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelOutboundAdapter } from '@xopcai/xopc/channels/plugin-types.js';

import {
  inspectWeixinChannelState,
  listDeliverableWeixinTargets,
} from '../outbound-targets.js';
import { weixinObservedCache } from '../messaging/observed-cache.js';

export interface WeixinToolDeps {
  getConfig: () => Config | undefined;
  getOutbound: () => ChannelOutboundAdapter | undefined;
}

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

const ListTargetsSchema = Type.Object({
  accountId: Type.Optional(Type.String({ description: 'Optional Weixin account ID filter.' })),
});

const SendMessageSchema = Type.Object({
  to: Type.String({ description: 'Target Weixin peer ID (e.g. "xxx@im.wechat").' }),
  text: Type.Optional(Type.String({ description: 'Message text or media caption.' })),
  mediaUrl: Type.Optional(Type.String({ description: 'Optional local absolute file path or HTTPS media URL.' })),
  mediaType: Type.Optional(Type.Union([Type.Literal('photo'), Type.Literal('document'), Type.Literal('audio'), Type.Literal('video')])),
  accountId: Type.Optional(Type.String()),
});

const ReadObservedSchema = Type.Object({
  chatId: Type.String({ description: 'Observed Weixin contact ID.' }),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
  accountId: Type.Optional(Type.String()),
});

const AccountStatusSchema = Type.Object({});

export function createWeixinAgentTools(deps: WeixinToolDeps): AgentTool<any, any>[] {
  const listTargetsTool: AgentTool<typeof ListTargetsSchema, Record<string, unknown>> = {
    name: 'weixin_list_targets',
    label: 'Weixin List Targets',
    description:
      'List Weixin contacts that currently have a valid context token and are eligible to receive outbound messages.',
    parameters: ListTargetsSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof ListTargetsSchema>;
      const cfg = deps.getConfig();
      if (!cfg) throw new Error('Weixin plugin is not initialized.');
      const targets = listDeliverableWeixinTargets(cfg, p.accountId);
      const details = { ok: true, count: targets.length, targets };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const sendMessageTool: AgentTool<typeof SendMessageSchema, Record<string, unknown>> = {
    name: 'weixin_send_message',
    label: 'Weixin Send Message',
    description: 'Send a text message or media attachment to a Weixin contact (requires an active context token).',
    parameters: SendMessageSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof SendMessageSchema>;
      const cfg = deps.getConfig();
      const outbound = deps.getOutbound();
      if (!cfg || !outbound) throw new Error('Weixin outbound adapter is unavailable.');

      if (p.mediaUrl) {
        if (!outbound.sendMedia) throw new Error('Weixin sendMedia is unavailable.');
        const res = await outbound.sendMedia({
          cfg,
          to: p.to,
          text: p.text ?? '',
          mediaUrl: p.mediaUrl,
          mediaType: p.mediaType,
          accountId: p.accountId,
        });
        if (!res.success) throw new Error(res.error || 'Weixin media send failed');
        const details = { ok: true, to: p.to, messageId: res.messageId, kind: 'media' };
        return { content: [{ type: 'text', text: jsonText(details) }], details };
      }

      if (!p.text) throw new Error('Provide text or mediaUrl.');
      if (!outbound.sendText) throw new Error('Weixin sendText is unavailable.');
      const res = await outbound.sendText({
        cfg,
        to: p.to,
        text: p.text,
        accountId: p.accountId,
      });
      if (!res.success) throw new Error(res.error || 'Weixin text send failed');
      const details = { ok: true, to: p.to, messageId: res.messageId, kind: 'text' };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const readObservedTool: AgentTool<typeof ReadObservedSchema, Record<string, unknown>> = {
    name: 'weixin_read_observed_messages',
    label: 'Weixin Read Observed Messages',
    description: 'Read recent inbound messages observed from a Weixin contact.',
    parameters: ReadObservedSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof ReadObservedSchema>;
      const accountId = p.accountId?.trim() || 'default';
      const messages = weixinObservedCache.read(accountId, p.chatId, p.limit ?? 20);
      const details = { ok: true, accountId, chatId: p.chatId, count: messages.length, messages };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const accountStatusTool: AgentTool<typeof AccountStatusSchema, Record<string, unknown>> = {
    name: 'weixin_account_status',
    label: 'Weixin Account Status',
    description: 'Inspect Weixin channel readiness, logged-in account count, dmPolicy, and deliverable contacts.',
    parameters: AccountStatusSchema,
    async execute() {
      const cfg = deps.getConfig();
      if (!cfg) throw new Error('Weixin plugin is not initialized.');
      const state = inspectWeixinChannelState(cfg);
      const details = { ok: true, ...state };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  return [listTargetsTool, sendMessageTool, readObservedTool, accountStatusTool];
}
