import type { AgentMessage } from '@earendil-works/pi-agent-core';

import { stripCodeFences } from '../providers/model-response.js';
import { getPersonalAgentByConversation } from '../personal-agent/repository.js';
import { TaskCollaborationRepository, type TaskCollaborationEntry } from './task-collaboration-repository.js';
import { taskConversationSummary } from './task-conversation-summary.js';
import { isCurrentTaskDelayNotice, isTaskDelayNotice } from './task-delay-notice.js';

export interface TaskMainUpdateDecision {
  notify: boolean;
  reason: string;
  userPreference: 'final_only' | 'updates' | 'unspecified';
}

export function parseTaskMainUpdateDecision(raw: string): TaskMainUpdateDecision {
  const text = stripCodeFences(raw);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Task update decision was not JSON');
  const value = JSON.parse(text.slice(start, end + 1)) as unknown;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Task update decision was not an object');
  }
  const decision = value as Record<string, unknown>;
  if (typeof decision.notify !== 'boolean' || typeof decision.reason !== 'string' || !decision.reason.trim()
    || !['final_only', 'updates', 'unspecified'].includes(String(decision.userPreference))) {
    throw new Error('Task update decision was incomplete');
  }
  return {
    notify: decision.notify,
    reason: decision.reason.trim().slice(0, 500),
    userPreference: decision.userPreference as TaskMainUpdateDecision['userPreference'],
  };
}

export function applyTaskMainUpdatePreference(
  decision: TaskMainUpdateDecision,
  entryKind: TaskCollaborationEntry['kind'],
): TaskMainUpdateDecision {
  if (decision.userPreference === 'final_only' && entryKind === 'progress') {
    return {
      ...decision,
      notify: false,
      reason: 'User requested final-only updates; this progress entry is not a terminal TaskRun result',
    };
  }
  return decision;
}

/**
 * Deterministic zero-LLM attention gate for delegated worker collaboration entries.
 * Routine progress stays on the live Task card unless the user explicitly requested progress updates.
 */
export class TaskMainUpdateDecisionService {
  readonly #entries = new TaskCollaborationRepository();

  constructor(_deps?: {
    getModelRef?: (conversationId: string) => string;
    loadHistory?: (conversationId: string) => Promise<AgentMessage[]>;
  }) {}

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
