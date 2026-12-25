import { randomUUID } from 'node:crypto';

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

import type { WeComGroupRule } from '../schema/config-schema.js';
import {
  resolveWeComAccount,
  resolveWeComPairingPaths,
  type ResolvedWeComAccount,
} from '../state/accounts.js';
import type { WeComRuntimeCaches } from '../state/caches.js';
import type { WeComRawCallback, WeComWsClient } from '../transport/ws-client.js';

const log = createLogger('WeComInbound');

const MAX_MEDIA_PER_MESSAGE = 6;

export interface ParsedWeComMessage {
  senderId: string;
  groupId?: string;
  messageId: string;
  msgtype: string;
  text: string;
  quoteText?: string;
  mediaItems: Array<{
    url: string;
    filename: string;
    kind: 'image' | 'audio' | 'file';
  }>;
}

function isSafeHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function parseWeComCallbackBody(body: Record<string, unknown>): ParsedWeComMessage | undefined {
  if (body.chattype !== 'single' && body.chattype !== 'group') return undefined;
  const isGroup = body.chattype === 'group';
  const senderId = string(record(body.from).userid);
  const groupId = isGroup ? string(body.chatid) : undefined;
  const messageId = string(body.msgid);
  if (!senderId || !messageId || (isGroup && !groupId)) return undefined;

  const msgtype = string(body.msgtype) || 'text';
  const textParts: string[] = [];
  const mediaItems: ParsedWeComMessage['mediaItems'] = [];

  const cleanText = (raw: string) => (isGroup ? raw.replace(/^@\S+\s+/, '').trim() : raw.trim());

  if (msgtype === 'text') {
    const content = cleanText(string(record(body.text).content));
    if (content) textParts.push(content);
  } else if (msgtype === 'voice') {
    const voice = record(body.voice);
    const content = cleanText(string(voice.content));
    if (content) textParts.push(content);
    const url = string(voice.url);
    if (url && isSafeHttpsUrl(url)) {
      mediaItems.push({ url, filename: 'voice.amr', kind: 'audio' });
    }
  } else if (msgtype === 'image') {
    const img = record(body.image);
    const url = string(img.url);
    if (url && isSafeHttpsUrl(url)) {
      mediaItems.push({ url, filename: 'image.png', kind: 'image' });
    }
  } else if (msgtype === 'file') {
    const file = record(body.file);
    const url = string(file.url);
    const filename = string(file.filename) || 'file.bin';
    if (url && isSafeHttpsUrl(url)) {
      mediaItems.push({ url, filename, kind: 'file' });
    }
  } else if (msgtype === 'mixed') {
    const mixed = record(body.mixed);
    const items = Array.isArray(mixed.msg_item) ? mixed.msg_item : [];
    for (const item of items) {
      const m = record(item);
      const itemType = string(m.msgtype);
      if (itemType === 'text') {
        const t = cleanText(string(record(m.text).content));
        if (t) textParts.push(t);
      } else if (itemType === 'image') {
        const url = string(record(m.image).url);
        if (url && isSafeHttpsUrl(url)) {
          mediaItems.push({ url, filename: `mixed-image-${mediaItems.length + 1}.png`, kind: 'image' });
        }
      }
    }
  } else {
    const fallback = cleanText(string(record(body.text).content));
    if (fallback) textParts.push(fallback);
  }

  let quoteText: string | undefined;
  const quote = record(body.quote);
  if (Object.keys(quote).length > 0) {
    const qType = string(quote.msgtype);
    const qContent =
      qType === 'text'
        ? string(record(quote.text).content)
        : qType === 'voice'
          ? string(record(quote.voice).content)
          : string(record(quote.file).filename) || (qType ? `[${qType}]` : '');
    if (qContent) quoteText = qContent;
  }

  const text = textParts.join('\n').trim();
  if (!text && mediaItems.length === 0) return undefined;

  return {
    senderId,
    groupId,
    messageId,
    msgtype,
    text,
    quoteText,
    mediaItems: mediaItems.slice(0, MAX_MEDIA_PER_MESSAGE),
  };
}

function resolveGroupRule(
  account: ResolvedWeComAccount,
  groupId: string,
): { rule?: WeComGroupRule; explicitlyAllowed: boolean; explicitlyDisabled: boolean } {
  const direct = account.groups[groupId];
  const wildcard = account.groups['*'];
  const effective: WeComGroupRule | undefined =
    direct || wildcard ? { ...(wildcard ?? {}), ...(direct ?? {}) } : undefined;
  return {
    rule: effective,
    explicitlyAllowed: Boolean((direct && direct.enabled !== false) || (wildcard && wildcard.enabled !== false)),
    explicitlyDisabled: effective?.enabled === false,
  };
}

interface PendingInboundWork {
  account: ResolvedWeComAccount;
  scope: string;
  senderId: string;
  chatId: string;
  groupId?: string;
  messageId: string;
  reqId: string;
  msgtype: string;
  text: string;
  attachments?: NonNullable<InboundMessage['attachments']>;
  groupSystemPrompt?: string;
}

export function createWeComInboundPipeline(deps: {
  getConfig: () => Config;
  bus: MessageBus;
  host: NonNullable<ChannelPluginInitOptions['host']>;
  caches: WeComRuntimeCaches;
  getClient: (accountId: string) => WeComWsClient | undefined;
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
      channel: 'wecom',
      accountId: last.account.accountId,
      peerKind: isGroup ? 'group' : 'direct',
      peerId: last.chatId,
    });

    if (mergedText) {
      if (answerClarificationTextFromChannel(conversationId, mergedText, `wecom:${last.messageId}`)) {
        return;
      }
    }

    const content = mergedText || (mergedAttachments.length > 0 ? '[WeCom attachment]' : '');

    await deps.bus.publishInbound(
      {
        channel: 'wecom',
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
          channelReplyId: last.reqId,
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
      log.error({ err, phase: 'inbound_flush' }, `WeCom inbound flush failed: ${String(err)}`);
    },
  });

  const handleCallback = async (
    accountId: string,
    scope: string,
    cb: WeComRawCallback,
    restoreInbox: () => void,
  ): Promise<void> => {
    const parsed = parseWeComCallbackBody(cb.body);
    if (!parsed) return;

    restoreInbox();
    const cfg = deps.getConfig();
    const account = resolveWeComAccount(cfg, accountId);
    if (!account.enabled || !account.configured) return;

    const isGroup = Boolean(parsed.groupId);
    const recipient = parsed.groupId || parsed.senderId;
    const chatId = `${isGroup ? 'group' : 'user'}:${recipient}`;

    const groupRuleRes = isGroup && parsed.groupId ? resolveGroupRule(account, parsed.groupId) : undefined;
    if (groupRuleRes?.explicitlyDisabled) return;

    const { pairingPath, allowPath } = resolveWeComPairingPaths(cfg, accountId);
    const paired = account.dmPolicy === 'pairing' ? readAllowFromIdsSync(allowPath) : [];
    const effectiveGroupAllowFrom = [
      ...account.groupAllowFrom,
      ...(groupRuleRes?.rule?.users ?? []),
    ];
    const effectiveGroupPolicy = groupRuleRes?.explicitlyAllowed ? 'open' : account.groupPolicy;

    const access = evaluateAccess({
      context: {
        channel: 'wecom',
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
            channel: 'wecom',
            accountId,
            senderId: parsed.senderId,
            senderIdLine: `Sender ID: ${parsed.senderId}`,
            pairingFilePath: pairingPath,
            sendPairingReply: async (text) => {
              await client.sendStreamChunk(cb.reqId, randomUUID(), text, true);
            },
          });
        }
      }
      return;
    }

    // Remember latest active req_id so native streaming can respond directly to this turn.
    deps.caches.rememberReplyId(accountId, chatId, cb.reqId);

    // Download accessible inbound media URLs into xopc media storage.
    const attachments: NonNullable<InboundMessage['attachments']> = [];
    const placeholders: string[] = [];
    for (const item of parsed.mediaItems) {
      try {
        const res = await fetch(item.url, { redirect: 'follow', signal: AbortSignal.timeout(20_000) });
        if (!res.ok) {
          await res.body?.cancel().catch(() => undefined);
          placeholders.push(`[WeCom ${item.kind} unavailable: ${item.filename} (HTTP ${res.status})]`);
          continue;
        }
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length === 0 || buf.length > account.mediaMaxBytes) {
          placeholders.push(`[WeCom ${item.kind} unavailable: ${item.filename}]`);
          continue;
        }
        const mimeType = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0]!.trim();
        let uri: string | undefined;
        try {
          const saved = await saveMediaBuffer(buf, {
            contentType: mimeType,
            bucket: 'inbound',
            maxBytes: account.mediaMaxBytes,
            originalFilename: item.filename,
          });
          uri = saved.uri;
        } catch {
          // fallback inline base64
        }
        attachments.push({
          type: item.kind,
          mimeType,
          name: item.filename,
          size: buf.length,
          ...(uri ? { uri } : { data: buf.toString('base64') }),
        });
        placeholders.push(`[WeCom ${item.kind}: ${item.filename} (${mimeType}, ${buf.length} bytes)]`);
      } catch (err) {
        log.warn({ err, accountId, filename: item.filename }, `WeCom inbound media download failed: ${String(err)}`);
        placeholders.push(`[WeCom ${item.kind} unavailable: ${item.filename}]`);
      }
    }

    const parts: string[] = [];
    if (parsed.quoteText) parts.push(`[Quoted message]\n${parsed.quoteText}`);
    if (parsed.text) parts.push(parsed.text);
    parts.push(...placeholders);
    const finalText = parts.join('\n').trim();

    deps.caches.recordObserved({
      accountId,
      chatId,
      isGroup,
      messageId: parsed.messageId,
      senderId: parsed.senderId,
      msgtype: parsed.msgtype,
      text: finalText || `[${parsed.msgtype}]`,
      timestamp: Date.now(),
      isAmbient: false,
    });

    if (account.events.systemEvents) {
      publishChannelRealtimeEvent('wecom.event', {
        type: 'message',
        accountId,
        chatId,
        isGroup,
        senderId: parsed.senderId,
        messageId: parsed.messageId,
        msgtype: parsed.msgtype,
        textPreview: finalText.slice(0, 200),
      });
    }

    const work: PendingInboundWork = {
      account,
      scope,
      senderId: parsed.senderId,
      chatId,
      groupId: parsed.groupId,
      messageId: parsed.messageId,
      reqId: cb.reqId,
      msgtype: parsed.msgtype,
      text: finalText,
      ...(attachments.length > 0 ? { attachments } : {}),
      groupSystemPrompt: groupRuleRes?.rule?.systemPrompt,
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
