import type { Hono } from 'hono';

import {
  asyncHandleRegistry,
  type AsyncHandleRegistry,
  type AsyncHandleSnapshot,
  type SessionAsyncHandlesSnapshot,
} from '../../../agent/async-handles/registry.js';
import type { AuthenticatedRouteDeps } from './deps.js';

export interface AsyncHandleView {
  id: string;
  kind: AsyncHandleSnapshot['kind'];
  label: string;
  status: AsyncHandleSnapshot['status'];
  createdAtMs: number;
  updatedAtMs: number;
  completedAtMs?: number;
  durationMs: number;
  summary?: string;
  error?: string;
  mode?: string;
  goal?: string;
  resumeId?: string;
  resumable?: boolean;
  environmentId?: string;
  workspace?: string;
  exitCode?: number | null;
  timedOut?: boolean;
}

export interface SessionAsyncHandlesPayload {
  conversationId: string;
  activeCount: number;
  running: AsyncHandleView[];
  interrupted: AsyncHandleView[];
  recentSettled: AsyncHandleView[];
}

function clipText(value: string | undefined, maxChars = 400): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxChars ? `${trimmed.slice(0, maxChars - 1)}…` : trimmed;
}

export function projectAsyncHandleView(handle: AsyncHandleSnapshot): AsyncHandleView {
  const details = handle.details ?? {};
  const mode = typeof details.mode === 'string' ? details.mode : undefined;
  const goal = typeof details.goal === 'string' ? details.goal : undefined;
  const resumeId = typeof details.resumeId === 'string' ? details.resumeId : undefined;
  const resumable = typeof details.resumable === 'boolean' ? details.resumable : undefined;
  const environmentId = typeof details.environmentId === 'string' ? details.environmentId : undefined;
  const workspace = typeof details.workspace === 'string' ? details.workspace : undefined;
  const exitCode = typeof details.exitCode === 'number' || details.exitCode === null
    ? (details.exitCode as number | null)
    : undefined;
  const timedOut = typeof details.timedOut === 'boolean' ? details.timedOut : undefined;
  return {
    id: handle.id,
    kind: handle.kind,
    label: handle.label,
    status: handle.status,
    createdAtMs: handle.createdAtMs,
    updatedAtMs: handle.updatedAtMs,
    ...(handle.completedAtMs !== undefined ? { completedAtMs: handle.completedAtMs } : {}),
    durationMs: handle.durationMs,
    ...(clipText(handle.summary) ? { summary: clipText(handle.summary) } : {}),
    ...(clipText(handle.error, 240) ? { error: clipText(handle.error, 240) } : {}),
    ...(mode ? { mode } : {}),
    ...(goal ? { goal } : {}),
    ...(resumeId ? { resumeId } : {}),
    ...(resumable !== undefined ? { resumable } : {}),
    ...(environmentId ? { environmentId } : {}),
    ...(workspace ? { workspace } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(timedOut !== undefined ? { timedOut } : {}),
  };
}

export function formatSessionAsyncHandlesPayload(
  snapshot: SessionAsyncHandlesSnapshot,
): SessionAsyncHandlesPayload {
  return {
    conversationId: snapshot.conversationId,
    activeCount: snapshot.activeCount,
    running: snapshot.running.map(projectAsyncHandleView),
    interrupted: snapshot.interrupted.map(projectAsyncHandleView),
    recentSettled: snapshot.recentSettled.map(projectAsyncHandleView),
  };
}

export function registerAsyncHandlesRoutes(
  app: Hono,
  deps: AuthenticatedRouteDeps,
  registry: AsyncHandleRegistry = asyncHandleRegistry(),
): void {
  app.get('/api/sessions/:conversationId/async-handles', (c) => {
    const conversationId = c.req.param('conversationId');
    const payload = formatSessionAsyncHandlesPayload(registry.snapshotForSession(conversationId));
    return c.json({ ok: true, payload });
  });

  app.post(
    '/api/sessions/:conversationId/async-handles/:handleId/cancel',
    deps.strictRateLimitMiddleware,
    async (c) => {
      const conversationId = c.req.param('conversationId');
      const handleId = c.req.param('handleId');
      const cancelled = await registry.cancel(conversationId, handleId);
      if (!cancelled) {
        return c.json({ ok: false, error: 'Async handle not found' }, 404);
      }
      const payload = formatSessionAsyncHandlesPayload(registry.snapshotForSession(conversationId));
      return c.json({ ok: true, payload });
    },
  );

  app.post(
    '/api/sessions/:conversationId/async-handles/:handleId/dismiss',
    deps.strictRateLimitMiddleware,
    (c) => {
      const conversationId = c.req.param('conversationId');
      const handleId = c.req.param('handleId');
      const dismissed = registry.dismiss(conversationId, handleId);
      if (!dismissed) {
        return c.json({ ok: false, error: 'Async handle not found' }, 404);
      }
      const payload = formatSessionAsyncHandlesPayload(registry.snapshotForSession(conversationId));
      return c.json({ ok: true, payload });
    },
  );
}
