import { describe, expect, it } from 'vitest';
import type { AfterToolCallContext, BeforeToolCallContext } from '@earendil-works/pi-agent-core';

import { composeAgentTurnPolicies, createAgentTurnPolicy } from '../agent-turn-policy.js';
import { createDelegationGuardPolicy } from '../delegation-guard-policy.js';

function beforeCtx(toolName: string, args: Record<string, unknown>): BeforeToolCallContext {
  return {
    toolCall: { type: 'toolCall', id: 'tc-1', name: toolName, arguments: args },
    args,
    context: {} as BeforeToolCallContext['context'],
  };
}

function afterCtx(
  toolName: string,
  args: Record<string, unknown>,
  text: string,
  isError = false,
): AfterToolCallContext {
  return {
    toolCall: { type: 'toolCall', id: 'tc-1', name: toolName, arguments: args },
    args,
    result: { content: [{ type: 'text', text }], details: {} },
    isError,
    context: {} as AfterToolCallContext['context'],
  };
}

describe('DelegationGuardPolicy', () => {
  it('allows get/list before any submit in the same turn', async () => {
    const policy = createDelegationGuardPolicy();
    expect(await policy.beforeToolCall(beforeCtx('delegate_task', { command: 'list' }))).toBeUndefined();
    expect(await policy.beforeToolCall(beforeCtx('delegate_task', { command: 'get', taskId: 'task-1' }))).toBeUndefined();
  });

  it('blocks same-turn get and list after a persisted submit (including product delivery trailer)', async () => {
    const policy = createDelegationGuardPolicy({ conversationId: 'conv-1' });
    const submitPayload = JSON.stringify({
      ok: true,
      task: { id: 'task-123', title: '竞品调研报告', phase: 'active', version: 1 },
    }) + '\nOpen in xopc: [Open](xopc://tasks/task-123)\nxopc-product-delivery:%7B%7D';

    const afterResult = await policy.afterToolCall(
      afterCtx('delegate_task', { command: 'submit', objective: '整理竞品调研报告' }, submitPayload, false),
    );
    expect(afterResult).toBeUndefined();
    expect(policy.getSpawnedTasks()).toHaveLength(1);

    const getDecision = await policy.beforeToolCall(beforeCtx('delegate_task', { command: 'get', taskId: 'task-123' }));
    expect(getDecision?.block).toBe(true);
    expect(getDecision?.reason).toContain('do not poll');

    const listDecision = await policy.beforeToolCall(beforeCtx('delegate_task', { command: 'list' }));
    expect(listDecision?.block).toBe(true);

    // Inspecting a different pre-existing task remains allowed in the same turn.
    expect(await policy.beforeToolCall(beforeCtx('delegate_task', { command: 'get', taskId: 'task-existing-999' }))).toBeUndefined();

    // Submitting a second independent task or cancelling remains allowed.
    expect(await policy.beforeToolCall(beforeCtx('delegate_task', { command: 'submit', objective: '另一个任务' }))).toBeUndefined();
    expect(await policy.beforeToolCall(beforeCtx('delegate_task', { command: 'cancel', taskId: 'task-123' }))).toBeUndefined();

    // If the second submit fails, anti-false-promise guard still fires for that failed submit.
    const secondFail = await policy.afterToolCall(
      afterCtx('delegate_task', { command: 'submit', objective: '另一个任务' }, 'Error: denied', true),
    );
    expect(secondFail?.appendText).toContain('未成功创建后台任务');
    expect(secondFail?.appendText).toContain('另一个任务');
  });

  it('synthesizes locale-appropriate fallback confirmation when assistant text is empty', async () => {
    const zhPolicy = createDelegationGuardPolicy();
    expect(zhPolicy.resolveFallbackAssistantText?.()).toBeUndefined();

    await zhPolicy.afterToolCall(
      afterCtx(
        'delegate_task',
        { command: 'submit', objective: '生成 Q1 渠道汇总' },
        JSON.stringify({ ok: true, task: { id: 'task-zh', title: '生成 Q1 渠道汇总' } }),
      ),
    );
    expect(zhPolicy.resolveFallbackAssistantText?.()).toBe('已交给后台处理（生成 Q1 渠道汇总），有结果会直接发给你。');

    const enPolicy = createDelegationGuardPolicy();
    await enPolicy.afterToolCall(
      afterCtx(
        'delegate_task',
        { command: 'submit', objective: 'Draft Q1 channel summary' },
        JSON.stringify({ ok: true, task: { id: 'task-en', title: 'Draft Q1 channel summary' } }),
      ),
    );
    expect(enPolicy.resolveFallbackAssistantText?.()).toContain('Sent to the background (Draft Q1 channel summary)');
  });

  it('injects anti-false-promise guard when delegate_task(submit) fails', async () => {
    const policy = createDelegationGuardPolicy();
    const zhFail = await policy.afterToolCall(
      afterCtx('delegate_task', { command: 'submit', objective: '导出报表' }, 'Error: quota exceeded', true),
    );
    expect(zhFail?.appendText).toContain('未成功创建后台任务');
    expect(policy.resolveFallbackAssistantText?.()).toBeUndefined();

    const enFail = await policy.afterToolCall(
      afterCtx(
        'delegate_task',
        { command: 'submit', objective: 'Export report' },
        JSON.stringify({ ok: false, error: 'permission_denied' }),
        false,
      ),
    );
    expect(enFail?.appendText).toContain('did not create a background task');
  });

  it('forwards appendText and resolveFallbackAssistantText through composeAgentTurnPolicies', async () => {
    const guard = createDelegationGuardPolicy();
    const base = createAgentTurnPolicy({});
    const composed = composeAgentTurnPolicies(guard, base);

    const fail = await composed.afterToolCall(
      afterCtx('delegate_task', { command: 'submit', objective: 'Test report' }, 'failed', true),
    );
    expect(fail?.appendText).toContain('did not create a background task');

    await composed.afterToolCall(
      afterCtx(
        'delegate_task',
        { command: 'submit', objective: 'Test report' },
        JSON.stringify({ ok: true, task: { id: 't-1', title: 'Test report' } }),
      ),
    );
    expect(composed.resolveFallbackAssistantText?.()).toContain('Sent to the background');

    composed.reset();
    expect(composed.resolveFallbackAssistantText?.()).toBeUndefined();
  });
});
