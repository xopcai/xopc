import {
  computeTurnCheckpointDiff,
  hasTurnCheckpoint,
  restoreTurnCheckpoint,
  type TurnCheckpointDiff,
} from '../agent/external/checkpoint.js';
import { evictEmbeddedSessionRunner } from '../agent/embedded/session-runner.js';
import { deleteMediaUrisNoLongerReferenced } from '../media/session-references.js';
import type { SessionIndex } from '../session/index.js';
import {
  isRuntimeOnlyTranscriptMessage,
  isTranscriptCompactionEntry,
  isTranscriptCustomMessageEntry,
  type TranscriptStoredRow,
} from '../session/session-context-for-llm.js';
import { stripRuntimeContextFromUserMessage } from '../session/user-message-display.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { DurableState } from '../storage/sqlite/durable-state.js';
import { loadTranscriptRowsForSession } from '../storage/sqlite/transcript-repository.js';

export type TuiRewindMode = 'both' | 'conversation' | 'workspace';

export interface TuiTurnCheckpointRecord {
  turnId: string;
  userRoundIndex: number;
  promptPreview?: string;
  createdAt: number;
  hasBefore: boolean;
  hasAfter: boolean;
}

export interface TuiRewindCheckpoint {
  userRoundIndex: number;
  turnNumber: number;
  rowNumber: number;
  prompt: string;
  preview: string;
  timestamp?: number;
  turnId?: string;
  hasWorkspaceCheckpoint: boolean;
  filesChanged?: number;
}

export interface TuiRewindResult {
  rewoundConversation: boolean;
  restoredWorkspace: boolean;
  filesChanged: number;
  removedMessages: number;
  restoredPrompt?: string;
  turnNumber?: number;
}

const CHECKPOINT_NAMESPACE = 'tui-turn-checkpoints';
const CHECKPOINT_KEY = 'records';
const MAX_CHECKPOINT_RECORDS = 100;

function checkpointStore(conversationId: string): DurableState<TuiTurnCheckpointRecord[]> {
  return new DurableState<TuiTurnCheckpointRecord[]>(CHECKPOINT_NAMESPACE, conversationId);
}

function isVisibleUserRow(row: TranscriptStoredRow): boolean {
  if (isTranscriptCustomMessageEntry(row)) {
    return row.display !== false;
  }
  return (row as { role?: unknown }).role === 'user';
}

function extractRowText(row: TranscriptStoredRow): string {
  const raw = (row as { content?: unknown }).content;
  let text = '';
  if (typeof raw === 'string') {
    text = raw;
  } else if (Array.isArray(raw)) {
    text = raw
      .map((part) => (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text'
        ? String((part as { text?: unknown }).text ?? '')
        : ''))
      .filter(Boolean)
      .join('\n');
  }
  return stripRuntimeContextFromUserMessage(text).trim();
}

export function countCanonicalUserRounds(conversationId: string): number {
  if (!conversationId.trim() || !isXopcDatabaseOpen()) return 0;
  const rows = loadTranscriptRowsForSession(conversationId);
  let count = 0;
  for (const row of rows) {
    if (isTranscriptCompactionEntry(row) || isRuntimeOnlyTranscriptMessage(row)) continue;
    if (isVisibleUserRow(row)) count += 1;
  }
  return count;
}

/** Record a turn's Git checkpoint association for fast `/rewind` discovery. */
export function recordTurnCheckpointIndex(
  conversationId: string,
  record: TuiTurnCheckpointRecord,
): void {
  if (!conversationId.trim() || !isXopcDatabaseOpen()) return;
  checkpointStore(conversationId).update(CHECKPOINT_KEY, (existing) => {
    const list = Array.isArray(existing) ? existing.filter((item) => item.turnId !== record.turnId) : [];
    list.push(record);
    const trimmed = list.slice(-MAX_CHECKPOINT_RECORDS);
    return { value: trimmed, result: undefined };
  });
}

function pruneCheckpointIndexAfterRewind(conversationId: string, maxUserRoundIndex: number): void {
  if (!conversationId.trim() || !isXopcDatabaseOpen()) return;
  checkpointStore(conversationId).update(CHECKPOINT_KEY, (existing) => {
    if (!Array.isArray(existing)) return { value: undefined, result: undefined };
    const kept = existing.filter((item) => item.userRoundIndex < maxUserRoundIndex);
    return { value: kept.length ? kept : undefined, result: undefined };
  });
}

function readCheckpointIndex(conversationId: string): TuiTurnCheckpointRecord[] {
  if (!conversationId.trim() || !isXopcDatabaseOpen()) return [];
  const list = checkpointStore(conversationId).get(CHECKPOINT_KEY);
  return Array.isArray(list) ? list : [];
}

/**
 * List rewindable user turns in a conversation along with workspace Git checkpoint availability.
 */
export async function listTuiCheckpoints(
  conversationId: string,
  workspace: string | undefined,
): Promise<TuiRewindCheckpoint[]> {
  if (!conversationId.trim() || !isXopcDatabaseOpen()) return [];
  const rows = loadTranscriptRowsForSession(conversationId);
  const indexed = readCheckpointIndex(conversationId);
  const byRound = new Map<number, TuiTurnCheckpointRecord>();
  for (const record of indexed) {
    byRound.set(record.userRoundIndex, record);
  }

  const turns: Array<{
    userRoundIndex: number;
    turnNumber: number;
    rowNumber: number;
    prompt: string;
    preview: string;
    timestamp?: number;
    turnId?: string;
  }> = [];

  let userRoundIndex = 0;
  let rawRowNumber = 0;
  for (const row of rows) {
    rawRowNumber += 1;
    if (isTranscriptCompactionEntry(row) || isRuntimeOnlyTranscriptMessage(row)) continue;
    if (!isVisibleUserRow(row)) continue;
    const prompt = extractRowText(row);
    const preview = prompt.replace(/\s+/g, ' ').slice(0, 96) || '(empty message)';
    const ts = typeof (row as { timestamp?: unknown }).timestamp === 'number'
      ? (row as { timestamp: number }).timestamp
      : undefined;
    const metadata = (row as { metadata?: { turnId?: unknown; runId?: unknown } }).metadata;
    const explicitTurnId = typeof metadata?.turnId === 'string'
      ? metadata.turnId
      : typeof metadata?.runId === 'string'
        ? metadata.runId
        : undefined;
    const indexedTurnId = byRound.get(userRoundIndex)?.turnId;
    turns.push({
      userRoundIndex,
      turnNumber: userRoundIndex + 1,
      rowNumber: rawRowNumber,
      prompt,
      preview,
      timestamp: ts,
      turnId: explicitTurnId ?? indexedTurnId,
    });
    userRoundIndex += 1;
  }

  const PROBE_CONCURRENCY = 6;
  const checkpoints: TuiRewindCheckpoint[] = new Array(turns.length);
  for (let start = 0; start < turns.length; start += PROBE_CONCURRENCY) {
    const slice = turns.slice(start, start + PROBE_CONCURRENCY);
    const results = await Promise.all(slice.map(async (turn): Promise<TuiRewindCheckpoint> => {
      let hasWorkspaceCheckpoint = false;
      let filesChanged: number | undefined;
      if (workspace && turn.turnId) {
        const availability = await hasTurnCheckpoint({
          cwd: workspace,
          conversationId,
          turnId: turn.turnId,
        }).catch(() => ({ hasBefore: false, hasAfter: false }));
        hasWorkspaceCheckpoint = availability.hasBefore && availability.hasAfter;
        if (hasWorkspaceCheckpoint) {
          const diff = await computeTurnCheckpointDiff({
            cwd: workspace,
            conversationId,
            turnId: turn.turnId,
            maxDiffChars: 4096,
          }).catch(() => null);
          if (diff) filesChanged = diff.files.length;
        }
      }
      return {
        ...turn,
        hasWorkspaceCheckpoint,
        ...(filesChanged !== undefined ? { filesChanged } : {}),
      };
    }));
    for (let offset = 0; offset < results.length; offset += 1) {
      checkpoints[start + offset] = results[offset]!;
    }
  }

  return checkpoints;
}

/** Read unified diff for a specific turn checkpoint in the given session workspace. */
export async function getTuiCheckpointDiff(
  conversationId: string,
  workspace: string,
  turnId: string,
): Promise<{ hasBefore: boolean; hasAfter: boolean; diff: TurnCheckpointDiff | null }> {
  const [{ hasBefore, hasAfter }, diff] = await Promise.all([
    hasTurnCheckpoint({ cwd: workspace, conversationId, turnId }),
    computeTurnCheckpointDiff({ cwd: workspace, conversationId, turnId }),
  ]);
  return { hasBefore, hasAfter, diff };
}

/**
 * Rewind a session's conversation transcript, workspace files, or both to the
 * checkpoint immediately before `userRoundIndex`.
 */
export async function rewindTuiSession(input: {
  conversationId: string;
  workspace?: string;
  sessionIndex: SessionIndex;
  evictSession?: (conversationId: string) => void;
  userRoundIndex: number;
  turnId?: string;
  mode: TuiRewindMode;
}): Promise<TuiRewindResult> {
  const { conversationId, workspace, sessionIndex, evictSession, userRoundIndex, mode } = input;
  if (!Number.isInteger(userRoundIndex) || userRoundIndex < 0) {
    throw new Error('userRoundIndex must be a non-negative integer.');
  }

  const checkpoints = await listTuiCheckpoints(conversationId, workspace);
  const target = checkpoints.find((item) => item.userRoundIndex === userRoundIndex);
  if (!target && mode !== 'workspace') {
    throw new Error(`Turn ${userRoundIndex + 1} was not found in this conversation.`);
  }

  const wantsWorkspace = mode === 'workspace' || mode === 'both';
  const wantsConversation = mode === 'conversation' || mode === 'both';

  // For multi-turn workspace rewinds, restore checkpoints in reverse chronological order
  // from the latest turn back through the target turn so every intermediate edit is cleanly reverted.
  const turnsToRestore = wantsWorkspace
    ? checkpoints
      .filter((item) => item.userRoundIndex >= userRoundIndex && item.hasWorkspaceCheckpoint && item.turnId)
      .reverse()
    : [];

  if (wantsWorkspace) {
    if (!workspace) {
      throw new Error('Workspace path is unavailable for file checkpoint restore.');
    }
    if (turnsToRestore.length === 0) {
      const explicitTurnId = input.turnId ?? target?.turnId;
      if (!explicitTurnId) {
        throw new Error('No Git workspace checkpoint exists for this turn.');
      }
      await restoreTurnCheckpoint(
        { cwd: workspace, conversationId, turnId: explicitTurnId, stage: 'before' },
        { checkOnly: true },
      );
    } else {
      // Pre-flight check the most recent turn when only one turn is restored to avoid partial mutation.
      if (turnsToRestore.length === 1) {
        await restoreTurnCheckpoint(
          { cwd: workspace, conversationId, turnId: turnsToRestore[0]!.turnId!, stage: 'before' },
          { checkOnly: true },
        );
      }
    }
  }

  let restoredWorkspace = false;
  let filesChanged = 0;
  if (wantsWorkspace && workspace) {
    if (turnsToRestore.length > 0) {
      const appliedTurnIds: string[] = [];
      try {
        for (const turn of turnsToRestore) {
          const res = await restoreTurnCheckpoint({
            cwd: workspace,
            conversationId,
            turnId: turn.turnId!,
            stage: 'before',
          });
          if (res.restored) {
            appliedTurnIds.push(turn.turnId!);
            restoredWorkspace = true;
          }
          filesChanged += res.filesChanged;
        }
      } catch (error) {
        // Roll back already-reverted newer turns so a conflict on an older turn
        // never leaves the working tree in a half-reverted state.
        for (const appliedTurnId of [...appliedTurnIds].reverse()) {
          await restoreTurnCheckpoint({
            cwd: workspace,
            conversationId,
            turnId: appliedTurnId,
            stage: 'after',
          }).catch(() => {});
        }
        throw error;
      }
    } else if (input.turnId ?? target?.turnId) {
      const res = await restoreTurnCheckpoint({
        cwd: workspace,
        conversationId,
        turnId: (input.turnId ?? target?.turnId)!,
        stage: 'before',
      });
      restoredWorkspace = res.restored;
      filesChanged = res.filesChanged;
    }
  }

  let rewoundConversation = false;
  let removedMessages = 0;
  let restoredPrompt = target?.prompt;

  if (wantsConversation) {
    const rewound = await sessionIndex.rewindToUserRound(conversationId, userRoundIndex);
    if (!rewound) {
      throw new Error(`Turn ${userRoundIndex + 1} was not found in this conversation.`);
    }
    rewoundConversation = true;
    removedMessages = rewound.removedCount;
    restoredPrompt = rewound.restoredPrompt
      ? stripRuntimeContextFromUserMessage(rewound.restoredPrompt).trim() || restoredPrompt
      : restoredPrompt;
    pruneCheckpointIndexAfterRewind(conversationId, userRoundIndex);
    await deleteMediaUrisNoLongerReferenced({
      removed: rewound.removedMessages,
      remaining: rewound.remainingMessages,
    });
    evictEmbeddedSessionRunner(conversationId, 'tui_rewind');
    evictSession?.(conversationId);
  }

  return {
    rewoundConversation,
    restoredWorkspace,
    filesChanged,
    removedMessages,
    restoredPrompt,
    turnNumber: target?.turnNumber ?? userRoundIndex + 1,
  };
}
