import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';

import {
  buildInboundHookSignal,
  createInboundHook,
  CreateInboundHookSchema,
  deleteInboundHook,
  getInboundHook,
  listInboundHooks,
  recordSignalEntityWatermark,
  rotateInboundHookSecret,
  RotateInboundHookSecretSchema,
  toPublicInboundHookView,
  touchInboundHookReceivedAt,
  updateInboundHook,
  UpdateInboundHookSchema,
} from '../../../signal-feeds/index.js';
import { getAssistantOwnerId } from '../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from './deps.js';

export function registerSignalHookRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;
  const publicBaseUrl = () => service.currentConfig.gateway.publicUrl;

  authenticated.get('/api/signal-hooks', (c) => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required.' }, 403);
    const base = publicBaseUrl();
    const hooks = listInboundHooks(ownerId).map(hook => toPublicInboundHookView(hook, base));
    return c.json({ ok: true, hooks, publicReachable: Boolean(base?.trim()) });
  });

  authenticated.post('/api/signal-hooks', async (c) => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required.' }, 403);
    const raw = await c.req.json().catch(() => null);
    const parsed = CreateInboundHookSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid signal hook configuration.', issues: parsed.error.issues }, 400);
    }
    if (parsed.data.projectId && service.projects && !service.projects.get(parsed.data.projectId)) {
      return c.json({ ok: false, error: 'Referenced project was not found.' }, 404);
    }
    const { hook, secret } = createInboundHook(ownerId, parsed.data);
    return c.json({
      ok: true,
      hook: toPublicInboundHookView(hook, publicBaseUrl()),
      secret,
    }, 201);
  });

  authenticated.patch('/api/signal-hooks/:hookId', async (c) => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required.' }, 403);
    const hookId = c.req.param('hookId');
    const raw = await c.req.json().catch(() => null);
    const parsed = UpdateInboundHookSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid signal hook patch.', issues: parsed.error.issues }, 400);
    }
    if (parsed.data.projectId && service.projects && !service.projects.get(parsed.data.projectId)) {
      return c.json({ ok: false, error: 'Referenced project was not found.' }, 404);
    }
    const updated = updateInboundHook(ownerId, hookId, parsed.data);
    if (!updated) return c.json({ ok: false, error: 'Signal hook not found.' }, 404);
    return c.json({ ok: true, hook: toPublicInboundHookView(updated, publicBaseUrl()) });
  });

  authenticated.post('/api/signal-hooks/:hookId/rotate-secret', async (c) => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required.' }, 403);
    const hookId = c.req.param('hookId');
    const raw = await c.req.json().catch(() => ({}));
    const parsed = RotateInboundHookSecretSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid secret rotation options.', issues: parsed.error.issues }, 400);
    }
    const rotated = rotateInboundHookSecret(ownerId, hookId, parsed.data);
    if (!rotated) return c.json({ ok: false, error: 'Signal hook not found.' }, 404);
    return c.json({
      ok: true,
      hook: toPublicInboundHookView(rotated.hook, publicBaseUrl()),
      secret: rotated.secret,
    });
  });

  authenticated.post('/api/signal-hooks/:hookId/test', async (c) => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required.' }, 403);
    const hookId = c.req.param('hookId');
    const hook = getInboundHook(hookId, ownerId);
    if (!hook) return c.json({ ok: false, error: 'Signal hook not found.' }, 404);

    const raw = await c.req.json().catch(() => ({}));
    const body = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? raw as Record<string, unknown>
      : {};
    const testPayload: Record<string, unknown> = {
      eventType: typeof body.eventType === 'string' && body.eventType.trim() ? body.eventType.trim() : 'test.ping',
      title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : `Test signal from ${hook.name}`,
      summary: typeof body.summary === 'string' && body.summary.trim() ? body.summary.trim() : 'Synthetic test signal sent from Signal Hooks console.',
      ...(typeof body.entityKind === 'string' ? { entityKind: body.entityKind } : {}),
      ...(typeof body.entityId === 'string' ? { entityId: body.entityId } : {}),
      dedupeKey: `test:${randomUUID()}`,
    };
    const now = Date.now();
    const rawBody = JSON.stringify(testPayload);
    const built = buildInboundHookSignal({
      hook,
      headers: { 'idempotency-key': String(testPayload.dedupeKey) },
      body: testPayload,
      rawBody,
      nowMs: now,
    });
    const ingested = service.ingestAutomationEvent(built.envelope);
    touchInboundHookReceivedAt(hook.hookId, now);
    recordSignalEntityWatermark({
      ownerId: hook.ownerId,
      entityKey: built.entityKey,
      channel: 'push',
      contentHash: built.contentHash,
      eventAt: built.occurredAtMs,
      now,
    });
    return c.json({
      ok: true,
      signalId: ingested.event.id,
      entityKey: built.entityKey,
      created: ingested.created,
    }, 202);
  });

  authenticated.delete('/api/signal-hooks/:hookId', (c) => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required.' }, 403);
    const deleted = deleteInboundHook(ownerId, c.req.param('hookId'));
    if (!deleted) return c.json({ ok: false, error: 'Signal hook not found.' }, 404);
    return c.json({ ok: true, deleted: true });
  });
}
