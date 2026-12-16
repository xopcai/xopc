import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { registerSessionsRoutes } from '../sessions.js';

describe('session compact history opt-in', () => {
  it('keeps timeline synchronization opt-in and passes the previous cursor through', async () => {
    const sessions = {
      getTimeline: vi.fn().mockResolvedValue([{ id: 'old' }]),
      syncTimeline: vi.fn().mockResolvedValue({ items: [], append: true, cursor: 'a' }),
    };
    const app = new Hono();
    registerSessionsRoutes(app, { service: { isGatewayReady: () => true, sessions } } as never);
    expect(await (await app.request('/api/sessions/c/timeline')).json()).toEqual({ ok: true, items: [{ id: 'old' }] });
    const response = await app.request('/api/sessions/c/timeline?sync=1&since=a');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(sessions.syncTimeline).toHaveBeenCalledWith('c', 'a');
    expect(await response.json()).toEqual({ ok: true, append: true, cursor: 'a', items: [] });
  });

  it('loads public execution detail on demand for one turn', async () => {
    const getExecutionDetail = vi.fn().mockResolvedValue({ turnId: 'turn-1', steps: [{ id: 'step-1', kind: 'thinking' }] });
    const app = new Hono();
    registerSessionsRoutes(app, { service: { isGatewayReady: () => true, sessions: { getExecutionDetail } } } as never);
    const response = await app.request('/api/sessions/c/execution-detail?turnId=turn-1');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(getExecutionDetail).toHaveBeenCalledWith('c', 'turn-1');
    expect((await app.request('/api/sessions/c/execution-detail')).status).toBe(400);
  });
  it('keeps default mode and varies cache validators by view and page', async () => {
    const getMessagePage = vi.fn().mockResolvedValue({ session: { transcriptId: 't', messages: [] }, pagination: { revision: 30 } });
    const app = new Hono();
    registerSessionsRoutes(app, { service: { isGatewayReady: () => true, sessions: { getMessagePage } } } as never);
    const full = await app.request('/api/sessions/c/history');
    expect(full.status).toBe(200);
    expect(getMessagePage).toHaveBeenLastCalledWith('c', expect.objectContaining({ compact: false }));
    const compact = await app.request('/api/sessions/c/history?view=compact&limit=20', { headers: { 'If-None-Match': full.headers.get('etag')! } });
    expect(compact.status).toBe(200);
    expect(getMessagePage).toHaveBeenLastCalledWith('c', expect.objectContaining({ compact: true, limit: 20 }));
    const older = await app.request('/api/sessions/c/history?view=compact&limit=20&before=12', { headers: { 'If-None-Match': compact.headers.get('etag')! } });
    expect(older.status).toBe(200);
    expect(getMessagePage).toHaveBeenLastCalledWith('c', expect.objectContaining({ compact: true, before: '12' }));
    const unchanged = await app.request('/api/sessions/c/history?view=compact&limit=20', { headers: { 'If-None-Match': compact.headers.get('etag')! } });
    expect(unchanged.status).toBe(304);
    const delta = await app.request('/api/sessions/c/history?view=compact&limit=20&syncToken=v1:t:30:5:100:0-0');
    expect(delta.status).toBe(200);
    expect(getMessagePage).toHaveBeenLastCalledWith('c', expect.objectContaining({ compact: true, syncToken: 'v1:t:30:5:100:0-0' }));
  });

  it('invalidates history cache when message presentation changes without a new transcript row', async () => {
    const getMessagePage = vi.fn()
      .mockResolvedValueOnce({ session: { transcriptId: 't', messages: [{ role: 'assistant', content: 'Done' }] }, pagination: { revision: 30 } })
      .mockResolvedValueOnce({ session: { transcriptId: 't', messages: [{ role: 'assistant', content: 'Done', startsNewBubble: true }] }, pagination: { revision: 30 } });
    const app = new Hono();
    registerSessionsRoutes(app, { service: { isGatewayReady: () => true, sessions: { getMessagePage } } } as never);
    const first = await app.request('/api/sessions/c/history');
    const updated = await app.request('/api/sessions/c/history', { headers: { 'If-None-Match': first.headers.get('etag')! } });
    expect(updated.status).toBe(200);
    expect(updated.headers.get('etag')).not.toBe(first.headers.get('etag'));
  });

  it('serves limit=0 session detail directly from metadata without loading transcript rows', async () => {
    const getSessionMetadata = vi.fn().mockResolvedValue({ key: 'c', agentId: 'main', status: 'active', projectId: 'p1' });
    const getMessagePage = vi.fn();
    const getSession = vi.fn();
    const app = new Hono();
    registerSessionsRoutes(app, {
      service: { isGatewayReady: () => true, sessions: { getSessionMetadata, getMessagePage, getSession } },
    } as never);

    const response = await app.request('/api/sessions/c?limit=0');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      session: { key: 'c', agentId: 'main', status: 'active', projectId: 'p1', messages: [] },
    });
    expect(getSessionMetadata).toHaveBeenCalledWith('c');
    expect(getMessagePage).not.toHaveBeenCalled();
    expect(getSession).not.toHaveBeenCalled();
  });

  it('passes alignTail=user to getMessagePage and varies ETag', async () => {
    const getMessagePage = vi.fn().mockResolvedValue({ session: { transcriptId: 't', messages: [] }, pagination: { revision: 30 } });
    const app = new Hono();
    registerSessionsRoutes(app, { service: { isGatewayReady: () => true, sessions: { getMessagePage } } } as never);

    const plain = await app.request('/api/sessions/c/history?limit=50&offset=0');
    const aligned = await app.request('/api/sessions/c/history?limit=50&offset=0&alignTail=user', {
      headers: { 'If-None-Match': plain.headers.get('etag')! },
    });
    expect(aligned.status).toBe(200);
    expect(getMessagePage).toHaveBeenLastCalledWith('c', expect.objectContaining({ alignTailToUser: true, compact: false }));
    expect(aligned.headers.get('etag')).not.toBe(plain.headers.get('etag'));
  });

  it('checks session existence via metadata on GET /api/sessions/:key/run without loading transcript', async () => {
    const getSessionMetadata = vi.fn().mockResolvedValue({ key: 'c', agentId: 'main', status: 'active' });
    const getSession = vi.fn();
    const getActiveRun = vi.fn().mockReturnValue({ active: false });
    const app = new Hono();
    registerSessionsRoutes(app, {
      service: { isGatewayReady: () => true, sessions: { getSessionMetadata, getSession, getActiveRun } },
    } as never);

    const response = await app.request('/api/sessions/c/run');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, payload: { active: false } });
    expect(getSessionMetadata).toHaveBeenCalledWith('c');
    expect(getSession).not.toHaveBeenCalled();
  });
});
