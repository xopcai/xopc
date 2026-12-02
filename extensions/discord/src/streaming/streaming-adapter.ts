import type {
  ChannelStreamHandle,
  ChannelStreamingAdapter,
} from '@xopcai/xopc/channels/plugin-types.js';
import type { Config } from '@xopcai/xopc/config/schema.js';
import { formatDiscordOutboundChunks } from '@xopcai/xopc/channels/enterprise/format.js';

import { DEFAULT_DISCORD_ACCOUNT_ID, resolveDiscordAccount } from '../state/accounts.js';
import {
  DISCORD_SNOWFLAKE_RE,
  discordRestCall,
  discordSendQueue,
  sendDiscordTyping,
} from '../transport/rest-client.js';

export function createDiscordStreamingAdapter(getConfig: () => Config): ChannelStreamingAdapter {
  return {
    startStream(options): ChannelStreamHandle | null {
      const cfg = getConfig();
      const account = resolveDiscordAccount(cfg, options.accountId ?? DEFAULT_DISCORD_ACCOUNT_ID);
      if (!account.enabled || !account.configured || !account.botToken) return null;
      if (account.streaming.mode === 'off') return null;

      const sep = options.chatId.indexOf(':');
      const channelId = sep >= 0 ? options.chatId.slice(sep + 1) : options.chatId;
      if (!DISCORD_SNOWFLAKE_RE.test(channelId)) return null;

      const token = account.botToken;
      let messageId: string | undefined;
      let latestText = '';
      let lastSent = '';
      let timer: NodeJS.Timeout | null = null;
      let stopped = false;
      let finalDelivered = false;
      let queue: Promise<void> = Promise.resolve();

      if (account.typingIndicator) {
        void sendDiscordTyping(token, channelId);
      }

      const flush = async (isFinal: boolean) => {
        if (stopped) return;
        const trimmed = latestText.trim();
        if (!trimmed) return;
        const chunks = formatDiscordOutboundChunks(trimmed, account.textChunkLimit);
        if (chunks.length !== 1) {
          // Multi-chunk finals fall back cleanly to normal outbound
          if (isFinal && messageId) {
            await discordRestCall({
              token,
              method: 'DELETE',
              path: `/channels/${channelId}/messages/${messageId}`,
            }).catch(() => undefined);
          }
          stopped = true;
          finalDelivered = false;
          return;
        }

        const rendered = chunks[0]!;
        if (rendered === lastSent) {
          if (isFinal && messageId) finalDelivered = true;
          return;
        }

        try {
          await discordSendQueue.enqueue(channelId, async () => {
            if (messageId) {
              await discordRestCall({
                token,
                method: 'PATCH',
                path: `/channels/${channelId}/messages/${messageId}`,
                body: { content: rendered, allowed_mentions: { parse: [], replied_user: false } },
              });
              lastSent = rendered;
              if (isFinal) finalDelivered = true;
            } else {
              const res = await discordRestCall<{ id?: string }>({
                token,
                method: 'POST',
                path: `/channels/${channelId}/messages`,
                body: {
                  content: rendered,
                  allowed_mentions: { parse: [], replied_user: false },
                  ...(options.replyToMessageId && DISCORD_SNOWFLAKE_RE.test(options.replyToMessageId)
                    ? { message_reference: { message_id: options.replyToMessageId, fail_if_not_exists: false } }
                    : {}),
                },
              });
              if (res?.id && DISCORD_SNOWFLAKE_RE.test(res.id)) {
                messageId = res.id;
                lastSent = rendered;
                if (isFinal) finalDelivered = true;
              }
            }
          });
        } catch {
          stopped = true;
          finalDelivered = false;
        }
      };

      return {
        update(text: string) {
          if (stopped) return;
          latestText = text;
          if (timer) return;
          timer = setTimeout(() => {
            timer = null;
            queue = queue.then(() => flush(false));
          }, account.streaming.throttleMs);
          timer.unref?.();
        },
        async end() {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          await queue;
          if (!stopped && latestText.trim()) {
            await flush(true);
          }
        },
        async abort() {
          stopped = true;
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          await queue;
        },
        messageId: () => undefined,
        skipFinalOutbound: () => finalDelivered,
      };
    },
  };
}
