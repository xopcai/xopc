import { Hono } from 'hono';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerAuthenticatedLazyRouteFallback, resetLazyRouteBundlesForTests } from '../lazy-fallback.js';
import { registerWorkspaceDisclosureRoutes } from '../workspace-disclosure.js';
import type { AuthenticatedRouteDeps } from '../deps.js';

describe('workspace disclosure routes', () => {
  let prevStateDir: string | undefined;
  let tempDir: string;
  let emit: ReturnType<typeof vi.fn>;
  let app: Hono;

  beforeEach(() => {
    prevStateDir = process.env.XOPC_STATE_DIR;
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-disclosure-route-'));
    process.env.XOPC_STATE_DIR = tempDir;
    emit = vi.fn();
    app = new Hono();
    const deps = {
      service: { emit },
      strictRateLimitMiddleware: async (_c: unknown, next: () => Promise<void>) => next(),
    } as unknown as AuthenticatedRouteDeps;
    registerWorkspaceDisclosureRoutes(app, deps);
  });

  afterEach(() => {
    if (prevStateDir === undefined) delete process.env.XOPC_STATE_DIR;
    else process.env.XOPC_STATE_DIR = prevStateDir;
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('reads default focused state, unlocks modules, records activity, and patches preset', async () => {
    const initialRes = await app.request('/api/workspace/disclosure');
    expect(initialRes.status).toBe(200);
    const initialBody = await initialRes.json() as { ok: boolean; state: { preset: string; modules: { calendar: { unlocked: boolean } } } };
    expect(initialBody.ok).toBe(true);
    expect(initialBody.state.preset).toBe('focused');
    expect(initialBody.state.modules.calendar.unlocked).toBe(false);

    const unlockRes = await app.request('/api/workspace/disclosure/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ module: 'calendar', source: 'auto' }),
    });
    expect(unlockRes.status).toBe(200);
    const unlockBody = await unlockRes.json() as { ok: boolean; newlyUnlocked: boolean; state: { modules: { calendar: { unlocked: boolean; pinnedInNav: boolean } } } };
    expect(unlockBody.newlyUnlocked).toBe(true);
    expect(unlockBody.state.modules.calendar).toMatchObject({ unlocked: true, pinnedInNav: true });
    expect(emit).toHaveBeenCalledWith('workspace.disclosure.updated', expect.objectContaining({ preset: 'focused' }));

    const activityRes = await app.request('/api/workspace/disclosure/activity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ completedTurn: true, dayKey: '2026-12-04' }),
    });
    expect(activityRes.status).toBe(200);
    const activityBody = await activityRes.json() as { state: { completedTurns: number; activeDays: string[] } };
    expect(activityBody.state.completedTurns).toBe(1);
    expect(activityBody.state.activeDays).toContain('2026-12-04');

    const patchRes = await app.request('/api/workspace/disclosure', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'standard' }),
    });
    expect(patchRes.status).toBe(200);
    const patchBody = await patchRes.json() as { state: { preset: string } };
    expect(patchBody.state.preset).toBe('standard');
  });

  it('rejects invalid payloads with 400', async () => {
    const res = await app.request('/api/workspace/disclosure/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ module: 'unknown-module' }),
    });
    expect(res.status).toBe(400);
  });

  it('loads and serves disclosure routes end-to-end through the authenticated lazy-bundle fallback', async () => {
    resetLazyRouteBundlesForTests();
    const lazyApp = new Hono();
    const deps = {
      service: { emit },
      strictRateLimitMiddleware: async (_c: unknown, next: () => Promise<void>) => next(),
    } as unknown as AuthenticatedRouteDeps;
    registerAuthenticatedLazyRouteFallback(lazyApp, deps);

    const res = await lazyApp.request('/api/workspace/disclosure');
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; state: { preset: string } };
    expect(body.ok).toBe(true);
    expect(body.state.preset).toBe('focused');
    resetLazyRouteBundlesForTests();
  });
});
