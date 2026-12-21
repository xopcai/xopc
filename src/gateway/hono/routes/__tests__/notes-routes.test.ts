import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { initializeTestAgentCatalog } from '../../../../agent-catalog/test-support.js';
import { registerNotesRoutes } from '../notes.js';
import { AUTHENTICATED_LAZY_ROUTE_BUNDLES } from '../lazy-bundles.js';
import { setGatewayPrincipal } from '../../../security/gateway-principal.js';
import { closeXopcDatabase, requireXopcDatabase } from '../../../../storage/sqlite/connection.js';
import { upsertNoteRecord } from '../../../../storage/sqlite/index.js';

describe('notes routes', () => {
  beforeAll(() => initializeTestAgentCatalog({ agents: [
    { id: 'main', enabled: true },
    { id: 'writer', enabled: true },
  ] }));
  afterAll(() => closeXopcDatabase());

  it('forwards home filters and returns project summaries before the note-id route', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'owner', principalId: 'test-owner', scopes: ['workspace.read'] });
      await next();
    });
    const listNotes = vi.fn().mockResolvedValue({ items: [], total: 0 });
    registerNotesRoutes(app, {
      service: { notesServiceInstance: { listNotes, listProjectSummaries: () => [{ id: 'p1', name: 'Project', noteCount: 4 }] } },
    } as never);
    await app.request('/api/notes?unassigned=true&agentEdited=true&pinned=true&offset=12&sortBy=updatedAt');
    expect(listNotes).toHaveBeenCalledWith(expect.objectContaining({ unassigned: true, agentEdited: true, pinned: true, offset: 12, sortBy: 'updatedAt' }));
    const summary = await app.request('/api/notes/project-summaries');
    expect(await summary.json()).toEqual({ items: [{ id: 'p1', name: 'Project', noteCount: 4 }] });
  });

  it('forwards attachment idempotency keys so retries reuse the same media', async () => {
    const app = new Hono();
    const addAttachment = vi.fn().mockResolvedValue({ id: 'attachment-1' });
    registerNotesRoutes(app, { service: { notesServiceInstance: { addAttachment } } } as never);
    const body = new FormData();
    body.append('file', new File(['material'], 'source.txt', { type: 'text/plain' }));
    const res = await app.request('/api/notes/note-1/media', {
      method: 'POST', headers: { 'idempotency-key': 'draft:file:0' }, body,
    });
    expect(res.status).toBe(201);
    expect(addAttachment).toHaveBeenCalledWith('note-1', expect.objectContaining({ name: 'source.txt' }), 'draft:file:0');
  });

  it('uses a selected project agent and binds the note conversation to the project', async () => {
    const app = new Hono();
    const updateSessionMetadata = vi.fn();
    const saveMessages = vi.fn();
    registerNotesRoutes(app, { service: {
      currentConfig: { agents: { default: 'main', list: [{ id: 'main', enabled: true }, { id: 'writer', enabled: true }] } },
      projects: { get: (id: string) => id === 'p1' ? { id, defaultAgentId: 'writer' } : undefined },
      notesServiceInstance: { getNote: async () => ({ id: 'n1', markdown: 'Draft', updatedAt: 2 }), linkNoteThread: vi.fn() },
      sessionIndexInstance: { saveMessages, getSessionMetadata: async () => ({}), updateSessionMetadata },
      sessions: { getSession: async (key: string) => ({ key }) },
    } } as never);
    const res = await app.request('/api/notes/n1/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: 'p1' }) });
    expect(res.status).toBe(201);
    expect(saveMessages).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f-]{36}$/), [], expect.objectContaining({ metadata: expect.objectContaining({ projectId: 'p1' }) }));
    expect(updateSessionMetadata).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ projectId: 'p1', customData: expect.objectContaining({ sourceBinding: expect.objectContaining({ sourceId: 'n1' }) }) }));
    const missing = await app.request('/api/notes/n1/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: 'missing' }) });
    expect(missing.status).toBe(400);
    expect(saveMessages).toHaveBeenCalledTimes(1);
  });

  it('forwards the quick capture idempotency key to the notes service', async () => {
    requireXopcDatabase();
    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'owner', principalId: 'test-owner', scopes: ['workspace.write'] });
      await next();
    });
    const quickCapture = vi.fn().mockReturnValue({ id: 'note-1', markdown: 'Remember this', kind: 'thought', status: 'inbox', createdAt: 1, updatedAt: 1 });
    registerNotesRoutes(app, {
      service: {
        notesServiceInstance: { quickCaptureAtomically: quickCapture, flushCommittedEffects: vi.fn() },
      },
      strictRateLimitMiddleware: async (_c, next) => next(),
    } as never);

    const res = await app.request('/api/notes/quick-capture', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'capture-request-1',
      },
      body: JSON.stringify({ text: 'Remember this', channel: 'app', platform: 'android' }),
    });

    expect(res.status).toBe(201);
    expect(quickCapture).toHaveBeenCalledWith(
      'Remember this',
      { channel: 'app', platform: 'android' },
      'capture-request-1',
    );
  });

  it('forwards the full capture idempotency key to the notes service', async () => {
    requireXopcDatabase();
    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'owner', principalId: 'test-owner', scopes: ['workspace.write'] });
      await next();
    });
    const createNote = vi.fn().mockReturnValue({ id: 'note-voice', markdown: '', attachments: [], kind: 'voice', status: 'inbox', createdAt: 1, updatedAt: 1 });
    registerNotesRoutes(app, {
      service: {
        projects: { get: vi.fn() },
        notesServiceInstance: { createNoteAtomically: createNote, flushCommittedEffects: vi.fn() },
      },
      strictRateLimitMiddleware: async (_c, next) => next(),
    } as never);

    const res = await app.request('/api/notes', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'voice-request-1',
      },
      body: JSON.stringify({ kind: 'voice', channel: 'app', platform: 'ios' }),
    });

    expect(res.status).toBe(201);
    expect(createNote).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'voice',
      capturedVia: { channel: 'app', platform: 'ios' },
    }), 'voice-request-1');
  });

  it('returns a stable note_not_found code when patching a missing note', async () => {
    const app = new Hono();
    registerNotesRoutes(app, {
      service: {
        notesServiceInstance: {
          getNote: vi.fn().mockResolvedValue(null),
        },
      },
      strictRateLimitMiddleware: async (_c, next) => next(),
    } as never);

    const res = await app.request('/api/notes/missing-note', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ markdown: 'local draft' }),
    });

    await expect(res.json()).resolves.toEqual({
      error: 'Note not found',
      code: 'note_not_found',
    });
    expect(res.status).toBe(404);
  });

  it('marks note chat sessions as non-generic new-chat shells', async () => {
    const app = new Hono();
    const updateSessionMetadata = vi.fn(async () => undefined);
    const linkNoteThread = vi.fn(async () => undefined);
    const saveMessages = vi.fn(async () => undefined);
    registerNotesRoutes(app, {
      service: {
        currentConfig: {
          agents: {
            default: 'main',
            list: [{ id: 'main', enabled: true }],
          },
        },
        notesServiceInstance: {
          getNote: vi.fn().mockResolvedValue({
            id: 'note-1',
            kind: 'thought',
            status: 'inbox',
            markdown: 'hello note',
            createdAt: 1,
            updatedAt: 2,
            capturedVia: { channel: 'web' },
          }),
          linkNoteThread,
        },
        sessionIndexInstance: {
          saveMessages,
          getSessionMetadata: vi.fn(async () => ({ customData: { existing: true }, tags: [] })),
          updateSessionMetadata,
        },
        sessions: {
          getSession: vi.fn(async (key: string) => ({ key })),
        },
      },
      strictRateLimitMiddleware: async (_c, next) => next(),
    } as never);

    const res = await app.request('/api/notes/note-1/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ forceNew: true }),
    });

    expect(res.status).toBe(201);
    expect(saveMessages).toHaveBeenCalledWith(
      expect.stringMatching(/^[0-9a-f-]{36}$/),
      [],
      expect.objectContaining({
        metadata: expect.objectContaining({
          hiddenFromSessionList: true,
        }),
      }),
    );
    expect(updateSessionMetadata).toHaveBeenCalledWith(
      expect.stringMatching(/^[0-9a-f-]{36}$/),
      expect.objectContaining({
        customData: expect.objectContaining({
          existing: true,
          sourceBinding: expect.objectContaining({ kind: 'note', sourceId: 'note-1', version: '2' }),
        }),
      }),
    );
    expect(linkNoteThread).toHaveBeenCalledWith('note-1', expect.stringMatching(/^[0-9a-f-]{36}$/));
  });

  it('dispatches /api/notes/tag-summaries and /api/notes/:id/backlinks through authenticated lazy bundle', async () => {
    requireXopcDatabase();
    upsertNoteRecord({
      id: 'route-target',
      title: '目标文档',
      kind: 'thought',
      status: 'processed',
      markdown: '# 目标文档',
      tags: ['alpha'],
      createdAt: 100,
      updatedAt: 200,
      capturedVia: { channel: 'web' },
    });
    upsertNoteRecord({
      id: 'route-source',
      title: '引用方文档',
      kind: 'thought',
      status: 'inbox',
      markdown: '参考 [目标文档](xopc://open?kind=note&id=route-target)',
      tags: ['alpha', 'beta'],
      createdAt: 150,
      updatedAt: 300,
      capturedVia: { channel: 'web' },
    });

    const bundle = AUTHENTICATED_LAZY_ROUTE_BUNDLES.find((b) => b.match('/api/notes/tag-summaries'));
    expect(bundle?.id).toBe('notes');
    expect(AUTHENTICATED_LAZY_ROUTE_BUNDLES.find((b) => b.match('/api/notes/route-target/backlinks'))?.id).toBe('notes');

    const loaded = await bundle!.load();
    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'owner', principalId: 'test-owner', scopes: ['workspace.read'] });
      await next();
    });
    loaded.register(app, {
      service: {
        notesServiceInstance: {
          getNote: async (id: string) => (id === 'route-target' ? { id: 'route-target', title: '目标文档' } : null),
        },
      },
      strictRateLimitMiddleware: async (_c, next) => next(),
    } as never);

    const tagsRes = await app.request('/api/notes/tag-summaries');
    expect(tagsRes.status).toBe(200);
    const tagsBody = (await tagsRes.json()) as { items: Array<{ tag: string; noteCount: number }> };
    expect(tagsBody.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tag: 'alpha', noteCount: 2 }),
        expect.objectContaining({ tag: 'beta', noteCount: 1 }),
      ]),
    );

    const backlinksRes = await app.request('/api/notes/route-target/backlinks');
    expect(backlinksRes.status).toBe(200);
    const backlinksBody = (await backlinksRes.json()) as { items: Array<{ id: string }> };
    expect(backlinksBody.items.map((item) => item.id)).toContain('route-source');
  });

  it('handles multi-clip /api/notes/:id/recordings CRUD through authenticated lazy bundle', async () => {
    const { NoteRecordingsService } = await import('../../../../notes/recordings/index.js');
    requireXopcDatabase();
    const storedNote = {
      id: 'rec-note-1',
      title: 'Voice Canvas',
      kind: 'thought' as const,
      status: 'inbox' as const,
      markdown: '- hand note',
      createdAt: 100,
      updatedAt: 100,
      capturedVia: { channel: 'web' as const },
    };
    upsertNoteRecord(storedNote);

    const mockNotesService = {
      getNote: async (id: string) => (id === storedNote.id ? storedNote : null),
      addAttachment: async () => ({
        id: 'att-1',
        type: 'audio' as const,
        mimeType: 'audio/webm',
        fileName: 'clip.webm',
        size: 10,
        relativePath: 'clip.webm',
      }),
      removeAttachment: async () => true,
      getAttachmentPath: async () => null,
    };
    const noteRecordings = new NoteRecordingsService({
      notesService: mockNotesService as never,
      getConfig: () => ({} as never),
    });

    const bundle = AUTHENTICATED_LAZY_ROUTE_BUNDLES.find((b) => b.match('/api/notes/rec-note-1/recordings'));
    expect(bundle?.id).toBe('notes');
    const loaded = await bundle!.load();
    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'owner', principalId: 'test-owner', scopes: ['workspace.read', 'workspace.write'] });
      await next();
    });
    loaded.register(app, {
      service: {
        notesServiceInstance: mockNotesService,
        noteRecordings,
        noteRecordingLiveStreams: {
          issue: () => ({
            ticket: 'tok',
            wsPath: '/api/notes/recordings/live/v1/ws',
            protocol: 'xopc-note-recording-live-v1',
            capabilities: { streaming: true, dualTrack: true, sampleRate: 16_000 },
          }),
        },
      },
      strictRateLimitMiddleware: async (_c, next) => next(),
    } as never);

    const start1 = await app.request('/api/notes/rec-note-1/recordings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'web' }),
    });
    expect(start1.status).toBe(201);
    const clip1 = (await start1.json()) as { id: string; clipIndex: number };
    expect(clip1.clipIndex).toBe(1);

    const ticketRes = await app.request(`/api/notes/rec-note-1/recordings/${clip1.id}/stream-ticket`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ language: 'zh' }),
    });
    expect(ticketRes.status).toBe(200);

    const prematureRetry = await app.request(`/api/notes/rec-note-1/recordings/${clip1.id}/finish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ retryTranscription: true }),
    });
    expect(prematureRetry.status).toBe(409);

    const finish1 = await app.request(`/api/notes/rec-note-1/recordings/${clip1.id}/finish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        durationMs: 12_000,
        transcriptText: 'First clip words',
        segments: [{ sequence: 0, startedAtMs: 0, endedAtMs: 12_000, text: 'First clip words' }],
      }),
    });
    expect(finish1.status).toBe(200);

    const start2 = await app.request('/api/notes/rec-note-1/recordings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'mobile' }),
    });
    expect(start2.status).toBe(201);
    const clip2 = (await start2.json()) as { id: string; clipIndex: number };
    expect(clip2.clipIndex).toBe(2);

    const listRes = await app.request('/api/notes/rec-note-1/recordings');
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { recordings: Array<{ id: string; clipIndex: number }> };
    expect(listed.recordings.map((r) => r.clipIndex)).toEqual([1, 2]);

    const delRes = await app.request(`/api/notes/rec-note-1/recordings/${clip1.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    const afterDel = (await (await app.request('/api/notes/rec-note-1/recordings')).json()) as { recordings: Array<{ clipIndex: number }> };
    expect(afterDel.recordings.map((r) => r.clipIndex)).toEqual([2]);
  });

  it('spools multipart recording finish uploads to a temp file and cleans it up afterwards', async () => {
    const { existsSync, readFileSync } = await import('node:fs');
    const { NoteRecordingsService } = await import('../../../../notes/recordings/index.js');
    requireXopcDatabase();
    const storedNote = {
      id: 'rec-note-stream',
      title: 'Meeting Audio',
      kind: 'thought' as const,
      status: 'inbox' as const,
      markdown: '',
      createdAt: 100,
      updatedAt: 100,
      capturedVia: { channel: 'web' as const },
    };
    upsertNoteRecord(storedNote);

    let capturedPath: string | undefined;
    let capturedBytes: Buffer | undefined;
    const mockNotesService = {
      getNote: async (id: string) => (id === storedNote.id ? storedNote : null),
      addAttachment: async (_noteId: string, file: { buffer: Buffer | { filePath: string }; name: string; mimeType: string }) => {
        if (!Buffer.isBuffer(file.buffer)) {
          capturedPath = file.buffer.filePath;
          capturedBytes = readFileSync(file.buffer.filePath);
        }
        return {
          id: 'att-stream',
          type: 'audio' as const,
          mimeType: file.mimeType,
          fileName: file.name,
          size: capturedBytes?.byteLength ?? 0,
          relativePath: file.name,
        };
      },
      removeAttachment: async () => true,
      getAttachmentPath: async () => null,
    };
    const noteRecordings = new NoteRecordingsService({
      notesService: mockNotesService as never,
      getConfig: () => ({} as never),
    });

    const bundle = AUTHENTICATED_LAZY_ROUTE_BUNDLES.find((b) => b.match('/api/notes/rec-note-stream/recordings'));
    const loaded = await bundle!.load();
    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'owner', principalId: 'test-owner', scopes: ['workspace.read', 'workspace.write'] });
      await next();
    });
    loaded.register(app, {
      service: {
        notesServiceInstance: mockNotesService,
        noteRecordings,
        noteRecordingLiveStreams: { issue: () => ({}) },
      },
      strictRateLimitMiddleware: async (_c, next) => next(),
    } as never);

    const started = (await (await app.request('/api/notes/rec-note-stream/recordings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'web' }),
    })).json()) as { id: string };

    const form = new FormData();
    form.append('file', new File([new Uint8Array([1, 2, 3, 4, 5])], 'meeting.webm', { type: 'audio/webm' }));
    form.append('durationMs', '3600000');
    form.append('transcriptText', 'Full meeting transcript');

    const res = await app.request(`/api/notes/rec-note-stream/recordings/${started.id}/finish`, {
      method: 'POST',
      body: form,
    });
    expect(res.status).toBe(200);
    expect(capturedPath).toBeTruthy();
    expect(capturedBytes).toEqual(Buffer.from([1, 2, 3, 4, 5]));
    expect(existsSync(capturedPath!)).toBe(false);
  });
});
