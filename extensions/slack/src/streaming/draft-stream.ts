import { createLogger } from '@xopcai/xopc/utils/logger.js';

import { renderSlackMrkdwnChunks } from '../outbound/format.js';
import { buildSlackSendQueueKey, slackSendQueue } from '../outbound/send-queue.js';
import { slackJsonCall } from '../transport/client.js';

const log = createLogger('SlackDraftStream');

/**
 * Tracks active draft previews per conversation so intervening human messages
 * trigger rotating to a fresh message instead of editing above the human reply.
 */
const conversationBoundaryListeners = new Map<string, Set<() => void>>();

export function noteSlackConversationMessage(key: string): void {
  const set = conversationBoundaryListeners.get(key);
  if (!set) return;
  for (const fn of [...set]) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

export interface SlackDraftStreamController {
  update: (text: string) => void;
  end: () => Promise<{ delivered: boolean; messageTs?: string }>;
  abort: () => Promise<void>;
  wasDelivered: () => boolean;
}

export function createSlackDraftStreamController(params: {
  token: string;
  accountId: string;
  teamId?: string;
  channelId: string;
  threadTs?: string;
  proxyUrl?: string;
  throttleMs: number;
  maxChars: number;
  unfurlLinks: boolean;
  unfurlMedia: boolean;
}): SlackDraftStreamController {
  const queueKey = buildSlackSendQueueKey(params.accountId, params.teamId, params.channelId);
  const boundaryKey = `${params.accountId}:${params.teamId ?? '_'}:${params.channelId}:${params.threadTs ?? 'root'}`;

  let currentTs: string | undefined;
  let detachedOldTs: string[] = [];
  let latestText = '';
  let lastSentRendered = '';
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let inFlight: Promise<void> = Promise.resolve();
  let finalDelivered = false;

  const onHumanMessage = () => {
    if (currentTs) {
      detachedOldTs.push(currentTs);
      currentTs = undefined;
      lastSentRendered = '';
    }
  };
  let listeners = conversationBoundaryListeners.get(boundaryKey);
  if (!listeners) {
    listeners = new Set();
    conversationBoundaryListeners.set(boundaryKey, listeners);
  }
  listeners.add(onHumanMessage);

  const untrack = () => {
    const set = conversationBoundaryListeners.get(boundaryKey);
    if (!set) return;
    set.delete(onHumanMessage);
    if (set.size === 0) conversationBoundaryListeners.delete(boundaryKey);
  };

  const flushNow = async (isFinal: boolean): Promise<void> => {
    if (stopped) return;
    const raw = latestText.trim();
    if (!raw) return;

    const chunks = renderSlackMrkdwnChunks(raw, { limit: params.maxChars, chunkMode: 'newline' });
    if (chunks.length === 0) return;

    // Multi-chunk finals fall back cleanly to normal outbound delivery so nothing is truncated
    if (chunks.length > 1) {
      if (isFinal) {
        finalDelivered = false;
        // Clean up temporary draft before normal multi-chunk outbound runs
        await cleanupDrafts();
      }
      stopped = true;
      return;
    }

    const rendered = chunks[0]!;
    if (rendered === lastSentRendered) {
      if (isFinal && currentTs) finalDelivered = true;
      return;
    }

    try {
      await slackSendQueue.enqueue(queueKey, async () => {
        if (currentTs) {
          await slackJsonCall(
            'chat.update',
            params.token,
            {
              channel: params.channelId,
              ts: currentTs,
              text: rendered,
            },
            { proxyUrl: params.proxyUrl },
          );
          lastSentRendered = rendered;
          if (isFinal) finalDelivered = true;
        } else {
          const res = await slackJsonCall(
            'chat.postMessage',
            params.token,
            {
              channel: params.channelId,
              text: rendered,
              mrkdwn: true,
              unfurl_links: params.unfurlLinks,
              unfurl_media: params.unfurlMedia,
              ...(params.threadTs ? { thread_ts: params.threadTs } : {}),
            },
            { proxyUrl: params.proxyUrl },
          );
          if (typeof res.ts === 'string') {
            currentTs = res.ts;
            lastSentRendered = rendered;
            if (isFinal) finalDelivered = true;
          }
        }
      });
    } catch (err) {
      log.debug({ channelId: params.channelId, err }, 'Slack draft stream update failed; falling back to final outbound');
      stopped = true;
      finalDelivered = false;
    }
  };

  const cleanupDrafts = async () => {
    const toDelete = [...detachedOldTs, ...(currentTs && !finalDelivered ? [currentTs] : [])];
    detachedOldTs = [];
    for (const ts of toDelete) {
      await slackJsonCall(
        'chat.delete',
        params.token,
        { channel: params.channelId, ts },
        { proxyUrl: params.proxyUrl },
      ).catch(() => undefined);
    }
  };

  return {
    update(text: string) {
      if (stopped) return;
      latestText = text;
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        inFlight = inFlight.then(() => flushNow(false));
      }, params.throttleMs);
      timer.unref?.();
    },
    async end() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      untrack();
      await inFlight;
      if (!stopped && latestText.trim()) {
        await flushNow(true);
      }
      await cleanupDrafts();
      return { delivered: finalDelivered, messageTs: currentTs };
    },
    async abort() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      untrack();
      await inFlight;
      await cleanupDrafts();
    },
    wasDelivered: () => finalDelivered,
  };
}
