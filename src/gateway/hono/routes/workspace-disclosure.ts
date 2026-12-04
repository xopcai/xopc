import type { Hono } from 'hono';

import {
  patchWorkspaceDisclosureState,
  readWorkspaceDisclosureState,
  recordWorkspaceDisclosureActivity,
  unlockWorkspaceDisclosureModule,
  WorkspaceDisclosureActivityRequestSchema,
  WorkspaceDisclosurePatchSchema,
  WorkspaceDisclosureUnlockRequestSchema,
} from '../../../workspace-disclosure/index.js';
import type { AuthenticatedRouteDeps } from './deps.js';

export function registerWorkspaceDisclosureRoutes(
  authenticated: Hono,
  deps: AuthenticatedRouteDeps,
): void {
  const { service, strictRateLimitMiddleware } = deps;

  authenticated.get('/api/workspace/disclosure', (c) => {
    const state = readWorkspaceDisclosureState();
    return c.json({ ok: true, state });
  });

  authenticated.patch('/api/workspace/disclosure', strictRateLimitMiddleware, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = WorkspaceDisclosurePatchSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({
        ok: false,
        error: parsed.error.issues[0]?.message ?? 'Invalid workspace disclosure patch',
      }, 400);
    }
    const { state, changed } = patchWorkspaceDisclosureState(parsed.data);
    if (changed) {
      service.emit('workspace.disclosure.updated', state);
    }
    return c.json({ ok: true, state });
  });

  authenticated.post('/api/workspace/disclosure/unlock', strictRateLimitMiddleware, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = WorkspaceDisclosureUnlockRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({
        ok: false,
        error: parsed.error.issues[0]?.message ?? 'Invalid module unlock request',
      }, 400);
    }
    const { state, newlyUnlocked, changed } = unlockWorkspaceDisclosureModule(parsed.data);
    if (changed) {
      service.emit('workspace.disclosure.updated', state);
    }
    return c.json({ ok: true, state, newlyUnlocked });
  });

  authenticated.post('/api/workspace/disclosure/activity', strictRateLimitMiddleware, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = WorkspaceDisclosureActivityRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({
        ok: false,
        error: parsed.error.issues[0]?.message ?? 'Invalid activity payload',
      }, 400);
    }
    const { state, changed } = recordWorkspaceDisclosureActivity(parsed.data);
    if (changed) {
      service.emit('workspace.disclosure.updated', state);
    }
    return c.json({ ok: true, state });
  });
}
