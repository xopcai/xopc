import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Api, Model } from '@earendil-works/pi-ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_PREDICTION_TIMEOUT_MS, NextTurnSuggestionService } from '../service.js';
import {
  NEXT_TURN_NONE_SENTINEL,
  NEXT_TURN_SUGGESTION_MAX_CHARS,
  NEXT_TURN_SUGGESTION_MAX_TOKENS,
  parsePrediction,
  generateNextTurnSuggestion,
} from '../generator.js';
import {
  canReuseWarmTurnContext,
  clearAllWarmTurnContexts,
  getWarmTurnContext,
  recordWarmTurnContext,
  UNCACHED_WARM_PREFIX_MAX_TOKENS,
  type WarmTurnContext,
} from '../warm-context.js';
import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { notifyUserContextChange } from '../../../user-context/changes.js';
import { ConfigSchema } from '../../../config/schema.js';
import {
  appendTranscriptEntry,
  claimNextSessionInput,
  closeXopcDatabase,
  ensureSessionRecord,
  finishSessionInputRun,
  getCurrentTranscriptId,
  insertSessionInput,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../storage/sqlite/index.js';

function makeModel(overrides: Partial<Model<Api>> = {}): Model<Api> {
  return {
    id: 'main-model',
    name: 'Main Model',
    provider: 'custom-provider',
    api: 'openai-completions',
    baseUrl: 'https://example.invalid/v1',
    reasoning: false,
    input: ['text'],
    contextWindow: 128_000,
    maxTokens: 4096,
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
    ...overrides,
  };
}

function makeWarmContext(overrides: Partial<WarmTurnContext> & {
  conversationId: string;
  transcriptId: string;
  runId: string;
}): WarmTurnContext {
  const model = overrides.model ?? makeModel();
  return {
    model,
    modelRef: `${model.provider}/${model.id}`,
    systemPrompt: 'You are a helpful coding assistant.',
    tools: [],
    messages: [
      { role: 'user', content: '先给方案，不要实现', timestamp: 1 },
      {
        role: 'assistant',
        content: [{ type: 'text', text: '方案完成，第一阶段需要确认范围。' }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: 10,
          output: 10,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 20,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'stop',
        timestamp: 2,
      },
    ],
    estimatedContextTokens: 4_000,
    promptCachePolicy: { mode: 'auto', lifetime: 'short' },
    capturedAtMs: Date.now(),
    ...overrides,
  };
}

describe('next turn suggestions', () => {
  let dir: string;
  let enabled = true;
  let service: NextTurnSuggestionService;
  const conversationId = randomUUID() as string;
  const emit = vi.fn();
  const generate = vi.fn<typeof generateNextTurnSuggestion>();
  const origin = { type: 'endpoint' as const, endpointId: 'test-endpoint' };

  function completed(status: 'completed' | 'failed' | 'cancelled' | 'suspended' = 'completed', id = conversationId) {
    ensureSessionRecord(id, '', { agentId: 'main', sessionType: 'chat' });
    const runId = randomUUID();
    insertSessionInput({
      conversationId: id,
      id: randomUUID(),
      clientMessageId: randomUUID(),
      expectedTranscriptId: getCurrentTranscriptId(id)!,
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: '先给方案，不要实现',
      origin,
    });
    claimNextSessionInput(id, runId);
    appendTranscriptEntry(id, { role: 'user', content: '先给方案，不要实现', timestamp: 1 });
    appendTranscriptEntry(id, { role: 'assistant', content: [{ type: 'text', text: '方案完成，第一阶段需要确认范围。' }] } as never);
    finishSessionInputRun(id, runId, status);
    return runId;
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-next-turn-'));
    clearAllWarmTurnContexts();
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    seedTestAgentCatalog({
      agents: [{
        id: 'main',
        enabled: true,
        models: {
          chat: { primary: 'fixture/main-chat', fallbacks: [] },
          intents: {
            fast: { primary: 'fixture/fast', fallbacks: [] },
          },
        },
      }],
    });
    generate.mockReset().mockResolvedValue('把第一阶段拆成可评审的任务');
    emit.mockReset();
    enabled = true;
    service = new NextTurnSuggestionService({
      getConfig: () => ConfigSchema.parse({ gateway: { composerPredictions: enabled } }),
      emit,
      isAcceptingInput: () => false,
      generate,
      timeoutMs: 30,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    service.dispose();
    clearAllWarmTurnContexts();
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
    // Inherits chat main model by default instead of downgrading to `fast`.
    expect(generate.mock.calls[0]?.[1]).toBe('fixture/main-chat');
  });

  it('inherits warm main model and reuses warm prefix when prompt cache is supported even on long sessions', async () => {
    const run = completed();
    const transcriptId = getCurrentTranscriptId(conversationId)!;
    const cachedModel = makeModel({
      provider: 'openai',
      id: 'gpt-5.4',
      api: 'openai-responses',
      baseUrl: 'https://api.openai.com/v1',
      cost: { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 0 },
    });
    const warm = makeWarmContext({
      conversationId,
      transcriptId,
      runId: run,
      model: cachedModel,
      estimatedContextTokens: 90_000,
    });
    recordWarmTurnContext(warm);

    service.completed(conversationId, run, Date.now());
    await Promise.resolve();

    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0]?.[1]).toBe('openai/gpt-5.4');
    expect(generate.mock.calls[0]?.[3]?.warmContext).toBe(warm);
  });

  it('degrades uncached long contexts (> 50k tokens) to recent native turns while keeping the inherited main model', async () => {
    const run = completed();
    const transcriptId = getCurrentTranscriptId(conversationId)!;
    const uncachedModel = makeModel({
      provider: 'local-vllm',
      id: 'qwen-72b',
      api: 'openai-completions',
      baseUrl: 'http://127.0.0.1:8000/v1',
      cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
    });
    const warm = makeWarmContext({
      conversationId,
      transcriptId,
      runId: run,
      model: uncachedModel,
      estimatedContextTokens: UNCACHED_WARM_PREFIX_MAX_TOKENS + 1,
    });
    expect(canReuseWarmTurnContext(warm)).toBe(false);
    recordWarmTurnContext(warm);

    service.completed(conversationId, run, Date.now());
    await Promise.resolve();

    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0]?.[1]).toBe('local-vllm/qwen-72b');
    expect(generate.mock.calls[0]?.[3]).toBeUndefined();
  });

  it('respects explicit models.intents.suggestion override and skips mismatched warm context', async () => {
    seedTestAgentCatalog({
      agents: [{
        id: 'main',
        enabled: true,
        models: {
          chat: { primary: 'fixture/main-chat', fallbacks: [] },
          intents: {
            fast: { primary: 'fixture/fast', fallbacks: [] },
            suggestion: { primary: 'fixture/custom-suggestion', fallbacks: [] },
          },
        },
      }],
    });
    const run = completed();
    const transcriptId = getCurrentTranscriptId(conversationId)!;
    recordWarmTurnContext(makeWarmContext({
      conversationId,
      transcriptId,
      runId: run,
      model: makeModel({ provider: 'openai', id: 'gpt-5.4' }),
    }));

    service.completed(conversationId, run, Date.now());
    await Promise.resolve();

    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0]?.[1]).toBe('fixture/custom-suggestion');
    expect(generate.mock.calls[0]?.[3]).toBeUndefined();
  });

  it('keeps cached suggestion available beyond 15 minutes with a future expiresAt', async () => {
    vi.useFakeTimers();
    const start = new Date('2026-12-31T00:00:00Z');
    vi.setSystemTime(start);
    const run = completed();
    service.completed(conversationId, run, Date.now());
    await Promise.resolve();
    vi.advanceTimersByTime(30 * 60_000);
    const response = service.get(conversationId, 'zh');
    expect(response.status).toBe('ready');
    expect(response.suggestion?.expiresAt).toBeGreaterThan(Date.now());
  });

  it('drops late results, clears warm context on changed(), and never retries on read', async () => {
    const run = completed();
    const transcriptId = getCurrentTranscriptId(conversationId)!;
    recordWarmTurnContext(makeWarmContext({ conversationId, transcriptId, runId: run }));

    service.completed(conversationId, run, Date.now());
    service.changed(conversationId);
    await Promise.resolve();
    expect(getWarmTurnContext(conversationId, transcriptId, run)).toBeUndefined();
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

  it('parses raw plain-text predictions with minimal guardrails and lets the model decide content', () => {
    expect(parsePrediction('先实现第一步')).toBe('先实现第一步');
    expect(parsePrediction('  "Check why the unit test fails"  ')).toBe('Check why the unit test fails');
    expect(parsePrediction('“按方案一直接开始改”')).toBe('按方案一直接开始改');
    expect(parsePrediction('/plan 先把改动范围列出来')).toBe('/plan 先把改动范围列出来');
    expect(parsePrediction('@src/app.ts 顺便补上单测')).toBe('@src/app.ts 顺便补上单测');
    expect(parsePrediction('看看 https://example.com/docs 的接口定义')).toBe('看看 https://example.com/docs 的接口定义');

    const longValid = '按这套方案先把 warm context 和 prompt cache 复用接上，顺便把单测和 HTTP 边界测试补齐，确保主模型继承和无缓存长上下文降级都能稳定覆盖到';
    expect(longValid.length).toBeGreaterThan(60);
    expect(longValid.length).toBeLessThanOrEqual(NEXT_TURN_SUGGESTION_MAX_CHARS);
    expect(parsePrediction(longValid)).toBe(longValid);

    for (const empty of ['', '   ', NEXT_TURN_NONE_SENTINEL, '<none>', '<NONE/>', 'line1\nline2', 'x'.repeat(NEXT_TURN_SUGGESTION_MAX_CHARS + 1)]) {
      expect(parsePrediction(empty)).toBeNull();
    }
    expect(NEXT_TURN_SUGGESTION_MAX_TOKENS).toBe(512);
    expect(DEFAULT_PREDICTION_TIMEOUT_MS).toBe(8_000);
  });
});
