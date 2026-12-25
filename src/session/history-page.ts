import {
  getTranscriptSyncState,
  listTaskUpdateRunIds,
  listTaskUpdateTriggers,
  loadTranscriptDeltaMessages,
  paginateTranscriptMessages,
} from '../storage/sqlite/index.js';
import { transcriptRowsToClientHistory } from './client-history.js';
import { compactHistory } from './compact-history.js';
import type { TranscriptStoredRow } from './session-context-for-llm.js';
import type { Message, SessionDetail, SessionMetadata } from './types.js';

const COMPACT_HISTORY_MAX_RAW_ROWS = 400;
const COMPACT_HISTORY_MAX_BYTES = 1_500_000;

export type HistorySyncMode = 'snapshot' | 'delta' | 'unchanged';

export interface ParsedSyncToken {
  transcriptId: string;
  revision: number;
  count: number;
  bytes: number;
  reactionStamp: string;
}

export function formatHistorySyncToken(state: {
  transcriptId: string;
  revision: number;
  count: number;
  bytes: number;
  reactionStamp: string;
}): string {
  return `v1:${state.transcriptId}:${state.revision}:${state.count}:${state.bytes}:${state.reactionStamp}`;
}

export function parseHistorySyncToken(raw: string | undefined): ParsedSyncToken | null {
  if (!raw || raw.length > 256 || !raw.startsWith('v1:')) return null;
  const parts = raw.split(':');
  if (parts.length !== 6) return null;
  const [, transcriptId, revRaw, countRaw, bytesRaw, reactionStamp] = parts;
  if (!transcriptId || !reactionStamp) return null;
  const revision = Number(revRaw);
  const count = Number(countRaw);
  const bytes = Number(bytesRaw);
  if (!Number.isSafeInteger(revision) || revision < 0
    || !Number.isSafeInteger(count) || count < 0
    || !Number.isSafeInteger(bytes) || bytes < 0) return null;
  return { transcriptId, revision, count, bytes, reactionStamp };
}

export interface ContextHistoryPageResult {
  session: SessionDetail;
  pagination: {
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
    before?: string;
    nextBeforeCursor?: string;
    revision?: number;
    syncMode?: HistorySyncMode;
    syncToken?: string;
  };
}

/**
 * Pure read-only context/compact history paginator with delta-sync token support
 * and binary-search payload byte budgeting.
 */
export async function loadContextHistoryPage(params: {
  key: string;
  metadata: SessionMetadata;
  limit: number;
  offset: number;
  parsedBefore?: number;
  compact?: boolean;
  alignTailToUser?: boolean;
  syncToken?: string;
  includeTranscriptRows?: boolean;
  loadTranscriptRows: (key: string) => Promise<TranscriptStoredRow[]>;
}): Promise<ContextHistoryPageResult> {
  const { key, metadata, limit, offset, parsedBefore } = params;
  const hasBeforeCursor = parsedBefore !== undefined;
  const startsNewBubbleTurnIds = listTaskUpdateRunIds(key);
  const taskUpdateTriggers = listTaskUpdateTriggers(key);
  const isAssistant = metadata.customData?.assistant === true;
  const projectPage = (rows: TranscriptStoredRow[], rowNumberOffset: number) => {
    const history = transcriptRowsToClientHistory(rows, {
      rowNumberOffset,
      startsNewBubbleTurnIds,
      taskUpdateTriggers,
    });
    return params.compact ? compactHistory(history, isAssistant) : history;
  };

  const canDeltaSync = params.compact === true && !hasBeforeCursor && offset === 0;
  const parsedToken = canDeltaSync ? parseHistorySyncToken(params.syncToken) : null;
  const syncState = canDeltaSync
    ? getTranscriptSyncState(key, {
        includeContext: true,
        upToSeq: parsedToken?.revision,
      })
    : null;
  const currentSyncToken = syncState ? formatHistorySyncToken(syncState) : undefined;

  if (
    canDeltaSync &&
    parsedToken &&
    syncState &&
    parsedToken.transcriptId === syncState.transcriptId &&
    parsedToken.count === syncState.prefixCount &&
    parsedToken.bytes === syncState.prefixBytes &&
    parsedToken.reactionStamp === syncState.reactionStamp
  ) {
    if (parsedToken.revision === syncState.revision) {
      return {
        session: {
          ...metadata,
          messages: [],
          ...(params.includeTranscriptRows ? { transcriptRows: await params.loadTranscriptRows(key) } : {}),
        },
        pagination: {
          total: syncState.count,
          limit,
          offset,
          hasMore: false,
          revision: syncState.revision,
          syncMode: 'unchanged',
          syncToken: currentSyncToken,
        },
      };
    }

    if (syncState.revision > parsedToken.revision) {
      const delta = loadTranscriptDeltaMessages(key, {
        afterSeq: parsedToken.revision,
        maxRows: COMPACT_HISTORY_MAX_RAW_ROWS,
        includeContext: true,
        excludeVoiceConversation: true,
      });
      if (delta.status === 'ok') {
        const deltaMessages = projectPage(delta.rows, delta.visiblePrefixCount);
        if (Buffer.byteLength(JSON.stringify(deltaMessages), 'utf8') <= COMPACT_HISTORY_MAX_BYTES) {
          return {
            session: {
              ...metadata,
              messages: deltaMessages as unknown as Message[],
              ...(params.includeTranscriptRows ? { transcriptRows: await params.loadTranscriptRows(key) } : {}),
            },
            pagination: {
              total: delta.total,
              limit,
              offset,
              hasMore: false,
              revision: delta.revision,
              syncMode: 'delta',
              syncToken: currentSyncToken,
            },
          };
        }
      }
    }
  }

  const alignTailToUser = params.alignTailToUser === true && !params.compact && !hasBeforeCursor && offset === 0;
  const page = paginateTranscriptMessages(key, {
    limit,
    offset: hasBeforeCursor ? undefined : offset,
    beforeIndex: hasBeforeCursor ? parsedBefore : undefined,
    includeContext: true,
    excludeVoiceConversation: true,
    userTurns: params.compact,
    alignTailToUser,
    maxRows: params.compact ? COMPACT_HISTORY_MAX_RAW_ROWS : (alignTailToUser ? 250 : undefined),
    skipLlmMessages: true,
  });
  const endIndex = hasBeforeCursor
    ? Math.min(page.total, Math.max(0, parsedBefore!))
    : Math.max(0, page.total - offset);
  let startIndex = Math.max(0, endIndex - page.rows.length);
  let messages = projectPage(page.rows, startIndex);
  if (
    params.compact &&
    page.rows.length > 1 &&
    Buffer.byteLength(JSON.stringify(messages), 'utf8') > COMPACT_HISTORY_MAX_BYTES
  ) {
    let low = 1;
    let high = page.rows.length - 1;
    let bestTrim = high;
    let bestMessages = projectPage(page.rows.slice(high), startIndex + high);
    while (low <= high) {
      const mid = (low + high) >> 1;
      const candidate = projectPage(page.rows.slice(mid), startIndex + mid);
      if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= COMPACT_HISTORY_MAX_BYTES) {
        bestTrim = mid;
        bestMessages = candidate;
        high = mid - 1;
      } else {
        low = mid + 1;
      }
    }
    startIndex += bestTrim;
    messages = bestMessages;
  }
  const session: SessionDetail = {
    ...metadata,
    messages: messages as unknown as Message[],
    ...(params.includeTranscriptRows ? { transcriptRows: await params.loadTranscriptRows(key) } : {}),
  };
  const nextBeforeCursor = startIndex > 0 ? String(startIndex) : undefined;
  return {
    session,
    pagination: {
      total: page.total,
      limit,
      offset,
      hasMore: startIndex > 0,
      ...(hasBeforeCursor ? { before: String(endIndex) } : {}),
      ...(nextBeforeCursor ? { nextBeforeCursor } : {}),
      revision: page.revision,
      ...(canDeltaSync ? { syncMode: 'snapshot' as const, ...(currentSyncToken ? { syncToken: currentSyncToken } : {}) } : {}),
    },
  };
}
