import {
  ACCEPTANCE_REPAIR_READ_TOOLS,
  canResumeAfterModelFailure,
} from '../agent/orchestration/turn-recovery.js';
import type { TranscriptStoredRow, XopcTranscriptCustomStateEntry } from './session-context-for-llm.js';

export type ModelFallbackPreparation = 'prompt' | 'resume' | 'unsafe';

const RECOVERY_METADATA_CUSTOM_TYPES = new Set([
  'coding_run_started',
  'coding_verification',
  'codemode-store',
  'xopc-tool-discovery-state',
]);

function isTranscriptMessageRole(row: TranscriptStoredRow | undefined, role: string): boolean {
  return !!row && typeof row === 'object' && 'role' in row && row.role === role;
}

function isErrorAssistantRow(row: TranscriptStoredRow | undefined, includeAborted = false): boolean {
  if (!isTranscriptMessageRole(row, 'assistant')) return false;
  const stopReason = (row as { stopReason?: unknown }).stopReason;
  return stopReason === 'error' || (includeAborted && stopReason === 'aborted');
}

function transcriptPrefixMatches(
  expected: readonly TranscriptStoredRow[],
  current: readonly TranscriptStoredRow[],
): boolean {
  if (current.length < expected.length) return false;
  return expected.every((row, index) => JSON.stringify(row) === JSON.stringify(current[index]));
}

function isRecoveryMetadataRow(row: TranscriptStoredRow): boolean {
  return 'type' in row
    && row.type === 'custom'
    && RECOVERY_METADATA_CUSTOM_TYPES.has(String((row as XopcTranscriptCustomStateEntry).customType));
}

export interface ModelFallbackPlan {
  action: ModelFallbackPreparation;
  archiveFailedAttempts: boolean;
}

/**
 * Pure decision planner deciding whether a failed/aborted model attempt can
 * safely re-prompt, resume from existing rows, or must abort as unsafe.
 */
export function planModelFallback(
  rowsBeforeAttempt: readonly TranscriptStoredRow[],
  currentRows: readonly TranscriptStoredRow[],
  options?: { resumeTaskContinuation?: boolean; allowProviderAborted?: boolean },
): ModelFallbackPlan {
  if (!transcriptPrefixMatches(rowsBeforeAttempt, currentRows)) {
    return { action: 'unsafe', archiveFailedAttempts: false };
  }

  const includeAborted = options?.allowProviderAborted === true;
  const recoveryOptions = {
    allowFailedReadTools: ACCEPTANCE_REPAIR_READ_TOOLS,
    allowAcknowledgedFailedTools: true,
    allowSupersededAbortedTurns: includeAborted,
  };
  const preparedRows = [...currentRows];
  let removedError = false;
  for (let index = preparedRows.length - 1; index >= rowsBeforeAttempt.length; index--) {
    if (isErrorAssistantRow(preparedRows[index], includeAborted)) {
      preparedRows.splice(index, 1);
      removedError = true;
    }
  }

  const appendedRows = preparedRows.slice(rowsBeforeAttempt.length);
  const tail = preparedRows.findLast((row) => 'role' in row && ['user', 'assistant', 'toolResult'].includes(String(row.role)));
  const onlyRecoveryMetadata = appendedRows.every(isRecoveryMetadataRow);
  if (removedError && options?.resumeTaskContinuation && onlyRecoveryMetadata
    && canResumeAfterModelFailure(preparedRows, recoveryOptions)) {
    // Re-send the host's continuation, not the original user request or a completed assistant turn.
    return { action: 'prompt', archiveFailedAttempts: true };
  }

  const canResume = (appendedRows.some((row) => isTranscriptMessageRole(row, 'user'))
    && appendedRows.filter((row) => isTranscriptMessageRole(row, 'user')).length === 1
    && (isTranscriptMessageRole(tail, 'user') || isTranscriptMessageRole(tail, 'toolResult'))
    && canResumeAfterModelFailure(preparedRows, recoveryOptions)) || (
    appendedRows.length === 1
    && isTranscriptMessageRole(appendedRows[0], 'user')
  ) || (
    removedError
    && appendedRows.length === 0
    && isTranscriptMessageRole(preparedRows.at(-1), 'user')
  ) || (
    removedError && onlyRecoveryMetadata
    && (isTranscriptMessageRole(tail, 'user') || isTranscriptMessageRole(tail, 'toolResult'))
    && canResumeAfterModelFailure(preparedRows, recoveryOptions)
  );

  if (canResume) {
    return { action: 'resume', archiveFailedAttempts: removedError };
  }
  if (!removedError && appendedRows.length === 0) {
    return { action: 'prompt', archiveFailedAttempts: false };
  }
  if (!removedError && onlyRecoveryMetadata) {
    return { action: 'prompt', archiveFailedAttempts: false };
  }
  return { action: 'unsafe', archiveFailedAttempts: false };
}
