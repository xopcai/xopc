import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ request: vi.fn(), isCloudSession: vi.fn(() => false) }));
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({
  gatewaySession: { request: mocks.request, isCloudSession: mocks.isCloudSession },
}));

import { isHostedShareAuth401, isNonGatewayAuth401 } from '../entry/src/main/ets/common/protocol.ets';
import { XopcShareService } from '../entry/src/main/ets/service/shareService.ets';
import { parseSpaceRemixDeepLinkUrl } from '../entry/src/main/ets/service/spaceRemixDeepLink.ets';

const share = { id: 'share-1', kind: 'session' as const, title: 'Planning', shareUrl: 'https://share.xopc.ai/s/1',
  reachability: 'public' as const, expiresAt: '2026-09-23T00:00:00.000Z' };
const preview = { transcriptId: 'transcript-1', cutoffSeq: 12, metadataUpdatedAt: '2026-09-22T00:00:00.000Z',
  title: 'Planning', snapshotAt: '2026-09-22T01:00:00.000Z', messageCount: 8, attachmentCandidates: [] };

describe('Harmony hosted sharing service', () => {
  const service = new XopcShareService();
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.isCloudSession.mockReturnValue(false);
  });

  it('classifies non-gateway 401 codes cleanly', () => {
    const authRequiredBody = JSON.stringify({
      ok: false,
      error: { code: 'hosted_share_auth_required', message: 'Connect XOPC Hosted Share before publishing' },
    });
    expect(isNonGatewayAuth401(401, authRequiredBody)).toBe(true);
    expect(isHostedShareAuth401(401, authRequiredBody)).toBe(true);
    expect(isNonGatewayAuth401(401, JSON.stringify({ code: 'SHARE_AUTH_REQUIRED' }))).toBe(true);
    expect(isNonGatewayAuth401(401, JSON.stringify({ error: { code: 'INVALID_ENDPOINT' } }))).toBe(true);
    expect(isNonGatewayAuth401(401, JSON.stringify({ error: { code: 'token_expired' } }))).toBe(false);
    expect(isNonGatewayAuth401(403, authRequiredBody)).toBe(false);
  });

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
    mocks.request.mockResolvedValueOnce(JSON.stringify({ ok: true, payload: { shares: [] } }));
    const items = await service.list();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: 'pub-1', kind: 'session', fileName: 'Planning', revoked: false, expired: false, hosted: true });
    await service.extend('pub-1', 86400000);
    await service.revoke('pub-1');
    expect(mocks.request).toHaveBeenNthCalledWith(1, '/api/hosted-publications');
    expect(mocks.request).toHaveBeenNthCalledWith(2, '/api/shares');
    expect(mocks.request).toHaveBeenNthCalledWith(3, '/api/hosted-publications/pub-1/renew', 'POST', JSON.stringify({ ttlMs: 86400000 }));
    expect(mocks.request).toHaveBeenNthCalledWith(4, '/api/hosted-publications/pub-1', 'DELETE');
  });

  it('treats hosted_share_auth_required as disconnected and merges local shares on self-hosted gateways', async () => {
    const authErr = Object.assign(new Error('HTTP_401'), {
      status: 401,
      body: JSON.stringify({ ok: false, error: { code: 'hosted_share_auth_required', message: 'Connect XOPC Hosted Share before publishing' } }),
    });
    mocks.request.mockRejectedValueOnce(authErr);
    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: {
        shares: [{
          id: 'local-1',
          kind: 'file',
          fileName: 'report.pdf',
          shareUrl: 'http://192.168.1.5:18790/s/local-1',
          reachability: 'lan',
          createdAt: '2026-09-22T00:00:00.000Z',
          expiresAt: '2099-09-23T00:00:00.000Z',
          revoked: false,
          expired: false,
        }],
      },
    }));
    const result = await service.listWithStatus();
    expect(result.hostedConnected).toBe(false);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ id: 'local-1', fileName: 'report.pdf', hosted: false });

    await service.extend('local-1', 86400000, false);
    await service.revoke('local-1', false);
    expect(mocks.request).toHaveBeenNthCalledWith(3, '/api/shares/local-1', 'PATCH', JSON.stringify({ extendTtlMs: 86400000 }));
    expect(mocks.request).toHaveBeenNthCalledWith(4, '/api/shares/local-1', 'DELETE');
  });

  it('skips /api/shares on cloud sessions', async () => {
    mocks.isCloudSession.mockReturnValue(true);
    const authErr = Object.assign(new Error('HTTP_401'), {
      status: 401,
      body: JSON.stringify({ ok: false, error: { code: 'SHARE_AUTH_REQUIRED' } }),
    });
    mocks.request.mockRejectedValueOnce(authErr);
    const result = await service.listWithStatus();
    expect(result).toEqual({ items: [], hostedConnected: false });
    expect(mocks.request).toHaveBeenCalledTimes(1);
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
    mocks.request.mockResolvedValueOnce(JSON.stringify({ ok: true, payload: { shares: [] } }));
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
