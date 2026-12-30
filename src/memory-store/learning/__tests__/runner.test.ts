import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveModel } from '../../../providers/index.js';
import { setSessionConfig } from '../../../storage/sqlite/config-repository.js';
import { ConfigSchema } from '../../../config/schema.js';
import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../storage/sqlite/index.js';
import { ensureSessionRecord } from '../../../storage/sqlite/session-repository.js';
import { appendTranscriptEntry } from '../../../storage/sqlite/transcript-repository.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { claimLearningJob, enqueueConversationLearning } from '../repository.js';
import { runPersistentLearningJob } from '../../../agent/background-review/run-background-review.js';

const extractMarkdown = vi.hoisted(() => vi.fn());
vi.mock('../../../providers/index.js', () => ({
  getDefaultModelSync: () => 'test/model',
  getApiKeySync: () => 'test',
  resolveModel: vi.fn(() => ({ provider: 'test', id: 'model', baseUrl: 'http://localhost:1234', contextWindow: 10000, api: 'test' })),
}));
vi.mock('../../../providers/extension-stream-bridge.js', () => ({ createExtensionAwareStreamFn: () => vi.fn() }));
vi.mock('../../index.js', () => ({
  extractMarkdownMemoryFromTranscript: extractMarkdown,
}));

const id = '4dffa204-0300-4d2d-89ce-55305490c550';

describe('learning worker integration (Memory 2.0 single-extractor)', () => {
  beforeEach(() => {
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: ':memory:' });
    seedTestAgentCatalog();
    extractMarkdown.mockReset();
    extractMarkdown.mockResolvedValue({ status: 'succeeded', writtenFiles: [] });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
  });

  it('runs a persisted job through Memory 2.0 markdown extraction only and marks it succeeded', async () => {
    ensureSessionRecord(id, '/workspace', { agentId: 'main', sourceChannel: 'webchat', sessionType: 'chat' });
    appendTranscriptEntry(id, { role: 'user', content: 'Atlas uses SQLite for local deployment.', timestamp: Date.now() });
    appendTranscriptEntry(id, { role: 'assistant', content: 'Noted.', timestamp: Date.now() } as never);

    const config = ConfigSchema.parse({});
    enqueueConversationLearning(config, id, '/workspace', true);
    const job = claimLearningJob();
    expect(job).toBeTruthy();

    await runPersistentLearningJob(job!, () => config);

    expect(extractMarkdown).toHaveBeenCalledOnce();
    expect(extractMarkdown.mock.calls[0]?.[0]).toMatchObject({
      conversationId: id,
    });
    expect(getSqliteDatabase().prepare('SELECT state FROM memory_learning_jobs').get()).toMatchObject({
      state: 'succeeded',
    });
  });

  it('rejects remote models for local-only learning', async () => {
    ensureSessionRecord(id, '/workspace', { agentId: 'main', sourceChannel: 'webchat', sessionType: 'chat' });
    appendTranscriptEntry(id, { role: 'user', content: 'Use SQLite for local deployments.', timestamp: Date.now() });
    appendTranscriptEntry(id, { role: 'assistant', content: 'OK', timestamp: Date.now() } as never);
    const config = ConfigSchema.parse({ userContext: { userModel: { processingPolicy: 'local_only' } } });
    enqueueConversationLearning(config, id, '/workspace', true);
    vi.mocked(resolveModel).mockReturnValueOnce({ baseUrl: 'https://remote.example' } as never);
    await runPersistentLearningJob(claimLearningJob()!, () => config);
    expect(extractMarkdown).not.toHaveBeenCalled();
    expect(getSqliteDatabase().prepare('SELECT state, error_code FROM memory_learning_jobs').get())
      .toMatchObject({ state: 'canceled', error_code: 'processing_policy' });
  });

  it('rechecks the session permission before saving a pending model response', async () => {
    ensureSessionRecord(id, '/workspace', { agentId: 'main', sourceChannel: 'webchat', sessionType: 'chat' });
    appendTranscriptEntry(id, { role: 'user', content: 'Use SQLite for local deployments.', timestamp: Date.now() });
    appendTranscriptEntry(id, { role: 'assistant', content: 'OK', timestamp: Date.now() } as never);
    const config = ConfigSchema.parse({});
    enqueueConversationLearning(config, id, '/workspace', true);
    extractMarkdown.mockImplementationOnce(({ canWrite }) => {
      expect(canWrite()).toBe(true);
      setSessionConfig(id, { userContextMode: 'temporary' }, '/tmp');
      expect(canWrite()).toBe(false);
    });
    await runPersistentLearningJob(claimLearningJob()!, () => config);
    expect(getSqliteDatabase().prepare('SELECT state FROM memory_learning_jobs').get()?.state).toBe('canceled');
  });

  it('skips non-eligible jobs cleanly without invoking extraction', async () => {
    ensureSessionRecord(id, '/workspace', { agentId: 'main', sourceChannel: 'webchat', sessionType: 'chat' });
    const config = ConfigSchema.parse({ userContext: { enabled: false } });
    enqueueConversationLearning(config, id, '/workspace', true);
    const job = claimLearningJob();
    if (job) {
      await runPersistentLearningJob(job, () => config);
      expect(extractMarkdown).not.toHaveBeenCalled();
    }
  });
});
