import { randomUUID } from 'node:crypto';

import type { Config } from '@xopcai/xopc/config/schema.js';
import type {
  ChannelStreamHandle,
  ChannelStreamingAdapter,
} from '@xopcai/xopc/channels/plugin-types.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import { DEFAULT_WECOM_ACCOUNT_ID, resolveWeComAccount } from '../state/accounts.js';
import type { WeComRuntimeCaches } from '../state/caches.js';
import type { WeComWsClient } from '../transport/ws-client.js';

const log = createLogger('WeComStream');

/**
 * Native WeCom AI Bot streaming adapter.
 * Uses `aibot_respond_msg` with `msgtype: 'stream'` (`finish: false` during incremental updates,
 * `finish: true` on `end()`) whenever an active `req_id` is available for the turn.
 */
export function createWeComStreamingAdapter(deps: {
  getConfig: () => Config;
  getClient: (accountId: string) => WeComWsClient | undefined;
  caches: WeComRuntimeCaches;
}): ChannelStreamingAdapter {
  return {
    startStream(options): ChannelStreamHandle | null {
      const accountId = options.accountId?.trim() || DEFAULT_WECOM_ACCOUNT_ID;
      const account = resolveWeComAccount(deps.getConfig(), accountId);
      if (!account.enabled || !account.configured || !account.streaming.enabled) return null;

      const client = deps.getClient(accountId);
      if (!client || !client.isConnected()) return null;

      const reqId = deps.caches.getActiveReplyId(accountId, options.chatId);
      if (!reqId) return null;

      const streamId = randomUUID();
      const throttleMs = Math.max(200, account.streaming.throttleMs);
      let latestText = '';
      let lastSentText = '';
      let lastSentAt = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let closed = false;
      let deliveredFinal = false;
      let inFlight = Promise.resolve();

      const push = (text: string, finish: boolean) => {
        inFlight = inFlight
          .catch(() => undefined)
          .then(async () => {
            try {
              await client.sendStreamChunk(reqId, streamId, text, finish);
              lastSentText = text;
              lastSentAt = Date.now();
              if (finish) {
                deliveredFinal = true;
                deps.caches.clearReplyId(accountId, options.chatId, reqId);
              }
            } catch (err) {
              log.warn(
                { err, accountId, chatId: options.chatId, finish },
                `WeCom stream chunk failed: ${String(err)}`,
              );
            }
          });
      };

      const scheduleFlush = () => {
        if (closed || timer) return;
        const wait = Math.max(0, throttleMs - (Date.now() - lastSentAt));
        timer = setTimeout(() => {
          timer = undefined;
          if (closed) return;
          if (latestText && latestText !== lastSentText) {
            push(latestText, false);
          }
        }, wait);
        timer.unref?.();
      };

      return {
        update(accumulatedText: string) {
          if (closed) return;
          latestText = accumulatedText;
          if (Date.now() - lastSentAt >= throttleMs) {
            if (timer) {
              clearTimeout(timer);
              timer = undefined;
            }
            if (latestText && latestText !== lastSentText) {
              push(latestText, false);
            }
          } else {
            scheduleFlush();
          }
        },
        async end() {
          if (closed) return;
          closed = true;
          if (timer) {
            clearTimeout(timer);
            timer = undefined;
          }
          if (latestText.trim()) {
            push(latestText, true);
            await inFlight;
          }
        },
        async abort() {
          if (closed) return;
          closed = true;
          if (timer) {
            clearTimeout(timer);
            timer = undefined;
          }
          if (latestText.trim()) {
            push(latestText, true);
            await inFlight;
          }
        },
        messageId: () => undefined,
        skipFinalOutbound: () => deliveredFinal,
      };
    },
  };
}
