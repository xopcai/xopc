import { appendProductDeliveryText } from '@xopcai/gateway-contract';

import type { Config } from '../../../config/schema.js';
import {
  isExplicitOneShotFollowUp,
  isExplicitStopFollowUp,
  parseLocalCheckTime,
} from '../../../proactive-hub/proactivity/follow-up-request.js';
import {
  createOrReuseOneShotFollowUp,
  getOneShotFollowUpDto,
  isActionableOneShotWait,
  OneShotFollowUpValidationError,
  stopOneShotFollowUp,
  waitSummaryText,
} from '../../../proactive-hub/proactivity/one-shot-follow-up.js';
import {
  applyThreadFeedback,
  enqueueWakeup,
  getAttention,
  listAttention,
  listInterestCandidates,
  patchAttention,
  rollbackStrategy,
  saveAttention,
  strategyState,
  type AttentionThread,
} from '../../../proactive-hub/proactivity/repository.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { resolveUserContextSessionAccess } from '../../../user-context/access-policy.js';
import { boundedTaskResult } from '../task-result-budget.js';
import {
  followUpDeliveryEnvelope,
  type FollowUpInput,
  type FollowUpToolDeps,
} from './schema.js';
import {
  linkedConversationWaitingTaskIds,
  matchByUtterance,
  type UserTurnSource,
} from './target-resolver.js';

export function handleListCommand(params: {
  ownerId: string;
  conversationId: string;
  config: Config;
  input: FollowUpInput;
  deps: FollowUpToolDeps;
}) {
  const { ownerId, conversationId, config, input, deps } = params;
  const wantsInterests = input.includeInterests === true;
  if (wantsInterests && !resolveUserContextSessionAccess(config, conversationId).userModel) {
    throw new Error('Interest access is unavailable');
  }
  const rows = wantsInterests
    ? listInterestCandidates(conversationId)
    : listAttention(conversationId).map(thread => {
        if (thread.follow_up_mode === 'one_shot') {
          const dto = getOneShotFollowUpDto(thread.id, ownerId, { canReadTask: deps.canReadTask });
          return {
            id: thread.id,
            followUpId: thread.id,
            followUpMode: 'one_shot' as const,
            subject: dto?.subject ?? thread.subject,
            status: thread.status,
            displayState: dto?.displayState,
            taskId: thread.task_id,
            waitId: thread.wait_id,
            destination: thread.destination,
            checkAt: thread.check_at,
            validUntil: thread.valid_until,
            terminalReason: thread.terminal_reason,
            revision: thread.revision,
          };
        }
        return {
          id: thread.id,
          followUpMode: 'recurring' as const,
          subject: thread.subject,
          status: thread.status,
          nextCheckAt: thread.next_check_at,
          lastCheckedAt: thread.last_checked_at,
          revision: thread.revision,
          strategy: strategyState(thread.id),
        };
      });
  const offset = input.offset ?? 0;
  return {
    content: [{
      type: 'text' as const,
      text: JSON.stringify(boundedTaskResult({
        items: rows.slice(offset, offset + (input.limit ?? 10)),
        total: rows.length,
        offset,
      })),
    }],
    details: {},
  };
}

export async function handleUnifiedCheck(params: {
  ownerId: string;
  conversationId: string;
  input: FollowUpInput;
  sourceText: string;
  deps: FollowUpToolDeps;
}) {
  const { ownerId, conversationId, input, sourceText, deps } = params;

  if (input.id) {
    const oneShot = getOneShotFollowUpDto(input.id, ownerId, { canReadTask: deps.canReadTask });
    if (oneShot) {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            checked: true,
            followUpMode: 'one_shot',
            followUp: oneShot,
          }),
        }],
        details: { followUp: oneShot },
      };
    }
    const recurring = getAttention(input.id, ownerId);
    if (recurring && recurring.conversation_id === conversationId) {
      const now = Date.now();
      const refreshed = recurring.status === 'active'
        ? patchAttention(ownerId, recurring.id, recurring.revision, { status: 'active', nextCheckAt: now }, now)
        : recurring;
      if (refreshed.status === 'active') {
        enqueueWakeup(refreshed, 'follow_up', `manual-check:${now}`, now);
      }
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            checked: true,
            followUpMode: 'recurring',
            id: refreshed.id,
            subject: refreshed.subject,
            status: refreshed.status,
            nextCheckAt: refreshed.next_check_at,
            strategy: strategyState(refreshed.id),
          }),
        }],
        details: {},
      };
    }
  }

  if (!input.id) {
    const activeThreads = listAttention(conversationId).filter(
      thread => thread.kind !== 'interest' && thread.status === 'active',
    );
    if (activeThreads.length > 0) {
      const narrowed = activeThreads.length === 1
        ? activeThreads
        : matchByUtterance(activeThreads, sourceText, t => `${t.subject} ${t.summary}`);
      if (narrowed.length === 1) {
        const hit = narrowed[0]!;
        if (hit.follow_up_mode === 'one_shot') {
          const dto = getOneShotFollowUpDto(hit.id, ownerId, { canReadTask: deps.canReadTask });
          return {
            content: [{ type: 'text' as const, text: JSON.stringify({ checked: true, followUpMode: 'one_shot', followUp: dto }) }],
            details: { followUp: dto },
          };
        }
        const now = Date.now();
        const refreshed = patchAttention(ownerId, hit.id, hit.revision, { status: 'active', nextCheckAt: now }, now);
        enqueueWakeup(refreshed, 'follow_up', `manual-check:${now}`, now);
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              checked: true,
              followUpMode: 'recurring',
              id: refreshed.id,
              subject: refreshed.subject,
              status: refreshed.status,
              nextCheckAt: refreshed.next_check_at,
            }),
          }],
          details: {},
        };
      }
    }
  }

  return {
    content: [{ type: 'text' as const, text: JSON.stringify({ checked: false, status: 'not_found', message: '未找到对应的跟进事项。' }) }],
    details: {},
  };
}

export function handleUnifiedStop(params: {
  ownerId: string;
  conversationId: string;
  input: FollowUpInput;
  source: UserTurnSource;
  sourceText: string;
  timezone: string;
  targetAttentionThread: AttentionThread | undefined;
  deps: FollowUpToolDeps;
}) {
  const { ownerId, conversationId, input, source, sourceText, timezone, targetAttentionThread, deps } = params;
  if (!isExplicitStopFollowUp(sourceText) && !/搞定|完成|解决|结束|报上了|已确认|done|resolved|finished|completed/iu.test(sourceText)) {
    throw new Error('An explicit stop instruction from the user is required');
  }
  if (targetAttentionThread && targetAttentionThread.conversation_id === conversationId && targetAttentionThread.follow_up_mode !== 'one_shot') {
    const ended = applyThreadFeedback(ownerId, targetAttentionThread.id, targetAttentionThread.revision, {
      idempotencyKey: `input:${source.entryId}:${targetAttentionThread.id}`,
      kind: 'stop',
      scope: 'thread',
    }, { entryId: source.entryId });
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          id: ended.id,
          status: ended.status,
          nextCheckAt: ended.next_check_at,
          strategy: strategyState(ended.id),
          timezone,
          nextCheckLocal: null,
        }),
      }],
      details: {},
    };
  }

  const db = getSqliteDatabase();
  let targetId = input.id;
  if (!targetId) {
    const candidates = (db.prepare(`
      SELECT id, task_id, subject FROM proactive_attention_threads
      WHERE owner_id = ? AND follow_up_mode = 'one_shot' AND status = 'active'
      ORDER BY updated_at DESC
    `).all(ownerId) as Array<{ id: string; task_id: string | null; subject: string }>)
      .filter(item => !input.taskId || item.task_id === input.taskId);
    const scopedByContext = source.contextTaskIds.length > 0
      ? candidates.filter(item => item.task_id && source.contextTaskIds.includes(item.task_id))
      : candidates;
    const narrowed = scopedByContext.length > 1
      ? matchByUtterance(scopedByContext, sourceText, item => item.subject)
      : scopedByContext;
    if (narrowed.length === 0) {
      // Also resolve active/paused recurring AttentionThreads when id is omitted!
      const recurringCandidates = listAttention(conversationId).filter(
        thread => thread.follow_up_mode === 'recurring' && thread.kind !== 'interest' && (thread.status === 'active' || thread.status === 'paused'),
      );
      if (recurringCandidates.length > 0) {
        const narrowedRecurring = recurringCandidates.length === 1
          ? recurringCandidates
          : matchByUtterance(recurringCandidates, sourceText, item => `${item.subject} ${item.summary}`);
        if (narrowedRecurring.length === 1) {
          const hit = narrowedRecurring[0]!;
          const ended = applyThreadFeedback(ownerId, hit.id, hit.revision, {
            idempotencyKey: `input:${source.entryId}:${hit.id}`,
            kind: 'stop',
            scope: 'thread',
          }, { entryId: source.entryId });
          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify({
                id: ended.id,
                outcome: 'stopped',
                status: ended.status,
                nextCheckAt: ended.next_check_at,
                strategy: strategyState(ended.id),
                timezone,
                nextCheckLocal: null,
              }),
            }],
            details: {},
          };
        }
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              status: 'clarification_needed',
              reason: 'ambiguous_follow_up',
              candidates: narrowedRecurring.map(c => ({ id: c.id, subject: c.subject })),
              message: '存在多条正在跟进的话题，请确认要停止哪一件。',
            }),
          }],
          details: {},
        };
      }

      return {
        content: [{ type: 'text' as const, text: JSON.stringify({ status: 'not_found', message: '当前没有正在进行的跟进事项。' }) }],
        details: {},
      };
    }
    if (narrowed.length > 1) {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            status: 'clarification_needed',
            reason: 'ambiguous_follow_up',
            candidates: narrowed.map(c => ({ followUpId: c.id, taskId: c.task_id, subject: c.subject })),
            message: '存在多条正在进行的条件跟进，请向用户确认要停止哪一件。',
          }),
        }],
        details: {},
      };
    }
    targetId = narrowed[0]!.id;
  }

  const stopped = stopOneShotFollowUp({
    ownerId,
    followUpId: targetId,
    idempotencyKey: `input:${source.sessionInputId ?? source.entryId}:stop:${targetId}`,
    sourceEntryId: source.entryId,
    canReadTask: deps.canReadTask,
  });
  deps.onFollowUpUpdated?.({
    followUpId: stopped.followUp.followUpId,
    taskId: stopped.followUp.taskId,
    conversationId,
  });
  const delivery = followUpDeliveryEnvelope(stopped.followUp, 'updated');
  const payload = {
    outcome: stopped.outcome,
    followUpId: stopped.followUp.followUpId,
    followUp: stopped.followUp,
    message: stopped.outcome === 'already_delivered'
      ? '这条已提醒，跟进已结束。'
      : '已停止这次跟进。',
  };
  return {
    content: [{ type: 'text' as const, text: appendProductDeliveryText(JSON.stringify(payload), delivery) }],
    details: { delivery, followUp: stopped.followUp },
  };
}

function modelCheckTime(input: FollowUpInput, timezone: string): number | undefined {
  return input.nextCheckLocal ? parseLocalCheckTime(input.nextCheckLocal, timezone) : input.nextCheckAt;
}

export function handleFollowAttention(params: {
  ownerId: string;
  conversationId: string;
  config: Config;
  input: FollowUpInput;
  source: UserTurnSource;
  sourceText: string;
  timezone: string;
  deps: FollowUpToolDeps;
}) {
  const { conversationId, config, input, source, sourceText, timezone, deps } = params;
  const linkedWaitingTasks = linkedConversationWaitingTaskIds(conversationId);
  const wantsOneShot = input.oneShot === true
    || Boolean(input.waitId)
    || Boolean(input.destination)
    || Boolean(input.validUntilLocal)
    || input.validUntil !== undefined
    || (isExplicitOneShotFollowUp(sourceText)
      && (Boolean(input.taskId) || source.contextTaskIds.length > 0 || linkedWaitingTasks.length > 0));

  if (wantsOneShot) {
    const tasks = new TaskRepository();
    const runs = new TaskRunRepository();

    let candidateTaskIds: string[] = [];
    if (input.taskId) {
      candidateTaskIds = [input.taskId];
    } else if (source.contextTaskIds.length > 0) {
      candidateTaskIds = source.contextTaskIds;
    } else {
      candidateTaskIds = linkedWaitingTasks;
    }

    if (candidateTaskIds.length === 0) {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            saved: false,
            status: 'clarification_needed',
            reason: 'missing_task_target',
            message: '尚未识别到关联的待处理任务，请先确认用户指的是哪项任务，或从任务详情带引用发起讨论。',
          }),
        }],
        details: {},
      };
    }

    if (candidateTaskIds.length > 1) {
      const loaded = candidateTaskIds
        .map(id => tasks.get(id))
        .filter((item): item is NonNullable<ReturnType<TaskRepository['get']>> => Boolean(item));
      const narrowedTasks = matchByUtterance(loaded, sourceText, item => item.title);
      if (narrowedTasks.length !== 1) {
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              saved: false,
              status: 'clarification_needed',
              reason: 'ambiguous_task',
              candidates: narrowedTasks.map(item => ({ taskId: item.id, title: item.title })),
              message: '存在多个可能匹配的任务，请只追问一个问题确认具体是哪项任务。',
            }),
          }],
          details: {},
        };
      }
      candidateTaskIds = [narrowedTasks[0]!.id];
    }

    const resolvedTaskId = candidateTaskIds[0]!;
    if (deps.canReadTask && !deps.canReadTask(resolvedTaskId)) {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            saved: false,
            status: 'access_denied',
            taskId: resolvedTaskId,
            message: '当前会话无权访问该任务，无法为其建立后台条件检查。',
          }),
        }],
        details: {},
      };
    }

    const targetTask = tasks.get(resolvedTaskId);
    if (!targetTask || targetTask.status === 'completed' || targetTask.status === 'cancelled') {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            saved: false,
            status: 'task_unavailable',
            taskId: resolvedTaskId,
            message: '目标任务不存在或已关闭，无法建立条件跟进。',
          }),
        }],
        details: {},
      };
    }

    let resolvedWaitId = input.waitId;
    if (!resolvedWaitId) {
      const activeWaits = runs.listActiveWaits(targetTask.id).filter(isActionableOneShotWait);
      if (activeWaits.length === 0) {
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              saved: false,
              status: 'unsupported_condition',
              taskId: targetTask.id,
              taskTitle: targetTask.title,
              message: '该任务当前没有可核验的待决项（需输入或待审批）。首期条件跟进仅覆盖已存在的任务待决项，暂不直接监控外部看板状态。',
            }),
          }],
          details: {},
        };
      }
      const narrowedWaits = activeWaits.length > 1
        ? matchByUtterance(activeWaits, sourceText, wait => waitSummaryText(wait))
        : activeWaits;
      if (narrowedWaits.length !== 1) {
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              saved: false,
              status: 'clarification_needed',
              reason: 'ambiguous_wait',
              taskId: targetTask.id,
              taskTitle: targetTask.title,
              candidates: narrowedWaits.map(wait => ({
                waitId: wait.id,
                kind: wait.kind,
                summary: waitSummaryText(wait),
              })),
              message: '该任务下存在多个待决项，请只问一句确认具体要跟进哪一个待决项。',
            }),
          }],
          details: {},
        };
      }
      resolvedWaitId = narrowedWaits[0]!.id;
    }

    try {
      const created = createOrReuseOneShotFollowUp({
        conversationId,
        config,
        entryId: source.entryId,
        sessionInputId: source.sessionInputId,
        taskId: targetTask.id,
        waitId: resolvedWaitId,
        subject: input.subject,
        summary: input.summary,
        destination: input.destination,
        // One-shot reminders parse the original request before consulting model fallbacks.
        checkAt: input.nextCheckAt,
        checkAtLocal: input.nextCheckLocal,
        validUntil: input.validUntil,
        validUntilLocal: input.validUntilLocal,
        confirmReplace: input.confirmReplace,
        canReadTask: deps.canReadTask,
      });

      if (created.outcome === 'conflict_existing_active') {
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              saved: false,
              status: 'clarification_needed',
              reason: 'existing_active_follow_up_differs',
              existing: created.existing,
              message: '同一待决项已有不同时间或送达位置的进行中跟进；请先与用户确认是否替换为新约定（确认后传 confirmReplace=true）。',
            }),
          }],
          details: { existingFollowUp: created.existing },
        };
      }

      deps.onFollowUpUpdated?.({
        followUpId: created.followUp.followUpId,
        taskId: created.followUp.taskId,
        conversationId,
      });
      const delivery = followUpDeliveryEnvelope(
        created.followUp,
        created.outcome === 'created' ? 'created' : 'updated',
      );
      const fmt = (ms: number) => new Intl.DateTimeFormat('sv-SE', {
        timeZone: created.followUp.timezone,
        dateStyle: 'short',
        timeStyle: 'short',
      }).format(ms);
      const payload = {
        saved: true,
        outcome: created.outcome,
        followUpId: created.followUp.followUpId,
        status: created.followUp.status,
        displayState: created.followUp.displayState,
        taskId: created.followUp.taskId,
        taskTitle: created.followUp.taskTitle,
        waitId: created.followUp.waitId,
        waitSummary: created.followUp.waitSummary,
        destination: created.followUp.destination,
        timezone: created.followUp.timezone,
        checkAt: created.followUp.checkAt,
        checkAtLocal: fmt(created.followUp.checkAt),
        validUntil: created.followUp.validUntil,
        validUntilLocal: fmt(created.followUp.validUntil),
        validUntilSource: created.validUntilSource,
        ...(created.scheduleIntervalMs ? { scheduleIntervalMs: created.scheduleIntervalMs } : {}),
      };
      return {
        content: [{ type: 'text' as const, text: appendProductDeliveryText(JSON.stringify(payload), delivery) }],
        details: { delivery, followUp: created.followUp },
      };
    } catch (error) {
      if (error instanceof OneShotFollowUpValidationError && error.code !== 'explicit_request_required') {
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              saved: false,
              status: error.code,
              message: error.message,
            }),
          }],
          details: {},
        };
      }
      throw error;
    }
  }

  if (!input.subject) throw new Error('A subject is required');

  const thread = saveAttention({
    conversationId,
    subject: input.subject,
    summary: input.summary ?? input.subject,
    kind: 'outcome',
    entryIds: [source.entryId],
    explicit: true,
    nextCheckAt: modelCheckTime(input, timezone) ?? Date.now() + 86_400_000,
    taskId: input.taskId,
    projectId: input.projectId,
  });
  if (thread.authority !== 'user_explicit') throw new Error('Follow-up must be explicitly requested');
  return {
    content: [{
      type: 'text' as const,
      text: JSON.stringify({
        id: thread.id,
        status: thread.status,
        nextCheckAt: thread.next_check_at,
        strategy: strategyState(thread.id),
        timezone,
        nextCheckLocal: thread.next_check_at === null
          ? null
          : new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, dateStyle: 'short', timeStyle: 'short' }).format(thread.next_check_at),
        note: 'Attention is persisted. Checks require a running Gateway, enabled proactivity, and the user context policy. This is not a delivery guarantee.',
      }),
    }],
    details: {},
  };
}

export function handleUpdateAttention(params: {
  ownerId: string;
  conversationId: string;
  input: FollowUpInput;
  source: UserTurnSource;
  sourceText: string;
  timezone: string;
  targetAttentionThread: AttentionThread | undefined;
  deps: FollowUpToolDeps;
}) {
  const { ownerId, conversationId, input, source, sourceText, timezone, deps } = params;
  const nextCheckAt = modelCheckTime(input, timezone);
  const current = params.targetAttentionThread ?? (input.id ? getAttention(input.id, ownerId) : undefined);
  if (!current || current.conversation_id !== conversationId) throw new Error('Attention is unavailable');

  let thread: AttentionThread;
  const isRollback = Boolean(input.versionId);
  const isFeedback = Boolean(input.feedback);
  if (isFeedback || isRollback) {
    if (isRollback) {
      if (!/撤销|撤回|回滚|恢复.*(?:之前|原来)|undo|roll\s?back/iu.test(sourceText) || !input.versionId) {
        throw new Error('An explicit undo instruction and latest version ID are required');
      }
      thread = rollbackStrategy(ownerId, current.id, {
        versionId: input.versionId,
        revision: current.revision,
        idempotencyKey: `input:${source.entryId}:${current.id}`,
      }, source.entryId);
    } else {
      const patterns = {
        stop: /停止|结束|别再|不用.*(?:关注|跟进|提醒|盯)|stop|don't.*(?:follow|remind)/iu,
        defer: /晚点|明天|下周|再说|later|tomorrow|next week/iu,
        adjust: /(?:以后|今后|下次|future|always|next time).*(?:准备|完整|详细|简短|prepare|thorough|brief)|(?:准备|完整|详细|简短|prepare|thorough|brief).*(?:以后|今后|下次|future|always|next time)/iu,
      };
      if (!input.feedback || !patterns[input.feedback].test(sourceText)) {
        throw new Error('An explicit topic feedback instruction is required');
      }
      if (current.follow_up_mode === 'one_shot' && input.feedback === 'stop') {
        const stopped = stopOneShotFollowUp({
          ownerId,
          followUpId: current.id,
          expectedRevision: current.revision,
          idempotencyKey: `input:${source.sessionInputId ?? source.entryId}:${current.id}`,
          sourceEntryId: source.entryId,
          canReadTask: deps.canReadTask,
        });
        deps.onFollowUpUpdated?.({
          followUpId: stopped.followUp.followUpId,
          taskId: stopped.followUp.taskId,
          conversationId,
        });
        const delivery = followUpDeliveryEnvelope(stopped.followUp, 'updated');
        return {
          content: [{ type: 'text' as const, text: appendProductDeliveryText(JSON.stringify(stopped), delivery) }],
          details: { delivery, followUp: stopped.followUp },
        };
      }
      thread = applyThreadFeedback(ownerId, current.id, current.revision, {
        idempotencyKey: `input:${source.entryId}:${current.id}`,
        kind: input.feedback,
        scope: 'thread',
        until: input.feedback === 'defer' ? nextCheckAt : undefined,
        preparation: input.feedback === 'adjust' ? input.preparation : undefined,
      }, { entryId: source.entryId });
    }
  } else {
    const effectiveAction: 'pause' | 'end' | 'resume' = input.matterStatus === 'paused'
      ? 'pause'
      : input.matterStatus === 'resolved'
        ? 'end'
        : 'resume';
    const patterns = {
      pause: /暂停|晚点|再说|下周|明天|pause|later|next week/iu,
      end: /停止|结束|别再|不用.*(?:跟进|关注|提醒|盯)|stop|end|don't.*(?:follow|remind)/iu,
      resume: /恢复|继续|重新|resume|continue/iu,
    };
    if (!patterns[effectiveAction].test(sourceText)) throw new Error('An explicit instruction is required');
    if (current.follow_up_mode === 'one_shot' && effectiveAction === 'end') {
      const stopped = stopOneShotFollowUp({
        ownerId,
        followUpId: current.id,
        expectedRevision: current.revision,
        idempotencyKey: `input:${source.sessionInputId ?? source.entryId}:${current.id}`,
        sourceEntryId: source.entryId,
        canReadTask: deps.canReadTask,
      });
      deps.onFollowUpUpdated?.({
        followUpId: stopped.followUp.followUpId,
        taskId: stopped.followUp.taskId,
        conversationId,
      });
      const delivery = followUpDeliveryEnvelope(stopped.followUp, 'updated');
      return {
        content: [{ type: 'text' as const, text: appendProductDeliveryText(JSON.stringify(stopped), delivery) }],
        details: { delivery, followUp: stopped.followUp },
      };
    }
    thread = effectiveAction === 'end'
      ? applyThreadFeedback(ownerId, current.id, current.revision, {
          idempotencyKey: `input:${source.entryId}:${current.id}`,
          kind: 'stop',
          scope: 'thread',
        }, { entryId: source.entryId })
      : patchAttention(ownerId, current.id, current.revision, {
          status: effectiveAction === 'pause' ? 'paused' : 'active',
          nextCheckAt,
        });
  }
  return {
    content: [{
      type: 'text' as const,
      text: JSON.stringify({
        id: thread.id,
        status: thread.status,
        nextCheckAt: thread.next_check_at,
        strategy: strategyState(thread.id),
        timezone,
        nextCheckLocal: thread.next_check_at === null
          ? null
          : new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, dateStyle: 'short', timeStyle: 'short' }).format(thread.next_check_at),
        note: 'Attention is persisted. Checks require a running Gateway, enabled proactivity, and the user context policy. This is not a delivery guarantee.',
      }),
    }],
    details: {},
  };
}
