import { randomUUID } from 'node:crypto';
import {
  PROACTIVE_MESSAGE_TYPE,
  ProactiveMessageSchema,
  type OneShotDestination,
  type OneShotTerminalReason,
} from '@xopcai/gateway-contract';

import type { Config } from '../../../config/schema.js';
import { emitSessionTranscriptUpdate } from '../../../session/transcript-events.js';
import { readCurrentTranscriptId } from '../../../storage/sqlite/session-instance-repository.js';
import { appendTranscriptEntry } from '../../../storage/sqlite/transcript-repository.js';
import { runSqliteWriteTransaction } from '../../../storage/sqlite/transaction.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { createLogger } from '../../../utils/logger.js';
import { assistantConversationState } from '../../../assistant/conversation-state.js';
import { sourceFingerprint } from '../attention-repository.js';
import {
  cancelOneShotWakeup,
  clearOneShotOutreachWithState,
  findAttentionThreadById,
  findOutreachById,
  findOutreachIdByWakeupId,
  insertReadyOneShotOutreach,
  listActiveOneShotThreadsForTask,
  listDueOneShotWakeups,
  listPublishableOneShotOutreach,
  markOneShotOutreachNotified,
  markOneShotOutreachPublished,
  markOneShotWakeupEvaluated,
} from '../one-shot-repository.js';
import { getProactivitySettings, isQuiet } from '../settings.js';
import { formatOneShotReminderText, isLikelyChinese } from './queries.js';
import {
  expireOverdueOneShotThreads,
  settleOneShotThread,
  verifyOneShotTargetState,
} from './settlement.js';

const log = createLogger('PersonalOneShotFollowUp');

export interface OneShotStateChange {
  followUpId: string;
  taskId: string;
  conversationId: string;
  outreachId?: string;
  destination?: OneShotDestination;
  terminalReason?: OneShotTerminalReason | null;
}

export function reconcileOneShotForTaskEvent(
  taskId: string,
  eventType: string,
  now = Date.now(),
): OneShotStateChange[] {
  return runSqliteWriteTransaction((db) => {
    const threads = listActiveOneShotThreadsForTask(db, taskId);
    if (!threads.length) return [];

    const tasks = new TaskRepository();
    const runs = new TaskRunRepository();
    const changes: OneShotStateChange[] = [];

    for (const thread of threads) {
      if (eventType.includes('deleted')) {
        settleOneShotThread(db, thread.id, {
          status: 'expired',
          terminalReason: 'task_deleted',
          now,
        });
        changes.push({
          followUpId: thread.id,
          taskId,
          conversationId: thread.conversation_id,
          terminalReason: 'task_deleted',
        });
        continue;
      }

      const check = verifyOneShotTargetState({ db, thread, tasks, runs });
      if (check.kind === 'settled') {
        settleOneShotThread(db, thread.id, {
          status: check.status,
          terminalReason: check.reason,
          now,
          ...(check.status === 'completed' ? { lastCheckedAt: now, clearLastCheckError: true } : {}),
        });
        changes.push({
          followUpId: thread.id,
          taskId,
          conversationId: thread.conversation_id,
          terminalReason: check.reason,
        });
      }
    }

    return changes;
  });
}

export function evaluateOneShotWakeups(
  now: number,
  deps: { getConfig: () => Config; canReadTask?: (taskId: string, ownerId: string) => boolean },
): OneShotStateChange[] {
  return runSqliteWriteTransaction((db) => {
    const changes: OneShotStateChange[] = [];

    for (const thread of expireOverdueOneShotThreads(db, now)) {
      if (thread.task_id) {
        changes.push({
          followUpId: thread.id,
          taskId: thread.task_id,
          conversationId: thread.conversation_id,
          terminalReason: 'expired',
        });
      }
    }

    const dueWakeups = listDueOneShotWakeups(db, now);
    if (!dueWakeups.length) return changes;

    const config = deps.getConfig();
    const tasks = new TaskRepository();
    const runs = new TaskRunRepository();

    for (const item of dueWakeups) {
      const thread = findAttentionThreadById(db, item.thread_id);
      if (!thread || thread.status !== 'active' || thread.revision !== item.thread_revision || !thread.task_id || !thread.wait_id) {
        cancelOneShotWakeup(db, item.wakeup_id);
        continue;
      }

      const check = verifyOneShotTargetState({
        db,
        config,
        thread,
        tasks,
        runs,
        canReadTask: deps.canReadTask,
        requireTranscriptSources: true,
      });
      if (check.kind === 'settled') {
        settleOneShotThread(db, thread.id, {
          status: check.status,
          terminalReason: check.reason,
          now,
          ...(check.recordCheckedAt ? { lastCheckedAt: now } : {}),
          ...(check.status === 'completed' ? { clearLastCheckError: true } : {}),
          outreachMode: check.reason === 'access_revoked' ? 'cancelled' : 'none',
          wakeupAction: {
            kind: 'single',
            wakeupId: item.wakeup_id,
            status: check.status === 'completed' ? 'done' : 'cancelled',
          },
        });
        changes.push({
          followUpId: thread.id,
          taskId: thread.task_id,
          conversationId: thread.conversation_id,
          terminalReason: check.reason,
        });
        continue;
      }

      const { task, wait, transcriptId, sources } = check;
      const existingOutreachId = findOutreachIdByWakeupId(db, item.wakeup_id);
      const outreachId = existingOutreachId ?? randomUUID();
      if (!existingOutreachId) {
        const settings = getProactivitySettings(thread.owner_id);
        const context = assistantConversationState(thread.conversation_id);
        const zh = isLikelyChinese(`${sources?.[0]?.excerpt ?? ''} ${task.title} ${wait.reason}`);
        const text = formatOneShotReminderText({
          taskTitle: task.title,
          wait,
          validUntil: thread.valid_until ?? thread.expires_at,
          timezone: thread.timezone ?? settings.timezone,
          zh,
        });
        const display = {
          outreachId,
          reasonKind: 'follow_up' as const,
          authority: 'user_explicit' as const,
        };
        const destination: OneShotDestination = thread.destination ?? 'assistant';
        insertReadyOneShotOutreach(db, {
          outreachId,
          wakeupId: item.wakeup_id,
          threadId: thread.id,
          conversationId: thread.conversation_id,
          originTranscriptId: transcriptId!,
          threadRevision: thread.revision,
          contextRevision: context.revision,
          policyRevision: settings.revision,
          reason: zh ? '到约定检查时刻，原任务待决项仍未处理' : 'The pending item remained unresolved at the scheduled check time',
          text,
          provenanceJson: JSON.stringify({
            display,
            fingerprint: sourceFingerprint(sources ?? []),
            sourceIds: (sources ?? []).map((source) => source.entryId),
            taskId: task.id,
            waitId: wait.id,
          }),
          validUntil: thread.valid_until ?? thread.expires_at,
          now,
          destination,
        });
      }
      markOneShotWakeupEvaluated(db, thread.id, item.wakeup_id, now);

      changes.push({
        followUpId: thread.id,
        taskId: thread.task_id,
        conversationId: thread.conversation_id,
        outreachId,
        destination: thread.destination ?? 'assistant',
      });
    }

    return changes;
  });
}

export function publishOneShotOutreach(
  now: number,
  deps: {
    getConfig: () => Config;
    isConversationAvailable: (conversationId: string) => boolean;
    notifyPersonalTranscript: (
      conversationId: string,
      outreachId: string,
      details?: { text: string; authority: 'user_explicit' | 'inferred'; threadId?: string; subject?: string },
    ) => void;
    onFollowUpUpdated?: (change: OneShotStateChange) => void;
    onBeforePublishDestination?: (info: { ownerId: string; taskId: string; waitId: string; followUpId: string; outreachId: string; now: number }) => void;
    canReadTask?: (taskId: string, ownerId: string) => boolean;
  },
): OneShotStateChange[] {
  const candidates = listPublishableOneShotOutreach();
  const changes: OneShotStateChange[] = [];
  if (!candidates.length) return changes;

  const config = deps.getConfig();
  const tasks = new TaskRepository();
  const runs = new TaskRunRepository();

  for (const row of candidates) {
    const txOutcome = runSqliteWriteTransaction((txDb) => {
      const current = findOutreachById(txDb, row.id);
      if (!current) return { kind: 'noop' as const };
      const thread = findAttentionThreadById(txDb, current.thread_id);
      if (!thread || thread.follow_up_mode !== 'one_shot' || !thread.task_id || !thread.wait_id) {
        return { kind: 'noop' as const };
      }

      if (current.state === 'published') {
        return {
          kind: 'published' as const,
          followUpId: thread.id,
          taskId: thread.task_id,
          conversationId: current.conversation_id,
          outreachId: current.id,
          destination: current.destination,
        };
      }
      if (current.state !== 'ready') {
        return { kind: 'noop' as const };
      }

      if (thread.status !== 'active' || thread.revision !== current.thread_revision) {
        clearOneShotOutreachWithState(txDb, current.id, 'cancelled');
        return { kind: 'noop' as const };
      }

      const validUntil = Math.min(current.valid_until, thread.valid_until ?? thread.expires_at);
      if (validUntil <= now) {
        clearOneShotOutreachWithState(txDb, current.id, 'stale');
        settleOneShotThread(txDb, thread.id, {
          status: 'expired',
          terminalReason: 'expired',
          now,
          outreachMode: 'none',
          wakeupAction: { kind: 'none' },
        });
        return {
          kind: 'settled' as const,
          change: { followUpId: thread.id, taskId: thread.task_id, conversationId: thread.conversation_id, terminalReason: 'expired' as const },
        };
      }

      const check = verifyOneShotTargetState({
        db: txDb,
        config,
        thread,
        tasks,
        runs,
        canReadTask: deps.canReadTask,
      });
      if (check.kind === 'settled') {
        clearOneShotOutreachWithState(txDb, current.id, 'cancelled');
        settleOneShotThread(txDb, thread.id, {
          status: check.status,
          terminalReason: check.reason,
          now,
          ...(check.status === 'completed' ? { lastCheckedAt: now } : {}),
          outreachMode: 'none',
          wakeupAction: { kind: 'none' },
        });
        return {
          kind: 'settled' as const,
          change: { followUpId: thread.id, taskId: thread.task_id, conversationId: thread.conversation_id, terminalReason: check.reason },
        };
      }

      const settings = getProactivitySettings(thread.owner_id);
      if (settings.mode === 'off' || isQuiet(now, settings)) {
        return { kind: 'deferred' as const };
      }

      if (current.destination === 'assistant') {
        const activeTranscriptId = readCurrentTranscriptId(txDb, current.conversation_id);
        if (activeTranscriptId !== current.origin_transcript_id) {
          clearOneShotOutreachWithState(txDb, current.id, 'stale');
          settleOneShotThread(txDb, thread.id, {
            status: 'expired',
            terminalReason: 'conversation_reset',
            now,
            outreachMode: 'none',
            wakeupAction: { kind: 'none' },
          });
          return {
            kind: 'settled' as const,
            change: { followUpId: thread.id, taskId: thread.task_id, conversationId: thread.conversation_id, terminalReason: 'conversation_reset' as const },
          };
        }
        const convState = assistantConversationState(current.conversation_id);
        if (!convState.idle || !deps.isConversationAvailable(current.conversation_id)) {
          return { kind: 'deferred' as const };
        }
      }

      deps.onBeforePublishDestination?.({
        ownerId: thread.owner_id,
        taskId: thread.task_id,
        waitId: thread.wait_id,
        followUpId: thread.id,
        outreachId: current.id,
        now,
      });

      const provenance = JSON.parse(current.provenance_json) as {
        display: { outreachId: string; reasonKind: 'follow_up'; authority: 'user_explicit' };
      };
      let messageEntryId: string | null = null;
      if (current.destination === 'assistant') {
        const message = ProactiveMessageSchema.parse({
          version: 1,
          outreachId: current.id,
          threadId: thread.id,
          conversationId: current.conversation_id,
          originTranscriptId: current.origin_transcript_id,
          text: current.text ?? check.task.title,
          provenance: provenance.display,
          createdAt: now,
        });
        const entry = appendTranscriptEntry(
          current.conversation_id,
          {
            role: 'custom',
            customType: PROACTIVE_MESSAGE_TYPE,
            content: message.text,
            details: message,
            display: true,
            timestamp: now,
          },
          {
            transcriptId: current.origin_transcript_id,
            entryId: `one-shot-outreach:${current.id}`,
          },
        );
        messageEntryId = entry.entry_id;
      }

      markOneShotOutreachPublished(txDb, current.id, messageEntryId, now);

      settleOneShotThread(txDb, thread.id, {
        status: 'completed',
        terminalReason: 'delivered',
        now,
        lastCheckedAt: now,
        outreachMode: 'none',
        wakeupAction: { kind: 'none' },
      });

      log.info(
        { followUpId: thread.id, outreachId: current.id, taskId: thread.task_id, destination: current.destination },
        'Published personal one-shot follow-up reminder',
      );

      return {
        kind: 'published' as const,
        followUpId: thread.id,
        taskId: thread.task_id,
        conversationId: current.conversation_id,
        outreachId: current.id,
        destination: current.destination,
        text: current.text,
        subject: thread.subject,
      };
    });

    if (txOutcome.kind === 'settled') {
      changes.push(txOutcome.change);
      deps.onFollowUpUpdated?.(txOutcome.change);
      continue;
    }

    if (txOutcome.kind === 'published') {
      const change: OneShotStateChange = {
        followUpId: txOutcome.followUpId,
        taskId: txOutcome.taskId,
        conversationId: txOutcome.conversationId,
        outreachId: txOutcome.outreachId,
        destination: txOutcome.destination,
        terminalReason: 'delivered',
      };
      changes.push(change);
      try {
        if (txOutcome.destination === 'assistant') {
          emitSessionTranscriptUpdate({ conversationId: txOutcome.conversationId });
          deps.notifyPersonalTranscript(
            txOutcome.conversationId,
            txOutcome.outreachId,
            txOutcome.text
              ? {
                  text: txOutcome.text,
                  authority: 'user_explicit',
                  threadId: txOutcome.followUpId,
                  subject: txOutcome.subject,
                }
              : undefined,
          );
        }
        deps.onFollowUpUpdated?.(change);
        markOneShotOutreachNotified(txOutcome.outreachId, now);
      } catch (err) {
        log.warn({ err, outreachId: txOutcome.outreachId, phase: 'one_shot_notify' }, 'Published one-shot follow-up broadcast will retry');
      }
    }
  }

  return changes;
}
