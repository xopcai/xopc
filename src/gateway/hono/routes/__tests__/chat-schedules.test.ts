import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ChatScheduleService } from '../../../../chat-schedules/index.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../../storage/sqlite/connection.js';
import { ensureSessionRecord } from '../../../../storage/sqlite/session-repository.js';
import { getSqliteDatabase } from '../../../../storage/sqlite/transaction.js';
import type { GatewayService } from '../../../service.js';
import { registerChatScheduleRoutes } from '../chat-schedules.js';
import type { AuthenticatedRouteDeps } from '../deps.js';

describe('chat-schedules gateway routes', () => {
  let tempDir: string;
  const conversationId = '22222222-2222-4222-8222-222222222222';
  let transcriptId = 'tx-1';

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-chat-schedule-routes-'));
    openXopcDatabase(join(tempDir, 'xopc.db'));
    const session = ensureSessionRecord(conversationId, '/tmp/workspace', { agentId: 'main' });
    transcriptId = session.transcriptId!;
  });

  afterEach(() => {
    closeXopcDatabase();
    rmSync(tempDir, { recursive: true, force: true });
  });

  function createApp(busy = false) {
    const schedules = new ChatScheduleService();
    schedules.setDeps({
      getSession: (id) => (id === conversationId ? { conversationId, transcriptId } : null),
      submitScheduledInputIfIdle: async () => (
        busy
          ? { ok: false, skipReason: 'active_run' }
          : { ok: true, sessionInputId: 'in-1', agentRunId: 'run-1' }
      ),
    });
    const app = new Hono();
    registerChatScheduleRoutes(app, {
      service: { chatScheduleServiceInstance: schedules } as unknown as GatewayService,
    } as AuthenticatedRouteDeps);
    return { app, schedules };
  }

  it('supports create, get, patch, trigger (idle vs busy), activate draft, and delete', async () => {
    const { app, schedules } = createApp(false);

    const createdRes = await app.request(`/api/sessions/${conversationId}/schedules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: '/skill:pr-followup Check PR #418',
        schedule: { kind: 'interval', everyMs: 15 * 60_000 },
        stopCondition: 'PR #418 is merged',
      }),
    });
    expect(createdRes.status).toBe(201);
    const createdBody = await createdRes.json() as { ok: boolean; payload: { schedule: { id: string; status: string } } };
    expect(createdBody.ok).toBe(true);
    const scheduleId = createdBody.payload.schedule.id;

    const getRes = await app.request(`/api/sessions/${conversationId}/schedules`);
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json() as { payload: { schedule: { id: string } } };
    expect(getBody.payload.schedule.id).toBe(scheduleId);

    const triggerRes = await app.request(`/api/sessions/${conversationId}/schedules/${scheduleId}/trigger`, {
      method: 'POST',
    });
    expect(triggerRes.status).toBe(202);

    const pauseRes = await app.request(`/api/sessions/${conversationId}/schedules/${scheduleId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'paused' }),
    });
    expect(pauseRes.status).toBe(200);
    expect((await pauseRes.json() as { payload: { schedule: { status: string } } }).payload.schedule.status).toBe('paused');

    // Draft proposal activation endpoint.
    const draft = schedules.proposeDraft(conversationId, {
      prompt: 'Check CI status',
      schedule: { kind: 'interval', everyMs: 5 * 60_000 },
    });
    const activateRes = await app.request(`/api/sessions/${conversationId}/schedules/${draft.id}/activate`, {
      method: 'POST',
    });
    expect(activateRes.status).toBe(200);
    expect((await activateRes.json() as { payload: { schedule: { status: string } } }).payload.schedule.status).toBe('active');

    const delRes = await app.request(`/api/sessions/${conversationId}/schedules/${draft.id}`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(200);
  });

  it('returns 409 SESSION_BUSY when triggering while session is busy', async () => {
    const { app, schedules } = createApp(true);
    const created = schedules.create(conversationId, {
      prompt: 'Check PR',
      schedule: { kind: 'interval', everyMs: 10 * 60_000 },
    });

    const triggerRes = await app.request(`/api/sessions/${conversationId}/schedules/${created.id}/trigger`, {
      method: 'POST',
    });
    expect(triggerRes.status).toBe(409);
    const body = await triggerRes.json() as { ok: boolean; error: { code: string }; payload: { skipReason: string } };
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe('SESSION_BUSY');
    expect(body.payload.skipReason).toBe('active_run');
  });

  it('lists cross-conversation chat schedules via GET /api/chat-schedules with optional projectId filter', async () => {
    const conv1 = '44444444-4444-4444-8444-444444444444';
    const conv2 = '55555555-5555-4555-8555-555555555555';
    const session1 = ensureSessionRecord(conv1, '/tmp/workspace', { agentId: 'main' });
    const session2 = ensureSessionRecord(conv2, '/tmp/workspace', { agentId: 'main' });
    const db = getSqliteDatabase();
    db.prepare('UPDATE sessions SET name = ?, project_id = ? WHERE conversation_id = ?').run(
      'Alpha chat',
      'proj-1',
      conv1,
    );
    db.prepare('UPDATE sessions SET name = ?, project_id = ? WHERE conversation_id = ?').run(
      'Unscoped chat',
      null,
      conv2,
    );

    const schedules = new ChatScheduleService();
    schedules.setDeps({
      getSession: (id) => {
        if (id === conv1) return { conversationId: conv1, transcriptId: session1.transcriptId! };
        if (id === conv2) return { conversationId: conv2, transcriptId: session2.transcriptId! };
        return null;
      },
      submitScheduledInputIfIdle: async () => ({ ok: true, sessionInputId: 'in-1', agentRunId: 'run-1' }),
    });
    const app = new Hono();
    registerChatScheduleRoutes(app, {
      service: { chatScheduleServiceInstance: schedules } as unknown as GatewayService,
    } as AuthenticatedRouteDeps);

    const s1 = schedules.create(conv1, {
      prompt: 'Check alpha',
      schedule: { kind: 'interval', everyMs: 10 * 60_000 },
    });
    const s2 = schedules.create(conv2, {
      prompt: 'Check unscoped',
      schedule: { kind: 'interval', everyMs: 20 * 60_000 },
    });

    const allRes = await app.request('/api/chat-schedules');
    expect(allRes.status).toBe(200);
    const allBody = await allRes.json() as {
      ok: boolean;
      payload: { schedules: Array<{ id: string; conversationName?: string; projectId?: string }> };
    };
    expect(allBody.ok).toBe(true);
    const relevant = allBody.payload.schedules.filter((item) => item.id === s1.id || item.id === s2.id);
    expect(relevant).toHaveLength(2);
    expect(relevant.find((item) => item.id === s1.id)).toMatchObject({
      conversationName: 'Alpha chat',
      projectId: 'proj-1',
    });

    const filteredRes = await app.request('/api/chat-schedules?projectId=proj-1');
    expect(filteredRes.status).toBe(200);
    const filteredBody = await filteredRes.json() as {
      ok: boolean;
      payload: { schedules: Array<{ id: string }> };
    };
    expect(filteredBody.payload.schedules.map((item) => item.id)).toEqual([s1.id]);
  });
});
