import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelPluginInitOptions } from '@xopcai/xopc/channels/plugin-types.js';
import type { InboundMessage, MessageBus } from '@xopcai/xopc/infra/bus/index.js';
import { createInboundDebouncer } from '@xopcai/xopc/infra/debounce.js';
import { answerClarificationTextFromChannel } from '@xopcai/xopc/gateway/clarify-runtime.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import {
  resolveSlackAccount,
  resolveSlackEffectiveReplyToMode,
  resolveSlackPairingKey,
  resolveSlackReadToken,
  resolveSlackWriteToken,
  type ResolvedSlackAccount,
} from '../state/accounts.js';
import { scopeCacheKey, type SlackRuntimeCaches } from '../state/caches.js';
import { resolveSlackPairingPaths } from '../state/pairing-config-resolver.js';
import {
  formatSlackInboundChatId,
  isValidSlackId,
  isValidSlackTs,
} from '../state/targets.js';
import type { SlackAuthIdentity } from '../transport/client.js';
import { addSlackReaction } from '../outbound/reactions.js';
import { evaluateSlackInboundAccess } from './access-control.js';
import {
  agentViewMarkerKey,
  assistantContextKey,
  formatSlackUntrustedAppContext,
} from './assistant-view.js';
import {
  extractSlackMessageTextWithTables,
  fetchSlackContextHistory,
  formatSlackProfileDisplayName,
  hydrateSlackMentions,
  resolveSlackChannelMeta,
  resolveSlackThreadStarter,
  resolveSlackUserProfile,
} from './history-seeder.js';
import {
  downloadSlackMessageFiles,
  type SlackFileObject,
} from './media-download.js';
import { evaluateSlackMentionGate } from './mention-gate.js';
import { emitSlackObservedEvent } from './system-events.js';

const log = createLogger('SlackInboundPipeline');

const ALLOWED_MESSAGE_SUBTYPES = new Set(['', 'file_share', 'thread_broadcast', 'me_message']);

export interface SlackInboundEventInput {
  accountId: string;
  event: Record<string, unknown>;
  identity: SlackAuthIdentity;
  appId?: string;
  teamId?: string;
  eventId?: string;
}

export interface SlackInboundPipelineDeps {
  getConfig: () => Config;
  bus: MessageBus;
  host: NonNullable<ChannelPluginInitOptions['host']>;
  caches: SlackRuntimeCaches;
  sendDirectText: (params: {
    accountId: string;
    channelId: string;
    text: string;
    threadTs?: string;
  }) => Promise<void>;
  onFailure?: (message: string) => void;
}

interface AdmittedSlackWork {
  account: ResolvedSlackAccount;
  identity: SlackAuthIdentity;
  appId?: string;
  teamId?: string;
  channelId: string;
  channelType: 'im' | 'mpim' | 'channel' | 'group';
  channelName?: string;
  channelTopic?: string;
  channelPurpose?: string;
  senderId: string;
  senderName?: string;
  ts: string;
  threadTs?: string;
  replyThreadTs?: string;
  text: string;
  files?: SlackFileObject[];
  appContextEntities?: unknown[];
  isAgentView: boolean;
  systemPromptOverride?: string;
  skillsOverride?: string[];
  durableScope: string;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

export function createSlackInboundPipeline(deps: SlackInboundPipelineDeps) {
  const { getConfig, bus, host, caches } = deps;
  const restoredScopes = new Set<string>();
  const seededConversations = new Set<string>();

  function ensureDurableRestored(scope: string): void {
    if (restoredScopes.has(scope)) return;
    bus.restoreDurableInbound('slack', scope);
    restoredScopes.add(scope);
  }

  async function flushAdmittedItems(items: AdmittedSlackWork[]): Promise<void> {
    if (items.length === 0) return;
    const primary = items[items.length - 1]!;
    const first = items[0]!;
    const cfg = getConfig();
    const account = primary.account;
    const readToken = resolveSlackReadToken(account) ?? resolveSlackWriteToken(account) ?? '';

    const combinedRawText = items
      .map((item) => item.text)
      .filter((t) => t.length > 0)
      .join('\n')
      .trim();

    const allFiles: SlackFileObject[] = [];
    for (const item of items) {
      if (item.files?.length) allFiles.push(...item.files);
    }

    // Download direct attachments (up to 8 files)
    let mediaResult = allFiles.length > 0 && readToken
      ? await downloadSlackMessageFiles({
          files: allFiles,
          token: readToken,
          maxBytes: account.mediaMaxBytes,
          proxyUrl: account.proxy,
        })
      : { downloaded: [], unavailable: [], attachments: [], summaryLines: [] };

    const isDirect = primary.channelType === 'im';
    const chatId = formatSlackInboundChatId({
      channelId: primary.channelId,
      isDirect,
      teamId: primary.teamId,
      isEnterpriseInstall: primary.identity.isEnterpriseInstall,
    });

    // Determine effective threadId for routing & reply threading.
    // Always keep Slack DMs isolated to Slack (per-account-channel-peer unless per-channel-peer is chosen)
    // so Slack DMs never collide with another channel's shared 'main' conversation (e.g. WeChat).
    const routeThreadId = primary.replyThreadTs;
    const dmScope: 'per-channel-peer' | 'per-account-channel-peer' =
      cfg.session?.dmScope === 'per-channel-peer' ? 'per-channel-peer' : 'per-account-channel-peer';
    const routingConfig = { ...cfg, session: { ...cfg.session, dmScope } };
    const { conversationId } = host.resolveRoute({
      config: routingConfig,
      channel: 'slack',
      accountId: account.accountId,
      peerKind: isDirect ? 'direct' : 'group',
      peerId: chatId,
      threadId: routeThreadId,
    });

    // If this user reply answers an active text clarification prompt, resolve it directly.
    if (combinedRawText && mediaResult.attachments.length === 0) {
      const answeredClarify = answerClarificationTextFromChannel(
        conversationId,
        combinedRawText,
        `${primary.channelId}:${primary.ts}`,
      );
      if (answeredClarify) {
        log.info({ conversationId, channelId: primary.channelId, ts: primary.ts }, 'Slack reply resolved pending clarification');
        return;
      }
    }

    // Seed thread-root attachments + recent thread/room history once per new conversation
    const contextBlocks: string[] = [];
    const isNewSeed = !seededConversations.has(conversationId);
    if (isNewSeed) {
      seededConversations.add(conversationId);
      // Thread-root attachment inheritance when reply has no direct files
      if (
        primary.threadTs &&
        mediaResult.attachments.length === 0 &&
        account.thread.inheritRootAttachments &&
        readToken
      ) {
        const starter = await resolveSlackThreadStarter({
          token: readToken,
          channelId: primary.channelId,
          threadTs: primary.threadTs,
          accountId: account.accountId,
          teamId: primary.teamId,
          proxyUrl: account.proxy,
          caches,
        });
        if (starter?.files?.length) {
          mediaResult = await downloadSlackMessageFiles({
            files: starter.files as SlackFileObject[],
            token: readToken,
            maxBytes: account.mediaMaxBytes,
            proxyUrl: account.proxy,
          });
        }
      }

      // Context history seeding (only when channel/thread has history enabled and token can read)
      const historyLimit = isDirect
        ? account.dmHistoryLimit
        : primary.threadTs
          ? account.thread.initialHistoryLimit
          : account.historyLimit;
      if (historyLimit > 0 && readToken && (primary.threadTs || !isDirect || account.dmHistoryLimit > 0)) {
        const excludeSet = new Set(items.map((i) => i.ts));
        const historyText = await fetchSlackContextHistory({
          token: readToken,
          channelId: primary.channelId,
          threadTs: primary.threadTs && account.thread.historyScope === 'thread' ? primary.threadTs : undefined,
          currentTs: primary.ts,
          excludeTs: excludeSet,
          limit: historyLimit,
          accountId: account.accountId,
          teamId: primary.teamId,
          proxyUrl: account.proxy,
          caches,
        });
        if (historyText) contextBlocks.push(historyText);
      }
    }

    // Hydrate `<@U...>` user mentions into human-readable display names when possible
    let finalBody = combinedRawText;
    if (finalBody && readToken && /<@[UW][A-Z0-9]+/.test(finalBody)) {
      const hydrated = await hydrateSlackMentions({
        text: finalBody,
        token: readToken,
        accountId: account.accountId,
        teamId: primary.teamId,
        proxyUrl: account.proxy,
        caches,
      });
      finalBody = hydrated.text;
    }

    // Add untrusted channel topic/purpose and Agent View app_context if present
    if (primary.channelName || primary.channelTopic || primary.channelPurpose) {
      const metaParts = [
        primary.channelName ? `Channel: #${primary.channelName}` : undefined,
        primary.channelTopic ? `Topic: ${primary.channelTopic}` : undefined,
        primary.channelPurpose ? `Purpose: ${primary.channelPurpose}` : undefined,
      ].filter(Boolean);
      if (metaParts.length > 0 && isNewSeed && !isDirect) {
        contextBlocks.unshift(`[Slack channel info (untrusted)] ${metaParts.join(' | ')}`);
      }
    }
    const appCtxText = formatSlackUntrustedAppContext(primary.appContextEntities);
    if (appCtxText) contextBlocks.push(appCtxText);

    const contentParts = [
      ...contextBlocks,
      finalBody,
      ...mediaResult.summaryLines,
    ].filter((p) => p && p.trim().length > 0);
    const content = contentParts.join('\n\n').trim();
    if (!content && mediaResult.attachments.length === 0) {
      return;
    }

    const messageId = `${primary.channelId}:${primary.ts}`;
    const metadata: Record<string, unknown> = {
      conversationId,
      accountId: account.accountId,
      messageId,
      slackTs: primary.ts,
      slackChannelId: primary.channelId,
      slackChannelType: primary.channelType,
      isGroup: !isDirect,
      ...(primary.teamId ? { slackTeamId: primary.teamId } : {}),
      ...(primary.senderName ? { senderName: primary.senderName } : {}),
      ...(routeThreadId ? { threadId: routeThreadId } : {}),
      ...(primary.isAgentView ? { slackAgentView: true } : {}),
      ...(primary.systemPromptOverride ? { channelSystemPrompt: primary.systemPromptOverride } : {}),
      ...(primary.skillsOverride?.length ? { channelSkills: primary.skillsOverride } : {}),
    };

    await bus.publishInbound(
      {
        channel: 'slack',
        sender_id: primary.senderId,
        chat_id: chatId,
        content: content || '[Attachment]',
        ...(mediaResult.attachments.length > 0 ? { attachments: mediaResult.attachments } : {}),
        metadata,
      },
      { scope: first.durableScope, id: messageId },
    );
  }

  const debouncer = createInboundDebouncer<AdmittedSlackWork>({
    debounceMs: 0,
    buildKey: (item) =>
      `${item.account.accountId}:${item.teamId ?? '_'}:${item.channelId}:${item.threadTs ?? 'root'}:${item.senderId}`,
    resolveDebounceMs: (item) => item.account.debounceMs,
    shouldDebounce: (item) => {
      if (item.account.debounceMs <= 0) return false;
      if (item.text.startsWith('/')) return false;
      if (item.files && item.files.length > 0) return false;
      return true;
    },
    onFlush: flushAdmittedItems,
    onError: (err, items) => {
      log.error(
        { count: items.length, err },
        `Slack inbound debounce flush failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    },
  });

  async function processMessageEvent(input: SlackInboundEventInput): Promise<void> {
    const cfg = getConfig();
    const account = resolveSlackAccount(cfg, input.accountId);
    const { event, identity, appId } = input;
    const teamId = input.teamId ?? identity.teamId;

    const eventType = asString(event.type);
    if (eventType !== 'message' && eventType !== 'app_mention') return;

    const subtype = asString(event.subtype);
    if (eventType === 'message' && !ALLOWED_MESSAGE_SUBTYPES.has(subtype)) return;

    const senderId = asString(event.user);
    const botId = asString(event.bot_id);
    const channelId = asString(event.channel);
    const ts = asString(event.ts);
    const threadTs = asString(event.thread_ts) || undefined;

    // Drop own messages to prevent self-reply loops
    if (senderId === identity.userId || (identity.botId && botId === identity.botId)) return;
    if (!isValidSlackId(channelId) || !isValidSlackTs(ts)) return;
    if (threadTs && !isValidSlackTs(threadTs)) return;

    const isBotSender = Boolean(botId) || subtype === 'bot_message';
    const effectiveSenderId = senderId || botId;
    if (!isValidSlackId(effectiveSenderId)) return;

    // Deduplicate when Slack delivers both `message.channels` and `app_mention` for the same post
    const msgDedupeKey = `${account.accountId}:${teamId}:${channelId}:${ts}`;
    if (caches.seenEvents.has(msgDedupeKey)) return;

    const readToken = resolveSlackReadToken(account) ?? resolveSlackWriteToken(account);
    const writeToken = resolveSlackWriteToken(account);

    // Determine channel type
    let channelType: 'im' | 'mpim' | 'channel' | 'group' | undefined;
    const rawChannelType = asString(event.channel_type);
    if (rawChannelType === 'im' || rawChannelType === 'mpim' || rawChannelType === 'channel' || rawChannelType === 'group') {
      channelType = rawChannelType;
    } else {
      const cachedMeta = caches.channels.get(scopeCacheKey(account.accountId, teamId, channelId));
      channelType = cachedMeta?.channelType;
      if (!channelType && readToken && eventType !== 'app_mention') {
        const meta = await resolveSlackChannelMeta({
          token: readToken,
          channelId,
          accountId: account.accountId,
          teamId,
          proxyUrl: account.proxy,
          caches,
        });
        channelType = meta?.channelType;
      }
      if (!channelType) {
        channelType = channelId.startsWith('D') ? 'im' : channelId.startsWith('G') ? 'group' : 'channel';
      }
    }

    // Remember channel type in cache
    const metaKey = scopeCacheKey(account.accountId, teamId, channelId);
    const existingMeta = caches.channels.get(metaKey);
    if (!existingMeta) {
      caches.channels.set(metaKey, { id: channelId, channelType, fetchedAt: Date.now() });
    }

    // Detect Agent View signal on DMs
    const appContext = asRecord(event.app_context);
    const appContextEntities = Array.isArray(appContext.entities) ? appContext.entities : undefined;
    const markerKey = agentViewMarkerKey(account.accountId, teamId, appId);
    if (channelType === 'im' && (appContextEntities !== undefined || threadTs === ts)) {
      caches.markAgentViewApp(markerKey);
    }
    const isAgentView = channelType === 'im' && (caches.isAgentViewApp(markerKey) || threadTs === ts);

    // Evaluate access control
    const access = evaluateSlackInboundAccess({
      cfg,
      account,
      channelId,
      channelType,
      channelName: existingMeta?.name,
      senderId: effectiveSenderId,
      teamId,
      isEnterpriseInstall: identity.isEnterpriseInstall,
      isBotSender,
      threadTs,
      caches,
    });

    const durableScope = JSON.stringify([account.accountId, resolveSlackPairingKey(account)]);
    ensureDurableRestored(durableScope);

    if (!access.allowed) {
      if (access.pairingRequired) {
        caches.seenEvents.set(msgDedupeKey, Date.now());
        const { pairingPath } = resolveSlackPairingPaths(cfg, account.accountId);
        const pairingSender =
          identity.isEnterpriseInstall && teamId
            ? `team:${teamId}:user:${effectiveSenderId}`
            : effectiveSenderId;
        await host.issuePairingChallenge({
          channel: 'slack',
          accountId: account.accountId,
          senderId: pairingSender,
          senderIdLine: `Sender ID: ${pairingSender}`,
          pairingFilePath: pairingPath,
          sendPairingReply: async (text) => {
            void deps
              .sendDirectText({
                accountId: account.accountId,
                channelId,
                text,
                threadTs: threadTs || (channelType === 'im' ? undefined : ts),
              })
              .catch(() => deps.onFailure?.('Slack pairing prompt could not be delivered'));
          },
        });
      } else {
        log.debug(
          { accountId: account.accountId, channelId, senderId: effectiveSenderId, reason: access.reason },
          `Slack inbound rejected: ${access.reason}`,
        );
      }
      return;
    }

    const rawText = extractSlackMessageTextWithTables(event);
    const files = Array.isArray(event.files) ? (event.files as SlackFileObject[]) : undefined;

    // Ambient-only channel: buffer message & emit event without triggering an active turn
    if (access.ambientOnly && eventType !== 'app_mention') {
      const ambientKey = scopeCacheKey(account.accountId, teamId, channelId);
      caches.recordAmbientMessage(ambientKey, { ts, user: effectiveSenderId, text: rawText });
      emitSlackObservedEvent({
        type: 'ambient_message',
        accountId: account.accountId,
        teamId,
        channelId,
        threadTs,
        userId: effectiveSenderId,
        summary: rawText.slice(0, 200) || '[Attachment]',
        timestampMs: Date.now(),
        raw: event,
      });
      return;
    }

    // Resolve parent_user_id for implicit reply/bot-thread mention gating
    let parentUserId = asString(event.parent_user_id) || undefined;
    if (!parentUserId && threadTs && threadTs !== ts) {
      const cachedStarter = caches.threadStarters.get(scopeCacheKey(account.accountId, teamId, `${channelId}:${threadTs}`));
      parentUserId = cachedStarter?.user;
    }

    const mentionResult = evaluateSlackMentionGate({
      account,
      channelRule: access.channelRule,
      channelType,
      channelId,
      teamId,
      eventType,
      text: rawText,
      threadTs,
      parentUserId,
      botUserId: identity.userId,
      isBotSender,
      caches,
    });

    if (!mentionResult.admitted) {
      log.debug(
        { accountId: account.accountId, channelId, reason: mentionResult.reason },
        `Slack message skipped by mention gate (${mentionResult.reason})`,
      );
      return;
    }

    // Must have either text content or files
    if (!mentionResult.cleanedText && (!files || files.length === 0)) {
      return;
    }

    // Mark deduplicated now that the message is genuinely admitted
    caches.seenEvents.set(msgDedupeKey, Date.now());

    // Best-effort ack reaction (non-blocking so it never delays inbound)
    if (account.ackReaction && writeToken) {
      void addSlackReaction({
        token: writeToken,
        channelId,
        timestamp: ts,
        emoji: account.ackReaction,
        proxyUrl: account.proxy,
      });
    }

    // Compute reply thread timestamp based on replyToMode & Agent View
    const chatType: 'direct' | 'group' | 'channel' =
      channelType === 'im' ? 'direct' : channelType === 'mpim' ? 'group' : 'channel';
    const effectiveReplyMode = resolveSlackEffectiveReplyToMode({
      account,
      chatType,
      channelRule: access.channelRule,
    });

    let replyThreadTs: string | undefined;
    if (isAgentView) {
      replyThreadTs = threadTs || ts;
    } else if (channelType === 'im') {
      replyThreadTs = threadTs || (effectiveReplyMode !== 'off' ? ts : undefined);
    } else {
      replyThreadTs = threadTs || (effectiveReplyMode !== 'off' ? ts : undefined);
    }

    // Look up cached assistant context entities if this message omitted app_context
    const effectiveAppEntities =
      appContextEntities ??
      (isAgentView
        ? caches.assistantContext.get(assistantContextKey(account.accountId, channelId, replyThreadTs))?.entities
        : undefined);

    // Resolve sender display name from cache (best-effort)
    let senderName: string | undefined;
    const cachedProfile = caches.users.get(scopeCacheKey(account.accountId, teamId, effectiveSenderId));
    if (cachedProfile) {
      senderName = formatSlackProfileDisplayName(cachedProfile);
    } else if (readToken && !isBotSender && account.events.systemEvents) {
      // Non-fatal profile hydration
      const profile = await resolveSlackUserProfile({
        token: readToken,
        userId: effectiveSenderId,
        accountId: account.accountId,
        teamId,
        proxyUrl: account.proxy,
        caches,
      });
      senderName = formatSlackProfileDisplayName(profile);
    }

    await debouncer.enqueue({
      account,
      identity,
      appId,
      teamId,
      channelId,
      channelType,
      channelName: existingMeta?.name,
      channelTopic: existingMeta?.topic,
      channelPurpose: existingMeta?.purpose,
      senderId: effectiveSenderId,
      senderName,
      ts,
      threadTs,
      replyThreadTs,
      text: mentionResult.cleanedText,
      files,
      appContextEntities: effectiveAppEntities,
      isAgentView,
      systemPromptOverride: access.channelRule?.systemPrompt,
      skillsOverride: access.channelRule?.skills,
      durableScope,
    });
  }

  return {
    processMessageEvent,
    ensureDurableRestored,
  };
}
