import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelPluginInitOptions } from '@xopcai/xopc/channels/plugin-types.js';
import { readAllowFromIdsSync } from '@xopcai/xopc/channels/pairing/allow-from-file.js';
import { evaluateAccess } from '@xopcai/xopc/channels/security.js';
import { publishChannelRealtimeEvent } from '@xopcai/xopc/channels/channel-event-bridge.js';
import { record, string } from '@xopcai/xopc/channels/enterprise/socket.js';
import type { InboundMessage, MessageBus } from '@xopcai/xopc/infra/bus/index.js';
import { createInboundDebouncer } from '@xopcai/xopc/infra/debounce.js';
import { saveMediaBuffer } from '@xopcai/xopc/media/index.js';
import { answerClarificationTextFromChannel } from '@xopcai/xopc/gateway/clarify-runtime.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import type { DingTalkGroupRule } from '../schema/config-schema.js';
import {
  resolveDingTalkAccount,
  resolveDingTalkPairingPaths,
  type ResolvedDingTalkAccount,
} from '../state/accounts.js';
import type { DingTalkRuntimeCaches } from '../state/caches.js';
import type { DingTalkClient } from '../transport/client.js';

const log = createLogger('DingTalkInbound');

const MAX_ATTACHMENTS_PER_MESSAGE = 6;

interface ParsedDingTalkPayload {
  senderId: string;
  senderNick?: string;
  groupId?: string;
  conversationTitle?: string;
  messageId: string;
  msgtype: string;
  text: string;
  mentioned: boolean;
  downloadItems: Array<{
    downloadCode: string;
    filename: string;
    kind: 'image' | 'audio' | 'video' | 'file';
  }>;
  sessionWebhook?: string;
}

export function parseDingTalkCallbackPayload(value: unknown): ParsedDingTalkPayload | undefined {
  const body = record(value);
  const convType = String(body.conversationType ?? '');
  if (convType !== '1' && convType !== '2') return undefined;

  const isGroup = convType === '2';
  const senderId = string(body.senderStaffId) || string(body.senderId);
  const groupId = isGroup ? string(body.conversationId) : undefined;
  const messageId = string(body.msgId);
  if (!senderId || !messageId || (isGroup && !groupId)) return undefined;

  const senderNick = string(body.senderNick) || undefined;
  const conversationTitle = string(body.conversationTitle) || undefined;
  const sessionWebhook = string(body.sessionWebhook) || undefined;
  const mentioned = isGroup ? body.isInAtList !== false : true;

  const msgtype = string(body.msgtype) || 'text';
  const content = record(body.content);
  const textParts: string[] = [];
  const downloadItems: ParsedDingTalkPayload['downloadItems'] = [];

  if (msgtype === 'text') {
    const t = string(record(body.text).content);
    if (t) textParts.push(t);
  } else if (msgtype === 'richText') {
    const richList = Array.isArray(content.richText) ? content.richText : [];
    for (const item of richList) {
      const r = record(item);
      const t = string(r.text);
      if (t) textParts.push(t);
      const dl = string(r.downloadCode);
      if (dl) {
        downloadItems.push({
          downloadCode: dl,
          filename: string(r.fileName) || `richtext-image-${downloadItems.length + 1}.png`,
          kind: 'image',
        });
      }
    }
  } else if (msgtype === 'picture') {
    const dl = string(content.downloadCode);
    if (dl) {
      downloadItems.push({
        downloadCode: dl,
        filename: string(content.fileName) || 'picture.png',
        kind: 'image',
      });
    }
  } else if (msgtype === 'file') {
    const dl = string(content.downloadCode);
    const filename = string(content.fileName) || 'file.bin';
    if (dl) {
      downloadItems.push({ downloadCode: dl, filename, kind: 'file' });
    }
  } else if (msgtype === 'audio') {
    const recognition = string(content.recognition);
    if (recognition) textParts.push(recognition);
    const dl = string(content.downloadCode);
    if (dl) {
      downloadItems.push({ downloadCode: dl, filename: 'voice.amr', kind: 'audio' });
    }
  } else if (msgtype === 'video') {
    const dl = string(content.downloadCode);
    if (dl) {
      downloadItems.push({
        downloadCode: dl,
        filename: string(content.fileName) || 'video.mp4',
        kind: 'video',
      });
    }
  } else {
    const fallbackText = string(record(body.text).content) || string(content.text);
    if (fallbackText) textParts.push(fallbackText);
  }

  const text = textParts.join('\n').trim();
  if (!text && downloadItems.length === 0) return undefined;

  return {
    senderId,
    senderNick,
    groupId,
    conversationTitle,
    messageId,
    msgtype,
    text,
    mentioned,
    downloadItems: downloadItems.slice(0, MAX_ATTACHMENTS_PER_MESSAGE),
    sessionWebhook,
  };
}

function resolveGroupRule(
  account: ResolvedDingTalkAccount,
  groupId: string,
): { rule?: DingTalkGroupRule; explicitlyAllowed: boolean; explicitlyDisabled: boolean } {
  const direct = account.groups[groupId];
  const wildcard = account.groups['*'];
  const effective: DingTalkGroupRule | undefined =
    direct || wildcard ? { ...(wildcard ?? {}), ...(direct ?? {}) } : undefined;
  return {
    rule: effective,
    explicitlyAllowed: Boolean((direct && direct.enabled !== false) || (wildcard && wildcard.enabled !== false)),
    explicitlyDisabled: effective?.enabled === false,
  };
}

interface PendingInboundWork {
  account: ResolvedDingTalkAccount;
  scope: string;
  senderId: string;
  senderNick?: string;
  chatId: string;
  groupId?: string;
  conversationTitle?: string;
  messageId: string;
  msgtype: string;
  text: string;
  attachments?: NonNullable<InboundMessage['attachments']>;
  sessionWebhook?: string;
  groupSystemPrompt?: string;
  ambientContext?: string;
}

export function createDingTalkInboundPipeline(deps: {
  getConfig: () => Config;
  bus: MessageBus;
  host: NonNullable<ChannelPluginInitOptions['host']>;
  caches: DingTalkRuntimeCaches;
  getClient: (accountId: string) => DingTalkClient | undefined;
}) {
  const flushWork = async (items: PendingInboundWork[]) => {
    if (items.length === 0) return;
    const last = items[items.length - 1]!;
    const mergedText = items
      .map((i) => i.text)
      .filter(Boolean)
      .join('\n')
      .trim();
    const mergedAttachments = items.flatMap((i) => i.attachments ?? []);
    const isGroup = Boolean(last.groupId);
    const cfg = deps.getConfig();

    const dmScope =
      cfg.session?.dmScope === 'per-channel-peer' ? 'per-channel-peer' : ('per-account-channel-peer' as const);
    const { conversationId } = deps.host.resolveRoute({
      config: { ...cfg, session: { ...cfg.session, dmScope } },
      channel: 'dingtalk',
      accountId: last.account.accountId,
      peerKind: isGroup ? 'group' : 'direct',
      peerId: last.chatId,
    });

    if (mergedText) {
      if (answerClarificationTextFromChannel(conversationId, mergedText, `dingtalk:${last.messageId}`)) {
        return;
      }
    }

    const contentParts: string[] = [];
    if (last.ambientContext) contentParts.push(last.ambientContext);
    if (mergedText) contentParts.push(mergedText);
    const content = contentParts.join('\n\n') || (mergedAttachments.length > 0 ? '[DingTalk attachment]' : '');

    await deps.bus.publishInbound(
      {
        channel: 'dingtalk',
        sender_id: last.senderId,
        chat_id: last.chatId,
        content,
        ...(mergedAttachments.length > 0 ? { attachments: mergedAttachments } : {}),
        metadata: {
          conversationId,
          accountId: last.account.accountId,
          messageId: last.messageId,
          isGroup,
          msgtype: last.msgtype,
          ...(last.senderNick ? { senderName: last.senderNick } : {}),
          ...(last.conversationTitle ? { groupName: last.conversationTitle } : {}),
          ...(last.sessionWebhook ? { dingtalkSessionWebhook: last.sessionWebhook } : {}),
          ...(last.groupSystemPrompt ? { channelSystemPrompt: last.groupSystemPrompt } : {}),
        },
      },
      { scope: last.scope, id: last.messageId },
    );
  };

  const debouncer = createInboundDebouncer<PendingInboundWork>({
    debounceMs: 0,
    buildKey: (item) => `${item.account.accountId}:${item.chatId}:${item.senderId}`,
    shouldDebounce: (item) => item.account.debounceMs > 0 && !(item.attachments && item.attachments.length > 0),
    onFlush: flushWork,
    onError: (err) => {
      log.error({ err, phase: 'inbound_flush' }, `DingTalk inbound flush failed: ${String(err)}`);
    },
  });

  const handleCallback = async (
    accountId: string,
    scope: string,
    payload: unknown,
    restoreInbox: () => void,
  ): Promise<void> => {
    const parsed = parseDingTalkCallbackPayload(payload);
    if (!parsed) return;

    restoreInbox();
    const cfg = deps.getConfig();
    const account = resolveDingTalkAccount(cfg, accountId);
    if (!account.enabled || !account.configured) return;

    const isGroup = Boolean(parsed.groupId);
    const recipient = parsed.groupId || parsed.senderId;
    const chatId = `${isGroup ? 'group' : 'user'}:${recipient}`;

    if (parsed.senderNick) {
      deps.caches.setUserName(parsed.senderId, parsed.senderNick);
    }

    const groupRuleRes = isGroup && parsed.groupId ? resolveGroupRule(account, parsed.groupId) : undefined;
    if (groupRuleRes?.explicitlyDisabled) return;

    const requireMention = groupRuleRes?.rule?.requireMention ?? account.requireMention;
    const isAmbientGroup =
      isGroup &&
      parsed.groupId !== undefined &&
      (groupRuleRes?.rule?.ambient === true || account.events.ambientGroups.includes(parsed.groupId));

    // Unmentioned group messages: drop unless configured as an ambient group.
    if (isGroup && requireMention && !parsed.mentioned) {
      if (isAmbientGroup) {
        deps.caches.recordObserved({
          accountId,
          chatId,
          isGroup: true,
          messageId: parsed.messageId,
          senderId: parsed.senderId,
          senderNick: parsed.senderNick,
          msgtype: parsed.msgtype,
          text: parsed.text || `[${parsed.msgtype}]`,
          timestamp: Date.now(),
          isAmbient: true,
        });
        if (account.events.systemEvents) {
          publishChannelRealtimeEvent('dingtalk.event', {
            type: 'ambient_message',
            accountId,
            chatId,
            groupId: parsed.groupId,
            senderId: parsed.senderId,
            senderNick: parsed.senderNick,
            messageId: parsed.messageId,
            msgtype: parsed.msgtype,
            textPreview: parsed.text.slice(0, 200),
          });
        }
      }
      return;
    }

    // Access control (DM pairing / allowlist, Group allowlist + per-group rules)
    const { pairingPath, allowPath } = resolveDingTalkPairingPaths(cfg, accountId);
    const paired = account.dmPolicy === 'pairing' ? readAllowFromIdsSync(allowPath) : [];
    const effectiveGroupAllowFrom = [
      ...account.groupAllowFrom,
      ...(groupRuleRes?.rule?.users ?? []),
    ];
    const effectiveGroupPolicy = groupRuleRes?.explicitlyAllowed ? 'open' : account.groupPolicy;

    const access = evaluateAccess({
      context: {
        channel: 'dingtalk',
        accountId,
        chatId,
        senderId: parsed.senderId,
        isGroup,
        isDm: !isGroup,
      },
      dmPolicy: account.dmPolicy,
      groupPolicy: effectiveGroupPolicy,
      allowFrom: [...account.allowFrom, ...paired],
      groupAllowFrom: effectiveGroupAllowFrom,
    });

    if (!access.allowed) {
      if (access.reason === 'pairing-required') {
        const client = deps.getClient(accountId);
        if (client) {
          await deps.host.issuePairingChallenge({
            channel: 'dingtalk',
            accountId,
            senderId: parsed.senderId,
            senderIdLine: `Sender ID: ${parsed.senderId}`,
            pairingFilePath: pairingPath,
            sendPairingReply: async (text) => {
              await client.sendMarkdownMessages(recipient, false, text, account.textChunkLimit);
            },
          });
        }
      }
      return;
    }

    // Download inbound media attachments (images, files, audio, video)
    const attachments: NonNullable<InboundMessage['attachments']> = [];
    const placeholders: string[] = [];
    const client = deps.getClient(accountId);
    if (parsed.downloadItems.length > 0 && client) {
      for (const item of parsed.downloadItems) {
        try {
          const downloaded = await client.downloadRobotFile(item.downloadCode, account.mediaMaxBytes);
          let uri: string | undefined;
          try {
            const saved = await saveMediaBuffer(downloaded.buffer, {
              contentType: downloaded.mimeType,
              bucket: 'inbound',
              maxBytes: account.mediaMaxBytes,
              originalFilename: item.filename,
            });
            uri = saved.uri;
          } catch {
            // fallback to inline base64
          }
          attachments.push({
            type: item.kind,
            mimeType: downloaded.mimeType,
            name: item.filename,
            size: downloaded.buffer.length,
            ...(uri ? { uri } : { data: downloaded.buffer.toString('base64') }),
          });
          placeholders.push(`[DingTalk ${item.kind}: ${item.filename} (${downloaded.mimeType}, ${downloaded.buffer.length} bytes)]`);
        } catch (err) {
          log.warn({ err, accountId, filename: item.filename }, `DingTalk inbound file download failed: ${String(err)}`);
          placeholders.push(`[DingTalk ${item.kind} unavailable: ${item.filename}]`);
        }
      }
    }

    const finalText = [parsed.text, ...placeholders].filter(Boolean).join('\n');

    deps.caches.recordObserved({
      accountId,
      chatId,
      isGroup,
      messageId: parsed.messageId,
      senderId: parsed.senderId,
      senderNick: parsed.senderNick,
      msgtype: parsed.msgtype,
      text: finalText || `[${parsed.msgtype}]`,
      timestamp: Date.now(),
      isAmbient: false,
    });

    if (account.events.systemEvents) {
      publishChannelRealtimeEvent('dingtalk.event', {
        type: 'message',
        accountId,
        chatId,
        isGroup,
        senderId: parsed.senderId,
        senderNick: parsed.senderNick,
        messageId: parsed.messageId,
        msgtype: parsed.msgtype,
        textPreview: finalText.slice(0, 200),
      });
    }

    // Attach recent ambient messages as context if any were buffered in this group
    let ambientContext: string | undefined;
    if (isGroup && isAmbientGroup) {
      const ambient = deps.caches.consumeAmbientHistory(accountId, chatId, 10);
      if (ambient.length > 0) {
        ambientContext =
          '[Recent group context]\n' +
          ambient.map((m) => `- ${m.senderNick || m.senderId}: ${m.text}`).join('\n');
      }
    }

    const work: PendingInboundWork = {
      account,
      scope,
      senderId: parsed.senderId,
      senderNick: parsed.senderNick,
      chatId,
      groupId: parsed.groupId,
      conversationTitle: parsed.conversationTitle,
      messageId: parsed.messageId,
      msgtype: parsed.msgtype,
      text: finalText,
      ...(attachments.length > 0 ? { attachments } : {}),
      sessionWebhook: parsed.sessionWebhook,
      groupSystemPrompt: groupRuleRes?.rule?.systemPrompt,
      ambientContext,
    };

    if (account.debounceMs > 0) {
      await debouncer.enqueue(work);
    } else {
      await flushWork([work]);
    }
  };

  return {
    handleCallback,
    flushAll: () => debouncer.flushAll(),
  };
}
