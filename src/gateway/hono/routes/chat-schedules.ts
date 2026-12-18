import {
  conversationIdSchema,
  CreateChatScheduleInputSchema,
  UpdateChatScheduleInputSchema,
} from '@xopcai/gateway-contract';
import type { Context, Hono } from 'hono';
import { ZodError } from 'zod';

import { ChatScheduleError } from '../../../chat-schedules/index.js';
import type { AuthenticatedRouteDeps } from './deps.js';

function handleScheduleError(c: Context, err: unknown): Response {
  if (err instanceof ZodError) {
    return c.json(
      { ok: false, error: { code: 'BAD_REQUEST', message: err.issues[0]?.message ?? 'Invalid chat schedule payload' } },
      400,
    );
  }
  if (err instanceof ChatScheduleError) {
    const status = err.code === 'NOT_FOUND'
      ? 404
      : err.code === 'CONFLICT' || err.code === 'SESSION_BUSY'
        ? 409
        : 400;
    return c.json(
      { ok: false, error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } },
      status,
    );
  }
  throw err;
}

export function registerChatScheduleRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;

  authenticated.get('/api/chat-schedules', (c) => {
    const projectId = c.req.query('projectId')?.trim() || undefined;
    const schedules = service.chatScheduleServiceInstance.listOverview({ projectId });
    return c.json({ ok: true, payload: { schedules } });
  });

  authenticated.get('/api/sessions/:conversationId/schedules', (c) => {
    const id = conversationIdSchema.safeParse(c.req.param('conversationId'));
    if (!id.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid conversationId' } }, 400);
    }
    const limitParam = Number(c.req.query('limit'));
    const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(100, Math.trunc(limitParam)) : 50;
    return c.json({ ok: true, payload: service.chatScheduleServiceInstance.getState(id.data, limit) });
  });

  authenticated.post('/api/sessions/:conversationId/schedules', async (c) => {
    const id = conversationIdSchema.safeParse(c.req.param('conversationId'));
    if (!id.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid conversationId' } }, 400);
    }
    try {
      const body = CreateChatScheduleInputSchema.parse(await c.req.json().catch(() => null));
      const schedule = service.chatScheduleServiceInstance.create(id.data, body);
      return c.json({
        ok: true,
        payload: { schedule, state: service.chatScheduleServiceInstance.getState(id.data) },
      }, 201);
    } catch (err) {
      return handleScheduleError(c, err);
    }
  });

  authenticated.patch('/api/sessions/:conversationId/schedules/:scheduleId', async (c) => {
    const id = conversationIdSchema.safeParse(c.req.param('conversationId'));
    const scheduleId = c.req.param('scheduleId')?.trim() ?? '';
    if (!id.success || !scheduleId) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid conversationId or scheduleId' } }, 400);
    }
    try {
      const body = UpdateChatScheduleInputSchema.parse(await c.req.json().catch(() => null));
      const schedule = service.chatScheduleServiceInstance.update(id.data, scheduleId, body);
      return c.json({
        ok: true,
        payload: { schedule, state: service.chatScheduleServiceInstance.getState(id.data) },
      });
    } catch (err) {
      return handleScheduleError(c, err);
    }
  });

  authenticated.delete('/api/sessions/:conversationId/schedules/:scheduleId', (c) => {
    const id = conversationIdSchema.safeParse(c.req.param('conversationId'));
    const scheduleId = c.req.param('scheduleId')?.trim() ?? '';
    if (!id.success || !scheduleId) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid conversationId or scheduleId' } }, 400);
    }
    const deleted = service.chatScheduleServiceInstance.delete(id.data, scheduleId);
    if (!deleted) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Schedule not found' } }, 404);
    }
    return c.json({
      ok: true,
      payload: { deleted: true, state: service.chatScheduleServiceInstance.getState(id.data) },
    });
  });

  authenticated.post('/api/sessions/:conversationId/schedules/:scheduleId/activate', (c) => {
    const id = conversationIdSchema.safeParse(c.req.param('conversationId'));
    const scheduleId = c.req.param('scheduleId')?.trim() ?? '';
    if (!id.success || !scheduleId) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid conversationId or scheduleId' } }, 400);
    }
    try {
      const schedule = service.chatScheduleServiceInstance.activateDraft(id.data, scheduleId);
      return c.json({
        ok: true,
        payload: { schedule, state: service.chatScheduleServiceInstance.getState(id.data) },
      });
    } catch (err) {
      return handleScheduleError(c, err);
    }
  });

  authenticated.post('/api/sessions/:conversationId/schedules/:scheduleId/cancel-draft', (c) => {
    const id = conversationIdSchema.safeParse(c.req.param('conversationId'));
    const scheduleId = c.req.param('scheduleId')?.trim() ?? '';
    if (!id.success || !scheduleId) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid conversationId or scheduleId' } }, 400);
    }
    try {
      const schedule = service.chatScheduleServiceInstance.cancelDraft(id.data, scheduleId);
      return c.json({
        ok: true,
        payload: { schedule, state: service.chatScheduleServiceInstance.getState(id.data) },
      });
    } catch (err) {
      return handleScheduleError(c, err);
    }
  });

  authenticated.post('/api/sessions/:conversationId/schedules/:scheduleId/trigger', async (c) => {
    const id = conversationIdSchema.safeParse(c.req.param('conversationId'));
    const scheduleId = c.req.param('scheduleId')?.trim() ?? '';
    if (!id.success || !scheduleId) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid conversationId or scheduleId' } }, 400);
    }
    try {
      const result = await service.chatScheduleServiceInstance.triggerNow(id.data, scheduleId);
      const status = result.triggered ? 202 : 409;
      return c.json({
        ok: result.triggered,
        ...(result.triggered
          ? {}
          : { error: { code: 'SESSION_BUSY', message: `Skipped because session is busy (${result.skipReason ?? 'busy'})` } }),
        payload: {
          ...result,
          state: service.chatScheduleServiceInstance.getState(id.data),
        },
      }, status);
    } catch (err) {
      return handleScheduleError(c, err);
    }
  });
}
