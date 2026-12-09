import { DurableState } from '../storage/sqlite/durable-state.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { readCurrentTranscriptId } from '../storage/sqlite/session-instance-repository.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';

type BrowserOutcome = {
  transcriptId: string;
  runId: string;
  browserSessionId: string;
  url: string;
  outcome: 'completed' | 'stopped' | 'incomplete';
};

const outcomes = new DurableState<BrowserOutcome>('browser.latest-outcome');

export function saveBrowserOutcome(conversationId: string, result: Omit<BrowserOutcome, 'transcriptId'>): void {
  if (!isXopcDatabaseOpen()) return;
  const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId);
  if (!transcriptId) return;
  const current = outcomes.get(conversationId);
  if (current?.transcriptId === transcriptId && current.runId === result.runId && current.outcome === 'stopped') return;
  const origin = URL.parse(result.url)?.origin;
  outcomes.set(conversationId, { ...result, transcriptId, url: origin && origin !== 'null' ? origin : '' });
}

export function latestBrowserOutcome(conversationId: string) {
  if (!isXopcDatabaseOpen()) return undefined;
  const result = outcomes.get(conversationId);
  if (!result || readCurrentTranscriptId(getSqliteDatabase(), conversationId) !== result.transcriptId) return undefined;
  return {
    available: false, mode: 'managed', status: 'ended', browserSessionId: result.browserSessionId,
    runId: result.runId, url: result.url, outcome: result.outcome, stopped: result.outcome === 'stopped',
  } as const;
}
