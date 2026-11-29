import { randomUUID } from 'node:crypto';
import {
  PERSONAL_PROACTIVE_MESSAGE_TYPE,
  PersonalProactiveMessageSchema,
  type PersonalOneShotDestination,
  type PersonalOneShotTerminalReason,
} from '@xopcai/gateway-contract';

import type { Config } from '../../../config/schema.js';
import { emitSessionTranscriptUpdate } from '../../../session/transcript-events.js';
import { readCurrentTranscriptId } from '../../../storage/sqlite/session-instance-repository.js';
import { appendTranscriptEntry } from '../../../storage/sqlite/transcript-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../../../storage/sqlite/transaction.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { createLogger } from '../../../utils/logger.js';
import { personalConversationState } from '../../conversation-state.js';
import {
  sourceFingerprint,
  type AttentionThread,
  type Outreach,
} from '../attention-sources.js';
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
  destination?: PersonalOneShotDestination;
  terminalReason?: PersonalOneShotTerminalReason | null;
}

export function reconcileOneShotForTaskEvent(
  taskId: string,
  eventType: string,
  now = Date.now(),
): OneShotStateChange[] {
  return runSqliteWriteTransaction(db => {
    const threads = db
      .prepare("SELECT * FROM personal_attention_threads WHERE follow_up_mode = 'one_shot' AND status = 'active' AND task_id = ?")
      .all(taskId) as unknown as AttentionThread[];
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
  return runSqliteWriteTransaction(db => {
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

    const dueWakeups = db
      .prepare(`
        SELECT w.id AS wakeup_id, w.thread_id, w.thread_revision
        FROM personal_wakeups w
        JOIN personal_attention_threads t ON t.id = w.thread_id
        WHERE t.follow_up_mode = 'one_shot'
          AND w.status IN ('pending', 'evaluating')
          AND w.lease_until <= ?
          AND w.next_attempt_at <= ?
          AND w.not_before <= ?
          AND w.expires_at > ?
        ORDER BY w.not_before ASC
        LIMIT 50
      `)
      .all(now, now, now, now) as Array<{ wakeup_id: string; thread_id: string; thread_revision: number }>;

    if (!dueWakeups.length) return changes;

    const config = deps.getConfig();
    const tasks = new TaskRepository();
    const runs = new TaskRunRepository();

    for (const item of dueWakeups) {
      const thread = db
        .prepare('SELECT * FROM personal_attention_threads WHERE id = ?')
        .get(item.thread_id) as unknown as AttentionThread | undefined;
      if (!thread || thread.status !== 'active' || thread.revision !== item.thread_revision || !thread.task_id || !thread.wait_id) {
        db.prepare("UPDATE personal_wakeups SET status = 'cancelled', lease_token = NULL, lease_until = 0 WHERE id = ?")
          .run(item.wakeup_id);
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
      const existingOutreach = db
        .prepare('SELECT id FROM personal_outreach WHERE wakeup_id = ? LIMIT 1')
        .get(item.wakeup_id) as { id: string } | undefined;
      const outreachId = existingOutreach?.id ?? randomUUID();
      if (!existingOutreach) {
        const settings = getProactivitySettings(thread.owner_id);
        const context = personalConversationState(thread.conversation_id);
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
        const destination: PersonalOneShotDestination = thread.destination ?? 'personal';
        db.prepare(`
          INSERT INTO personal_outreach(
            id, wakeup_id, thread_id, conversation_id, origin_transcript_id, thread_revision,
            context_revision, policy_revision, decision, reason, state, text, provenance_json,
            valid_until, created_at, destination
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'contact', ?, 'ready', ?, ?, ?, ?, ?)
        `).run(
          outreachId,
          item.wakeup_id,
          thread.id,
          thread.conversation_id,
          transcriptId!,
          thread.revision,
          context.revision,
          settings.revision,
          zh ? '到约定检查时刻，原任务待决项仍未处理' : 'The pending item remained unresolved at the scheduled check time',
          text,
          JSON.stringify({
            display,
            fingerprint: sourceFingerprint(sources ?? []),
            sourceIds: (sources ?? []).map(source => source.entryId),
            taskId: task.id,
            waitId: wait.id,
          }),
          thread.valid_until ?? thread.expires_at,
          now,
          destination,
        );
      }
      db.prepare(`
        UPDATE personal_attention_threads
        SET last_checked_at = ?, last_check_error = NULL, next_check_at = NULL, updated_at = ?
        WHERE id = ?
      `).run(now, now, thread.id);
      db.prepare("UPDATE personal_wakeups SET status = 'done', lease_token = NULL, lease_until = 0 WHERE id = ?")
        .run(item.wakeup_id);

      changes.push({
        followUpId: thread.id,
        taskId: thread.task_id,
        conversationId: thread.conversation_id,
        outreachId,
        destination: thread.destination ?? 'personal',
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
    notifyPersonalTranscript: (conversationId: string, outreachId: string) => void;
    onFollowUpUpdated?: (change: OneShotStateChange) => void;
    onBeforePublishDestination?: (info: { ownerId: string; taskId: string; waitId: string; followUpId: string; outreachId: string; now: number }) => void;
    canReadTask?: (taskId: string, ownerId: string) => boolean;
  },
): OneShotStateChange[] {
  const db = getSqliteDatabase();
  const candidates = db
    .prepare(`
      SELECT o.*
      FROM personal_outreach o
      JOIN personal_attention_threads t ON t.id = o.thread_id
      WHERE t.follow_up_mode = 'one_shot'
        AND (o.state = 'ready' OR (o.state = 'published' AND o.notified_at IS NULL))
      ORDER BY o.created_at ASC
      LIMIT 30
    `)
    .all() as unknown as Outreach[];

  const changes: OneShotStateChange[] = [];
  if (!candidates.length) return changes;

  const config = deps.getConfig();
  const tasks = new TaskRepository();
  const runs = new TaskRunRepository();

  for (const row of candidates) {
    const txOutcome = runSqliteWriteTransaction(txDb => {
      const current = txDb
        .prepare('SELECT * FROM personal_outreach WHERE id = ?')
        .get(row.id) as unknown as Outreach | undefined;
      if (!current) return { kind: 'noop' as const };
      const thread = txDb
        .prepare('SELECT * FROM personal_attention_threads WHERE id = ?')
        .get(current.thread_id) as unknown as AttentionThread | undefined;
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
        txDb.prepare("UPDATE personal_outreach SET state = 'cancelled', text = NULL WHERE id = ?").run(current.id);
        return { kind: 'noop' as const };
      }

      const validUntil = Math.min(current.valid_until, thread.valid_until ?? thread.expires_at);
      if (validUntil <= now) {
        txDb.prepare("UPDATE personal_outreach SET state = 'stale', text = NULL WHERE id = ?").run(current.id);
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
        txDb.prepare("UPDATE personal_outreach SET state = 'cancelled', text = NULL WHERE id = ?").run(current.id);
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

      if (current.destination === 'personal') {
        const activeTranscriptId = readCurrentTranscriptId(txDb, current.conversation_id);
        if (activeTranscriptId !== current.origin_transcript_id) {
          txDb.prepare("UPDATE personal_outreach SET state = 'stale', text = NULL WHERE id = ?").run(current.id);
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
        const convState = personalConversationState(current.conversation_id);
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
      if (current.destination === 'personal') {
        const message = PersonalProactiveMessageSchema.parse({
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
            customType: PERSONAL_PROACTIVE_MESSAGE_TYPE,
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

      txDb.prepare(`
        UPDATE personal_outreach
        SET state = 'published', message_entry_id = ?, published_at = ?
        WHERE id = ?
      `).run(messageEntryId, now, current.id);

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
        if (txOutcome.destination === 'personal') {
          emitSessionTranscriptUpdate({ conversationId: txOutcome.conversationId });
          deps.notifyPersonalTranscript(txOutcome.conversationId, txOutcome.outreachId);
        }
        deps.onFollowUpUpdated?.(change);
        db.prepare('UPDATE personal_outreach SET notified_at = ? WHERE id = ?').run(now, txOutcome.outreachId);
      } catch (err) {
        log.warn({ err, outreachId: txOutcome.outreachId, phase: 'one_shot_notify' }, 'Published one-shot follow-up broadcast will retry');
      }
    }
  }

  return changes;
}
