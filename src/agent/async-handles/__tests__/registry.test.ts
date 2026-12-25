import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { useTestDatabase } from '../../../storage/sqlite/__tests__/test-database.js';
import { CommandRegistry } from '../../commands/command-registry.js';
import { AsyncHandleRegistry } from '../registry.js';

describe('AsyncHandleRegistry', () => {
  it('wakes wait() immediately on settlement and suppresses duplicate wakeup when consumed', async () => {
    const registry = new AsyncHandleRegistry();
    const wakeup = vi.fn();
    registry.onUnacknowledgedSettled(wakeup);

    registry.register({ id: 'h-1', owner: 'conv-1', kind: 'subagent', label: 'research: docs', detached: true });
    registry.register({ id: 'h-2', owner: 'conv-1', kind: 'subagent', label: 'research: tests', detached: true });

    const waitPromise = registry.wait('conv-1', { wakeOn: 'any', timeoutMs: 10_000 });
    setTimeout(() => {
      registry.settle('conv-1', 'h-1', { status: 'completed', summary: 'found docs' });
    }, 20);

    const res = await waitPromise;
    expect(res.wakeReason).toBe('completed');
    expect(res.settled).toHaveLength(1);
    expect(res.settled[0]).toMatchObject({ id: 'h-1', status: 'completed', summary: 'found docs', acknowledged: true });
    expect(res.running.map((item) => item.id)).toEqual(['h-2']);

    // Flush microtasks; h-1 was consumed by wait() so wakeup must not fire for h-1.
    await Promise.resolve();
    expect(wakeup).not.toHaveBeenCalled();

    // Settling h-2 with no active waiter SHOULD fire wakeup.
    registry.settle('conv-1', 'h-2', { status: 'completed', summary: 'found tests' });
    await Promise.resolve();
    expect(wakeup).toHaveBeenCalledTimes(1);
    expect(wakeup).toHaveBeenCalledWith('conv-1', expect.objectContaining({ id: 'h-2', status: 'completed' }));
  });

  it('supports wakeOn="all", steer yield, and hard abort', async () => {
    const registry = new AsyncHandleRegistry();
    registry.register({ id: 'a', owner: 'conv-2', kind: 'subagent', label: 'A', detached: true });
    registry.register({ id: 'b', owner: 'conv-2', kind: 'subagent', label: 'B', detached: true });

    const allPromise = registry.wait('conv-2', { handleIds: ['a', 'b'], wakeOn: 'all', timeoutMs: 10_000 });
    setTimeout(() => registry.settle('conv-2', 'a', { status: 'completed', summary: 'done A' }), 15);
    setTimeout(() => registry.settle('conv-2', 'b', { status: 'completed', summary: 'done B' }), 35);

    const allRes = await allPromise;
    expect(allRes.wakeReason).toBe('all_completed');
    expect(allRes.settled.map((item) => item.id).sort()).toEqual(['a', 'b']);
    expect(allRes.running).toEqual([]);

    // Steer yield wakes immediately without cancelling running handle.
    registry.register({ id: 'c', owner: 'conv-2', kind: 'subagent', label: 'C', detached: true });
    const yieldController = new AbortController();
    const steerWait = registry.wait('conv-2', { handleIds: ['c'], timeoutMs: 10_000, yieldSignal: yieldController.signal });
    setTimeout(() => yieldController.abort(), 15);
    const steerRes = await steerWait;
    expect(steerRes.wakeReason).toBe('steered');
    expect(steerRes.running.map((item) => item.id)).toEqual(['c']);

    // Hard signal abort rejects.
    const abortController = new AbortController();
    const abortWait = registry.wait('conv-2', { handleIds: ['c'], timeoutMs: 10_000, signal: abortController.signal });
    setTimeout(() => abortController.abort(new Error('run cancelled')), 15);
    await expect(abortWait).rejects.toThrow('run cancelled');
  });

  it('bridges CommandRegistry completion events, waiting, cancellation, and owner isolation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'async-handles-cmd-'));
    const commands = new CommandRegistry(root);
    const registry = new AsyncHandleRegistry(commands);
    const completedEvents: string[] = [];
    registry.onUnacknowledgedSettled((_owner, handle) => completedEvents.push(handle.id));

    try {
      const started = await commands.start({
        owner: 'conv-cmd',
        command: `${JSON.stringify(process.execPath)} -e "setTimeout(() => console.log('cmd-finished'), 40)"`,
        cwd: root,
        env: process.env,
        timeoutMs: 5_000,
      });
      registry.trackCommand('conv-cmd', started, { detached: true });

      // Other owner cannot see or cancel the handle.
      expect(registry.get('other-conv', started.id)).toBeUndefined();
      expect(await registry.cancel('other-conv', started.id)).toBeUndefined();

      const res = await registry.wait('conv-cmd', { handleIds: [started.id], timeoutMs: 5_000 });
      expect(res.wakeReason).toBe('all_completed');
      expect(res.settled[0]).toMatchObject({ id: started.id, kind: 'command', status: 'completed' });
      expect(res.settled[0]?.summary).toContain('cmd-finished');
      await Promise.resolve();
      expect(completedEvents).toEqual([]);

      // Unwatched background command triggers completion wakeup automatically.
      const bg = await commands.start({
        owner: 'conv-cmd',
        command: `${JSON.stringify(process.execPath)} -e "setTimeout(() => console.log('bg-wakeup'), 30)"`,
        cwd: root,
        env: process.env,
        timeoutMs: 5_000,
      });
      registry.trackCommand('conv-cmd', bg, { detached: true });
      await commands.wait('conv-cmd', bg.id, 5_000);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(completedEvents).toEqual([bg.id]);
    } finally {
      await registry.shutdown();
      commands.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('persists subagent handles in SQLite and marks running ones interrupted with recovery hints after restart', () => {
    const owner = `conv-restart-${crypto.randomUUID()}`;
    const firstInstance = new AsyncHandleRegistry();
    firstInstance.register({
      id: 'sub-research-1',
      owner,
      kind: 'subagent',
      label: 'research: inspect pricing',
      detached: true,
      details: { mode: 'research', goal: 'inspect pricing', resumeId: 'ckpt-123' },
    });
    firstInstance.register({
      id: 'sub-impl-1',
      owner,
      kind: 'subagent',
      label: 'implement: refactor api',
      detached: true,
      details: { mode: 'implement', goal: 'refactor api', environmentId: 'env-9', workspace: '/tmp/wt-9' },
    });

    // Simulate process restart with a fresh AsyncHandleRegistry instance backed by the same SQLite DB.
    const restarted = new AsyncHandleRegistry();
    const research = restarted.get(owner, 'sub-research-1');
    expect(research).toMatchObject({
      id: 'sub-research-1',
      status: 'interrupted',
      acknowledged: true,
      details: expect.objectContaining({ mode: 'research', resumeId: 'ckpt-123', resumable: true }),
    });
    expect(research?.summary).toContain('Research checkpoint ckpt-123 is saved');

    const impl = restarted.get(owner, 'sub-impl-1');
    expect(impl).toMatchObject({
      id: 'sub-impl-1',
      status: 'interrupted',
      details: expect.objectContaining({ mode: 'implement', environmentId: 'env-9', resumable: false }),
    });
    expect(impl?.summary).toContain('/tmp/wt-9');

    const snapshot = restarted.snapshotForSession(owner);
    expect(snapshot.activeCount).toBe(0);
    expect(snapshot.interrupted.map((item) => item.id).sort()).toEqual(['sub-impl-1', 'sub-research-1']);

    // Dismissing an interrupted handle removes it from the active interrupted banner durably.
    restarted.dismiss(owner, 'sub-impl-1');
    const afterDismiss = new AsyncHandleRegistry().snapshotForSession(owner);
    expect(afterDismiss.interrupted.map((item) => item.id)).toEqual(['sub-research-1']);
  });
});

useTestDatabase();
