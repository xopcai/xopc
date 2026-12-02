import { randomUUID } from 'node:crypto';

import type { Config } from '@xopcai/xopc/config/schema.js';
import type {
  ChannelStreamHandle,
  ChannelStreamingAdapter,
} from '@xopcai/xopc/channels/plugin-types.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import { DEFAULT_DINGTALK_ACCOUNT_ID, resolveDingTalkAccount } from '../state/accounts.js';
import type { DingTalkClient } from '../transport/client.js';

const log = createLogger('DingTalkStream');

function parseTarget(to: string): { target: string; isGroup: boolean } | undefined {
  if (to.startsWith('group:')) {
    const target = to.slice('group:'.length).trim();
    return target ? { target, isGroup: true } : undefined;
  }
  if (to.startsWith('user:')) {
    const target = to.slice('user:'.length).trim();
    return target ? { target, isGroup: false } : undefined;
  }
  const trimmed = to.trim();
  return trimmed ? { target: trimmed, isGroup: false } : undefined;
}

/**
 * DingTalk AI Card Streaming adapter.
 * Activated when `channels.dingtalk.streaming.enabled` is true and `cardTemplateId` is configured.
 * Creates and delivers an AI Card instance lazily on first update, streams incremental markdown
 * updates via `PUT /v1.0/card/streaming` (throttled), and finalizes the card on `end()`.
 */
export function createDingTalkStreamingAdapter(deps: {
  getConfig: () => Config;
  getClient: (accountId: string) => DingTalkClient | undefined;
}): ChannelStreamingAdapter {
  return {
    startStream(options): ChannelStreamHandle | null {
      const accountId = options.accountId?.trim() || DEFAULT_DINGTALK_ACCOUNT_ID;
      const account = resolveDingTalkAccount(deps.getConfig(), accountId);
      if (!account.enabled || !account.configured) return null;
      if (!account.streaming.enabled || !account.streaming.cardTemplateId) return null;

      const client = deps.getClient(accountId);
      const parsed = parseTarget(options.chatId);
      if (!client || !parsed) return null;

      const cardTemplateId = account.streaming.cardTemplateId;
      const contentKey = account.streaming.contentKey;
      const outTrackId = `xopc-card-${randomUUID()}`;
      const openSpaceId = parsed.isGroup
        ? `dtv1.card//IM_GROUP.${parsed.target}`
        : `dtv1.card//IM_ROBOT.${parsed.target}`;
      const throttleMs = Math.max(300, account.streaming.throttleMs);

      let created = false;
      let failed = false;
      let latestText = '';
      let lastSentText = '';
      let lastSentAt = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let closed = false;
      let finalDelivered = false;
      let inFlight = Promise.resolve();

      const ensureCard = async (): Promise<boolean> => {
        if (created) return true;
        if (failed) return false;
        try {
          await client.apiPost('/card/instances/createAndDeliver', {
            cardTemplateId,
            outTrackId,
            cardData: {
              cardParamMap: {
                [contentKey]: '',
              },
            },
            openSpaceId,
            ...(parsed.isGroup
              ? {
                  imGroupOpenSpaceModel: { supportForward: true },
                  imGroupOpenDeliverModel: { robotCode: client.clientId },
                }
              : {
                  imRobotOpenSpaceModel: { supportForward: true },
                  imRobotOpenDeliverModel: { spaceType: 'IM_ROBOT', robotCode: client.clientId },
                }),
          });
          created = true;
          return true;
        } catch (err) {
          failed = true;
          log.warn(
            { err, accountId, chatId: options.chatId, phase: 'card_create' },
            `DingTalk AI Card creation failed; falling back to standard markdown reply: ${String(err)}`,
          );
          return false;
        }
      };

      const pushUpdate = (text: string, isFinalize: boolean) => {
        inFlight = inFlight
          .catch(() => undefined)
          .then(async () => {
            if (!(await ensureCard())) return;
            try {
              await client.apiPut('/card/streaming', {
                outTrackId,
                guid: randomUUID(),
                key: contentKey,
                content: text,
                isFull: true,
                isFinalize,
                isError: false,
              });
              lastSentText = text;
              lastSentAt = Date.now();
              if (isFinalize) finalDelivered = true;
            } catch (err) {
              log.warn(
                { err, accountId, outTrackId, isFinalize },
                `DingTalk AI Card stream update failed: ${String(err)}`,
              );
            }
          });
      };

      const scheduleFlush = () => {
        if (closed || timer || failed) return;
        const wait = Math.max(0, throttleMs - (Date.now() - lastSentAt));
        timer = setTimeout(() => {
          timer = undefined;
          if (closed || failed) return;
          if (latestText && latestText !== lastSentText) {
            pushUpdate(latestText, false);
          }
        }, wait);
        timer.unref?.();
      };

      return {
        update(accumulatedText: string) {
          if (closed || failed) return;
          latestText = accumulatedText;
          if (Date.now() - lastSentAt >= throttleMs) {
            if (timer) {
              clearTimeout(timer);
              timer = undefined;
            }
            if (latestText && latestText !== lastSentText) {
              pushUpdate(latestText, false);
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
          if (!failed && latestText.trim()) {
            pushUpdate(latestText, true);
          }
          await inFlight;
        },
        async abort() {
          if (closed) return;
          closed = true;
          if (timer) {
            clearTimeout(timer);
            timer = undefined;
          }
          if (created && !failed) {
            pushUpdate(latestText || '(cancelled)', true);
          }
          await inFlight;
        },
        messageId: () => undefined,
        skipFinalOutbound: () => finalDelivered,
      };
    },
  };
}
