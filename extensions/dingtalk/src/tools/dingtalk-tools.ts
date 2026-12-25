import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';

import type { Config } from '@xopcai/xopc/config/schema.js';
import { loadEnterpriseMedia } from '@xopcai/xopc/channels/enterprise/media.js';
import { saveMediaBuffer } from '@xopcai/xopc/media/index.js';

import {
  DEFAULT_DINGTALK_ACCOUNT_ID,
  resolveDingTalkAccount,
} from '../state/accounts.js';
import type { DingTalkRuntimeCaches } from '../state/caches.js';
import type { DingTalkClient } from '../transport/client.js';

export interface DingTalkToolDeps {
  getConfig: () => Config;
  getClient: (accountId: string) => DingTalkClient | undefined;
  caches: DingTalkRuntimeCaches;
}

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function resolveAccountAndClient(deps: DingTalkToolDeps, requestedAccountId?: string) {
  const accountId = requestedAccountId?.trim() || DEFAULT_DINGTALK_ACCOUNT_ID;
  const account = resolveDingTalkAccount(deps.getConfig(), accountId);
  const client = deps.getClient(accountId);
  if (!account.configured || !client) {
    throw new Error(`DingTalk account "${accountId}" is not configured or not started.`);
  }
  return { accountId, account, client };
}

function parseTarget(to: string): { target: string; isGroup: boolean } {
  if (to.startsWith('group:')) {
    const target = to.slice('group:'.length).trim();
    if (!target) throw new Error('Invalid DingTalk group target');
    return { target, isGroup: true };
  }
  if (to.startsWith('user:')) {
    const target = to.slice('user:'.length).trim();
    if (!target) throw new Error('Invalid DingTalk user target');
    return { target, isGroup: false };
  }
  const trimmed = to.trim();
  if (!trimmed) throw new Error('Missing DingTalk target');
  return { target: trimmed, isGroup: false };
}

const SendMessageSchema = Type.Object({
  to: Type.String({ description: 'Target chat: "user:<staffId>" or "group:<openConversationId>".' }),
  text: Type.Optional(Type.String({ description: 'Markdown message text.' })),
  actionCard: Type.Optional(
    Type.Object({
      title: Type.String(),
      text: Type.String(),
      singleTitle: Type.Optional(Type.String()),
      singleURL: Type.Optional(Type.String()),
      btns: Type.Optional(
        Type.Array(
          Type.Object({
            title: Type.String(),
            actionURL: Type.String(),
          }),
        ),
      ),
    }),
  ),
  mediaUrl: Type.Optional(Type.String({ description: 'Optional local path, data URL, or HTTPS URL to attach.' })),
  mediaFileName: Type.Optional(Type.String()),
  accountId: Type.Optional(Type.String()),
});

const RecallMessageSchema = Type.Object({
  to: Type.String({ description: 'Target chat: "user:<staffId>" or "group:<openConversationId>".' }),
  processQueryKey: Type.String({ description: 'The processQueryKey returned when the robot sent the message.' }),
  accountId: Type.Optional(Type.String()),
});

const ReadObservedSchema = Type.Object({
  chatId: Type.String({ description: 'Observed chat key: "user:<staffId>" or "group:<openConversationId>".' }),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
  accountId: Type.Optional(Type.String()),
});

const DownloadFileSchema = Type.Object({
  downloadCode: Type.String({ description: 'DingTalk robot message file downloadCode.' }),
  filename: Type.Optional(Type.String()),
  accountId: Type.Optional(Type.String()),
});

const GetUserSchema = Type.Object({
  userId: Type.String({ description: 'DingTalk staff userid.' }),
  accountId: Type.Optional(Type.String()),
});

const ListDepartmentsSchema = Type.Object({
  deptId: Type.Optional(Type.Integer({ description: 'Parent department ID (default 1 = root).' })),
  accountId: Type.Optional(Type.String()),
});

export function createDingTalkAgentTools(deps: DingTalkToolDeps): AgentTool<any, any>[] {
  const sendMessageTool: AgentTool<typeof SendMessageSchema, Record<string, unknown>> = {
    name: 'dingtalk_send_message',
    label: 'DingTalk Send Message',
    description:
      'Send a DingTalk Markdown message, interactive ActionCard, or media attachment to a user ("user:<staffId>") or group ("group:<openConversationId>").',
    parameters: SendMessageSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof SendMessageSchema>;
      const { account, client } = resolveAccountAndClient(deps, p.accountId);
      if (!account.actions.messages) throw new Error('DingTalk messages action is disabled by config.');
      const { target, isGroup } = parseTarget(p.to);

      let processQueryKey = '';
      if (p.mediaUrl) {
        if (!account.actions.files) throw new Error('DingTalk files action is disabled by config.');
        const media = await loadEnterpriseMedia(deps.getConfig(), p.mediaUrl, {
          filenameHint: p.mediaFileName,
          maxBytes: account.mediaMaxBytes,
        });
        processQueryKey = await client.sendMedia(target, isGroup, media, p.text);
      } else if (p.actionCard) {
        if (p.actionCard.btns && p.actionCard.btns.length > 0) {
          const msgParam: Record<string, unknown> = {
            title: p.actionCard.title,
            text: p.actionCard.text,
          };
          p.actionCard.btns.slice(0, 5).forEach((btn, idx) => {
            msgParam[`actionTitle${idx + 1}`] = btn.title;
            msgParam[`actionURL${idx + 1}`] = btn.actionURL;
          });
          processQueryKey = await client.sendRobotMessage(target, isGroup, 'sampleActionCard2', msgParam);
        } else {
          processQueryKey = await client.sendRobotMessage(target, isGroup, 'sampleActionCard', {
            title: p.actionCard.title,
            text: p.actionCard.text,
            singleTitle: p.actionCard.singleTitle || 'Open',
            singleURL: p.actionCard.singleURL || 'https://www.dingtalk.com',
          });
        }
      } else if (p.text) {
        processQueryKey = await client.sendMarkdownMessages(target, isGroup, p.text, account.textChunkLimit);
      } else {
        throw new Error('Provide at least one of text, actionCard, or mediaUrl.');
      }

      const details = { ok: true, to: p.to, processQueryKey };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const recallMessageTool: AgentTool<typeof RecallMessageSchema, Record<string, unknown>> = {
    name: 'dingtalk_recall_message',
    label: 'DingTalk Recall Message',
    description: 'Recall a previously sent DingTalk robot message using its processQueryKey.',
    parameters: RecallMessageSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof RecallMessageSchema>;
      const { account, client } = resolveAccountAndClient(deps, p.accountId);
      if (!account.actions.recall) throw new Error('DingTalk recall action is disabled by config.');
      const { target, isGroup } = parseTarget(p.to);
      await client.recallMessage(target, isGroup, p.processQueryKey);
      const details = { ok: true, to: p.to, processQueryKey: p.processQueryKey };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const readObservedTool: AgentTool<typeof ReadObservedSchema, Record<string, unknown>> = {
    name: 'dingtalk_read_observed_messages',
    label: 'DingTalk Read Observed Messages',
    description:
      'Read recent messages observed by the DingTalk bot in a user or group conversation (including ambient group messages if enabled).',
    parameters: ReadObservedSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof ReadObservedSchema>;
      const accountId = p.accountId?.trim() || DEFAULT_DINGTALK_ACCOUNT_ID;
      const messages = deps.caches.readObserved(accountId, p.chatId, p.limit ?? 20);
      const details = { accountId, chatId: p.chatId, count: messages.length, messages };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const downloadFileTool: AgentTool<typeof DownloadFileSchema, Record<string, unknown>> = {
    name: 'dingtalk_download_file',
    label: 'DingTalk Download File',
    description: 'Download a DingTalk robot message file by its downloadCode and save it into xopc media storage.',
    parameters: DownloadFileSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof DownloadFileSchema>;
      const { account, client } = resolveAccountAndClient(deps, p.accountId);
      if (!account.actions.files) throw new Error('DingTalk files action is disabled by config.');
      const downloaded = await client.downloadRobotFile(p.downloadCode, account.mediaMaxBytes);
      const saved = await saveMediaBuffer(downloaded.buffer, {
        contentType: downloaded.mimeType,
        bucket: 'inbound',
        maxBytes: account.mediaMaxBytes,
        originalFilename: p.filename || 'dingtalk-file.bin',
      });
      const details = {
        ok: true,
        uri: saved.uri,
        mimeType: downloaded.mimeType,
        bytes: downloaded.buffer.length,
      };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const getUserTool: AgentTool<typeof GetUserSchema, Record<string, unknown>> = {
    name: 'dingtalk_get_user',
    label: 'DingTalk Get User',
    description: 'Look up a DingTalk employee profile by userid (requires DingTalk Contacts API permission).',
    parameters: GetUserSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof GetUserSchema>;
      const { account, client } = resolveAccountAndClient(deps, p.accountId);
      if (!account.actions.contacts) throw new Error('DingTalk contacts action is disabled by config.');
      const user = await client.getUser(p.userId);
      const details = { ok: true, user };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  const listDepartmentsTool: AgentTool<typeof ListDepartmentsSchema, Record<string, unknown>> = {
    name: 'dingtalk_list_departments',
    label: 'DingTalk List Departments',
    description: 'List sub-departments in the DingTalk organization directory (requires Contacts API permission).',
    parameters: ListDepartmentsSchema,
    async execute(_id, rawParams) {
      const p = rawParams as Static<typeof ListDepartmentsSchema>;
      const { account, client } = resolveAccountAndClient(deps, p.accountId);
      if (!account.actions.contacts) throw new Error('DingTalk contacts action is disabled by config.');
      const departments = await client.listDepartments(p.deptId ?? 1);
      const details = { ok: true, count: departments.length, departments };
      return { content: [{ type: 'text', text: jsonText(details) }], details };
    },
  };

  return [
    sendMessageTool,
    recallMessageTool,
    readObservedTool,
    downloadFileTool,
    getUserTool,
    listDepartmentsTool,
  ];
}
