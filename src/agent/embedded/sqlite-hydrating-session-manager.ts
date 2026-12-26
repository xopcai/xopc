import type { SessionManager } from '@earendil-works/pi-coding-agent';

import { hydrateInMemorySessionManager } from '../../brain/transcript-hydrator.js';
import {
  ensureSessionRecord,
  loadTranscriptRowsForSession,
  requireXopcDatabase,
} from '../../storage/sqlite/index.js';

/**
 * Open an in-memory pi SessionManager hydrated from the SQLite transcript.
 * File persistence is disabled; writes flow through the tool-result guard into SQLite.
 */
export function openSqliteHydratingSessionManager(params: {
  conversationId: string;
  transcriptId: string;
  cwd: string;
}): SessionManager {
  requireXopcDatabase();

  ensureSessionRecord(params.conversationId, params.cwd);
  const rows = loadTranscriptRowsForSession(params.conversationId);
  return hydrateInMemorySessionManager({
    transcriptId: params.transcriptId,
    cwd: params.cwd,
    rows,
  });
}
