import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveStateDir } from '../config/paths.js';
import { DurableState } from '../storage/sqlite/durable-state.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { readCurrentTranscriptId } from '../storage/sqlite/session-instance-repository.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';

type BrowserOutcome = {
  transcriptId: string;
  runId: string;
  browserSessionId: string;
  url: string;
  title?: string;
  outcome: 'completed' | 'stopped' | 'incomplete';
};

type StoredOutcomeThumbnailMeta = {
  conversationId: string;
  transcriptId: string;
  runId: string;
  fileName: string;
  savedAt: number;
};

type CachedOutcomeThumbnail = {
  transcriptId: string;
  bytes: Uint8Array;
};

const MAX_OUTCOME_THUMBNAILS = 120;
const MAX_CACHED_THUMBNAILS = 24;
export const MAX_OUTCOME_THUMBNAIL_BYTES = 512 * 1024;

const outcomes = new DurableState<BrowserOutcome>('browser.latest-outcome');
const outcomeThumbnailMeta = new DurableState<StoredOutcomeThumbnailMeta>('browser.outcome-thumbnails');
const outcomeThumbnailCache = new Map<string, CachedOutcomeThumbnail>();

function thumbnailKey(conversationId: string, runId: string): string {
  return `${conversationId}:${runId}`;
}

function thumbnailDir(): string {
  return join(resolveStateDir(), 'browser-thumbnails');
}

function thumbnailFileName(conversationId: string, runId: string): string {
  const digest = createHash('sha256').update(`${conversationId}\0${runId}`).digest('hex').slice(0, 32);
  return `${digest}.jpg`;
}

function unlinkQuietly(fileName: string): void {
  try {
    const filePath = join(thumbnailDir(), fileName);
    if (existsSync(filePath)) unlinkSync(filePath);
  } catch {
    // Best-effort cleanup of evicted or stale thumbnails.
  }
}

function cachePut(key: string, entry: CachedOutcomeThumbnail): void {
  outcomeThumbnailCache.delete(key);
  outcomeThumbnailCache.set(key, entry);
  while (outcomeThumbnailCache.size > MAX_CACHED_THUMBNAILS) {
    const oldest = outcomeThumbnailCache.keys().next().value;
    if (oldest === undefined) break;
    outcomeThumbnailCache.delete(oldest);
  }
}

function deleteThumbnailEntry(key: string, fileName?: string): void {
  outcomeThumbnailCache.delete(key);
  const existing = fileName ? { fileName } : (isXopcDatabaseOpen() ? outcomeThumbnailMeta.get(key) : undefined);
  if (isXopcDatabaseOpen()) {
    outcomeThumbnailMeta.delete(key);
  }
  if (existing?.fileName) {
    unlinkQuietly(existing.fileName);
  }
}

function evictExcessThumbnails(): void {
  if (!isXopcDatabaseOpen()) return;
  const entries = outcomeThumbnailMeta.entries();
  if (entries.length <= MAX_OUTCOME_THUMBNAILS) return;
  entries.sort((a, b) => a[1].savedAt - b[1].savedAt);
  const excess = entries.length - MAX_OUTCOME_THUMBNAILS;
  for (let i = 0; i < excess; i += 1) {
    const [key, meta] = entries[i]!;
    deleteThumbnailEntry(key, meta.fileName);
  }
}

function persistThumbnail(conversationId: string, transcriptId: string, runId: string, bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_OUTCOME_THUMBNAIL_BYTES) return false;
  const key = thumbnailKey(conversationId, runId);
  const fileName = thumbnailFileName(conversationId, runId);
  try {
    const dir = thumbnailDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, fileName), bytes);
  } catch {
    // Fall back to in-memory cache if state dir is read-only.
  }
  outcomeThumbnailMeta.set(key, {
    conversationId,
    transcriptId,
    runId,
    fileName,
    savedAt: Date.now(),
  });
  cachePut(key, { transcriptId, bytes });
  evictExcessThumbnails();
  return true;
}

export function clearBrowserOutcomeThumbnail(conversationId: string): void {
  const prefix = `${conversationId}:`;
  for (const key of [...outcomeThumbnailCache.keys()]) {
    if (key.startsWith(prefix)) outcomeThumbnailCache.delete(key);
  }
  if (!isXopcDatabaseOpen()) return;
  for (const [key, meta] of outcomeThumbnailMeta.entries()) {
    if (meta.conversationId === conversationId || key.startsWith(prefix)) {
      deleteThumbnailEntry(key, meta.fileName);
    }
  }
}

export function saveBrowserOutcomeThumbnail(
  conversationId: string,
  runId: string,
  bytes: Uint8Array,
): boolean {
  if (!isXopcDatabaseOpen() || !runId) return false;
  const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId);
  if (!transcriptId) return false;
  const current = outcomes.get(conversationId);
  if (current?.transcriptId === transcriptId && current.runId === runId && current.outcome !== 'completed') {
    return false;
  }
  return persistThumbnail(conversationId, transcriptId, runId, bytes);
}

export function getBrowserOutcomeThumbnail(conversationId: string, runId?: string): Uint8Array | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId);
  if (!transcriptId) return undefined;
  const effectiveRunId = runId || (() => {
    const latest = outcomes.get(conversationId);
    return latest && latest.transcriptId === transcriptId ? latest.runId : undefined;
  })();
  if (!effectiveRunId) return undefined;
  const key = thumbnailKey(conversationId, effectiveRunId);
  const cached = outcomeThumbnailCache.get(key);
  if (cached) {
    if (cached.transcriptId !== transcriptId) {
      outcomeThumbnailCache.delete(key);
    } else {
      return cached.bytes;
    }
  }
  const meta = outcomeThumbnailMeta.get(key);
  if (!meta) return undefined;
  if (meta.transcriptId !== transcriptId) {
    deleteThumbnailEntry(key, meta.fileName);
    return undefined;
  }
  try {
    const filePath = join(thumbnailDir(), meta.fileName);
    if (!existsSync(filePath)) {
      outcomeThumbnailMeta.delete(key);
      return undefined;
    }
    const bytes = Uint8Array.from(readFileSync(filePath));
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_OUTCOME_THUMBNAIL_BYTES) {
      deleteThumbnailEntry(key, meta.fileName);
      return undefined;
    }
    cachePut(key, { transcriptId, bytes });
    return bytes;
  } catch {
    return undefined;
  }
}

export function saveBrowserOutcome(
  conversationId: string,
  result: Omit<BrowserOutcome, 'transcriptId'> & { thumbnail?: Uint8Array },
): void {
  if (!isXopcDatabaseOpen()) return;
  const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId);
  if (!transcriptId) return;
  const current = outcomes.get(conversationId);
  if (current?.transcriptId === transcriptId && current.runId === result.runId && current.outcome === 'stopped') return;
  const origin = URL.parse(result.url)?.origin;
  const { thumbnail, ...rest } = result;
  outcomes.set(conversationId, { ...rest, transcriptId, url: origin && origin !== 'null' ? origin : '' });
  if (result.outcome === 'completed' && thumbnail && thumbnail.byteLength > 0 && thumbnail.byteLength <= MAX_OUTCOME_THUMBNAIL_BYTES) {
    persistThumbnail(conversationId, transcriptId, result.runId, thumbnail);
  } else if (result.outcome !== 'completed') {
    deleteThumbnailEntry(thumbnailKey(conversationId, result.runId));
  }
}

export function latestBrowserOutcome(conversationId: string) {
  if (!isXopcDatabaseOpen()) return undefined;
  const result = outcomes.get(conversationId);
  if (!result || readCurrentTranscriptId(getSqliteDatabase(), conversationId) !== result.transcriptId) return undefined;
  const hasThumbnail = Boolean(getBrowserOutcomeThumbnail(conversationId, result.runId));
  return {
    available: false,
    mode: 'managed',
    status: 'ended',
    browserSessionId: result.browserSessionId,
    runId: result.runId,
    url: result.url,
    ...(result.title ? { title: result.title } : {}),
    outcome: result.outcome,
    stopped: result.outcome === 'stopped',
    ...(hasThumbnail ? { hasThumbnail: true } : {}),
  } as const;
}
