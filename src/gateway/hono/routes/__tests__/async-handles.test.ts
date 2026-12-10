import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import { AsyncHandleRegistry } from '../../../../agent/async-handles/registry.js';
import type { AuthenticatedRouteDeps } from '../deps.js';
import { registerAsyncHandlesRoutes } from '../async-handles.js';

function createTestApp(registry: AsyncHandleRegistry) {
  const app = new Hono();
  const deps = {
    strictRateLimitMiddleware: async (_c: unknown, next: () => Promise<void>) => next(),
  } as unknown as AuthenticatedRouteDeps;
  registerAsyncHandlesRoutes(app, deps, registry);
  return app;
}

describe('async-handles gateway routes', () => {
  it('lists running and interrupted handles, cancels running ones, and dismisses interrupted ones', async () => {
    const registry = new AsyncHandleRegistry(undefined, { persist: false });
    const cancelSpy = vi.fn(async () => registry.settle('conv-1', 'h-run', { status: 'cancelled', acknowledged: true }));
    registry.register({
      id: 'h-run',
      owner: 'conv-1',
      kind: 'subagent',
      label: 'research: docs',
      detached: true,
      details: { mode: 'research', goal: 'inspect docs', resumeId: 'ckpt-1' },
      cancel: cancelSpy,
    });
    registry.register({
      id: 'h-int',
      owner: 'conv-1',
      kind: 'subagent',
      label: 'research: pricing',
      detached: true,
      details: { mode: 'research', goal: 'inspect pricing', resumeId: 'ckpt-2', resumable: true },
    });
    registry.settle('conv-1', 'h-int', {
      status: 'interrupted',
      summary: 'Sub-agent interrupted after restart.',
      acknowledged: true,
      details: { mode: 'research', goal: 'inspect pricing', resumeId: 'ckpt-2', resumable: true },
    });

    const app = createTestApp(registry);

    const getRes = await app.request('/api/sessions/conv-1/async-handles');
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json() as {
      ok: boolean;
      payload: { activeCount: number; running: Array<{ id: string }>; interrupted: Array<{ id: string; resumable?: boolean }> };
    };
    expect(getBody.ok).toBe(true);
    expect(getBody.payload.activeCount).toBe(1);
    expect(getBody.payload.running.map((h) => h.id)).toEqual(['h-run']);
    expect(getBody.payload.interrupted[0]).toMatchObject({ id: 'h-int', resumable: true });

    const cancelRes = await app.request('/api/sessions/conv-1/async-handles/h-run/cancel', { method: 'POST' });
    expect(cancelRes.status).toBe(200);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    const cancelBody = await cancelRes.json() as { payload: { activeCount: number; running: unknown[] } };
    expect(cancelBody.payload.activeCount).toBe(0);
    expect(cancelBody.payload.running).toEqual([]);

    const dismissRes = await app.request('/api/sessions/conv-1/async-handles/h-int/dismiss', { method: 'POST' });
    expect(dismissRes.status).toBe(200);
    const dismissBody = await dismissRes.json() as { payload: { interrupted: unknown[] } };
    expect(dismissBody.payload.interrupted).toEqual([]);

    const missingRes = await app.request('/api/sessions/conv-1/async-handles/nope/cancel', { method: 'POST' });
    expect(missingRes.status).toBe(404);
  });
});
