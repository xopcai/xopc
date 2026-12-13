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

type StoredOutcomeThumbnail = {
  transcriptId: string;
  runId: string;
  bytes: Uint8Array;
};

const MAX_OUTCOME_THUMBNAILS = 24;
const MAX_THUMBNAIL_BYTES = 180 * 1024;

const outcomes = new DurableState<BrowserOutcome>('browser.latest-outcome');
const outcomeThumbnails = new Map<string, StoredOutcomeThumbnail>();

function storeOutcomeThumbnail(conversationId: string, entry: StoredOutcomeThumbnail): void {
  if (entry.bytes.byteLength === 0 || entry.bytes.byteLength > MAX_THUMBNAIL_BYTES) return;
  outcomeThumbnails.delete(conversationId);
  outcomeThumbnails.set(conversationId, entry);
  while (outcomeThumbnails.size > MAX_OUTCOME_THUMBNAILS) {
    const oldest = outcomeThumbnails.keys().next().value;
    if (oldest === undefined) break;
    outcomeThumbnails.delete(oldest);
  }
}

export function clearBrowserOutcomeThumbnail(conversationId: string): void {
  outcomeThumbnails.delete(conversationId);
}

export function getBrowserOutcomeThumbnail(conversationId: string, runId?: string): Uint8Array | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const cached = outcomeThumbnails.get(conversationId);
  if (!cached) return undefined;
  if (readCurrentTranscriptId(getSqliteDatabase(), conversationId) !== cached.transcriptId) {
    outcomeThumbnails.delete(conversationId);
    return undefined;
  }
  if (runId && cached.runId !== runId) return undefined;
  return cached.bytes;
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
  if (result.outcome === 'completed' && thumbnail && thumbnail.byteLength > 0 && thumbnail.byteLength <= MAX_THUMBNAIL_BYTES) {
    storeOutcomeThumbnail(conversationId, { transcriptId, runId: result.runId, bytes: thumbnail });
  } else {
    outcomeThumbnails.delete(conversationId);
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
