import { describe, expect, it } from 'vitest';
import type { BeforeToolCallContext } from '@earendil-works/pi-agent-core';

import { createPreEffectGatePolicy, type TaskEffectLivenessState } from '../pre-effect-gate-policy.js';

function beforeCtx(toolName: string, args: Record<string, unknown> = {}): BeforeToolCallContext {
  return {
    toolCall: { type: 'toolCall', id: 'tc-1', name: toolName, arguments: args },
    args,
    context: {} as BeforeToolCallContext['context'],
  };
}

describe('PreEffectGatePolicy', () => {
  it('lets a worker verify completion through xopc_use while still blocking further mutations', async () => {
    const state = { task: { status: 'running' }, run: { status: 'running' } };
    const policy = createPreEffectGatePolicy({
      taskGuard: {
        taskId: 'task-1',
        taskRunId: 'run-1',
        expectedConversationId: 'conv-1',
        expectedAssignmentEpoch: 1,
        readState: () => state,
      },
    });
    const complete = beforeCtx('xopc_use', {
      mode: 'task', command: 'command', args: { taskId: 'task-1', type: 'complete' },
    });
    expect(await policy.beforeToolCall(complete)).toBeUndefined();
    state.task.status = 'completed';
    for (const mode of ['task', 'task_run']) {
      for (const command of ['get', 'list']) {
        const args = mode === 'task' ? { taskId: 'task-1' } : { runId: 'run-1' };
        expect(await policy.beforeToolCall(beforeCtx('xopc_use', { mode, command, args }))).toBeUndefined();
      }
    }
    expect(policy.stopReason?.()).toBe('completed');
    expect(await policy.beforeToolCall(complete)).toMatchObject({ block: true, terminate: true });
  });

  it('allows read_only tools even when parent signal is aborted or task epoch changed', async () => {
    const controller = new AbortController();
    controller.abort();
    const policy = createPreEffectGatePolicy({
      parentSignal: controller.signal,
      taskGuard: {
        taskId: 'task-1',
        expectedConversationId: 'conv-1',
        expectedAssignmentEpoch: 1,
        readState: () => ({
          task: { status: 'cancelled' },
          conversationState: { assignmentEpoch: 2, activeConversationId: 'conv-2' },
        }),
      },
    });

    expect(await policy.beforeToolCall(beforeCtx('read_file', { path: 'README.md' }))).toBeUndefined();
    expect(await policy.beforeToolCall(beforeCtx('exec_command', { command: 'git status' }))).toBeUndefined();
  });

  it('blocks non-read-only tools when parentSignal is aborted or parent is no longer alive', async () => {
    const controller = new AbortController();
    const policy = createPreEffectGatePolicy({ parentSignal: controller.signal });

    expect(await policy.beforeToolCall(beforeCtx('write_file', { path: 'a.txt', content: 'hi' }))).toBeUndefined();

    controller.abort(new Error('parent_cancelled'));
    const blocked = await policy.beforeToolCall(beforeCtx('write_file', { path: 'a.txt', content: 'hi' }));
    expect(blocked?.block).toBe(true);
    expect(blocked?.terminate).toBe(true);
    expect(blocked?.reason).toContain('no longer active');
    expect(policy.stopReason?.()).toBe('limit');
  });

  it('blocks non-read-only tools when task assignmentEpoch changes (reassignment)', async () => {
    let state: TaskEffectLivenessState = {
      task: { status: 'running' },
      run: { status: 'running' },
      conversationState: { assignmentEpoch: 3, activeConversationId: 'conv-exec-1' },
    };
    const policy = createPreEffectGatePolicy({
      taskGuard: {
        taskId: 'task-42',
        taskRunId: 'run-42',
        expectedConversationId: 'conv-exec-1',
        expectedAssignmentEpoch: 3,
        readState: () => state,
      },
    });

    expect(await policy.beforeToolCall(beforeCtx('write_file', { path: 'report.md' }))).toBeUndefined();

    state = {
      ...state,
      conversationState: { assignmentEpoch: 4, activeConversationId: 'conv-exec-1' },
    };
    const blocked = await policy.beforeToolCall(beforeCtx('write_file', { path: 'report.md' }));
    expect(blocked?.block).toBe(true);
    expect(blocked?.terminate).toBe(true);
    expect(blocked?.reason).toContain('assignment epoch changed (3 -> 4)');
  });

  it('blocks non-read-only tools when task is cancelled or run is terminated', async () => {
    const cancelledTaskPolicy = createPreEffectGatePolicy({
      taskGuard: {
        taskId: 'task-9',
        expectedConversationId: 'conv-9',
        expectedAssignmentEpoch: 1,
        readState: () => ({
          task: { status: 'cancelled' },
          conversationState: { assignmentEpoch: 1, activeConversationId: 'conv-9' },
        }),
      },
    });
    const blockedTask = await cancelledTaskPolicy.beforeToolCall(beforeCtx('mcp__slack__post_message', { text: 'hi' }));
    expect(blockedTask?.block).toBe(true);
    expect(blockedTask?.terminate).toBe(true);
    expect(blockedTask?.reason).toContain('cancelled');

    const cancelledRunPolicy = createPreEffectGatePolicy({
      taskGuard: {
        taskId: 'task-10',
        taskRunId: 'run-10',
        expectedConversationId: 'conv-10',
        expectedAssignmentEpoch: 1,
        readState: () => ({
          task: { status: 'running' },
          run: { status: 'cancelled' },
          conversationState: { assignmentEpoch: 1, activeConversationId: 'conv-10' },
        }),
      },
    });
    const blockedRun = await cancelledRunPolicy.beforeToolCall(beforeCtx('exec_command', { command: 'rm -rf dist' }));
    expect(blockedRun?.block).toBe(true);
    expect(blockedRun?.terminate).toBe(true);
    expect(blockedRun?.reason).toContain('TaskRun is cancelled');
  });

  it('blocks non-read-only tools when activeConversationId changes', async () => {
    const policy = createPreEffectGatePolicy({
      taskGuard: {
        taskId: 'task-11',
        expectedConversationId: 'conv-old',
        expectedAssignmentEpoch: 2,
        readState: () => ({
          task: { status: 'running' },
          conversationState: { assignmentEpoch: 2, activeConversationId: 'conv-new' },
        }),
      },
    });

    const blocked = await policy.beforeToolCall(beforeCtx('publish_artifacts', { files: ['out.md'] }));
    expect(blocked?.block).toBe(true);
    expect(blocked?.terminate).toBe(true);
    expect(blocked?.reason).toContain('reassigned to another session');
  });

  it('blocks non-read-only tools when TaskRun has already succeeded', async () => {
    const policy = createPreEffectGatePolicy({
      taskGuard: {
        taskId: 'task-12',
        taskRunId: 'run-12',
        expectedConversationId: 'conv-12',
        expectedAssignmentEpoch: 1,
        readState: () => ({
          task: { status: 'running' },
          run: { status: 'succeeded' },
          conversationState: { assignmentEpoch: 1, activeConversationId: 'conv-12' },
        }),
      },
    });
    const blocked = await policy.beforeToolCall(beforeCtx('write_file', { path: 'late.txt' }));
    expect(blocked?.block).toBe(true);
    expect(blocked?.terminate).toBe(true);
    expect(blocked?.reason).toContain('TaskRun is succeeded');
  });
});
