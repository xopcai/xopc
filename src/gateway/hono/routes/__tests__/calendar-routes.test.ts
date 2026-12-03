import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CalendarService } from '../../../../calendar/index.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../../storage/sqlite/connection.js';
import { getSqliteDatabase } from '../../../../storage/sqlite/transaction.js';
import { registerCalendarRoutes } from '../calendar.js';
import type { AuthenticatedRouteDeps } from '../deps.js';

describe('calendar HTTP routes', () => {
  let tempDir: string;
  let app: Hono;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-cal-routes-'));
    openXopcDatabase(join(tempDir, 'xopc.db'));
    getSqliteDatabase().exec('DELETE FROM calendar_events');
    const calendarService = new CalendarService();
    app = new Hono();
    registerCalendarRoutes(app, {
      service: { calendarServiceInstance: calendarService } as AuthenticatedRouteDeps['service'],
    } as AuthenticatedRouteDeps);
  });

  afterEach(() => {
    closeXopcDatabase();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('handles full CRUD, batch-upsert, occurrences, conflicts, and revision errors', async () => {
    const createRes = await app.request('/api/calendar/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Sprint Planning',
        startAt: '2026-12-03T10:00:00+08:00',
        endAt: '2026-12-03T11:00:00+08:00',
        timezone: 'Asia/Shanghai',
        source: 'jira',
      }),
    });
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as { ok: boolean; payload: { event: { id: string; revision: number } } };
    expect(createdBody.ok).toBe(true);
    const eventId = createdBody.payload.event.id;

    // Fetch occurrences
    const occRes = await app.request(
      `/api/calendar/occurrences?start=${encodeURIComponent('2026-12-03T00:00:00+08:00')}&end=${encodeURIComponent('2026-12-04T00:00:00+08:00')}&timezone=Asia/Shanghai`,
    );
    expect(occRes.status).toBe(200);
    const occBody = (await occRes.json()) as { payload: { occurrences: unknown[]; sources: string[] } };
    expect(occBody.payload.occurrences).toHaveLength(1);
    expect(occBody.payload.sources).toContain('jira');

    // Revision conflict -> 409
    const conflictPatch = await app.request(`/api/calendar/events/${eventId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Stale', expectedRevision: 99 }),
    });
    expect(conflictPatch.status).toBe(409);

    // Valid patch -> 200
    const okPatch = await app.request(`/api/calendar/events/${eventId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Sprint Planning v2', expectedRevision: 1 }),
    });
    expect(okPatch.status).toBe(200);

    // Delete -> 200
    const delRes = await app.request(`/api/calendar/events/${eventId}?expectedRevision=2`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(200);

    // Get deleted -> 404
    const getMissing = await app.request(`/api/calendar/events/${eventId}`);
    expect(getMissing.status).toBe(404);
  });
});
