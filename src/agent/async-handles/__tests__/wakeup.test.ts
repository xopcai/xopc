import { describe, expect, it, vi } from 'vitest';

import { AsyncHandleRegistry } from '../registry.js';
import { AsyncHandleWakeupCoordinator, formatAsyncHandleCompletionMessage } from '../wakeup.js';

describe('AsyncHandleWakeupCoordinator', () => {
  it('injects completion mid-turn when an active run exists and skips idle wakeup', async () => {
    const registry = new AsyncHandleRegistry();
    const injectMidTurn = vi.fn().mockResolvedValue(true);
    const onIdleWakeup = vi.fn().mockResolvedValue(true);
    const onChanged = vi.fn();
    const coordinator = new AsyncHandleWakeupCoordinator({
      registry,
      injectMidTurn,
      onIdleWakeup,
      onChanged,
    });

    try {
      registry.register({ id: 'h-mid', owner: 'conv-1', kind: 'subagent', label: 'research: api', detached: true });
      registry.settle('conv-1', 'h-mid', { status: 'completed', summary: 'Found 3 endpoints.' });

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(injectMidTurn).toHaveBeenCalledTimes(1);
      expect(injectMidTurn).toHaveBeenCalledWith(
        'conv-1',
        expect.stringContaining('<async_handle_completed id="h-mid" kind="subagent" status="completed"'),
        expect.objectContaining({ handleId: 'h-mid', kind: 'subagent', status: 'completed' }),
      );
      expect(onIdleWakeup).not.toHaveBeenCalled();
      expect(registry.get('conv-1', 'h-mid')?.acknowledged).toBe(true);
      expect(onChanged).toHaveBeenCalled();
    } finally {
      coordinator.dispose();
    }
  });

  it('falls back to idle wakeup when no active embedded run exists', async () => {
    const registry = new AsyncHandleRegistry();
    const injectMidTurn = vi.fn().mockResolvedValue(false);
    const onIdleWakeup = vi.fn().mockResolvedValue(true);
    const coordinator = new AsyncHandleWakeupCoordinator({
      registry,
      injectMidTurn,
      onIdleWakeup,
    });

    try {
      registry.register({ id: 'h-idle', owner: 'conv-2', kind: 'command', label: 'pnpm test', detached: true });
      registry.settle('conv-2', 'h-idle', { status: 'completed', summary: '42 tests passed.' });

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(injectMidTurn).toHaveBeenCalledTimes(1);
      expect(onIdleWakeup).toHaveBeenCalledTimes(1);
      expect(onIdleWakeup).toHaveBeenCalledWith(
        'conv-2',
        expect.objectContaining({ id: 'h-idle', status: 'completed' }),
        expect.stringContaining('42 tests passed.'),
      );
      expect(registry.get('conv-2', 'h-idle')?.acknowledged).toBe(true);
    } finally {
      coordinator.dispose();
    }
  });

  it('does not deliver a duplicate wakeup if wait() already acknowledged the handle', async () => {
    const registry = new AsyncHandleRegistry();
    const injectMidTurn = vi.fn().mockResolvedValue(true);
    const onIdleWakeup = vi.fn().mockResolvedValue(true);
    const coordinator = new AsyncHandleWakeupCoordinator({ registry, injectMidTurn, onIdleWakeup });

    try {
      registry.register({ id: 'h-waited', owner: 'conv-3', kind: 'subagent', label: 'review', detached: true });
      const waiter = registry.wait('conv-3', { handleIds: ['h-waited'], timeoutMs: 5_000 });
      registry.settle('conv-3', 'h-waited', { status: 'completed', summary: 'LGTM' });
      const res = await waiter;
      expect(res.wakeReason).toBe('all_completed');

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(injectMidTurn).not.toHaveBeenCalled();
      expect(onIdleWakeup).not.toHaveBeenCalled();
    } finally {
      coordinator.dispose();
    }
  });

  it('truncates oversized completion summaries cleanly', () => {
    const text = formatAsyncHandleCompletionMessage({
      id: 'h-big',
      owner: 'conv-4',
      kind: 'command',
      label: 'big output',
      status: 'completed',
      createdAtMs: 1_000,
      updatedAtMs: 2_500,
      completedAtMs: 2_500,
      durationMs: 1_500,
      detached: true,
      acknowledged: false,
      summary: 'x'.repeat(6_000),
    });
    expect(text).toContain('[Truncated; inspect full details via wait_async status handleIds=["h-big"]');
    expect(text.length).toBeLessThan(4_500);
  });
});
