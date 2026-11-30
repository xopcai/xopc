import type { DiscussionTranscript } from './discussion-types';

const MAX_RETRY_DELAY_MS = 30_000;
const LIVE_FIRST_BACKLOG_THRESHOLD = 3;

type UploadError = Error & { retryAfterMs?: number; status?: number };

export interface DiscussionSegmentUploadQueueDeps<TSegment> {
  list: (draftId: string) => Promise<TSegment[]>;
  upload: (discussionId: string, segment: TSegment) => Promise<DiscussionTranscript>;
  remove: (draftId: string, segment: TSegment) => Promise<void>;
  onTranscript?: (transcript: DiscussionTranscript) => void;
  onPendingCount?: (count: number) => void;
}

export interface DiscussionSegmentUploadTarget {
  draftId: string;
  discussionId: string;
}

function retryDelay(error: unknown, attempt: number): number {
  const requested = (error as UploadError | undefined)?.retryAfterMs;
  if (typeof requested === 'number' && Number.isFinite(requested)) {
    return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, requested));
  }
  const base = 1_000 * 2 ** Math.min(attempt, 5);
  const jitter = 0.8 + Math.random() * 0.4;
  return Math.min(MAX_RETRY_DELAY_MS, Math.round(base * jitter));
}

function isRetryable(error: unknown): boolean {
  const status = (error as UploadError | undefined)?.status;
  return typeof status !== 'number' || status === 408 || status === 425 || status === 429 || status >= 500;
}

function waitOrOnline(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      globalThis.clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      globalThis.window?.removeEventListener?.('online', onOnline);
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const onOnline = () => {
      cleanup();
      resolve();
    };
    const timer = globalThis.setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
    globalThis.window?.addEventListener?.('online', onOnline, { once: true });
  });
}

/**
 * Drains the durable IndexedDB queue until empty or cancelled.
 * Under weak-network backlog (> 3 queued segments), switches to Live-First (newest segment
 * prioritized) so live captions stay current instead of suffering head-of-line blocking;
 * older backlog segments continue draining right after or are repaired by the sealer.
 */
export async function drainDiscussionSegmentUploadQueue<TSegment>(
  target: DiscussionSegmentUploadTarget,
  deps: DiscussionSegmentUploadQueueDeps<TSegment>,
  signal: AbortSignal,
  options?: { liveFirst?: boolean },
): Promise<void> {
  let attempt = 0;
  while (!signal.aborted) {
    const pending = await deps.list(target.draftId);
    deps.onPendingCount?.(pending.length);
    if (pending.length === 0) return;
    const segment = options?.liveFirst && pending.length > LIVE_FIRST_BACKLOG_THRESHOLD
      ? pending[pending.length - 1]
      : pending[0];
    try {
      const transcript = await deps.upload(target.discussionId, segment);
      await deps.remove(target.draftId, segment);
      deps.onTranscript?.(transcript);
      attempt = 0;
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error;
      if (!isRetryable(error)) throw error;
      await waitOrOnline(retryDelay(error, attempt), signal);
      attempt += 1;
    }
  }
}
