import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';
import { Type } from '@sinclair/typebox';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

const { modelFixture } = vi.hoisted(() => ({
  modelFixture: {
    id: 'prediction',
    name: 'Local next turn fixture',
    provider: 'fixture',
    api: 'openai-completions',
    baseUrl: '',
    reasoning: true,
    input: ['text'],
    contextWindow: 16000,
    maxTokens: 1000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
}));
vi.mock('../../../providers/index.js', async original => ({
  ...await original<typeof import('../../../providers/index.js')>(),
  resolveModel: (ref: string) => {
    if (ref !== 'fixture/prediction') throw new Error(`Unexpected model ref: ${ref}`);
    return modelFixture;
  },
}));

import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { NextTurnSuggestionService } from '../service.js';
import {
  NEXT_TURN_PREDICTION_USER_PROMPT,
  NEXT_TURN_SUGGESTION_MAX_TOKENS,
} from '../generator.js';
import { clearAllWarmTurnContexts, recordWarmTurnContext } from '../warm-context.js';
import { buildPromptCacheKey } from '../../../providers/prompt-cache-payload.js';
import { auth } from '../../hono/middleware/auth.js';
import { gatewayScopes } from '../../hono/middleware/scopes.js';
import {
  registerAuthenticatedLazyRouteFallback,
  getLoadedLazyRouteBundleIdsForTests,
  resetLazyRouteBundlesForTests,
} from '../../hono/routes/lazy-fallback.js';
import type { AuthenticatedRouteDeps } from '../../hono/routes/deps.js';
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

describe('next turn suggestion authenticated HTTP boundary', () => {
  it('uses native multi-turn messages and plain-text output on explicit suggestion override', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-next-turn-http-'));
    const conversationId = randomUUID();
    const token = randomUUID();
    let modelRequests = 0;
    let requestBody: Record<string, unknown> | undefined;
    const provider = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      requestBody = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
      modelRequests++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const delta = {
        id: 'fixture',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'prediction',
        choices: [{ index: 0, delta: { role: 'assistant', content: '把第一阶段拆成可评审的任务' }, finish_reason: null }],
      };
      res.write(`data: ${JSON.stringify(delta)}\n\n`);
      res.write(`data: ${JSON.stringify({ ...delta, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
    modelFixture.baseUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`;
    clearAllWarmTurnContexts();
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    seedTestAgentCatalog({
      agents: [{
        id: 'main',
        enabled: true,
        models: {
          intents: {
            fast: { primary: 'fixture/fast', fallbacks: [] },
            suggestion: { primary: 'fixture/prediction', fallbacks: [] },
          },
        },
      }],
    });
    ensureSessionRecord(conversationId, '', { agentId: 'main', sessionType: 'chat' });
    insertSessionInput({
      conversationId,
      id: randomUUID(),
      clientMessageId: randomUUID(),
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: '先给方案，不要实现',
      expectedTranscriptId: getCurrentTranscriptId(conversationId)!,
      origin: { type: 'endpoint', endpointId: 'browser' },
    });
    claimNextSessionInput(conversationId, 'finished-run');
    appendTranscriptEntry(conversationId, { role: 'user', content: '先给方案，不要实现', timestamp: 1 });
    appendTranscriptEntry(conversationId, { role: 'assistant', content: [{ type: 'text', text: '方案已完成，第一阶段可进一步拆解。' }] } as never);
    finishSessionInputRun(conversationId, 'finished-run', 'completed');
    const suggestions = new NextTurnSuggestionService({
      getConfig: () => ConfigSchema.parse({}),
      emit: () => {},
      isAcceptingInput: () => false,
    });
    resetLazyRouteBundlesForTests();
    const app = new Hono();
    app.use('*', auth({ getResolvedAuth: () => ({ mode: 'token', token }) }));
    app.use('*', gatewayScopes());
    registerAuthenticatedLazyRouteFallback(app, {
      service: { isGatewayReady: () => true, agentRunner: { nextTurnSuggestions: suggestions } },
      strictRateLimitMiddleware: async (_c, next) => next(),
    } as AuthenticatedRouteDeps);
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    await new Promise<void>(resolve => { if (server.listening) resolve(); else server.once('listening', resolve); });
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const path = `/api/sessions/${conversationId}/next-turn-suggestion?locale=zh`;
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    try {
      expect((await fetch(base + path)).status).toBe(401);
      expect(modelRequests).toBe(0);
      suggestions.completed(conversationId, 'finished-run', Date.now());
      await vi.waitFor(() => expect(modelRequests).toBe(1), { timeout: 3000 });
      expect((await fetch(base + path, { headers })).status).toBe(200);
      let ready: { status: string; suggestion?: { id: string; prompt: string } } | undefined;
      await vi.waitFor(async () => {
        ready = await (await fetch(base + path, { headers })).json();
        expect(ready?.status).toBe('ready');
      });
      expect(ready?.suggestion?.prompt).toBe('把第一阶段拆成可评审的任务');
      expect(modelRequests).toBe(1);
      expect(getSqliteDatabase().prepare("SELECT run_id FROM ai_usage_events WHERE operation = 'chat.next_turn_suggestion'").all())
        .toEqual([{ run_id: 'finished-run' }]);
      const sentMessages = requestBody?.messages as Array<{ role: string; content: string }>;
      expect(sentMessages.map(m => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
      expect(sentMessages[1]?.content).toBe('先给方案，不要实现');
      expect(sentMessages[2]?.content).toBe('方案已完成，第一阶段可进一步拆解。');
      expect(requestBody?.tools).toBeUndefined();
      expect(requestBody?.reasoning_effort).toBeUndefined();
      expect(requestBody?.thinking).toBeUndefined();
      expect(Number(requestBody?.max_tokens ?? requestBody?.max_completion_tokens)).toBe(NEXT_TURN_SUGGESTION_MAX_TOKENS);
      expect(getLoadedLazyRouteBundleIdsForTests().authenticated).toContain('next-turn-suggestions');
      expect((await fetch(base + `/api/sessions/${conversationId}/next-turn-suggestion-other`, { headers })).status).toBe(404);
      expect((await fetch(base + path.replace('locale=zh', 'locale=bad'), { headers })).status).toBe(400);
      expect((await fetch(base + path + '&tz=Asia%2FShanghai', { headers })).status).toBe(200);
      expect(modelRequests).toBe(1);
      expect((await fetch(base + `/api/sessions/${conversationId}/next-turn-suggestion-feedback`, {
        method: 'POST', headers, body: '{}',
      })).status).toBe(404);
    } finally {
      suggestions.dispose();
      clearAllWarmTurnContexts();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await new Promise<void>((resolve, reject) => provider.close(error => error ? reject(error) : resolve()));
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
      resetLazyRouteBundlesForTests();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('replays warm parent prefix with matching tools & prompt cache key, and drops tool-call responses', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-next-turn-warm-'));
    const conversationId = randomUUID();
    let requestBody: Record<string, unknown> | undefined;
    let emitToolCall = false;
    const provider = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      requestBody = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (emitToolCall) {
        const tc = {
          id: 'warm',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'gpt-5.4',
          choices: [{
            index: 0,
            delta: {
              role: 'assistant',
              tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }],
            },
            finish_reason: null,
          }],
        };
        res.write(`data: ${JSON.stringify(tc)}\n\n`);
        res.write(`data: ${JSON.stringify({ ...tc, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
      } else {
        const delta = {
          id: 'warm',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'gpt-5.4',
          choices: [{ index: 0, delta: { role: 'assistant', content: '跑一下单测确认这次改动没回归' }, finish_reason: null }],
        };
        res.write(`data: ${JSON.stringify(delta)}\n\n`);
        res.write(`data: ${JSON.stringify({ ...delta, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      }
      res.end('data: [DONE]\n\n');
    });
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`;
    clearAllWarmTurnContexts();
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    seedTestAgentCatalog({
      agents: [{
        id: 'main',
        enabled: true,
        models: { chat: { primary: 'fixture/main', fallbacks: [] } },
      }],
    });
    ensureSessionRecord(conversationId, '', { agentId: 'main', sessionType: 'chat' });
    const transcriptId = getCurrentTranscriptId(conversationId)!;

    const warmModel = {
      id: 'gpt-5.4',
      name: 'Warm Main Model',
      provider: 'openai',
      api: 'openai-completions' as const,
      baseUrl,
      reasoning: true,
      input: ['text'] as Array<'text' | 'image'>,
      contextWindow: 128_000,
      maxTokens: 4096,
      cost: { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 0 },
    };
    const tools = [{
      name: 'read_file',
      description: 'Read a file from disk.',
      parameters: Type.Object({ path: Type.String() }),
    }];
    const systemPrompt = 'You are the main coding agent.';

    const setupRun = (runId: string) => {
      insertSessionInput({
        conversationId,
        id: randomUUID(),
        clientMessageId: randomUUID(),
        requestedDelivery: 'next',
        effectiveDelivery: 'next',
        status: 'queued',
        content: '修一下登录超时 bug',
        expectedTranscriptId: transcriptId,
        origin: { type: 'endpoint', endpointId: 'browser' },
      });
      claimNextSessionInput(conversationId, runId);
      appendTranscriptEntry(conversationId, { role: 'user', content: '修一下登录超时 bug', timestamp: 1 });
      appendTranscriptEntry(conversationId, { role: 'assistant', content: [{ type: 'text', text: '已修复 auth.ts 里的超时逻辑。' }] } as never);
      finishSessionInputRun(conversationId, runId, 'completed');
      recordWarmTurnContext({
        conversationId,
        transcriptId,
        runId,
        model: warmModel,
        modelRef: 'openai/gpt-5.4',
        systemPrompt,
        tools,
        messages: [
          { role: 'user', content: '修一下登录超时 bug', timestamp: 1 },
          {
            role: 'assistant',
            content: [{ type: 'text', text: '已修复 auth.ts 里的超时逻辑。' }],
            api: warmModel.api,
            provider: warmModel.provider,
            model: warmModel.id,
            usage: {
              input: 100,
              output: 20,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 120,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: 'stop',
            timestamp: 2,
          },
        ],
        estimatedContextTokens: 2_000,
        promptCachePolicy: { mode: 'auto', lifetime: 'short' },
        mainReasoning: 'high',
        capturedAtMs: Date.now(),
      });
    };

    const suggestions = new NextTurnSuggestionService({
      getConfig: () => ConfigSchema.parse({}),
      emit: () => {},
      isAcceptingInput: () => false,
    });

    try {
      // 1. Warm prefix replay succeeds with inherited tools & systemPrompt.
      setupRun('warm-run-1');
      suggestions.completed(conversationId, 'warm-run-1', Date.now());
      await vi.waitFor(() => expect(suggestions.get(conversationId, 'zh').status).toBe('ready'), { timeout: 3000 });
      expect(suggestions.get(conversationId, 'zh').suggestion?.prompt).toBe('跑一下单测确认这次改动没回归');
      const sentMessages = requestBody?.messages as Array<{ role: string; content: string }>;
      expect(['system', 'developer']).toContain(sentMessages[0]?.role);
      expect(sentMessages[0]?.content).toBe(systemPrompt);
      expect(sentMessages.at(-1)?.content).toBe(NEXT_TURN_PREDICTION_USER_PROMPT);
      expect(Array.isArray(requestBody?.tools)).toBe(true);
      expect((requestBody?.tools as Array<{ function: { name: string } }>)[0]?.function.name).toBe('read_file');
      // Verify cache key helper stays stable with mainReasoning override.
      expect(buildPromptCacheKey(warmModel, { systemPrompt, tools }, 'high')).toMatch(/^xopc-v2-/);

      // 2. If the model tries to call a tool instead of predicting text, drop it cleanly.
      emitToolCall = true;
      suggestions.changed(conversationId);
      setupRun('warm-run-2');
      requestBody = undefined;
      suggestions.completed(conversationId, 'warm-run-2', Date.now());
      await vi.waitFor(() => expect(requestBody).toBeDefined(), { timeout: 3000 });
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(suggestions.get(conversationId, 'zh')).toEqual({ status: 'none' });
    } finally {
      suggestions.dispose();
      clearAllWarmTurnContexts();
      await new Promise<void>((resolve, reject) => provider.close(error => error ? reject(error) : resolve()));
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
