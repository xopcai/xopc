import { createHash, randomUUID } from 'node:crypto';

import type { Config } from '../config/schema.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { resolveUserContextSessionAccess } from '../user-context/access-policy.js';
import { learningRoleSql } from './transcript-source.js';

export interface LearningJob {
  job_id: string; conversation_id: string; transcript_id: string; through_seq: number;
  policy_hash: string; workspace_id: string; lease_token: string; attempts: number;
  start_seq?: number | null;
  extractor_version?: string;
}

export const PERSONAL_UNDERSTANDING_VERSION = 'understanding-v3';

function stablePolicy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stablePolicy);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, child]) => [key, stablePolicy(child)]));
}

/** Invalidate learning only for changes affecting evidence, permissions, scope or model routing. */
export function learningPolicyHash(config: Config): string {
  const db = getSqliteDatabase();
  const settings = db.prepare('SELECT defaults_json, default_agent_id FROM agent_catalog_settings WHERE singleton_id = 1').get() as
    { defaults_json: string; default_agent_id: string } | undefined;
  const routes = (models: { chat?: unknown; intents?: { understanding?: unknown } } = {}) => ({
    chat: models.chat, understanding: models.intents?.understanding,
  });
  const agents = (db.prepare(`SELECT id, enabled, workspace_override, overrides_json, deleted_at FROM agents ORDER BY id`).all() as
    Array<{ id: string; enabled: number; workspace_override: string; overrides_json: string; deleted_at: number | null }>).map(a => ({
      id: a.id, enabled: a.enabled, workspace: a.workspace_override, deleted: a.deleted_at !== null,
      models: routes(JSON.parse(a.overrides_json).models),
    }));
  const u = config.userContext;
  const policy = { version: 2, enabled: u.enabled,
    userModel: { enabled: u.userModel.enabled, writePolicy: u.userModel.writePolicy,
      sensitiveWritePolicy: u.userModel.sensitiveWritePolicy, processingPolicy: u.userModel.processingPolicy,
      extraction: u.userModel.extraction },
    knowledge: { enabled: u.knowledgeMemory.enabled, writePolicy: u.knowledgeMemory.writePolicy,
      readScopes: u.knowledgeMemory.readScopes, contentSources: u.knowledgeMemory.contentSources,
      maxBatchChars: u.knowledgeMemory.learning?.maxBatchChars ?? 30000 },
    defaultAgent: settings?.default_agent_id, models: routes(settings ? JSON.parse(settings.defaults_json).models : {}), agents };
  return createHash('sha256').update(JSON.stringify(stablePolicy(policy))).digest('hex');
}

const TRIVIAL_ACKNOWLEDGEMENT_RE = /^(?:(?:好(?:的|呀|嘞|吧)?|收到|明白|了解|知道了|行(?:吧|的)?|嗯+|哦+|谢谢|多谢|感谢|没问题|可以|ok(?:ay)?|k|got\s+it|thanks(?:\s+a\s+lot)?|thank\s+you|yes|yep|sure|roger|ack)[!！。.,，~～\s]*){1,2}$/iu;

export function isTrivialMemoryTurnText(rawPayloadJson: string): boolean {
  try {
    const parsed = JSON.parse(rawPayloadJson) as { content?: unknown };
    const text = (typeof parsed.content === 'string'
      ? parsed.content
      : Array.isArray(parsed.content)
        ? parsed.content.map(part => (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text' ? String((part as { text?: unknown }).text ?? '') : '')).join('\n')
        : ''
    ).replace(/^\[[^\]]+\]\s*/u, '').trim();
    return !text || (text.length <= 24 && TRIVIAL_ACKNOWLEDGEMENT_RE.test(text));
  } catch {
    return false;
  }
}

/** Recover learning intent from authoritative rows, including notifications lost in a crash. */
export function enqueueConversationLearning(config: Config, conversationId: string, workspaceId: string,
  force = false, now = Date.now(), rebuild?: { version: string; transcriptId?: string }): string | undefined {
  const access = resolveUserContextSessionAccess(config, conversationId);
  if ((!access.userModel || config.userContext.userModel.writePolicy === 'deny')
    && (!access.knowledge || config.userContext.knowledgeMemory.writePolicy === 'deny')) return;
  const idleMs = config.userContext.knowledgeMemory.learning?.idleFlushMs ?? 60_000;
  return runSqliteWriteTransaction(db => {
    const transcript = db.prepare('SELECT active_transcript_id FROM sessions WHERE conversation_id = ?').get(conversationId) as { active_transcript_id: string } | undefined;
    if (!transcript?.active_transcript_id) return;
    const id = rebuild?.transcriptId ?? transcript.active_transcript_id;
    if (!db.prepare('SELECT 1 FROM transcripts WHERE transcript_id = ? AND conversation_id = ?')
      .get(id, conversationId)) return;
    if (rebuild && (!access.userModel || config.userContext.userModel.writePolicy !== 'allow')) return;
    if (rebuild && db.prepare(`SELECT 1 FROM memory_learning_jobs
      WHERE conversation_id = ? AND transcript_id = ? AND extractor_version = ? AND policy_hash = ?`)
      .get(conversationId, id, rebuild.version, learningPolicyHash(config))) return;
    const last = db.prepare(`SELECT MAX(seq) AS seq, MAX(created_at) AS last_at FROM transcript_entries
      WHERE transcript_id = ? AND ${learningRoleSql('assistant')}`).get(id) as { seq: number | null; last_at: number | null };
    if (!last.seq) return;
    db.prepare(`INSERT OR IGNORE INTO memory_learning_cursors(conversation_id, transcript_id, updated_at) VALUES (?, ?, ?)`)
      .run(conversationId, id, now);
    const cursor = db.prepare('SELECT processed_seq FROM memory_learning_cursors WHERE conversation_id = ? AND transcript_id = ?')
      .get(conversationId, id) as { processed_seq: number };
    if (!force && cursor.processed_seq >= last.seq) return;
    const userRows = db.prepare(`SELECT payload_json FROM transcript_entries WHERE transcript_id = ? AND seq > ? AND ${learningRoleSql('user')}`)
      .all(id, cursor.processed_seq) as Array<{ payload_json: string }>;
    if (!force && !rebuild && userRows.length > 0 && userRows.every(row => isTrivialMemoryTurnText(row.payload_json))) {
      db.prepare(`UPDATE memory_learning_cursors SET processed_seq = MAX(processed_seq, ?), observed_seq = MAX(observed_seq, ?), updated_at = ?
        WHERE conversation_id = ? AND transcript_id = ?`).run(last.seq, last.seq, now, conversationId, id);
      return undefined;
    }
    const count = { n: userRows.length };
    const isIdle = now - (last.last_at ?? now) >= idleMs;
    const due = force || count.n >= config.userContext.userModel.extraction.reviewIntervalTurns || isIdle;

    // Recency buffer: when an active conversation triggers on turn count (before going idle),
    // hold back the latest in-flight assistant turn so half-finished discussions are distilled
    // only after additional turns arrive or the conversation goes idle.
    let targetThroughSeq = last.seq;
    if (!force && !rebuild && !isIdle && count.n >= config.userContext.userModel.extraction.reviewIntervalTurns) {
      const assistantSeqs = db.prepare(`SELECT seq FROM transcript_entries
        WHERE transcript_id = ? AND seq > ? AND ${learningRoleSql('assistant')} ORDER BY seq DESC LIMIT 2`)
        .all(id, cursor.processed_seq) as Array<{ seq: number }>;
      if (assistantSeqs.length >= 2) {
        targetThroughSeq = assistantSeqs[1].seq;
      }
    }

    const jobId = randomUUID();
    const inserted = db.prepare(`INSERT OR IGNORE INTO memory_learning_jobs(job_id, conversation_id, transcript_id,
      through_seq, start_seq, extractor_version, policy_hash, workspace_id, state, next_attempt_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`).run(jobId, conversationId, id, targetThroughSeq,
        force ? 0 : null, rebuild?.version ?? (force ? `3:rebuild:${jobId}` : `3:${cursor.processed_seq}`),
        learningPolicyHash(config), workspaceId, due ? now : (last.last_at ?? now) + idleMs, now, now);
    db.prepare(`UPDATE memory_learning_cursors SET observed_seq = MAX(observed_seq, ?), updated_at = ?
      WHERE conversation_id = ? AND transcript_id = ?`).run(last.seq, now, conversationId, id);
    return inserted.changes ? jobId : undefined;
  });
}

export function claimLearningJob(now = Date.now()): LearningJob | undefined {
  return runSqliteWriteTransaction(db => {
    const expiredPoison = db.prepare(`SELECT job_id, conversation_id, transcript_id, through_seq, start_seq
      FROM memory_learning_jobs WHERE state = 'running' AND attempts >= 3 AND lease_until < ?`).all(now) as Array<{
        job_id: string;
        conversation_id: string;
        transcript_id: string;
        through_seq: number;
        start_seq: number | null;
      }>;
    if (expiredPoison.length > 0) {
      db.prepare("UPDATE memory_learning_jobs SET state = 'failed', error_code = 'lease_expired', lease_token = NULL, lease_until = NULL, updated_at = ? WHERE state = 'running' AND attempts >= 3 AND lease_until < ?").run(now, now);
      // Bounded skip: advance incremental cursor past repeatedly-crashing poison batches so future turns are not wedged.
      for (const poison of expiredPoison) {
        if (poison.start_seq == null) {
          db.prepare(`UPDATE memory_learning_cursors SET processed_seq = MAX(processed_seq, ?), updated_at = ?
            WHERE conversation_id = ? AND transcript_id = ?`).run(poison.through_seq, now, poison.conversation_id, poison.transcript_id);
        }
      }
    }
    const row = db.prepare(`SELECT * FROM memory_learning_jobs j WHERE
      ((state IN ('queued', 'retry_wait') AND next_attempt_at <= ?) OR (state = 'running' AND lease_until < ?))
      AND NOT EXISTS (SELECT 1 FROM memory_learning_jobs other WHERE other.conversation_id = j.conversation_id
        AND other.state = 'running' AND other.lease_until >= ? AND other.job_id != j.job_id)
      AND attempts < 3 ORDER BY created_at LIMIT 1`).get(now, now, now) as unknown as LearningJob | undefined;
    if (!row) return;
    const token = randomUUID();
    db.prepare(`UPDATE memory_learning_jobs SET state = 'running', lease_token = ?, lease_until = ?,
      attempts = attempts + 1, updated_at = ? WHERE job_id = ?`).run(token, now + 180_000, now, row.job_id);
    return { ...row, lease_token: token, attempts: row.attempts + 1 };
  });
}

export function renewLearningLease(job: LearningJob): boolean {
  return Boolean(getSqliteDatabase().prepare(`UPDATE memory_learning_jobs SET lease_until = ?
    WHERE job_id = ? AND state = 'running' AND lease_token = ?`).run(Date.now() + 180_000, job.job_id, job.lease_token).changes);
}

/** Apply model results and advance progress atomically under the current lease. */
export function finishLearningJob(job: LearningJob, apply: () => void, processedThrough = job.through_seq): boolean {
  return runSqliteWriteTransaction(db => {
    const current = db.prepare(`SELECT 1 FROM memory_learning_jobs WHERE job_id = ? AND state = 'running'
      AND lease_token = ? AND lease_until >= ?`).get(job.job_id, job.lease_token, Date.now());
    if (!current) return false;
    apply();
    db.prepare(`UPDATE memory_learning_cursors SET processed_seq = MAX(processed_seq, ?), updated_at = ?
      WHERE conversation_id = ? AND transcript_id = ?`).run(processedThrough, Date.now(), job.conversation_id, job.transcript_id);
    db.prepare(`UPDATE memory_learning_jobs SET state = 'succeeded', lease_token = NULL, lease_until = NULL, updated_at = ? WHERE job_id = ?`)
      .run(Date.now(), job.job_id);
    db.prepare(`UPDATE memory_learning_jobs SET state = 'canceled', updated_at = ? WHERE conversation_id = ?
      AND transcript_id = ? AND through_seq <= ? AND start_seq IS NULL AND state IN ('queued','retry_wait')`)
      .run(Date.now(), job.conversation_id, job.transcript_id, processedThrough);
    if (processedThrough < job.through_seq) {
      const nextId = randomUUID();
      db.prepare(`INSERT INTO memory_learning_jobs(job_id, conversation_id, transcript_id, through_seq,
        start_seq, extractor_version, policy_hash, workspace_id, state, next_attempt_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`).run(nextId, job.conversation_id,
          job.transcript_id, job.through_seq, job.start_seq == null ? null : processedThrough,
          job.extractor_version?.startsWith('understanding-') ? `${job.extractor_version.split(':')[0]}:${processedThrough}`
            : job.start_seq == null ? `3:${processedThrough}` : `3:rebuild:${nextId}`, job.policy_hash,
          job.workspace_id, Date.now(), Date.now(), Date.now());
    }
    return true;
  });
}

export function failLearningJob(job: LearningJob, errorCode: string, canceled = false): void {
  const now = Date.now();
  const nextState = canceled ? 'canceled' : job.attempts >= 3 ? 'failed' : 'retry_wait';
  runSqliteWriteTransaction(db => {
    const res = db.prepare(`UPDATE memory_learning_jobs SET state = ?, error_code = ?, lease_token = NULL,
      lease_until = NULL, next_attempt_at = ?, updated_at = ? WHERE job_id = ? AND lease_token = ?`)
      .run(nextState, errorCode, now + 30_000 * 2 ** job.attempts, now, job.job_id, job.lease_token);
    // Poison-batch bounded skip: after hitting max attempts on an incremental batch, advance the
    // cursor past `through_seq` so a single unprocessable batch cannot permanently wedge future learning.
    if (res.changes > 0 && nextState === 'failed' && job.start_seq == null) {
      db.prepare(`UPDATE memory_learning_cursors SET processed_seq = MAX(processed_seq, ?), updated_at = ?
        WHERE conversation_id = ? AND transcript_id = ?`).run(job.through_seq, now, job.conversation_id, job.transcript_id);
    }
  });
}

export function learningStatus(config?: Config): { jobs: unknown[]; coverage: unknown[] } {
  const db = getSqliteDatabase();
  return {
    jobs: db.prepare(`SELECT state, error_code AS errorCode, COUNT(*) AS count FROM memory_learning_jobs
      ${config ? 'WHERE policy_hash = ?' : ''} GROUP BY state, error_code`).all(...(config ? [learningPolicyHash(config)] : [])),
    coverage: db.prepare('SELECT record_class AS recordClass, status, verification, COUNT(*) AS count FROM knowledge_items GROUP BY record_class, status, verification').all(),
  };
}
