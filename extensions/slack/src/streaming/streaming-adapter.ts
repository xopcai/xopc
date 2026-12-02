import type { AnyChunk } from '@slack/types';

import type {
  ChannelStreamHandle,
  ChannelStreamingAdapter,
} from '@xopcai/xopc/channels/plugin-types.js';
import type { Config } from '@xopcai/xopc/config/schema.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import {
  DEFAULT_SLACK_ACCOUNT_ID,
  resolveSlackAccount,
  resolveSlackWriteToken,
} from '../state/accounts.js';
import type { SlackRuntimeCaches } from '../state/caches.js';
import { parseSlackTarget } from '../state/targets.js';
import { createSlackWebClient, type SlackAuthIdentity } from '../transport/client.js';
import { addSlackReaction, removeSlackReaction } from '../outbound/reactions.js';
import { createSlackDraftStreamController } from './draft-stream.js';
import {
  appendSlackNativeStream,
  createSlackNativeStreamSession,
  shouldRotateNativeStream,
  stopSlackNativeStream,
  type SlackNativeStreamSession,
} from './native-stream.js';
import { setSlackAgentSessionStatus } from './session-status.js';

const log = createLogger('SlackStreamingAdapter');

export function createSlackStreamingAdapter(params: {
  getConfig: () => Config;
  getIdentity: (accountId: string) => SlackAuthIdentity | undefined;
  caches: SlackRuntimeCaches;
}): ChannelStreamingAdapter {
  const { getConfig, getIdentity, caches } = params;

  return {
    startStream(options): ChannelStreamHandle | null {
      const cfg = getConfig();
      const accountId = options.accountId?.trim() || DEFAULT_SLACK_ACCOUNT_ID;
      const account = resolveSlackAccount(cfg, accountId);
      if (!account.configured || !account.enabled) return null;
      if (account.streaming.mode === 'off') return null;

      const token = resolveSlackWriteToken(account);
      if (!token) return null;

      const parsed = parseSlackTarget(options.chatId);
      if (!parsed) return null;
      const channelId = parsed.id;
      const threadTs = options.threadId?.trim() || undefined;
      const replyTs = options.replyToMessageId?.includes(':')
        ? options.replyToMessageId.split(':').pop()
        : options.replyToMessageId;

      const identity = getIdentity(accountId);
      const teamId = parsed.teamId ?? identity?.teamId;

      // Mark thread participation as soon as bot starts replying
      if (threadTs) {
        caches.markThreadParticipated(`${accountId}:${teamId ?? '_'}:${channelId}:${threadTs}`);
      }

      // 1. Native Slack `chatStream` path (threaded turns with nativeTransport enabled)
      const useNativeStream =
        Boolean(threadTs) &&
        account.streaming.nativeTransport &&
        (account.streaming.mode === 'progress' || account.streaming.mode === 'partial');

      if (useNativeStream && threadTs) {
        const client = createSlackWebClient({ token, teamId, proxyUrl: account.proxy });
        let session: SlackNativeStreamSession | null = null;
        let nativeFailed = false;
        let lastFullText = '';
        let lastReasoning = '';
        let reasoningStepIndex = 0;
        let timer: NodeJS.Timeout | null = null;
        let queue: Promise<void> = Promise.resolve();
        let finished = false;

        // Drive Slack's native session status pill (`processing` -> `active`)
        void setSlackAgentSessionStatus({
          token,
          channelId,
          threadTs,
          status: 'processing',
          proxyUrl: account.proxy,
        });

        const ensureSession = () => {
          if (!session) {
            session = createSlackNativeStreamSession({
              client,
              channelId,
              threadTs,
              teamId,
              taskDisplayMode: account.streaming.mode === 'progress' && account.streaming.progress.nativeTaskCards ? 'plan' : undefined,
              identity: account.identity,
            });
          }
          return session;
        };

        const flushDelta = async () => {
          if (finished || nativeFailed) return;
          const delta = lastFullText.slice(session?.emittedLength ?? 0);
          if (!delta) return;

          const active = ensureSession();
          if (shouldRotateNativeStream(active, account.streaming.progress.maxLines)) {
            await stopSlackNativeStream({ session: active });
            session = createSlackNativeStreamSession({
              client,
              channelId,
              threadTs,
              teamId,
              taskDisplayMode: account.streaming.progress.nativeTaskCards ? 'plan' : undefined,
              identity: account.identity,
            });
            session.emittedLength = active.emittedLength;
          }

          try {
            const current = ensureSession();
            const ok = await appendSlackNativeStream({ session: current, markdownDelta: delta });
            if (ok) {
              current.emittedLength += delta.length;
            }
          } catch (err) {
            nativeFailed = true;
            log.debug({ channelId, threadTs, err }, 'Slack native stream failed; falling back to standard final outbound');
          }
        };

        const pushReasoningChunk = async (reasoningText: string) => {
          if (finished || nativeFailed || !account.streaming.progress.reasoning) return;
          const summary = reasoningText.trim().split('\n').pop()?.slice(0, 140);
          if (!summary || summary === lastReasoning) return;
          lastReasoning = summary;
          const active = ensureSession();
          active.taskRowCount += 1;
          const chunk = {
            type: 'task_update',
            id: `reason_${++reasoningStepIndex}`,
            title: `🧠 ${summary}`,
            status: 'in_progress',
          } as unknown as AnyChunk;
          try {
            await appendSlackNativeStream({ session: active, chunks: [chunk] });
          } catch {
            nativeFailed = true;
          }
        };

        return {
          update(text: string) {
            if (finished || nativeFailed) return;
            lastFullText = text;
            if (timer) return;
            timer = setTimeout(() => {
              timer = null;
              queue = queue.then(() => flushDelta());
            }, account.streaming.throttleMs);
            timer.unref?.();
          },
          updateReasoning(text: string) {
            if (finished || nativeFailed) return;
            queue = queue.then(() => pushReasoningChunk(text));
          },
          async end() {
            finished = true;
            if (timer) {
              clearTimeout(timer);
              timer = null;
            }
            await queue;
            if (session && !nativeFailed) {
              const remaining = lastFullText.slice(session.emittedLength);
              if (remaining) {
                await appendSlackNativeStream({ session, markdownDelta: remaining }).catch(() => {
                  nativeFailed = true;
                });
              }
              await stopSlackNativeStream({ session });
            }
            void setSlackAgentSessionStatus({
              token,
              channelId,
              threadTs,
              status: 'active',
              proxyUrl: account.proxy,
            });
          },
          async abort() {
            finished = true;
            if (timer) {
              clearTimeout(timer);
              timer = null;
            }
            await queue;
            if (session) {
              await stopSlackNativeStream({ session });
            }
            void setSlackAgentSessionStatus({
              token,
              channelId,
              threadTs,
              status: 'active',
              proxyUrl: account.proxy,
            });
          },
          messageId: () => undefined,
          skipFinalOutbound: () => Boolean(session && session.delivered && !nativeFailed && !session.stoppedBySlack),
        };
      }

      // 2. Top-level quiet `progress` mode: temporary typingReaction, deliver final answer cleanly once
      if (!threadTs && account.streaming.mode === 'progress') {
        const typingEmoji = account.typingReaction;
        let typingAdded = false;
        if (typingEmoji && replyTs) {
          void addSlackReaction({
            token,
            channelId,
            timestamp: replyTs,
            emoji: typingEmoji,
            proxyUrl: account.proxy,
          }).then((ok) => {
            typingAdded = ok;
          });
        }
        const clearTyping = async () => {
          if (typingEmoji && replyTs && typingAdded) {
            await removeSlackReaction({
              token,
              channelId,
              timestamp: replyTs,
              emoji: typingEmoji,
              proxyUrl: account.proxy,
            });
          }
        };
        return {
          update() {},
          async end() {
            await clearTyping();
          },
          async abort() {
            await clearTyping();
          },
          messageId: () => undefined,
          skipFinalOutbound: () => false,
        };
      }

      // 3. Draft preview streaming (`chat.postMessage` + `chat.update`)
      const draft = createSlackDraftStreamController({
        token,
        accountId,
        teamId,
        channelId,
        threadTs,
        proxyUrl: account.proxy,
        throttleMs: account.streaming.throttleMs,
        maxChars: account.textChunkLimit,
        unfurlLinks: account.unfurlLinks,
        unfurlMedia: account.unfurlMedia,
      });

      return {
        update: (text) => draft.update(text),
        async end() {
          await draft.end();
        },
        async abort() {
          await draft.abort();
        },
        messageId: () => undefined,
        skipFinalOutbound: () => draft.wasDelivered(),
      };
    },
  };
}
