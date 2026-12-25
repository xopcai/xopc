import type { SessionInputStatus } from '../storage/sqlite/session-input-repository.js';
import {
  isTaskMainUpdateNonRetryableError,
  TASK_MAIN_UPDATE_MAX_ATTEMPTS,
  TaskMainUpdateExhaustedError,
  TaskMainUpdateNonRetryableError,
} from './task-main-update-retry.js';

type InputState = { status: SessionInputStatus; error?: string; runId?: string };

export function selectTaskMainUpdateAttempt(
  conversationId: string,
  baseClientMessageId: string,
  findInput: (conversationId: string, clientMessageId: string) => InputState | undefined,
  hasVisibleReply?: (conversationId: string, runId: string) => boolean,
): { kind: 'completed' | 'accepted' | 'new' | 'exhausted'; clientMessageId?: string } {
  for (let attempt = 0; attempt < TASK_MAIN_UPDATE_MAX_ATTEMPTS; attempt += 1) {
    const clientMessageId = attempt === 0 ? baseClientMessageId : `${baseClientMessageId}:retry:${attempt}`;
    const existing = findInput(conversationId, clientMessageId);
    if (existing?.status === 'completed' || existing?.status === 'suspended') {
      return { kind: 'completed', clientMessageId };
    }
    if (existing?.status === 'failed') {
      if (existing.runId && hasVisibleReply?.(conversationId, existing.runId)) {
        return { kind: 'completed', clientMessageId };
      }
      if (isTaskMainUpdateNonRetryableError(existing.error)) {
        return { kind: 'exhausted' };
      }
    }
    if (existing && ['failed', 'cancelled', 'interrupted'].includes(existing.status)) continue;
    return { kind: existing ? 'accepted' : 'new', clientMessageId };
  }
  return { kind: 'exhausted' };
}

/** Reuses an accepted input across restarts and gives failed attempts a fresh idempotency key. */
export async function submitAndConfirmTaskMainUpdate(
  input: { conversationId: string; clientMessageId: string; content: string },
  deps: {
    findInput: (conversationId: string, clientMessageId: string) => InputState | undefined;
    submit: (message: typeof input) => Promise<boolean>;
    waitForCompletion: (conversationId: string, clientMessageId: string) => Promise<void>;
    hasVisibleReply?: (conversationId: string, runId: string) => boolean;
  },
): Promise<boolean> {
  const attempt = selectTaskMainUpdateAttempt(
    input.conversationId,
    input.clientMessageId,
    deps.findInput,
    deps.hasVisibleReply,
  );
  if (attempt.kind === 'completed') return true;
  if (attempt.kind === 'exhausted' || !attempt.clientMessageId) throw new TaskMainUpdateExhaustedError();
  if (attempt.kind === 'new' && !await deps.submit({ ...input, clientMessageId: attempt.clientMessageId })) return false;
  let waitError: unknown;
  try {
    await deps.waitForCompletion(input.conversationId, attempt.clientMessageId);
  } catch (error) {
    waitError = error;
  }
  const settled = deps.findInput(input.conversationId, attempt.clientMessageId);
  if (settled?.status === 'completed' || settled?.status === 'suspended') return true;
  if (settled?.runId && deps.hasVisibleReply?.(input.conversationId, settled.runId)) return true;
  if (waitError !== undefined) {
    if (isTaskMainUpdateNonRetryableError(waitError) || isTaskMainUpdateNonRetryableError(settled?.error)) {
      const message = waitError instanceof Error ? waitError.message : String(waitError);
      throw new TaskMainUpdateNonRetryableError(settled?.error ?? message);
    }
    throw waitError;
  }
  const errorMessage = settled?.error ?? 'Task update input did not complete';
  if (isTaskMainUpdateNonRetryableError(errorMessage)) {
    throw new TaskMainUpdateNonRetryableError(errorMessage);
  }
  throw new Error(errorMessage);
}
