import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { UserModelConfigSchema } from '../../../user-context/config.js';
import { ConfigSchema } from '../../../config/schema.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../storage/sqlite/index.js';
import { ensureSessionRecord } from '../../../storage/sqlite/session-repository.js';
import { appendTranscriptEntry } from '../../../storage/sqlite/transcript-repository.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { setSessionConfig } from '../../../storage/sqlite/config-repository.js';
import { MemoryLearningService } from '../service.js';
import { bindOwnerIdentity } from '../../../user-context/identity-bindings.js';
import { resolveUserContextSessionAccess } from '../../../user-context/access-policy.js';
import { claimLearningJob, enqueueConversationLearning, failLearningJob, finishLearningJob, PERSONAL_UNDERSTANDING_VERSION } from '../repository.js';

const id = '4dffa204-0300-4d2d-89ce-55305490c550';
const config = ConfigSchema.parse({});
function seed(source = 'webchat'): void {
  ensureSessionRecord(id, '', { agentId: 'main', sourceChannel: source, sourceChatId: 'owner', sessionType: 'chat',
    routing: { agentId: 'main', source, accountId: 'default', peerKind: 'direct', peerId: 'owner' } });
  appendTranscriptEntry(id, { role: 'user', content: 'Atlas 使用 SQLite，因为需要本地部署。', timestamp: Date.now() });
  appendTranscriptEntry(id, { role: 'assistant', content: '已实现。', timestamp: Date.now(), stopReason: 'stop' } as never);
}

describe('persistent memory learning', () => {
  beforeEach(() => { resetXopcDatabaseSingletonForTest(); openXopcDatabase({ path: ':memory:' }); });
  afterEach(() => { closeXopcDatabase(); resetXopcDatabaseSingletonForTest(); });

  it('recovers native voice turns in canonical owner conversations without routing JSON', async () => {
    ensureSessionRecord(id, '', { agentId: 'main', sourceChannel: 'webchat', sourceChatId: '', sessionType: 'chat' });
    for (const [role, content] of [['user', '以后叫我小林。'], ['assistant', '好的，小林。']] as const) {
      appendTranscriptEntry(id, { role: 'custom', customType: 'voice_omni_transcript', content,
        details: { role, itemId: role, callId: 'voice-test', interrupted: false }, display: true, timestamp: Date.now() });
    }
    getSqliteDatabase().prepare('UPDATE transcript_entries SET created_at = ?').run(Date.now() - 61_000);
    const execute = async (job: Parameters<typeof finishLearningJob>[0]) => { finishLearningJob(job, () => {}); };
    const service = new MemoryLearningService({ getConfig: () => config, workspaceForSession: () => '/workspace', execute });
    await service.runNow(); service.stop();
    expect(getSqliteDatabase().prepare('SELECT state FROM memory_learning_jobs').get()).toMatchObject({ state: 'succeeded' });
    expect(getSqliteDatabase().prepare('SELECT processed_seq FROM memory_learning_cursors').get()).toMatchObject({ processed_seq: 2 });
  });

  it('does not infer owner speech from missing routing on internal conversations', async () => {
    ensureSessionRecord(id, '', { agentId: 'main', sourceChannel: 'webchat', sessionType: 'subagent' });
    for (const role of ['user', 'assistant'] as const) appendTranscriptEntry(id, {
      role: 'custom', customType: 'voice_omni_transcript', content: 'Internal text is not owner identity evidence.',
      details: { role, itemId: role, callId: 'internal-test', interrupted: false }, timestamp: Date.now(),
    });
    const service = new MemoryLearningService({ getConfig: () => config, workspaceForSession: () => '/workspace',
      execute: async () => { throw new Error('Internal evidence must not be selected'); } });
    await service.runNow(); service.stop();
    expect(getSqliteDatabase().prepare('SELECT COUNT(*) AS n FROM memory_learning_jobs').get()).toEqual({ n: 0 });
  });

  it('recovers idle short conversations without an in-memory turn counter', () => {
    seed();
    const now = Date.now();
    expect(enqueueConversationLearning(config, id, '/workspace', false, now)).toBeTypeOf('string');
    expect(claimLearningJob(now)).toBeUndefined();
    const job = claimLearningJob(now + 60_001)!;
    expect(job).toBeDefined();
    expect(enqueueConversationLearning(config, id, '/workspace', false, now)).toBeUndefined();
    expect(finishLearningJob(job, () => {})).toBe(true);
    expect(enqueueConversationLearning(config, id, '/workspace', false, now + 60_002)).toBeUndefined();
  });

  it('skips queueing LLM extraction jobs for trivial one-word acknowledgement turns', () => {
    ensureSessionRecord(id, '', { agentId: 'main', sourceChannel: 'webchat', sourceChatId: 'owner', sessionType: 'chat',
      routing: { agentId: 'main', source: 'webchat', accountId: 'default', peerKind: 'direct', peerId: 'owner' } });
    appendTranscriptEntry(id, { role: 'user', content: '好的，收到！', timestamp: Date.now() });
    appendTranscriptEntry(id, { role: 'assistant', content: '随时找我。', timestamp: Date.now(), stopReason: 'stop' } as never);
    expect(enqueueConversationLearning(config, id, '/workspace', false, Date.now())).toBeUndefined();
    expect(getSqliteDatabase().prepare('SELECT processed_seq FROM memory_learning_cursors').get()).toMatchObject({ processed_seq: 2 });
  });

  it('recovers work directly from persisted rows during the service scan', async () => {
    seed();
    getSqliteDatabase().prepare('UPDATE transcript_entries SET created_at = ?').run(Date.now() - 61_000);
    let executed = 0;
    const service = new MemoryLearningService({ getConfig: () => config, workspaceForSession: () => '/workspace',
      execute: async job => { executed += 1; finishLearningJob(job, () => {}); } });
    await service.runNow(); service.stop();
    expect(executed).toBe(1);
    expect(getSqliteDatabase().prepare('SELECT state FROM memory_learning_jobs').get()).toMatchObject({ state: 'succeeded' });
  });

  it('queues the next bounded batch atomically instead of waiting for another interactive turn', () => {
    seed(); enqueueConversationLearning(config, id, '/workspace', true);
    const job = claimLearningJob()!;
    finishLearningJob(job, () => {}, job.through_seq - 1);
    expect(claimLearningJob()).toMatchObject({ start_seq: job.through_seq - 1, through_seq: job.through_seq });
  });

  it('rebuilds previously processed personal understanding once and preserves bounded continuation', () => {
    seed();
    enqueueConversationLearning(config, id, '/workspace', true);
    finishLearningJob(claimLearningJob()!, () => {});
    expect(enqueueConversationLearning(config, id, '/workspace', true, Date.now(), { version: PERSONAL_UNDERSTANDING_VERSION })).toBeTypeOf('string');
    const job = claimLearningJob()!;
    expect(job).toMatchObject({ start_seq: 0, extractor_version: PERSONAL_UNDERSTANDING_VERSION });
    finishLearningJob(job, () => {}, job.through_seq - 1);
    expect(claimLearningJob()).toMatchObject({ start_seq: job.through_seq - 1, extractor_version: `${PERSONAL_UNDERSTANDING_VERSION}:${job.through_seq - 1}` });
    expect(enqueueConversationLearning(config, id, '/workspace', true, Date.now(), { version: PERSONAL_UNDERSTANDING_VERSION })).toBeUndefined();
    expect(enqueueConversationLearning(config, id, '/workspace', true, Date.now(), {
      version: 'test', transcriptId: 'missing-transcript',
    })).toBeUndefined();
  });

  it('does not schedule personal rebuilds when personal writes are denied or the conversation is temporary', () => {
    seed();
    const denied = ConfigSchema.parse({ userContext: { userModel: { writePolicy: 'deny' } } });
    expect(enqueueConversationLearning(denied, id, '/workspace', true, Date.now(), { version: PERSONAL_UNDERSTANDING_VERSION })).toBeUndefined();
    setSessionConfig(id, { userContextMode: 'temporary' }, '/tmp');
    expect(enqueueConversationLearning(config, id, '/workspace', true, Date.now(), { version: PERSONAL_UNDERSTANDING_VERSION })).toBeUndefined();
  });

  it('rejects a stale worker after another worker recovers its lease', () => {
    seed(); enqueueConversationLearning(config, id, '/workspace', true);
    const first = claimLearningJob()!;
    getSqliteDatabase().prepare('UPDATE memory_learning_jobs SET lease_until = 0 WHERE job_id = ?').run(first.job_id);
    const second = claimLearningJob()!;
    let writes = 0;
    expect(finishLearningJob(first, () => { writes += 1; })).toBe(false);
    expect(finishLearningJob(second, () => { writes += 1; })).toBe(true);
    expect(writes).toBe(1);
  });

  it('rolls back both memory effects and progress when applying results fails', () => {
    seed(); enqueueConversationLearning(config, id, '/workspace', true);
    const job = claimLearningJob()!;
    expect(() => finishLearningJob(job, () => {
      getSqliteDatabase().prepare('UPDATE memory_learning_cursors SET processed_seq = 99').run();
      throw new Error('commit failed');
    })).toThrow('commit failed');
    expect(getSqliteDatabase().prepare('SELECT processed_seq FROM memory_learning_cursors').get()).toMatchObject({ processed_seq: 0 });
    failLearningJob(job, 'test_failure');
    expect(getSqliteDatabase().prepare('SELECT state FROM memory_learning_jobs').get()).toMatchObject({ state: 'retry_wait' });
  });

  it('counts current learning jobs against the daily budget and ignores retired review options', async () => {
    const limited = ConfigSchema.parse({ userContext: {
      userModel: { maintenance: { enabled: true }, extraction: { crossSessionObservations: true } },
      knowledgeMemory: { learning: { evidenceReview: true, maxDailyBatches: 1 } },
    } });
    expect(limited.userContext.userModel).not.toHaveProperty('maintenance');
    expect(UserModelConfigSchema.toJSONSchema().properties).not.toHaveProperty('maintenance');
    expect(ConfigSchema.safeParse({ userContext: { userModel: { maintenance: {}, writePolcy: 'deny' } } }).success).toBe(false);
    expect(limited.userContext.knowledgeMemory.learning).not.toHaveProperty('evidenceReview');
    seed();
    enqueueConversationLearning(limited, id, '/workspace', true);
    finishLearningJob(claimLearningJob()!, () => {});
    enqueueConversationLearning(limited, id, '/workspace', true);
    const service = new MemoryLearningService({ getConfig: () => limited, workspaceForSession: () => '/workspace',
      execute: async job => { finishLearningJob(job, () => {}); } });
    await service.runNow();
    expect(claimLearningJob()).toBeDefined();
  });

  it('requires explicit owner binding for channel direct messages and preserves temporary mode', () => {
    seed('telegram');
    expect(resolveUserContextSessionAccess(config, id).enabled).toBe(false);
    bindOwnerIdentity({ channel: 'telegram', accountId: 'default', peerId: 'owner' });
    expect(resolveUserContextSessionAccess(config, id).enabled).toBe(true);
    setSessionConfig(id, { userContextMode: 'temporary' }, '/tmp');
    expect(enqueueConversationLearning(config, id, '/workspace', true)).toBeUndefined();
  });

  it('holds back the latest in-flight turn in a recency buffer on active conversations until idle', () => {
    const fastReview = ConfigSchema.parse({
      userContext: { userModel: { extraction: { reviewIntervalTurns: 2 } } },
    });
    const now = Date.now();
    ensureSessionRecord(id, '', {
      agentId: 'main', sourceChannel: 'webchat', sourceChatId: 'owner', sessionType: 'chat',
      routing: { agentId: 'main', source: 'webchat', accountId: 'default', peerKind: 'direct', peerId: 'owner' },
    });
    appendTranscriptEntry(id, { role: 'user', content: '项目 A 使用 PostgreSQL。', timestamp: now });
    appendTranscriptEntry(id, { role: 'assistant', content: '明白了。', timestamp: now, stopReason: 'stop' } as never);
    appendTranscriptEntry(id, { role: 'user', content: '另外我们还在讨论缓存方案，先别定。', timestamp: now });
    appendTranscriptEntry(id, { role: 'assistant', content: '好的，我们继续讨论。', timestamp: now, stopReason: 'stop' } as never);

    // Active conversation hits reviewIntervalTurns (2): extracts up to seq 2, keeping seq 3-4 in recency buffer
    expect(enqueueConversationLearning(fastReview, id, '/workspace', false, now)).toBeTypeOf('string');
    const firstJob = claimLearningJob(now)!;
    expect(firstJob.through_seq).toBe(2);
    expect(finishLearningJob(firstJob, () => {})).toBe(true);

    // Once conversation goes idle past idleFlushMs, the remaining tail (seq 3-4) flushes cleanly
    const afterIdle = now + 61_000;
    expect(enqueueConversationLearning(fastReview, id, '/workspace', false, afterIdle)).toBeTypeOf('string');
    const tailJob = claimLearningJob(afterIdle)!;
    expect(tailJob.through_seq).toBe(4);
    expect(finishLearningJob(tailJob, () => {})).toBe(true);
  });

  it('advances cursor past a poison batch after max attempts so future turns are never permanently wedged', () => {
    seed();
    const now = Date.now();
    enqueueConversationLearning(config, id, '/workspace', false, now);

    // Fail the same incremental batch 3 times
    for (let attempt = 1; attempt <= 3; attempt++) {
      const job = claimLearningJob(now + 60_001 + attempt * 1_000_000)!;
      expect(job.attempts).toBe(attempt);
      failLearningJob(job, 'extraction_failed');
    }

    // Cursor must have force-advanced past the poison batch (seq 2)
    expect(getSqliteDatabase().prepare('SELECT processed_seq FROM memory_learning_cursors').get()).toMatchObject({
      processed_seq: 2,
    });

    // Subsequent turns enqueue cleanly instead of being blocked by the failed job
    const later = now + 10_000_000;
    appendTranscriptEntry(id, { role: 'user', content: '后续新事实：接口超时统一设 15 秒。', timestamp: later });
    appendTranscriptEntry(id, { role: 'assistant', content: '记下了。', timestamp: later, stopReason: 'stop' } as never);
    expect(enqueueConversationLearning(config, id, '/workspace', false, later + 61_000)).toBeTypeOf('string');
    const nextJob = claimLearningJob(later + 61_000)!;
    expect(nextJob.through_seq).toBe(4);
    expect(finishLearningJob(nextJob, () => {})).toBe(true);
  });
});
