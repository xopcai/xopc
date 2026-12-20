import { describe, expect, it, vi } from 'vitest';

import { cloudCreditBudgetStopMessage, hasCloudCreditBudget, reportCloudCreditError, withCloudCreditBudget } from '../../providers/xopc-cloud-credit-budget.js';
import { getAsyncLogContext, runWithLogContext } from '../../utils/logger/context.js';
import { getEmbeddedExecutionSession, runWithEmbeddedExecutionSession } from '../embedded/execution-context.js';
import { runInIndependentAgentExecution } from '../independent-execution.js';
import { getDelegationScope, withDelegationScope } from '../orchestration/delegation-scope.js';
import { currentSearchCache, withSearchCache } from '../tools/search/cache.js';

describe('independent Agent execution', () => {
  it('drops the origin execution policies and data while preserving correlation', async () => {
    const originPolicy = { tools: [], authorizeToolCall: vi.fn(async () => ({ block: true, reason: 'Origin only' })) };
    const cache = { get: vi.fn(), set: vi.fn() };
    await runWithLogContext({ requestId: 'request' }, () =>
      runWithEmbeddedExecutionSession('origin', () => withDelegationScope(originPolicy, () =>
        withSearchCache(cache, () =>
          withCloudCreditBudget({ conversationId: 'origin', runId: 'origin-run', limitCreditMicro: '100' }, async () => {
            reportCloudCreditError('credit_budget_exhausted');
            await runInIndependentAgentExecution(async () => {
              await Promise.resolve();
              expect(getEmbeddedExecutionSession()).toBeUndefined();
              expect(getDelegationScope()).toBeUndefined();
              expect(currentSearchCache()).toBeUndefined();
              expect(hasCloudCreditBudget()).toBe(false);
              expect(cloudCreditBudgetStopMessage()).toBeUndefined();
              expect(getAsyncLogContext()?.requestId).toBe('request');
            });
            expect(getEmbeddedExecutionSession()).toBe('origin');
            expect(getDelegationScope()).toBe(originPolicy);
            expect(currentSearchCache()).toBe(cache);
            expect(cloudCreditBudgetStopMessage()).toContain('credit_budget_exhausted');
          })))));
    expect(originPolicy.authorizeToolCall).not.toHaveBeenCalled();
  });

  it('keeps concurrent and nested executors independent', async () => {
    const execute = (conversationId: string) => runInIndependentAgentExecution(() =>
      runWithEmbeddedExecutionSession(conversationId, async () => {
        await Promise.resolve();
        expect(getEmbeddedExecutionSession()).toBe(conversationId);
        if (conversationId === 'agent-a') {
          await execute('agent-c');
          expect(getEmbeddedExecutionSession()).toBe('agent-a');
        }
      }));
    await Promise.all([execute('agent-a'), execute('agent-b')]);
  });
});
