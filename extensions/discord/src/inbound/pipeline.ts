import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelPluginInitOptions } from '@xopcai/xopc/channels/plugin-types.js';
import { readAllowFromIdsSync } from '@xopcai/xopc/channels/pairing/allow-from-file.js';
import { evaluateAccess } from '@xopcai/xopc/channels/security.js';
import { publishChannelRealtimeEvent } from '@xopcai/xopc/channels/channel-event-bridge.js';
import { record, string } from '@xopcai/xopc/channels/enterprise/socket.js';
import type { InboundMessage, MessageBus } from '@xopcai/xopc/infra/bus/index.js';
import { createInboundDebouncer } from '@xopcai/xopc/infra/debounce.js';
import { saveMediaBuffer } from '@xopcai/xopc/media/index.js';
import {
  answerClarificationChoiceFromChannel,
  answerClarificationDecisionFromChannel,
  answerClarificationTextFromChannel,
} from '@xopcai/xopc/gateway/clarify-runtime.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import type { DiscordChannelRule } from '../schema/config-schema.js';
import {
  resolveDiscordAccount,
  resolveDiscordPairingKey,
  resolveDiscordPairingPaths,
  type ResolvedDiscordAccount,
} from '../state/accounts.js';
import type { DiscordRuntimeCaches } from '../state/caches.js';
import {
  addDiscordReaction,
  DISCORD_SNOWFLAKE_RE,
  discordRestCall,
  sendDiscordTextMessage,
  sendDiscordTyping,
} from '../transport/rest-client.js';
import { handleDiscordExecApprovalInteraction } from '../approvals/exec-approvals.js';

const log = createLogger('DiscordInbound');

const MAX_ATTACHMENTS_PER_MESSAGE = 8;
const ALLOWED_CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);

function isAllowedDiscordMediaUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && ALLOWED_CDN_HOSTS.has(parsed.hostname.toLowerCase()) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function classifyMediaKind(mime: string): 'image' | 'audio' | 'video' | 'file' {
  const m = mime.toLowerCase();
  if (m.startsWith('image/') && m !== 'image/svg+xml') return 'image';
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('video/')) return 'video';
  return 'file';
}

async function downloadDiscordAttachments(
  rawAttachments: unknown[],
  maxBytes: number,
): Promise<{ attachments: NonNullable<InboundMessage['attachments']>; placeholders: string[] }> {
  const out: NonNullable<InboundMessage['attachments']> = [];
  const placeholders: string[] = [];

  for (const item of rawAttachments.slice(0, MAX_ATTACHMENTS_PER_MESSAGE)) {
    const att = record(item);
    const url = string(att.url);
    const name = string(att.filename) || 'attachment';
    const declaredMime = (string(att.content_type) || 'application/octet-stream').split(';')[0]!.trim();
    const size = typeof att.size === 'number' ? att.size : undefined;
    if (!url || !isAllowedDiscordMediaUrl(url) || (size !== undefined && size > maxBytes)) {
      placeholders.push(`[Discord attachment unavailable: ${name}]`);
      continue;
    }
    try {
      const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20_000) });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        placeholders.push(`[Discord attachment unavailable: ${name} (HTTP ${res.status})]`);
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0 || buf.length > maxBytes) {
        placeholders.push(`[Discord attachment unavailable: ${name}]`);
        continue;
      }
      const kind = classifyMediaKind(declaredMime);
      let uri: string | undefined;
      try {
        const saved = await saveMediaBuffer(buf, {
          contentType: declaredMime,
          bucket: 'inbound',
          maxBytes,
          originalFilename: name,
        });
        uri = saved.uri;
      } catch {
        // fallback inline base64
      }
      out.push({
        type: kind,
        mimeType: declaredMime,
        name,
        size: buf.length,
        ...(uri ? { uri } : { data: buf.toString('base64') }),
      });
      placeholders.push(`[Discord file: ${name} (type=${declaredMime}, size=${buf.length})]`);
    } catch {
      placeholders.push(`[Discord attachment unavailable: ${name}]`);
    }
  }
  return { attachments: out, placeholders };
}

function resolveChannelRule(
  account: ResolvedDiscordAccount,
  guildId: string | undefined,
  channelId: string,
): { rule?: DiscordChannelRule; explicitlyAllowed: boolean; explicitlyDisabled: boolean } {
  const guildRule = guildId ? account.guilds[guildId] : undefined;
  if (guildRule?.enabled === false) {
    return { explicitlyAllowed: false, explicitlyDisabled: true };
  }
  const directRule = guildRule?.channels?.[channelId] ?? account.channels[channelId];
  const wildcard = guildRule?.channels?.['*'] ?? account.channels['*'];
  const effective: DiscordChannelRule | undefined =
    directRule || wildcard || guildRule
      ? {
          ...(guildRule?.requireMention !== undefined ? { requireMention: guildRule.requireMention } : {}),
          ...(guildRule?.users ? { users: guildRule.users } : {}),
          ...(wildcard ?? {}),
          ...(directRule ?? {}),
        }
      : undefined;
  const explicitlyDisabled = effective?.enabled === false;
  const explicitlyAllowed =
    Boolean(directRule && directRule.enabled !== false) ||
    Boolean(wildcard && wildcard.enabled !== false) ||
    Boolean(guildRule && !guildRule.channels);
  return { rule: effective, explicitlyAllowed, explicitlyDisabled };
}

function extractForwardedSnapshots(message: Record<string, unknown>): string[] {
  const snapshots = Array.isArray(message.message_snapshots) ? message.message_snapshots : [];
  const out: string[] = [];
  for (const snap of snapshots) {
    const inner = record(record(snap).message);
    const content = string(inner.content);
    if (content) out.push(`[Forwarded message]\n${content}`);
  }
  return out;
}

interface AdmittedDiscordWork {
  account: ResolvedDiscordAccount;
  botId: string;
  senderId: string;
  senderName?: string;
  channelId: string;
  guildId?: string;
  messageId: string;
  text: string;
  rawAttachments: unknown[];
  forwardedTexts: string[];
  referencedText?: string;
  durableScope: string;
}

export function createDiscordInboundPipeline(deps: {
  getConfig: () => Config;
  bus: MessageBus;
  host: NonNullable<ChannelPluginInitOptions['host']>;
  caches: DiscordRuntimeCaches;
}) {
  const { getConfig, bus, host, caches } = deps;
  const restoredScopes = new Set<string>();
  const seededChannels = new Set<string>();

  function ensureDurableRestored(scope: string): void {
    if (restoredScopes.has(scope)) return;
    bus.restoreDurableInbound('discord', scope);
    restoredScopes.add(scope);
  }

  async function flushItems(items: AdmittedDiscordWork[]): Promise<void> {
    if (items.length === 0) return;
    const primary = items[items.length - 1]!;
    const first = items[0]!;
    const cfg = getConfig();
    const account = primary.account;
    const isGroup = Boolean(primary.guildId);
    const chatId = `${isGroup ? 'group' : 'user'}:${primary.channelId}`;

    const dmScope: 'per-channel-peer' | 'per-account-channel-peer' =
      cfg.session?.dmScope === 'per-channel-peer' ? 'per-channel-peer' : 'per-account-channel-peer';
    const routingConfig = { ...cfg, session: { ...cfg.session, dmScope } };
    const { conversationId } = host.resolveRoute({
      config: routingConfig,
      channel: 'discord',
      accountId: account.accountId,
      peerKind: isGroup ? 'group' : 'direct',
      peerId: chatId,
    });

    const combinedText = items.map((i) => i.text).filter(Boolean).join('\n').trim();
    const allRawAttachments = items.flatMap((i) => i.rawAttachments);

    if (combinedText && allRawAttachments.length === 0) {
      if (answerClarificationTextFromChannel(conversationId, combinedText, primary.messageId)) {
        return;
      }
    }

    const media = allRawAttachments.length > 0
      ? await downloadDiscordAttachments(allRawAttachments, account.mediaMaxBytes)
      : { attachments: [], placeholders: [] };

    const contextBlocks: string[] = [];
    if (primary.referencedText) {
      contextBlocks.push(`[Replying to message]\n${primary.referencedText}`);
    }
    contextBlocks.push(...primary.forwardedTexts);

    // Optional recent channel history seeding on first engagement
    if (account.historyLimit > 0 && account.botToken && !seededChannels.has(conversationId)) {
      seededChannels.add(conversationId);
      try {
        const recent = await discordRestCall<Array<Record<string, unknown>>>({
          token: account.botToken,
          method: 'GET',
          path: `/channels/${primary.channelId}/messages?before=${primary.messageId}&limit=${Math.min(50, account.historyLimit)}`,
        });
        if (Array.isArray(recent) && recent.length > 0) {
          const lines = [...recent]
            .reverse()
            .map((m) => {
              const author = record(m.author);
              const label = string(author.global_name) || string(author.username) || string(author.id) || 'user';
              return `- ${label}: ${string(m.content)}`;
            })
            .filter((l) => l.length > 4);
          if (lines.length > 0) {
            contextBlocks.unshift(`[Recent Discord channel context]\n${lines.join('\n')}`);
          }
        }
      } catch {
        // Non-fatal history read failure
      }
    }

    const content = [...contextBlocks, combinedText, ...media.placeholders].filter(Boolean).join('\n\n').trim();
    if (!content && media.attachments.length === 0) return;

    await bus.publishInbound(
      {
        channel: 'discord',
        sender_id: primary.senderId,
        chat_id: chatId,
        content: content || '[Attachment]',
        ...(media.attachments.length > 0 ? { attachments: media.attachments } : {}),
        metadata: {
          conversationId,
          accountId: account.accountId,
          messageId: primary.messageId,
          channelReplyId: primary.messageId,
          isGroup,
          ...(primary.guildId ? { discordGuildId: primary.guildId } : {}),
          ...(primary.senderName ? { senderName: primary.senderName } : {}),
        },
      },
      { scope: first.durableScope, id: primary.messageId },
    );
  }

  const debouncer = createInboundDebouncer<AdmittedDiscordWork>({
    debounceMs: 0,
    buildKey: (item) => `${item.account.accountId}:${item.channelId}:${item.senderId}`,
    resolveDebounceMs: (item) => item.account.debounceMs,
    shouldDebounce: (item) => item.account.debounceMs > 0 && item.rawAttachments.length === 0,
    onFlush: flushItems,
  });

  async function processMessageCreate(
    accountId: string,
    message: Record<string, unknown>,
    botId: string,
  ): Promise<void> {
    const cfg = getConfig();
    const account = resolveDiscordAccount(cfg, accountId);

    const author = record(message.author);
    const senderId = string(author.id);
    const messageId = string(message.id);
    const channelId = string(message.channel_id);
    const guildId = string(message.guild_id) || undefined;
    const isBotSender = author.bot === true || Boolean(message.webhook_id);

    if (
      author.system === true ||
      senderId === botId ||
      ![senderId, messageId, channelId].every((id) => DISCORD_SNOWFLAKE_RE.test(id)) ||
      (message.type !== 0 && message.type !== 19)
    ) {
      return;
    }
    if (guildId && !DISCORD_SNOWFLAKE_RE.test(guildId)) return;

    const durableScope = JSON.stringify([account.accountId, resolveDiscordPairingKey(account)]);
    ensureDurableRestored(durableScope);

    const isGroup = Boolean(guildId);
    const senderName = string(author.global_name) || string(author.username) || undefined;
    if (senderName) caches.userDisplayNames.set(senderId, senderName);

    // Access control
    const channelPolicy = resolveChannelRule(account, guildId, channelId);
    if (isGroup && channelPolicy.explicitlyDisabled) return;

    const isAmbient =
      isGroup &&
      (channelPolicy.rule?.ambient === true || account.events.ambientChannels.includes(channelId));

    if (!isGroup) {
      if (!account.dmEnabled || isBotSender) return;
      const { pairingPath, allowPath } = resolveDiscordPairingPaths(cfg, account.accountId);
      const paired = account.dmPolicy === 'pairing' ? readAllowFromIdsSync(allowPath) : [];
      const res = evaluateAccess({
        context: { channel: 'discord', accountId: account.accountId, chatId: `user:${channelId}`, senderId, isGroup: false, isDm: true },
        dmPolicy: account.dmPolicy,
        allowFrom: [...account.allowFrom, ...paired],
      });
      if (!res.allowed) {
        if (res.reason === 'pairing-required' && account.botToken) {
          await host.issuePairingChallenge({
            channel: 'discord',
            accountId: account.accountId,
            senderId,
            senderIdLine: `Sender ID: ${senderId}`,
            pairingFilePath: pairingPath,
            sendPairingReply: async (text) => {
              await sendDiscordTextMessage({
                token: account.botToken!,
                channelId,
                text,
                replyToId: messageId,
              });
            },
          });
        }
        return;
      }
    } else {
      if (account.groupPolicy === 'disabled') return;
      const hasGuildOrChannelConfig =
        Object.keys(account.guilds).length > 0 || Object.keys(account.channels).length > 0;
      if (account.groupPolicy === 'allowlist') {
        if (hasGuildOrChannelConfig && !channelPolicy.explicitlyAllowed) return;
        const senderAllow = channelPolicy.rule?.users ?? account.groupAllowFrom;
        if (senderAllow.length > 0) {
          const allowed = senderAllow.includes('*') || senderAllow.includes(senderId);
          if (!allowed) return;
        } else if (!hasGuildOrChannelConfig) {
          return;
        }
      } else if (channelPolicy.rule?.users?.length) {
        if (!channelPolicy.rule.users.includes('*') && !channelPolicy.rule.users.includes(senderId)) return;
      }

      if (isBotSender) {
        const allowBots = channelPolicy.rule?.allowBots ?? account.allowBots;
        if (allowBots === false) return;
        if (
          account.botLoopProtection.enabled &&
          !caches.consumeBotLoopBudget(
            `${account.accountId}:${channelId}`,
            account.botLoopProtection.maxTurns,
            account.botLoopProtection.windowMs,
          )
        ) {
          return;
        }
      }
    }

    const rawContent = string(message.content);
    const rawAttachments = Array.isArray(message.attachments) ? message.attachments : [];
    const forwardedTexts = extractForwardedSnapshots(message);

    if (isAmbient) {
      const mentionsBot =
        Array.isArray(message.mentions) && message.mentions.some((m) => record(m).id === botId);
      if (!mentionsBot) {
        caches.recordAmbient(`${account.accountId}:${channelId}`, {
          id: messageId,
          author: senderName ?? senderId,
          content: rawContent,
        });
        publishChannelRealtimeEvent('discord.event', {
          channel: 'discord',
          type: 'ambient_message',
          accountId: account.accountId,
          guildId,
          channelId,
          userId: senderId,
          summary: rawContent.slice(0, 200) || '[Attachment]',
          timestampMs: Date.now(),
        });
        return;
      }
    }

    // Mention gating in guild channels
    if (isGroup) {
      const mentionsList = Array.isArray(message.mentions) ? message.mentions : [];
      const explicitMention = mentionsList.some((m) => record(m).id === botId);
      const patternMention = account.mentionPatterns.some((pat) => {
        try {
          return new RegExp(pat, 'i').test(rawContent);
        } catch {
          return rawContent.toLowerCase().includes(pat.toLowerCase());
        }
      });
      const referenced = record(message.referenced_message);
      const replyToBot =
        account.implicitMentions.replyToBot && record(referenced.author).id === botId;
      const participated =
        account.implicitMentions.threadParticipation &&
        caches.participatedChannels.has(`${account.accountId}:${channelId}`);

      const requireMention = channelPolicy.rule?.requireMention ?? account.requireMention;
      const effectiveAllowBots = channelPolicy.rule?.allowBots ?? account.allowBots;
      const wasMentioned = explicitMention || patternMention;

      if (isBotSender && effectiveAllowBots === 'mentions' && !wasMentioned) return;
      if (
        (channelPolicy.rule?.ignoreOtherMentions ?? account.ignoreOtherMentions) &&
        !wasMentioned &&
        mentionsList.some((m) => record(m).id !== botId)
      ) {
        return;
      }
      if (requireMention && !wasMentioned && !replyToBot && !participated) return;
    }

    const cleanedText = rawContent
      .replaceAll(`<@${botId}>`, '')
      .replaceAll(`<@!${botId}>`, '')
      .trim();
    if (!cleanedText && rawAttachments.length === 0 && forwardedTexts.length === 0) return;

    // Best-effort ack reaction & typing indicator
    if (account.ackReaction && account.botToken) {
      void addDiscordReaction(account.botToken, channelId, messageId, account.ackReaction);
    }
    if (account.typingIndicator && account.botToken) {
      void sendDiscordTyping(account.botToken, channelId);
    }

    const referencedMsg = record(message.referenced_message);
    const referencedText = string(referencedMsg.content) || undefined;

    await debouncer.enqueue({
      account,
      botId,
      senderId,
      senderName,
      channelId,
      guildId,
      messageId,
      text: cleanedText,
      rawAttachments,
      forwardedTexts,
      referencedText,
      durableScope,
    });
  }

  async function processGatewayEvent(
    accountId: string,
    eventType: string,
    data: Record<string, unknown>,
    _botId: string,
  ): Promise<void> {
    const cfg = getConfig();
    const account = resolveDiscordAccount(cfg, accountId);

    // Handle INTERACTION_CREATE (slash commands & interactive buttons/selects)
    if (eventType === 'INTERACTION_CREATE' && account.botToken) {
      const interactionId = string(data.id);
      const interactionToken = string(data.token);
      const interactionType = Number(data.type);
      const user = record(record(data.member).user ?? data.user);
      const actorId = string(user.id);
      const channelId = string(data.channel_id);
      const guildId = string(data.guild_id) || undefined;

      const replyInteraction = async (content: string, ephemeral = true) => {
        if (!interactionId || !interactionToken) return;
        await discordRestCall({
          token: account.botToken!,
          method: 'POST',
          path: `/interactions/${interactionId}/${interactionToken}/callback`,
          body: { type: 4, data: { content, ...(ephemeral ? { flags: 64 } : {}) } },
        }).catch(() => undefined);
      };

      // Type 3: Message Component (Button / Select)
      if (interactionType === 3) {
        const compData = record(data.data);
        const customId = string(compData.custom_id);

        const approval = await handleDiscordExecApprovalInteraction({
          customId,
          actorUserId: actorId,
        });
        if (approval.handled) {
          if (approval.ephemeralMessage) {
            await replyInteraction(approval.ephemeralMessage, true);
          } else {
            // Type 6: Deferred update (card is updated via PATCH)
            await discordRestCall({
              token: account.botToken,
              method: 'POST',
              path: `/interactions/${interactionId}/${interactionToken}/callback`,
              body: { type: 6 },
            }).catch(() => undefined);
          }
          return;
        }

        if (customId.startsWith('clarify:')) {
          const [, reqId, suffix] = customId.split(':');
          if (reqId && suffix) {
            const key = `discord:${interactionId}`;
            const accepted =
              suffix === 'approve' || suffix === 'deny'
                ? answerClarificationDecisionFromChannel(reqId, suffix, key)
                : Number.isFinite(Number(suffix)) &&
                  answerClarificationChoiceFromChannel(reqId, Number(suffix), key);
            await replyInteraction(accepted ? 'Selection recorded.' : 'This prompt has already expired.', true);
            return;
          }
        }

        // Generic component callback -> forward to agent session
        if (channelId && actorId) {
          await replyInteraction('Action received.', true);
          const isGroup = Boolean(guildId);
          const chatId = `${isGroup ? 'group' : 'user'}:${channelId}`;
          const dmScope =
            cfg.session?.dmScope === 'per-channel-peer' ? 'per-channel-peer' : ('per-account-channel-peer' as const);
          const { conversationId } = host.resolveRoute({
            config: { ...cfg, session: { ...cfg.session, dmScope } },
            channel: 'discord',
            accountId,
            peerKind: isGroup ? 'group' : 'direct',
            peerId: chatId,
          });
          const scope = JSON.stringify([accountId, resolveDiscordPairingKey(account)]);
          await bus.publishInbound(
            {
              channel: 'discord',
              sender_id: actorId,
              chat_id: chatId,
              content: `[Discord interaction] custom_id=${customId} values=${JSON.stringify(compData.values ?? [])}`,
              metadata: { conversationId, accountId, messageId: interactionId, isGroup },
            },
            { scope, id: `interaction:${interactionId}` },
          );
        }
        return;
      }

      // Type 2: Application Slash Command
      if (interactionType === 2 && channelId && actorId) {
        const cmdData = record(data.data);
        const cmdName = string(cmdData.name);
        const opts = Array.isArray(cmdData.options)
          ? cmdData.options.map((o) => String(record(o).value ?? '')).filter(Boolean).join(' ')
          : '';
        await replyInteraction(`Running \`/${cmdName}\`…`, true);
        const isGroup = Boolean(guildId);
        const chatId = `${isGroup ? 'group' : 'user'}:${channelId}`;
        const dmScope =
          cfg.session?.dmScope === 'per-channel-peer' ? 'per-channel-peer' : ('per-account-channel-peer' as const);
        const { conversationId } = host.resolveRoute({
          config: { ...cfg, session: { ...cfg.session, dmScope } },
          channel: 'discord',
          accountId,
          peerKind: isGroup ? 'group' : 'direct',
          peerId: chatId,
        });
        const scope = JSON.stringify([accountId, resolveDiscordPairingKey(account)]);
        await bus.publishInbound(
          {
            channel: 'discord',
            sender_id: actorId,
            chat_id: chatId,
            content: opts ? `/${cmdName} ${opts}` : `/${cmdName}`,
            metadata: { conversationId, accountId, messageId: interactionId, isGroup },
          },
          { scope, id: `slash:${interactionId}` },
        );
      }
      return;
    }

    // Emit observed system events to Gateway Realtime
    if (
      account.events.systemEvents &&
      (eventType === 'MESSAGE_UPDATE' ||
        eventType === 'MESSAGE_DELETE' ||
        eventType === 'MESSAGE_REACTION_ADD' ||
        eventType === 'MESSAGE_REACTION_REMOVE' ||
        eventType === 'THREAD_CREATE' ||
        eventType === 'CHANNEL_UPDATE')
    ) {
      publishChannelRealtimeEvent('discord.event', {
        channel: 'discord',
        type: eventType.toLowerCase(),
        accountId,
        channelId: string(data.channel_id) || string(data.id) || undefined,
        guildId: string(data.guild_id) || undefined,
        userId: string(data.user_id) || string(record(data.author).id) || undefined,
        summary: `Discord ${eventType}`,
        timestampMs: Date.now(),
        raw: data,
      });
    }
  }

  return { processMessageCreate, processGatewayEvent, ensureDurableRestored };
}
