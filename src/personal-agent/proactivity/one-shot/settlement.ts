import type { DatabaseSync } from 'node:sqlite';
import type { PersonalOneShotTerminalReason, Task, TaskWait } from '@xopcai/gateway-contract';

import type { Config } from '../../../config/schema.js';
import { readCurrentTranscriptId } from '../../../storage/sqlite/session-instance-repository.js';
import type { TaskRepository } from '../../../tasks/task-repository.js';
import type { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { resolveUserContextSessionAccess } from '../../../user-context/access-policy.js';
import { getPersonalAgentByConversation } from '../../repository.js';
import {
  getAttentionSources,
  type AttentionSource,
  type AttentionThread,
} from '../attention-sources.js';

export interface SettleOneShotThreadOptions {
  status: 'completed' | 'expired';
  terminalReason: PersonalOneShotTerminalReason;
  now: number;
  lastCheckedAt?: number;
  clearLastCheckError?: boolean;
  outreachMode?: 'cancelled' | 'stale' | 'none';
  wakeupAction?: { kind: 'cancel_all' } | { kind: 'single'; wakeupId: string; status: 'cancelled' | 'done' } | { kind: 'none' };
  nextRevision?: number;
}

export function settleOneShotThread(
  db: DatabaseSync,
  threadId: string,
  opts: SettleOneShotThreadOptions,
): void {
  const revisionSql = opts.nextRevision !== undefined ? '?' : 'revision + 1';
  const checkedSql = opts.lastCheckedAt !== undefined ? 'last_checked_at = ?,' : '';
  const clearErrSql = opts.clearLastCheckError ? 'last_check_error = NULL,' : '';

  const params: Array<string | number> = [opts.status, opts.terminalReason];
  if (opts.lastCheckedAt !== undefined) params.push(opts.lastCheckedAt);
  if (opts.nextRevision !== undefined) params.push(opts.nextRevision);
  params.push(opts.now, threadId);

  db.prepare(`
    UPDATE personal_attention_threads
    SET status = ?,
        terminal_reason = ?,
        ${checkedSql}
        ${clearErrSql}
        next_check_at = NULL,
        revision = ${revisionSql},
        updated_at = ?
    WHERE id = ?
  `).run(...params);

  const wakeupAction = opts.wakeupAction ?? { kind: 'cancel_all' };
  if (wakeupAction.kind === 'cancel_all') {
    db.prepare(
      "UPDATE personal_wakeups SET status = 'cancelled', lease_token = NULL, lease_until = 0 WHERE thread_id = ? AND status IN ('pending', 'evaluating')",
    ).run(threadId);
  } else if (wakeupAction.kind === 'single') {
    db.prepare(
      'UPDATE personal_wakeups SET status = ?, lease_token = NULL, lease_until = 0 WHERE id = ?',
    ).run(wakeupAction.status, wakeupAction.wakeupId);
  }

  const outreachMode = opts.outreachMode ?? 'cancelled';
  if (outreachMode !== 'none') {
    db.prepare(
      "UPDATE personal_outreach SET state = ?, text = NULL WHERE thread_id = ? AND state = 'ready'",
    ).run(outreachMode, threadId);
  }
}

export function expireOverdueOneShotThreads(db: DatabaseSync, now: number): AttentionThread[] {
  const expiredThreads = db
    .prepare(`
      SELECT * FROM personal_attention_threads
      WHERE follow_up_mode = 'one_shot' AND status = 'active' AND valid_until <= ?
    `)
    .all(now) as unknown as AttentionThread[];
  for (const thread of expiredThreads) {
    settleOneShotThread(db, thread.id, {
      status: 'expired',
      terminalReason: 'expired',
      now,
      outreachMode: 'stale',
    });
  }
  return expiredThreads;
}

export function hasOneShotReadAccess(config: Config, conversationId: string): boolean {
  const personal = getPersonalAgentByConversation(conversationId);
  if (!personal || personal.state !== 'ready') return false;
  const access = resolveUserContextSessionAccess(config, conversationId);
  return access.userModel && config.userContext.userModel.writePolicy !== 'deny';
}

export type OneShotVerificationResult =
  | {
      kind: 'active';
      ok: true;
      task: Task;
      wait: TaskWait;
      transcriptId?: string;
      sources?: AttentionSource[];
    }
  | {
      kind: 'settled';
      ok: false;
      status: 'completed' | 'expired';
      reason: PersonalOneShotTerminalReason;
      recordCheckedAt: boolean;
    };

export function verifyOneShotTargetState(params: {
  db: DatabaseSync;
  config?: Config;
  thread: AttentionThread;
  tasks: TaskRepository;
  runs: TaskRunRepository;
  canReadTask?: (taskId: string, ownerId: string) => boolean;
  requireTranscriptSources?: boolean;
}): OneShotVerificationResult {
  const { db, config, thread, tasks, runs, canReadTask, requireTranscriptSources } = params;
  if (config) {
    const canRead = hasOneShotReadAccess(config, thread.conversation_id)
      && (canReadTask ? canReadTask(thread.task_id!, thread.owner_id) : true);
    if (!canRead) {
      return { kind: 'settled', ok: false, status: 'expired', reason: 'access_revoked', recordCheckedAt: false };
    }
  }

  let transcriptId: string | undefined;
  let sources: AttentionSource[] | undefined;
  if (requireTranscriptSources) {
    transcriptId = readCurrentTranscriptId(db, thread.conversation_id) ?? undefined;
    sources = getAttentionSources(thread.id);
    if (!transcriptId || !sources.length) {
      return { kind: 'settled', ok: false, status: 'expired', reason: 'conversation_reset', recordCheckedAt: false };
    }
  }

  const task = thread.task_id ? tasks.get(thread.task_id) : undefined;
  if (!task) {
    return { kind: 'settled', ok: false, status: 'expired', reason: 'task_deleted', recordCheckedAt: true };
  }

  const wait = thread.wait_id ? runs.getWait(thread.wait_id) : undefined;
  if (!wait || wait.status !== 'active' || task.phase === 'closed') {
    const reason: PersonalOneShotTerminalReason = !wait || wait.status !== 'active'
      ? 'resolved_before_check'
      : 'task_closed';
    return { kind: 'settled', ok: false, status: 'completed', reason, recordCheckedAt: true };
  }

  return { kind: 'active', ok: true, task, wait, transcriptId, sources };
}
