import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_PREDICTION_TIMEOUT_MS, NextTurnSuggestionService } from '../service.js';
import { NEXT_TURN_SUGGESTION_MAX_TOKENS, parsePrediction, generateNextTurnSuggestion } from '../generator.js';
import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { notifyUserContextChange } from '../../../user-context/changes.js';
import { ConfigSchema } from '../../../config/schema.js';
import { appendTranscriptEntry, claimNextSessionInput, closeXopcDatabase, ensureSessionRecord, finishSessionInputRun,
  getCurrentTranscriptId, insertSessionInput, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../storage/sqlite/index.js';

describe('next turn suggestions', () => {
  let dir: string;
  let enabled = true;
  let service: NextTurnSuggestionService;
  const conversationId = randomUUID() as string;
  const emit = vi.fn();
  const generate = vi.fn<typeof generateNextTurnSuggestion>();
  const origin = { type: 'endpoint' as const, endpointId: 'test-endpoint' };
  function completed(status: 'completed' | 'failed' | 'cancelled' | 'suspended' = 'completed', id = conversationId) {
    const conversationId = id;
    ensureSessionRecord(conversationId, '', { agentId: 'main', sessionType: 'chat' });
    const runId = randomUUID();
    insertSessionInput({ conversationId, id: randomUUID(), clientMessageId: randomUUID(),
      expectedTranscriptId: getCurrentTranscriptId(conversationId)!, requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: '先给方案，不要实现', origin });
    claimNextSessionInput(conversationId, runId);
    appendTranscriptEntry(conversationId, { role: 'user', content: '先给方案，不要实现', timestamp: 1 });
    appendTranscriptEntry(conversationId, { role: 'assistant', content: [{ type: 'text', text: '方案完成，第一阶段需要确认范围。' }] } as never);
    finishSessionInputRun(conversationId, runId, status);
    return runId;
  }
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-next-turn-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    seedTestAgentCatalog({ agents: [{ id: 'main', enabled: true, models: { intents: {
      fast: { primary: 'fixture/fast', fallbacks: [] },
    } } }] });
    generate.mockReset().mockResolvedValue('把第一阶段拆成可评审的任务');
    emit.mockReset();
    enabled = true;
    service = new NextTurnSuggestionService({ getConfig: () => ConfigSchema.parse({ gateway: { composerPredictions: enabled } }), emit,
      isAcceptingInput: () => false, generate, timeoutMs: 30 });
  });
  afterEach(() => {
    vi.useRealTimers();
    service.dispose();
    vi.unstubAllEnvs();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('generates once despite repeated completion, reads and locale changes', async () => {
    const run = completed();
    for (let i = 0; i < 100; i++) service.get(conversationId, i % 2 ? 'zh' : 'en');
    expect(generate).not.toHaveBeenCalled();
    service.completed(conversationId, run, Date.now());
    service.completed(conversationId, run, Date.now());
    await Promise.resolve();
    expect(service.get(conversationId, 'en').suggestion?.locale).toBe('en');
    expect(service.get(conversationId, 'zh').suggestion?.sourceRunId).toBe(run);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('drops late results and never retries on read', async () => {
    service.completed(conversationId, completed(), Date.now());
    service.changed(conversationId);
    await Promise.resolve();
    expect(service.get(conversationId, 'zh').status).toBe('none');
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('does not predict failed or stale turns', () => {
    service.completed(conversationId, completed('failed'), Date.now());
    service.completed(conversationId, completed(), 1);
    expect(generate).not.toHaveBeenCalled();
  });

  it('discards results on disable and waits for another turn after enabling', async () => {
    service.completed(conversationId, completed(), Date.now());
    await Promise.resolve();
    enabled = false;
    notifyUserContextChange({ kind: 'policy' });
    await Promise.resolve();
    expect(service.get(conversationId, 'zh').status).toBe('none');
    service.completed(conversationId, completed(), Date.now());
    enabled = true;
    expect(service.get(conversationId, 'zh').status).toBe('none');
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('rejects late results even if the provider ignores timeout', async () => {
    let finish!: (value: string) => void;
    generate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const run = completed();
    service.completed(conversationId, run, Date.now());
    await vi.waitFor(() => expect(generate.mock.calls[0][2].aborted).toBe(true));
    finish('Late reply');
    await Promise.resolve();
    service.completed(conversationId, run, Date.now());
    expect(service.get(conversationId, 'en').status).toBe('none');
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('never queues overflow or retries empty results', async () => {
    generate.mockResolvedValue(null);
    const ids = Array.from({ length: 5 }, () => String(randomUUID()));
    for (const id of ids) service.completed(id, completed('completed', id), Date.now());
    await Promise.resolve();
    for (const id of ids) expect(service.get(id, 'en')).toEqual({ status: 'none' });
    expect(generate).toHaveBeenCalledTimes(4);
  });

  it('accepts only a single bounded line or abstention, including fenced JSON', () => {
    expect(parsePrediction('{"text":"先实现第一步"}')).toBe('先实现第一步');
    expect(parsePrediction('```json\n{"text":"先实现第一步"}\n```')).toBe('先实现第一步');
    expect(parsePrediction('```\n{"text":"Check the failing test"}\n```')).toBe('Check the failing test');
    expect(parsePrediction('```json\n{"text":null}\n```')).toBeNull();
    for (const raw of ['{}', '{"text":null}', '{"prompt":"继续"}', 'bad', '{"text":"ok","extra":true}', '{"text":"line1\\nline2"}']) {
      expect(parsePrediction(raw)).toBeNull();
    }
    expect(NEXT_TURN_SUGGESTION_MAX_TOKENS).toBe(160);
    expect(DEFAULT_PREDICTION_TIMEOUT_MS).toBe(8_000);
  });
});
