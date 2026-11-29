import { randomUUID } from 'node:crypto';
import type {
  PersonalOneShotDestination,
  PersonalOneShotFollowUpDto,
  StopPersonalOneShotFollowUpResponse,
} from '@xopcai/gateway-contract';

import { getAutomation } from '../../../automations/storage/index.js';
import type { Config } from '../../../config/schema.js';
import { retireCoveredProactiveItems } from '../../../proactive-hub/repository.js';
import { createContextEvidence } from '../../../storage/sqlite/context-evidence-repository.js';
import { readCurrentTranscriptId } from '../../../storage/sqlite/session-instance-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../../../storage/sqlite/transaction.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { resolveUserContextSessionAccess } from '../../../user-context/access-policy.js';
import { createLogger } from '../../../utils/logger.js';
import { getPersonalAgentByConversation } from '../../repository.js';
import { userText, type AttentionThread } from '../attention-sources.js';
import {
  isExplicitFollowUp,
  isExplicitOneShotFollowUp,
  parseLocalCheckTime,
  parseOneShotDestination,
  requestedCheckTime,
  requestedValidUntilTime,
} from '../follow-up-request.js';
import { isActionableOneShotWait } from '../one-shot-coverage.js';
import { getProactivitySettings } from '../settings.js';
import {
  buildOneShotContractKey,
  getOneShotFollowUpDto,
  OneShotFollowUpConflictError,
  OneShotFollowUpValidationError,
  oneShotWakeupKey,
  waitSummaryText,
} from './queries.js';
import { settleOneShotThread } from './settlement.js';

const log = createLogger('PersonalOneShotFollowUp');
const DEFAULT_VALID_WINDOW_MS = 24 * 3_600_000;
const MAX_FOLLOW_UP_HORIZON_MS = 30 * 86_400_000;

export interface CreateOneShotFollowUpInput {
  conversationId: string;
  config: Config;
  entryId: string;
  sessionInputId?: string;
  taskId: string;
  waitId: string;
  subject?: string;
  summary?: string;
  destination?: PersonalOneShotDestination;
  checkAt?: number;
  checkAtLocal?: string;
  validUntil?: number;
  validUntilLocal?: string;
  confirmReplace?: boolean;
  canReadTask?: (taskId: string) => boolean;
  now?: number;
}

export type CreateOneShotFollowUpResult =
  | {
      outcome: 'created' | 'replayed_input' | 'reused_active';
      followUp: PersonalOneShotFollowUpDto;
      validUntilSource: 'user' | 'task_due' | 'default_window';
      scheduleIntervalMs?: number;
    }
  | {
      outcome: 'conflict_existing_active';
      existing: PersonalOneShotFollowUpDto;
    };

export function createOrReuseOneShotFollowUp(input: CreateOneShotFollowUpInput): CreateOneShotFollowUpResult {
  const now = input.now ?? Date.now();
  const personal = getPersonalAgentByConversation(input.conversationId);
  if (!personal || personal.state !== 'ready') {
    throw new OneShotFollowUpValidationError('personal_unavailable', 'Personal Agent is unavailable');
  }
  const access = resolveUserContextSessionAccess(input.config, input.conversationId);
  if (!access.userModel || input.config.userContext.userModel.writePolicy === 'deny') {
    throw new OneShotFollowUpValidationError('access_denied', 'Personal attention is unavailable under the current user context policy');
  }

  const db = getSqliteDatabase();
  if (input.sessionInputId) {
    const replayRow = db
      .prepare("SELECT id FROM personal_attention_threads WHERE owner_id = ? AND follow_up_mode = 'one_shot' AND session_input_id = ? LIMIT 1")
      .get(personal.ownerId, input.sessionInputId) as { id: string } | undefined;
    if (replayRow) {
      const existing = getOneShotFollowUpDto(replayRow.id, personal.ownerId, { canReadTask: input.canReadTask });
      if (existing) {
        return { outcome: 'replayed_input', followUp: existing, validUntilSource: 'user' };
      }
    }
  }
  const replayBySource = db
    .prepare(`
      SELECT t.id
      FROM personal_attention_sources s
      JOIN personal_attention_threads t ON t.id = s.thread_id
      WHERE s.entry_id = ? AND t.owner_id = ? AND t.follow_up_mode = 'one_shot'
      LIMIT 1
    `)
    .get(input.entryId, personal.ownerId) as { id: string } | undefined;
  if (replayBySource) {
    const existing = getOneShotFollowUpDto(replayBySource.id, personal.ownerId, { canReadTask: input.canReadTask });
    if (existing) {
      return { outcome: 'replayed_input', followUp: existing, validUntilSource: 'user' };
    }
  }

  const settings = getProactivitySettings(personal.ownerId);
  if (settings.mode === 'off') {
    throw new OneShotFollowUpValidationError(
      'proactivity_disabled',
      'Proactive follow-up is currently off. Enable follow_up or balanced mode before scheduling a conditional reminder.',
    );
  }

  const scheduler = getAutomation('system-personal-proactivity');
  if (scheduler && !scheduler.enabled) {
    throw new OneShotFollowUpValidationError(
      'scheduler_disabled',
      'Personal background attention checks are currently disabled in Automations.',
    );
  }
  const scheduleIntervalMs = scheduler?.trigger.kind === 'schedule' && scheduler.trigger.schedule.kind === 'interval'
    ? scheduler.trigger.schedule.everyMs
    : undefined;

  const transcriptId = readCurrentTranscriptId(db, input.conversationId);
  const sourceRow = db
    .prepare(`
      SELECT payload_json, created_at
      FROM transcript_entries
      WHERE entry_id = ? AND transcript_id = ? AND role = 'user'
        AND COALESCE(json_extract(payload_json, '$.metadata.hiddenFromClient'), 0) = 0
    `)
    .get(input.entryId, transcriptId) as { payload_json: string; created_at: number } | undefined;
  if (!sourceRow) {
    throw new OneShotFollowUpValidationError('explicit_request_required', 'An explicit user message in the active conversation is required');
  }
  const sourceText = userText(JSON.parse(sourceRow.payload_json)).trim();
  if (!sourceText) {
    throw new OneShotFollowUpValidationError('explicit_request_required', 'Attention source message is empty');
  }

  const parsedTextCheckAt = requestedCheckTime(sourceText, sourceRow.created_at, settings.timezone);
  const explicit = isExplicitOneShotFollowUp(sourceText)
    || (isExplicitFollowUp(sourceText) && Boolean(parsedTextCheckAt || input.checkAtLocal || input.checkAt));
  if (!explicit) {
    throw new OneShotFollowUpValidationError(
      'explicit_request_required',
      'One-shot follow-up requires an explicit conditional reminder instruction from the user (negations, quotes, and hypotheticals are excluded).',
    );
  }

  if (input.canReadTask && !input.canReadTask(input.taskId)) {
    throw new OneShotFollowUpValidationError('access_denied', 'You do not have permission to inspect this task');
  }
  const task = new TaskRepository().get(input.taskId);
  if (!task || task.phase === 'closed') {
    throw new OneShotFollowUpValidationError('task_unavailable', 'Target task is unavailable or already closed');
  }
  const wait = new TaskRunRepository().getWait(input.waitId);
  if (!wait || wait.taskId !== task.id || !isActionableOneShotWait(wait) || wait.status !== 'active') {
    throw new OneShotFollowUpValidationError(
      'wait_unavailable',
      'Target pending item is not an active user_input or approval wait on this task',
    );
  }

  const checkAt = parsedTextCheckAt
    ?? (input.checkAtLocal ? parseLocalCheckTime(input.checkAtLocal, settings.timezone) : input.checkAt);
  if (checkAt === undefined || !Number.isFinite(checkAt)) {
    throw new OneShotFollowUpValidationError('missing_check_time', 'A specific check time is required');
  }
  if (checkAt <= now) {
    throw new OneShotFollowUpValidationError('past_check_time', 'Check time must be in the future');
  }
  if (checkAt > now + MAX_FOLLOW_UP_HORIZON_MS) {
    throw new OneShotFollowUpValidationError('invalid_valid_until', 'Check time must be within 30 days');
  }

  const parsedTextValidUntil = requestedValidUntilTime(sourceText, checkAt, settings.timezone);
  const explicitInputValidUntil = input.validUntilLocal
    ? parseLocalCheckTime(input.validUntilLocal, settings.timezone)
    : input.validUntil;
  let validUntil: number;
  let validUntilSource: 'user' | 'task_due' | 'default_window';
  if (parsedTextValidUntil !== undefined) {
    validUntil = parsedTextValidUntil;
    validUntilSource = 'user';
  } else if (explicitInputValidUntil !== undefined) {
    validUntil = explicitInputValidUntil;
    validUntilSource = 'user';
  } else if (task.dueAt !== undefined && task.dueAt > checkAt) {
    validUntil = Math.min(task.dueAt, now + MAX_FOLLOW_UP_HORIZON_MS);
    validUntilSource = 'task_due';
  } else {
    validUntil = Math.min(checkAt + DEFAULT_VALID_WINDOW_MS, now + MAX_FOLLOW_UP_HORIZON_MS);
    validUntilSource = 'default_window';
  }
  if (!Number.isFinite(validUntil) || validUntil <= checkAt) {
    throw new OneShotFollowUpValidationError('invalid_valid_until', 'Valid-until deadline must be later than the check time');
  }

  const destination: PersonalOneShotDestination = parseOneShotDestination(sourceText)
    ?? input.destination
    ?? 'personal';
  const contractKey = buildOneShotContractKey({
    taskId: task.id,
    waitId: wait.id,
    checkAt,
    validUntil,
    destination,
  });
  const subject = (input.subject?.trim() || task.title || waitSummaryText(wait)).slice(0, 160);
  const summary = (input.summary?.trim() || waitSummaryText(wait) || subject).slice(0, 1600);
  const observedAt = Math.min(now, sourceRow.created_at);

  return runSqliteWriteTransaction(txDb => {
    if (input.sessionInputId) {
      const existingByInput = txDb
        .prepare("SELECT id FROM personal_attention_threads WHERE owner_id = ? AND follow_up_mode = 'one_shot' AND session_input_id = ? LIMIT 1")
        .get(personal.ownerId, input.sessionInputId) as { id: string } | undefined;
      if (existingByInput) {
        return {
          outcome: 'replayed_input' as const,
          followUp: getOneShotFollowUpDto(existingByInput.id, personal.ownerId, { canReadTask: input.canReadTask })!,
          validUntilSource,
          ...(scheduleIntervalMs && scheduleIntervalMs > 300_000 ? { scheduleIntervalMs } : {}),
        };
      }
    }

    const existingEquivalent = txDb
      .prepare(`
        SELECT id FROM personal_attention_threads
        WHERE owner_id = ? AND follow_up_mode = 'one_shot' AND status = 'active' AND contract_key = ?
        LIMIT 1
      `)
      .get(personal.ownerId, contractKey) as { id: string } | undefined;
    if (existingEquivalent) {
      const evidence = createContextEvidence({
        sourceType: 'conversation',
        sourceRef: `personal-attention:${input.entryId}`,
        conversationId: input.conversationId,
        messageId: input.entryId,
        trustLevel: 'owner',
        observedAt,
      });
      txDb.prepare(
        'INSERT OR IGNORE INTO personal_attention_sources(thread_id,evidence_id,entry_id,transcript_id,conversation_id) VALUES (?,?,?,?,?)',
      ).run(existingEquivalent.id, evidence.id, input.entryId, transcriptId, input.conversationId);
      txDb.prepare('UPDATE personal_attention_threads SET last_meaningful_at = ?, updated_at = ? WHERE id = ?')
        .run(observedAt, now, existingEquivalent.id);
      return {
        outcome: 'reused_active' as const,
        followUp: getOneShotFollowUpDto(existingEquivalent.id, personal.ownerId, { canReadTask: input.canReadTask })!,
        validUntilSource,
        ...(scheduleIntervalMs && scheduleIntervalMs > 300_000 ? { scheduleIntervalMs } : {}),
      };
    }

    const existingSameWait = txDb
      .prepare(`
        SELECT id, revision FROM personal_attention_threads
        WHERE owner_id = ? AND follow_up_mode = 'one_shot' AND status = 'active' AND task_id = ? AND wait_id = ?
        LIMIT 1
      `)
      .get(personal.ownerId, task.id, wait.id) as { id: string; revision: number } | undefined;
    if (existingSameWait) {
      if (!input.confirmReplace) {
        return {
          outcome: 'conflict_existing_active' as const,
          existing: getOneShotFollowUpDto(existingSameWait.id, personal.ownerId, { canReadTask: input.canReadTask })!,
        };
      }
      settleOneShotThread(txDb, existingSameWait.id, {
        status: 'completed',
        terminalReason: 'stopped',
        now,
      });
    }

    const followUpId = randomUUID();
    txDb.prepare(`
      INSERT INTO personal_attention_threads(
        id, owner_id, agent_id, conversation_id, subject, summary, kind, status, authority,
        task_id, project_id, next_check_at, expires_at, last_meaningful_at, created_at, updated_at,
        follow_up_mode, wait_id, destination, check_at, valid_until, timezone, contract_key, session_input_id
      ) VALUES (?,?,?,?,?,?,'outcome','active','user_explicit',?,?,?,?,?,?,?,'one_shot',?,?,?,?,?,?,?)
    `).run(
      followUpId,
      personal.ownerId,
      personal.agentId,
      input.conversationId,
      subject,
      summary,
      task.id,
      task.projectId ?? null,
      checkAt,
      validUntil,
      observedAt,
      now,
      now,
      wait.id,
      destination,
      checkAt,
      validUntil,
      settings.timezone,
      contractKey,
      input.sessionInputId ?? null,
    );

    const evidence = createContextEvidence({
      sourceType: 'conversation',
      sourceRef: `personal-attention:${input.entryId}`,
      conversationId: input.conversationId,
      messageId: input.entryId,
      trustLevel: 'owner',
      observedAt,
    });
    txDb.prepare(
      'INSERT OR IGNORE INTO personal_attention_sources(thread_id,evidence_id,entry_id,transcript_id,conversation_id) VALUES (?,?,?,?,?)',
    ).run(followUpId, evidence.id, input.entryId, transcriptId, input.conversationId);

    txDb.prepare(`
      INSERT INTO personal_wakeups(
        id, thread_id, dedupe_key, trigger_kind, source_event_id, thread_revision, not_before, expires_at, status, created_at
      ) VALUES (?, ?, ?, 'one_shot_check', NULL, 1, ?, ?, 'pending', ?)
    `).run(randomUUID(), followUpId, oneShotWakeupKey(followUpId), checkAt, validUntil, now);

    retireCoveredProactiveItems(personal.ownerId, task.id, wait.id, now);

    log.info(
      { followUpId, taskId: task.id, waitId: wait.id, destination, checkAt, validUntil },
      'Created personal one-shot follow-up',
    );

    return {
      outcome: 'created' as const,
      followUp: getOneShotFollowUpDto(followUpId, personal.ownerId, { canReadTask: input.canReadTask })!,
      validUntilSource,
      ...(scheduleIntervalMs && scheduleIntervalMs > 300_000 ? { scheduleIntervalMs } : {}),
    };
  });
}

export function stopOneShotFollowUp(
  input: {
    ownerId: string;
    followUpId: string;
    expectedRevision?: number;
    idempotencyKey: string;
    sourceEntryId?: string;
    canReadTask?: (taskId: string) => boolean;
  },
  now = Date.now(),
): StopPersonalOneShotFollowUpResponse {
  return runSqliteWriteTransaction(db => {
    const dedupeKey = `one-shot-stop:${input.idempotencyKey}`;
    const operationJson = JSON.stringify({
      followUpId: input.followUpId,
      expectedRevision: input.expectedRevision ?? null,
    });
    const priorOp = db
      .prepare('SELECT thread_id, input_json FROM personal_strategy_versions WHERE owner_id = ? AND dedupe_key = ?')
      .get(input.ownerId, dedupeKey) as { thread_id: string; input_json: string } | undefined;
    if (priorOp) {
      if (priorOp.thread_id !== input.followUpId || priorOp.input_json !== operationJson) {
        throw new OneShotFollowUpConflictError('Stop idempotency key was already used for another operation');
      }
      const existing = getOneShotFollowUpDto(input.followUpId, input.ownerId, { canReadTask: input.canReadTask });
      if (!existing) throw new OneShotFollowUpConflictError('Follow-up is unavailable');
      return {
        outcome: existing.terminalReason === 'delivered'
          ? 'already_delivered'
          : existing.terminalReason === 'stopped'
            ? 'stopped'
            : 'already_ended',
        followUp: existing,
      };
    }

    const thread = db
      .prepare("SELECT * FROM personal_attention_threads WHERE id = ? AND owner_id = ? AND follow_up_mode = 'one_shot'")
      .get(input.followUpId, input.ownerId) as unknown as AttentionThread | undefined;
    if (!thread) {
      throw new OneShotFollowUpConflictError('Follow-up is unavailable');
    }

    if (thread.status !== 'active') {
      const currentDto = getOneShotFollowUpDto(thread.id, input.ownerId, { canReadTask: input.canReadTask })!;
      return {
        outcome: thread.terminal_reason === 'delivered'
          ? 'already_delivered'
          : thread.terminal_reason === 'stopped'
            ? 'stopped'
            : 'already_ended',
        followUp: currentDto,
      };
    }

    if (input.expectedRevision !== undefined && thread.revision !== input.expectedRevision) {
      const currentDto = getOneShotFollowUpDto(thread.id, input.ownerId, { canReadTask: input.canReadTask })!;
      throw new OneShotFollowUpConflictError('Follow-up changed; reload before stopping', currentDto);
    }

    const beforeJson = JSON.stringify({ status: thread.status, nextCheckAt: thread.next_check_at, revision: thread.revision });
    const nextRevision = thread.revision + 1;
    settleOneShotThread(db, thread.id, {
      status: 'completed',
      terminalReason: 'stopped',
      now,
      nextRevision,
    });

    const afterJson = JSON.stringify({ status: 'completed', nextCheckAt: null, revision: nextRevision });
    db.prepare(`
      INSERT INTO personal_strategy_versions(
        id, owner_id, thread_id, revision, kind, before_json, after_json, input_json, source_entry_id, feedback_id, dedupe_key, created_at
      ) VALUES (?, ?, ?, ?, 'stop', ?, ?, ?, ?, NULL, ?, ?)
    `).run(
      randomUUID(),
      input.ownerId,
      thread.id,
      nextRevision,
      beforeJson,
      afterJson,
      operationJson,
      input.sourceEntryId ?? null,
      dedupeKey,
      now,
    );

    const updated = getOneShotFollowUpDto(thread.id, input.ownerId, { canReadTask: input.canReadTask })!;
    log.info({ followUpId: thread.id, taskId: thread.task_id, revision: updated.revision }, 'Stopped personal one-shot follow-up');
    return { outcome: 'stopped', followUp: updated };
  });
}
