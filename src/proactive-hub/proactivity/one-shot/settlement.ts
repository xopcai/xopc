import type { DatabaseSync } from 'node:sqlite';
import type { OneShotTerminalReason, Task, TaskWait } from '@xopcai/gateway-contract';

import type { Config } from '../../../config/schema.js';
import { readCurrentTranscriptId } from '../../../storage/sqlite/session-instance-repository.js';
import type { TaskRepository } from '../../../tasks/task-repository.js';
import type { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { resolveUserContextSessionAccess } from '../../../user-context/access-policy.js';
import { getAssistantByConversation } from '../../../assistant/repository.js';
import {
  getAttentionSources,
  type AttentionSource,
  type AttentionThread,
} from '../attention-repository.js';
import {
  listOverdueActiveOneShotThreads,
  persistSettledOneShotThread,
  type SettleOneShotSqlOptions,
} from '../one-shot-repository.js';

export type SettleOneShotThreadOptions = SettleOneShotSqlOptions;

export function settleOneShotThread(
  db: DatabaseSync,
  threadId: string,
  opts: SettleOneShotThreadOptions,
): void {
  persistSettledOneShotThread(db, threadId, opts);
}

export function expireOverdueOneShotThreads(db: DatabaseSync, now: number): AttentionThread[] {
  const expiredThreads = listOverdueActiveOneShotThreads(db, now);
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
  const personal = getAssistantByConversation(conversationId);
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
      reason: OneShotTerminalReason;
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
  if (!wait || wait.status !== 'active' || task.status === 'completed' || task.status === 'cancelled') {
    const reason: OneShotTerminalReason = !wait || wait.status !== 'active'
      ? 'resolved_before_check'
      : 'task_closed';
    return { kind: 'settled', ok: false, status: 'completed', reason, recordCheckedAt: true };
  }

  return { kind: 'active', ok: true, task, wait, transcriptId, sources };
}
