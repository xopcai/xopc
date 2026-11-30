import { getPersonalAgentByConversation } from '../personal-agent/repository.js';
import { TaskCollaborationRepository, type TaskCollaborationEntry } from './task-collaboration-repository.js';
import { taskConversationSummary } from './task-conversation-summary.js';
import { isCurrentTaskDelayNotice, isTaskDelayNotice } from './task-delay-notice.js';

export interface TaskMainUpdateDecision {
  notify: boolean;
  reason: string;
  userPreference: 'final_only' | 'updates' | 'unspecified';
}

/**
 * Deterministic zero-LLM attention gate for delegated worker collaboration entries.
 * Routine progress stays on the live Task card unless the user explicitly requested progress updates.
 */
export class TaskMainUpdateDecisionService {
  readonly #entries = new TaskCollaborationRepository();

  async decide(input: { conversationId: string; entry: TaskCollaborationEntry }): Promise<TaskMainUpdateDecision> {
    const task = taskConversationSummary(input.entry.taskId, input.conversationId);
    if (!task) return { notify: false, reason: 'Task no longer exists', userPreference: 'unspecified' };

    const personal = Boolean(getPersonalAgentByConversation(input.conversationId));
    const savedPref = task.notificationPreference;
    const userPreference: TaskMainUpdateDecision['userPreference'] =
      savedPref === 'final_only' || savedPref === 'updates' ? savedPref : 'unspecified';

    const { entry } = input;
    if (isTaskDelayNotice(entry)) {
      const current = isCurrentTaskDelayNotice(entry, input.conversationId);
      return {
        notify: current,
        reason: current ? 'Host-confirmed task delay requires user awareness' : 'Stale delay notice suppressed',
        userPreference,
      };
    }

    if (entry.kind === 'question' || entry.kind === 'failure' || entry.kind === 'result') {
      const board = this.#entries.recent(task.taskId, undefined, 8);
      const duplicate = board.some(prior =>
        prior.id !== entry.id
        && prior.sequence < entry.sequence
        && prior.kind === entry.kind
        && prior.body.trim() === entry.body.trim());
      if (duplicate) {
        return { notify: false, reason: 'Duplicate worker blocker or outcome suppressed', userPreference };
      }
      if (entry.kind === 'failure'
        && this.#entries.hasUnansweredNotifiedFailure(task.taskId, entry.sequence, input.conversationId)) {
        return { notify: false, reason: 'A prior failure for this task was already reported without new owner direction', userPreference };
      }
      return {
        notify: true,
        reason: entry.kind === 'question'
          ? 'Worker question requires owner input'
          : entry.kind === 'failure'
            ? 'Task failure requires owner handling'
            : 'Terminal task result ready for main conversation',
        userPreference,
      };
    }

    if (entry.kind === 'ack') {
      const notify = !personal && userPreference !== 'final_only';
      return {
        notify,
        reason: notify ? 'Executor acknowledged task direction' : 'Routine acknowledgement kept private',
        userPreference,
      };
    }

    if (entry.kind === 'progress') {
      if (userPreference === 'final_only') {
        return {
          notify: false,
          reason: 'Saved preference is final-only; progress remains on the Task card',
          userPreference: 'final_only',
        };
      }
      if (userPreference === 'updates') {
        const recentProgress = this.#entries.recent(task.taskId, undefined, 6)
          .filter(prior => prior.id !== entry.id && prior.sequence < entry.sequence && prior.kind === 'progress');
        const repeated = recentProgress.some(prior => prior.body.trim() === entry.body.trim());
        return {
          notify: !repeated && Boolean(entry.body.trim()),
          reason: repeated ? 'Repeated progress suppressed' : 'User explicitly opted into milestone updates',
          userPreference: 'updates',
        };
      }
      return {
        notify: false,
        reason: 'Routine worker progress stays on the live Task card until completion or blocker',
        userPreference,
      };
    }

    return { notify: false, reason: 'Non-notifiable collaboration entry', userPreference };
  }
}
