import { DISCUSSION_CHUNK_MAX_BYTES, type DiscussionRecordingJob } from '@xopcai/gateway-contract';

import { sealRecording, getRecordingJob, getDiscussion, getRecordingChunks, uploadRecordingChunk } from './discussion-api';
import {
  deleteDiscussionDraft,
  getDiscussionDraftChunk,
  saveDiscussionDraft,
  saveDiscussionDraftChunk,
} from './discussion-draft-store';
import type { DiscussionDraft } from './discussion-types';
import type { RecordingSyncStage } from './recording-status';

const CHUNK_UPLOAD_MAX_ATTEMPTS = 5;
const CHUNK_UPLOAD_MAX_CONCURRENCY = 3;
const CHUNK_RETRY_CAP_MS = 15_000;

/** In-memory incremental upload cursor + SHA-256 cache per (draftId, discussionId) to keep background sync O(1). */
const uploadSessionCache = new Map<string, { uploadedThrough: number; hashes: Map<number, string> }>();

type HttpError = Error & { status?: number; retryAfterMs?: number };

async function checksum(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}

function isRetryableChunkError(error: unknown): boolean {
  const status = (error as HttpError | undefined)?.status;
  if (typeof status === 'number') {
    return status === 408 || status === 425 || status === 429 || status >= 500;
  }
  return true;
}

function chunkRetryDelayMs(error: unknown, attempt: number): number {
  const requested = (error as HttpError | undefined)?.retryAfterMs;
  if (typeof requested === 'number' && Number.isFinite(requested) && requested >= 0) {
    return Math.min(CHUNK_RETRY_CAP_MS, requested);
  }
  const base = 800 * 2 ** Math.min(attempt, 4);
  const jitter = 0.75 + Math.random() * 0.5;
  return Math.min(CHUNK_RETRY_CAP_MS, Math.round(base * jitter));
}

function waitOrOnline(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const onOnline = () => {
      globalThis.clearTimeout(timer);
      resolve();
    };
    const timer = globalThis.setTimeout(() => {
      globalThis.window?.removeEventListener?.('online', onOnline);
      resolve();
    }, ms);
    globalThis.window?.addEventListener?.('online', onOnline, { once: true });
  });
}

async function waitForRecording(id: string, initial: DiscussionRecordingJob) {
  let job = initial;
  const deadline = performance.now() + 5 * 60_000;
  while (job.state === 'queued' || job.state === 'running') {
    if (performance.now() >= deadline) throw new Error('Recording is still processing. Your draft is saved; retry to check its result.');
    await new Promise(resolve => setTimeout(resolve, 1_000));
    job = await getRecordingJob(id);
  }
  if (job.state !== 'completed') throw new Error(job.error ?? 'Recording processing was cancelled');
  return getDiscussion(id);
}

/**
 * Incrementally upload persisted chunks with per-chunk retry and adaptive concurrency.
 * Avoids O(N^2) re-reading/re-hashing during live background sync by advancing uploadedThroughChunk.
 */
export async function uploadDraftRecording(
  draft: DiscussionDraft,
  id: string,
  onProgress: (percent: number) => void,
  complete = true,
  onStage?: (stage: RecordingSyncStage) => void,
) {
  onStage?.('uploading');
  if (complete) {
    const detail = await getDiscussion(id);
    if (detail.discussion.audioDeletedAt) throw new Error('Original recording was deleted');
    if (detail.discussion.audioAttachmentId) { onStage?.('available'); return detail; }
    if (detail.recordingJob?.state === 'queued' || detail.recordingJob?.state === 'running') {
      onStage?.('verifying');
      const result = await waitForRecording(id, detail.recordingJob);
      if (!result.discussion.audioAttachmentId || result.discussion.audioDeletedAt) throw new Error('Original audio attachment is not confirmed');
      onStage?.('available'); return result;
    }
  }

  const cacheKey = `${draft.id}:${id}`;
  let session = uploadSessionCache.get(cacheKey);
  if (!session) {
    session = { uploadedThrough: draft.uploadedThroughChunk ?? -1, hashes: new Map() };
    uploadSessionCache.set(cacheKey, session);
  }

  // Background ticks skip already-confirmed prefix (O(1) incremental);
  // final completion always verifies the full server chunk table to guarantee zero gaps.
  const startIndex = !complete && session.uploadedThrough >= 0
    ? Math.min(draft.chunkCount, session.uploadedThrough + 1)
    : 0;

  if (startIndex >= draft.chunkCount && !complete) {
    onProgress(100);
    onStage?.('pending');
    return;
  }

  const existing = new Map((await getRecordingChunks(id)).map((chunk) => [chunk.sequence, chunk]));
  const indices: number[] = [];
  for (let index = startIndex; index < draft.chunkCount; index += 1) {
    indices.push(index);
  }

  let completedCount = startIndex;
  let maxContiguousUploaded = startIndex - 1;
  const uploadedSet = new Set<number>();
  let concurrency = complete ? CHUNK_UPLOAD_MAX_CONCURRENCY : 2;
  let consecutiveSuccesses = 0;
  let nextPos = 0;
  let fatalError: unknown;

  const advanceContiguousCursor = () => {
    while (uploadedSet.has(maxContiguousUploaded + 1)) {
      maxContiguousUploaded += 1;
    }
  };

  const uploadIndex = async (index: number): Promise<void> => {
    const chunk = await getDiscussionDraftChunk(draft.id, index);
    if (!chunk) throw new Error(`Missing local recording chunk ${index}`);
    if (chunk.blob.size > DISCUSSION_CHUNK_MAX_BYTES) throw new Error('Recording chunk exceeds the supported size');
    let sha256 = chunk.sha256 ?? session.hashes.get(index);
    if (!sha256) {
      sha256 = await checksum(chunk.blob);
      session.hashes.set(index, sha256);
    }
    if (existing.has(index) && existing.get(index)!.sha256 !== sha256) {
      throw new Error('Stored recording differs from this draft');
    }
    if (!existing.has(index)) {
      let attempt = 0;
      while (true) {
        try {
          await uploadRecordingChunk(id, index, chunk.blob, sha256);
          consecutiveSuccesses += 1;
          if (consecutiveSuccesses >= 4 && concurrency < CHUNK_UPLOAD_MAX_CONCURRENCY) {
            concurrency += 1;
            consecutiveSuccesses = 0;
          }
          break;
        } catch (error) {
          consecutiveSuccesses = 0;
          if (!isRetryableChunkError(error) || attempt + 1 >= CHUNK_UPLOAD_MAX_ATTEMPTS) {
            throw error;
          }
          if (concurrency > 1) concurrency = 1;
          await waitOrOnline(chunkRetryDelayMs(error, attempt));
          attempt += 1;
        }
      }
    }
    uploadedSet.add(index);
    completedCount += 1;
    advanceContiguousCursor();
    onProgress(Math.round((completedCount / Math.max(1, draft.chunkCount)) * 100));
  };

  const inFlight = new Set<Promise<void>>();
  const schedule = () => {
    while (!fatalError && nextPos < indices.length && inFlight.size < concurrency) {
      const idx = indices[nextPos++];
      const task = uploadIndex(idx)
        .catch((error) => { fatalError ??= error; })
        .finally(() => { inFlight.delete(task); });
      inFlight.add(task);
    }
  };
  schedule();
  while (inFlight.size > 0) {
    await Promise.race(inFlight);
    schedule();
  }
  if (maxContiguousUploaded > session.uploadedThrough) {
    session.uploadedThrough = maxContiguousUploaded;
  }
  if (fatalError) throw fatalError;

  if (complete) {
    uploadSessionCache.delete(cacheKey);
    onStage?.('verifying');
    await saveDiscussionDraft({
      ...draft,
      serverDiscussionId: id,
      sealRequested: true,
    });
    const job = await sealRecording(id, {
      lastSequence: draft.lastSequence,
      chunkCount: draft.chunkCount,
      ...(draft.epochs && (draft.epochs.length > 1 || draft.fileName) ? { epochs: draft.epochs } : {}),
      ...(draft.deferredGaps?.length ? { deferredGaps: draft.deferredGaps } : {}),
      mimeType: draft.mimeType,
      fileName: draft.fileName ?? `meeting-${draft.startedAt}.${draft.mimeType.includes('mp4') ? 'm4a' : draft.mimeType.includes('ogg') ? 'ogg' : 'webm'}`,
    });
    const result = await waitForRecording(id, job);
    if (!result.discussion.audioAttachmentId || result.discussion.audioDeletedAt) throw new Error('Original audio attachment is not confirmed');
    onStage?.('available'); return result;
  }
  onStage?.('pending');
}

export async function persistMeetingImport(file: File, id: string): Promise<DiscussionDraft> {
  const estimate = await navigator.storage?.estimate?.();
  if (estimate?.quota && estimate.usage !== undefined && estimate.quota - estimate.usage < file.size * 1.1) throw new Error('Not enough local storage to safely import this recording');
  const mimeTypes: Record<string, string> = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'audio/mp4', ogg: 'audio/ogg', webm: 'audio/webm' };
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  const reportedType = file.type.toLowerCase().split(';')[0];
  const mimeType = mimeTypes[extension] ?? (reportedType === 'audio/x-wav' ? 'audio/wav' : reportedType);
  if (!Object.values(mimeTypes).includes(mimeType)) throw new Error('Unsupported audio format');
  const startedAt = Date.now();
  const draft: DiscussionDraft = {
    id, mimeType, fileName: file.name, startedAt, updatedAt: startedAt, durationMs: 0,
    epochs: [{ firstChunk: 0, startedAt, mimeType }], chunkCount: 0, lastSequence: -1, state: 'stopped',
  };
  try {
    for (let start = 0; start < file.size; start += DISCUSSION_CHUNK_MAX_BYTES) {
      await saveDiscussionDraftChunk({ draftId: id, index: draft.chunkCount, blob: file.slice(start, start + DISCUSSION_CHUNK_MAX_BYTES), createdAt: Date.now() });
      draft.chunkCount += 1;
    }
    await saveDiscussionDraft(draft);
    return draft;
  } catch (error) {
    await deleteDiscussionDraft(id);
    throw error;
  }
}
