import type { Block, KnownBlock } from '@slack/types';

import type {
  ChannelOutboundAdapter,
  ChannelOutboundContext,
  ChannelOutboundPayloadContext,
  OutboundDeliveryResult,
} from '@xopcai/xopc/channels/plugin-types.js';
import type { Config } from '@xopcai/xopc/config/schema.js';
import type { OutboundMessage } from '@xopcai/xopc/channels/transport-types.js';

import {
  DEFAULT_SLACK_ACCOUNT_ID,
  resolveSlackAccount,
  resolveSlackWriteToken,
  type ResolvedSlackAccount,
} from '../state/accounts.js';
import type { SlackRuntimeCaches } from '../state/caches.js';
import { isValidSlackId, isValidSlackTs, parseSlackTarget } from '../state/targets.js';
import { resolveSlackDmChannelId, slackJsonCall, type SlackAuthIdentity } from '../transport/client.js';
import {
  buildSlackButtonBlocks,
  compileSlackRichBatches,
  isSlackInvalidBlocksError,
  stripNativeDataBlocks,
  type SlackChartSpec,
  type SlackTableSpec,
} from './blocks.js';
import { renderSlackMrkdwnChunks } from './format.js';
import { addSlackReaction, removeSlackReaction } from './reactions.js';
import { buildSlackSendQueueKey, slackSendQueue } from './send-queue.js';
import { uploadSlackMediaFromUrl } from './upload.js';

export interface SendSlackMessageParams {
  account: ResolvedSlackAccount;
  token: string;
  target: string;
  text?: string;
  threadTs?: string;
  replyBroadcast?: boolean;
  topLevel?: boolean;
  charts?: SlackChartSpec[];
  tables?: SlackTableSpec[];
  blocks?: Array<Block | KnownBlock | Record<string, unknown>>;
  buttons?: Array<Array<{ text: string; callback_data: string }>>;
  identity?: { username?: string; iconEmoji?: string; iconUrl?: string };
  alreadyMrkdwn?: boolean;
  teamId?: string;
  caches: SlackRuntimeCaches;
}

export async function sendSlackRichMessage(
  params: SendSlackMessageParams,
): Promise<{ messageId: string; channelId: string }> {
  const parsed = parseSlackTarget(params.target, { defaultKind: 'channel' });
  if (!parsed || !isValidSlackId(parsed.id)) {
    throw new Error(`Invalid Slack message target: ${params.target}`);
  }
  const threadTs = params.topLevel ? undefined : params.threadTs?.trim() || undefined;
  if (threadTs && !isValidSlackTs(threadTs)) {
    throw new Error(`Invalid Slack thread_ts: ${threadTs}`);
  }

  const teamId = parsed.teamId ?? params.teamId;
  const channelId =
    parsed.kind === 'user' && !parsed.isDmChannelId
      ? await resolveSlackDmChannelId({
          token: params.token,
          userId: parsed.id,
          accountId: params.account.accountId,
          teamId,
          proxyUrl: params.account.proxy,
          caches: params.caches,
        })
      : parsed.id;

  const queueKey = buildSlackSendQueueKey(params.account.accountId, teamId, channelId);
  const effectiveIdentity = params.identity ?? params.account.identity;
  const identityFields = {
    ...(effectiveIdentity?.username ? { username: effectiveIdentity.username } : {}),
    ...(effectiveIdentity?.iconEmoji ? { icon_emoji: effectiveIdentity.iconEmoji } : {}),
    ...(effectiveIdentity?.iconUrl ? { icon_url: effectiveIdentity.iconUrl } : {}),
  };

  const buttonBlocks = params.buttons?.length ? buildSlackButtonBlocks(params.buttons) : [];
  const hasRichBlocks = Boolean(
    params.charts?.length || params.tables?.length || params.blocks?.length || buttonBlocks.length,
  );

  return slackSendQueue.enqueue(queueKey, async () => {
    let lastTs = '';

    if (hasRichBlocks) {
      const formattedText = params.text?.trim()
        ? renderSlackMrkdwnChunks(params.text, {
            limit: params.account.textChunkLimit,
            chunkMode: params.account.streaming.chunkMode,
            alreadyMrkdwn: params.alreadyMrkdwn,
          }).join('\n')
        : undefined;

      const batches = compileSlackRichBatches({
        text: formattedText,
        charts: params.charts,
        tables: params.tables,
        rawBlocks: [...(params.blocks ?? []), ...buttonBlocks],
      });

      for (const batch of batches) {
        const payload = {
          channel: channelId,
          text: batch.text,
          mrkdwn: true,
          unfurl_links: params.account.unfurlLinks,
          unfurl_media: params.account.unfurlMedia,
          ...(batch.blocks?.length ? { blocks: batch.blocks } : {}),
          ...(threadTs ? { thread_ts: threadTs } : {}),
          ...(threadTs && params.replyBroadcast ? { reply_broadcast: true } : {}),
          ...identityFields,
        };

        try {
          const result = await slackJsonCall('chat.postMessage', params.token, payload, {
            proxyUrl: params.account.proxy,
          });
          const ts = typeof result.ts === 'string' ? result.ts.trim() : '';
          if (!isValidSlackTs(ts)) throw new Error('Slack did not confirm message delivery');
          lastTs = ts;
        } catch (err) {
          // Bounded single recovery step when Slack rejects native chart/table blocks with invalid_blocks
          if (batch.hasNativeDataBlocks && isSlackInvalidBlocksError(err)) {
            const survivingBlocks = stripNativeDataBlocks(batch.blocks);
            const fallbackPayload = {
              channel: channelId,
              text: batch.fallbackText,
              mrkdwn: false,
              unfurl_links: false,
              unfurl_media: false,
              ...(survivingBlocks.length > 0 ? { blocks: survivingBlocks } : {}),
              ...(threadTs ? { thread_ts: threadTs } : {}),
              ...(threadTs && params.replyBroadcast ? { reply_broadcast: true } : {}),
              ...identityFields,
            };
            const fallbackResult = await slackJsonCall('chat.postMessage', params.token, fallbackPayload, {
              proxyUrl: params.account.proxy,
            });
            const ts = typeof fallbackResult.ts === 'string' ? fallbackResult.ts.trim() : '';
            if (!isValidSlackTs(ts)) throw new Error('Slack did not confirm fallback message delivery');
            lastTs = ts;
          } else {
            throw err;
          }
        }
      }
    } else {
      const rawText = params.text ?? '';
      const chunks = renderSlackMrkdwnChunks(rawText, {
        limit: params.account.textChunkLimit,
        chunkMode: params.account.streaming.chunkMode,
        alreadyMrkdwn: params.alreadyMrkdwn,
      });
      const payloads = chunks.length > 0 ? chunks : [rawText];

      for (const chunk of payloads) {
        const result = await slackJsonCall(
          'chat.postMessage',
          params.token,
          {
            channel: channelId,
            text: chunk,
            mrkdwn: true,
            unfurl_links: params.account.unfurlLinks,
            unfurl_media: params.account.unfurlMedia,
            ...(threadTs ? { thread_ts: threadTs } : {}),
            ...(threadTs && params.replyBroadcast ? { reply_broadcast: true } : {}),
            ...identityFields,
          },
          { proxyUrl: params.account.proxy },
        );
        const ts = typeof result.ts === 'string' ? result.ts.trim() : '';
        if (!isValidSlackTs(ts)) throw new Error('Slack did not confirm message delivery');
        lastTs = ts;
      }
    }

    // Track thread participation & bot-authored thread roots for implicit follow-up gating
    const effectiveThread = threadTs ?? lastTs;
    if (effectiveThread) {
      params.caches.markThreadParticipated(
        `${params.account.accountId}:${teamId ?? '_'}:${channelId}:${effectiveThread}`,
      );
      if (!threadTs && lastTs) {
        params.caches.markBotAuthoredThread(
          `${params.account.accountId}:${teamId ?? '_'}:${channelId}:${lastTs}`,
        );
      }
    }

    return { messageId: lastTs, channelId };
  });
}

export function createSlackOutboundAdapter(params: {
  getConfig: () => Config;
  isAccountRunning: (accountId: string) => boolean;
  getIdentity: (accountId: string) => SlackAuthIdentity | undefined;
  caches: SlackRuntimeCaches;
}): ChannelOutboundAdapter {
  const { getConfig, isAccountRunning, getIdentity, caches } = params;

  const resolveAccountAndToken = (ctx: ChannelOutboundContext) => {
    const cfg = ctx.cfg ?? getConfig();
    const accountId = ctx.accountId?.trim() || DEFAULT_SLACK_ACCOUNT_ID;
    const account = resolveSlackAccount(cfg, accountId);
    const token = resolveSlackWriteToken(account);
    if (!account.enabled || !account.configured || !token) {
      throw new Error(`Slack account "${accountId}" is not configured or disabled`);
    }
    // Require connected socket only in socket mode when no explicit offline override
    if (account.mode === 'socket' && !isAccountRunning(accountId)) {
      throw new Error('Slack is disconnected');
    }
    const identity = getIdentity(accountId);
    return { cfg, account, token, identity };
  };

  const resolveThreadTs = (ctx: ChannelOutboundContext): string | undefined => {
    const metaThread =
      typeof ctx.outboundMetadata?.threadId === 'string' ? ctx.outboundMetadata.threadId.trim() : '';
    const directThread = typeof ctx.threadId === 'string' ? ctx.threadId.trim() : '';
    const replyTo = typeof ctx.replyToId === 'string' ? ctx.replyToId.trim() : '';
    const candidate = directThread || metaThread || replyTo;
    return candidate && isValidSlackTs(candidate) ? candidate : undefined;
  };

  const sendText = async (ctx: ChannelOutboundContext): Promise<OutboundDeliveryResult> => {
    if (ctx.mediaUrl) {
      throw new Error('Slack sendText does not accept mediaUrl; use sendMedia');
    }
    const { account, token, identity } = resolveAccountAndToken(ctx);
    const threadTs = resolveThreadTs(ctx);
    const meta = ctx.outboundMetadata ?? {};
    const { messageId } = await sendSlackRichMessage({
      account,
      token,
      target: ctx.to,
      text: ctx.text,
      threadTs,
      replyBroadcast: meta.replyBroadcast === true,
      topLevel: meta.topLevel === true,
      charts: Array.isArray(meta.slackCharts) ? (meta.slackCharts as SlackChartSpec[]) : undefined,
      tables: Array.isArray(meta.slackTables) ? (meta.slackTables as SlackTableSpec[]) : undefined,
      blocks: Array.isArray(meta.slackBlocks) ? (meta.slackBlocks as Array<Record<string, unknown>>) : undefined,
      teamId: typeof meta.slackTeamId === 'string' ? meta.slackTeamId : identity?.teamId,
      caches,
    });
    return { success: true, messageId, chatId: ctx.to };
  };

  const sendMedia = async (ctx: ChannelOutboundContext): Promise<OutboundDeliveryResult> => {
    const { cfg, account, token, identity } = resolveAccountAndToken(ctx);
    const mediaUrl = ctx.mediaUrl?.trim();
    if (!mediaUrl) throw new Error('Slack sendMedia requires mediaUrl');
    const parsed = parseSlackTarget(ctx.to, { defaultKind: 'channel' });
    if (!parsed) throw new Error(`Invalid Slack target: ${ctx.to}`);
    const threadTs = resolveThreadTs(ctx);
    const filenameHint =
      typeof ctx.outboundMetadata?.mediaFileName === 'string' ? ctx.outboundMetadata.mediaFileName : undefined;
    const { fileId } = await uploadSlackMediaFromUrl({
      cfg,
      token,
      accountId: account.accountId,
      teamId: parsed.teamId ?? identity?.teamId,
      proxyUrl: account.proxy,
      targetChannelOrUserId: parsed.id,
      mediaUrl,
      mediaType: ctx.mediaType,
      filenameHint,
      localRoots: ctx.mediaLocalRoots,
      maxBytes: account.mediaMaxBytes,
      caption: ctx.text?.trim() || undefined,
      threadTs,
      caches,
    });
    return { success: true, messageId: fileId, chatId: ctx.to };
  };

  return {
    deliveryMode: 'direct',
    textChunkLimit: 4000,
    resolveTarget({ to }) {
      const parsed = parseSlackTarget(to, { defaultKind: 'channel' });
      if (!parsed) return { ok: false, error: new Error(`Invalid Slack target: ${to ?? ''}`) };
      return { ok: true, to: parsed.normalized };
    },
    sendText,
    sendMedia,
    async sendPayload(ctx: ChannelOutboundPayloadContext): Promise<OutboundDeliveryResult> {
      const rawMsg = (ctx.payload && typeof ctx.payload === 'object' ? ctx.payload : {}) as Partial<OutboundMessage>;

      // Handle typing_on / typing_off via temporary Slack typing reaction when reply ts is available
      if (rawMsg.type === 'typing_on' || rawMsg.type === 'typing_off') {
        const cfg = ctx.cfg ?? getConfig();
        const account = resolveSlackAccount(cfg, ctx.accountId?.trim() || DEFAULT_SLACK_ACCOUNT_ID);
        const token = resolveSlackWriteToken(account);
        const parsed = parseSlackTarget(ctx.to);
        const rawMsgId = typeof ctx.outboundMetadata?.messageId === 'string' ? ctx.outboundMetadata.messageId : '';
        const ts = rawMsgId.includes(':') ? rawMsgId.split(':').pop() : rawMsgId;
        if (token && parsed && ts && isValidSlackTs(ts) && account.typingReaction) {
          if (rawMsg.type === 'typing_on') {
            await addSlackReaction({ token, channelId: parsed.id, timestamp: ts, emoji: account.typingReaction, proxyUrl: account.proxy });
          } else {
            await removeSlackReaction({ token, channelId: parsed.id, timestamp: ts, emoji: account.typingReaction, proxyUrl: account.proxy });
          }
        }
        return { success: true, messageId: '', chatId: ctx.to };
      }

      if (ctx.mediaUrl?.trim()) {
        return sendMedia(ctx);
      }

      if (Array.isArray(rawMsg.buttons) && rawMsg.buttons.length > 0) {
        const { account, token, identity } = resolveAccountAndToken(ctx);
        const threadTs = resolveThreadTs(ctx);
        const { messageId } = await sendSlackRichMessage({
          account,
          token,
          target: ctx.to,
          text: ctx.text,
          threadTs,
          buttons: rawMsg.buttons,
          teamId: identity?.teamId,
          caches,
        });
        return { success: true, messageId, chatId: ctx.to };
      }

      return sendText(ctx);
    },
  };
}
