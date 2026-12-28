import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({ gatewaySession: { request: mocks.request } }));

import { XopcShareService } from '../entry/src/main/ets/service/shareService.ets';
import { parseSpaceRemixDeepLinkUrl } from '../entry/src/main/ets/service/spaceRemixDeepLink.ets';

const share = { id: 'share-1', kind: 'session' as const, title: 'Planning', shareUrl: 'https://share.xopc.ai/s/1',
  reachability: 'public' as const, expiresAt: '2026-09-23T00:00:00.000Z' };
const preview = { transcriptId: 'transcript-1', cutoffSeq: 12, metadataUpdatedAt: '2026-09-22T00:00:00.000Z',
  title: 'Planning', snapshotAt: '2026-09-22T01:00:00.000Z', messageCount: 8, attachmentCandidates: [] };

describe('Harmony hosted sharing service', () => {
  const service = new XopcShareService();
  beforeEach(() => vi.resetAllMocks());

  it('lists, revokes and renews shares through hosted publication endpoints', async () => {
    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: {
        publications: [{
          id: 'pub-1',
          kind: 'session_document',
          title: 'Planning',
          status: 'active',
          shareUrl: 'https://share.xopc.ai/s/pub-1',
          createdAt: '2026-09-22T00:00:00.000Z',
          expiresAt: '2099-09-23T00:00:00.000Z',
          viewCount: 3,
          maxViews: 10,
        }],
      },
    }));
    const items = await service.list();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: 'pub-1', kind: 'session', fileName: 'Planning', revoked: false, expired: false });
    await service.extend('pub-1', 86400000);
    await service.revoke('pub-1');
    expect(mocks.request).toHaveBeenNthCalledWith(1, '/api/hosted-publications');
    expect(mocks.request).toHaveBeenNthCalledWith(2, '/api/hosted-publications/pub-1/renew', 'POST', JSON.stringify({ ttlMs: 86400000 }));
    expect(mocks.request).toHaveBeenNthCalledWith(3, '/api/hosted-publications/pub-1', 'DELETE');
  });

  it('uses the immutable session preview tokens when creating a hosted snapshot', async () => {
    mocks.request.mockResolvedValueOnce(JSON.stringify({ ok: true, payload: preview }));
    mocks.request.mockResolvedValueOnce(JSON.stringify({ ok: true, payload: share }));
    const loaded = await service.sessionPreview('conversation/1');
    await expect(service.session('conversation/1', loaded, 86400000, [])).resolves.toMatchObject(share);
    expect(mocks.request).toHaveBeenLastCalledWith('/api/sessions/conversation%2F1/hosted-shares', 'POST', JSON.stringify({
      expectedTranscriptId: 'transcript-1', expectedCutoffSeq: 12,
      expectedMetadataUpdatedAt: '2026-09-22T00:00:00.000Z', ttlMs: 86400000,
      maxViews: null, includeToolActivities: false, attachmentIds: []
    }));
  });

  it('keeps historical records even when their link is unavailable or suspended', async () => {
    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: {
        publications: [{
          id: 'expired-share',
          kind: 'file_artifact',
          title: 'Archived planning',
          status: 'suspended',
          shareUrl: null,
          createdAt: '2026-01-01T00:00:00.000Z',
          expiresAt: '2026-01-02T00:00:00.000Z',
        }],
      },
    }));
    const list = await service.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'expired-share', kind: 'file_artifact', revoked: true, expired: true });
  });

  it('publishes note shares via hosted publications pinned to note version', async () => {
    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: {
        id: 'note-pub-1',
        kind: 'note_document',
        title: 'Planning Note',
        shareUrl: 'https://share.xopc.ai/s/note-pub-1',
        expiresAt: '2099-09-23T00:00:00.000Z',
        attachmentCount: 0,
      },
    }));
    const created = await service.note('note/1', 7);
    expect(created).toMatchObject({ id: 'note-pub-1', kind: 'note', title: 'Planning Note', reachability: 'public' });
    expect(mocks.request).toHaveBeenCalledWith('/api/notes/note%2F1/hosted-publications', 'POST',
      JSON.stringify({ expectedNoteVersion: 7, ttlMs: 86400000 }));
  });

  it('rejects malformed links and invalid extension requests', async () => {
    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: { id: 'bad', kind: 'note_document', title: 'Bad', shareUrl: 'javascript:alert(1)', expiresAt: '2099-01-01T00:00:00.000Z' },
    }));
    await expect(service.note('note-1', 1)).rejects.toThrow('INVALID_SHARE_RESPONSE');
    await expect(service.extend('share-1', 0)).rejects.toThrow('INVALID_SHARE_EXTENSION');
  });

  it('parses xopc://spaces/import deep links cleanly', () => {
    expect(parseSpaceRemixDeepLinkUrl('xopc://spaces/import?url=https%3A%2F%2Fdemo.xopc.space')).toBe('https://demo.xopc.space');
    expect(parseSpaceRemixDeepLinkUrl('xopc://spaces/import')).toBe('');
    expect(parseSpaceRemixDeepLinkUrl('xopc://auth/callback')).toBeUndefined();
  });
});
