import { createHash, randomUUID } from 'node:crypto';

import type { MessageMetadata } from '@slack/types';

/**
 * Serializes Slack outbound API mutations per `(accountId, teamId, channelId)`
 * so multi-chunk sends stay strictly ordered and avoid bursting per-channel rate limits.
 */
export class KeyedAsyncQueue {
  private readonly tails = new Map<string, Promise<unknown>>();

  enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const tail = run.finally(() => {
      if (this.tails.get(key) === tail) {
        this.tails.delete(key);
      }
    });
    this.tails.set(key, tail);
    return run;
  }
}

export const slackSendQueue = new KeyedAsyncQueue();

export const XOPC_DELIVERY_EVENT_TYPE = 'xopc_delivery';

export function buildSlackDeliveryMetadata(params: {
  deliveryId?: string;
  partIndex?: number;
  partCount?: number;
  signatureSecret?: string;
}): MessageMetadata {
  const deliveryId = params.deliveryId ?? randomUUID();
  const partIndex = params.partIndex ?? 0;
  const partCount = params.partCount ?? 1;
  const signature = params.signatureSecret
    ? createHash('sha256')
        .update(`${params.signatureSecret}:${deliveryId}:${partIndex}:${partCount}`)
        .digest('hex')
        .slice(0, 16)
    : undefined;
  return {
    event_type: XOPC_DELIVERY_EVENT_TYPE,
    event_payload: {
      delivery_id: deliveryId,
      part_index: partIndex,
      part_count: partCount,
      ...(signature ? { sig: signature } : {}),
    },
  };
}

export function buildSlackSendQueueKey(accountId: string, teamId: string | undefined, channelId: string): string {
  return `${accountId}:${teamId ?? '_'}:${channelId}`;
}
