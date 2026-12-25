import { getAssistantByConversation, resolveAssistantOwnerId } from '../assistant/repository.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { hasCoveringOneShotFollowUp } from './proactivity/one-shot-coverage.js';

export interface TaskWaitCoverageCheck {
  ownerId?: string;
  conversationId?: string;
  taskId: string;
  waitId?: string;
}

/**
 * Single authoritative suppression policy deciding whether an active one-shot
 * follow-up already owns user communication for a given task/wait, preventing
 * duplicate alerts across Notifications, Proactive Hub Inbox, and Task Main Updates.
 */
export function isTaskWaitCoveredByFollowUp(input: TaskWaitCoverageCheck): boolean {
  if (!isXopcDatabaseOpen()) return false;
  const resolvedOwner = input.ownerId
    ?? (input.conversationId ? getAssistantByConversation(input.conversationId)?.ownerId : undefined)
    ?? resolveAssistantOwnerId();
  return hasCoveringOneShotFollowUp(resolvedOwner, input.taskId, input.waitId);
}

/**
 * Whether a `task.needs_input` notification should be suppressed because a
 * personal one-shot follow-up already tracks the same wait.
 */
export function shouldSuppressTaskNeedsInputNotification(taskId: string, waitId?: string): boolean {
  return isTaskWaitCoveredByFollowUp({ taskId, waitId });
}

/**
 * Whether a proactive hub inbox/Tier-S item or task signal should be suppressed
 * or retired because an explicit one-shot follow-up already covers that task/wait.
 */
export function shouldSuppressProactiveTaskItem(ownerId: string, taskId: string, waitId?: string): boolean {
  return isTaskWaitCoveredByFollowUp({ ownerId, taskId, waitId });
}

/**
 * Whether an automated task main-conversation update should yield to a covering
 * one-shot follow-up in that conversation.
 */
export function shouldSuppressTaskMainUpdate(conversationId: string, taskId: string): boolean {
  return isTaskWaitCoveredByFollowUp({ conversationId, taskId });
}
