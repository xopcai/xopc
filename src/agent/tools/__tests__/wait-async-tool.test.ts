import { describe, expect, it, vi } from 'vitest';
import { Value } from '@sinclair/typebox/value';

import { AsyncHandleRegistry } from '../../async-handles/registry.js';
import { createWaitAsyncTool } from '../wait-async-tool.js';
import { resolveToolLockMode } from '../concurrency.js';

describe('wait_async tool', () => {
  it('exposes a parallel-safe non-exclusive tool with a valid schema', () => {
    const registry = new AsyncHandleRegistry();
    const tool = createWaitAsyncTool('/tmp/ws', () => 'conv-1', { registry });

    expect(resolveToolLockMode(tool)).toBe('none');
    expect(Value.Check(tool.parameters, {})).toBe(true);
    expect(Value.Check(tool.parameters, { action: 'wait', handleIds: ['h-1'], wakeOn: 'all', timeoutSeconds: 60 })).toBe(true);
    expect(Value.Check(tool.parameters, { action: 'list' })).toBe(true);
    expect(Value.Check(tool.parameters, { action: 'cancel', handleIds: ['h-1'] })).toBe(true);
    expect(Value.Check(tool.parameters, { timeoutSeconds: 999 })).toBe(false);
  });

  it('waits, lists, checks status, and cancels handles for the owning conversation', async () => {
    const registry = new AsyncHandleRegistry();
    const cancelSpy = vi.fn(async () => {
      return registry.settle('conv-a', 'h-cancel', { status: 'cancelled', acknowledged: true });
    });
    const tool = createWaitAsyncTool('/tmp/ws', () => 'conv-a', { registry });

    registry.register({ id: 'h-done', owner: 'conv-a', kind: 'subagent', label: 'research: A', detached: true });
    registry.register({ id: 'h-cancel', owner: 'conv-a', kind: 'subagent', label: 'research: B', detached: true, cancel: cancelSpy });

    setTimeout(() => {
      registry.settle('conv-a', 'h-done', { status: 'completed', summary: 'Result A' });
    }, 20);

    const waited = await tool.execute('call-1', { wakeOn: 'any', timeoutSeconds: 5 });
    expect(waited.details).toMatchObject({ wakeReason: 'completed' });
    expect((waited.content[0] as { text: string }).text).toContain('Result A');

    const listed = await tool.execute('call-2', { action: 'list' });
    expect((listed.details as { running: unknown[]; settled: unknown[] }).running).toHaveLength(1);
    expect((listed.details as { running: unknown[]; settled: unknown[] }).settled).toHaveLength(1);

    const status = await tool.execute('call-3', { action: 'status', handleIds: ['h-done', 'missing-id'] });
    expect((status.details as { missing: string[] }).missing).toEqual(['missing-id']);

    const cancelled = await tool.execute('call-4', { action: 'cancel', handleIds: ['h-cancel'] });
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect((cancelled.details as { cancelled: Array<{ id: string; status: string }> }).cancelled[0]).toMatchObject({
      id: 'h-cancel',
      status: 'cancelled',
    });
  });

  it('wakes immediately on user steer yieldSignal', async () => {
    const registry = new AsyncHandleRegistry();
    const yieldController = new AbortController();
    const tool = createWaitAsyncTool('/tmp/ws', () => 'conv-steer', {
      registry,
      getYieldSignal: () => yieldController.signal,
    });

    registry.register({ id: 'h-slow', owner: 'conv-steer', kind: 'subagent', label: 'slow job', detached: true });
    setTimeout(() => yieldController.abort(), 15);

    const res = await tool.execute('call-steer', { handleIds: ['h-slow'], timeoutSeconds: 30 });
    expect(res.details).toMatchObject({ wakeReason: 'steered' });
  });
});
