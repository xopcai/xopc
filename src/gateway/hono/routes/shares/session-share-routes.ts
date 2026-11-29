import type { Hono } from 'hono';

import { SessionShareSnapshotConflictError, type SessionShareService } from '../../../../share/session-share-service.js';
import { resolveShareUrl } from '../../../../share/share-url.js';
import { getGatewayPrincipal } from '../../../security/gateway-principal.js';
import type { GatewayService } from '../../../service.js';
import { getShareUrlContext, hashPrincipal } from './shared.js';

export function registerSessionShareRoutes(
  authenticated: Hono,
  service: GatewayService,
  sessionShares: SessionShareService,
): void {
  authenticated.get('/api/sessions/:key/share-preview', async (c) => {
    try {
      const preview = await sessionShares.preview(c.req.param('key'));
      return c.json({ ok: true, payload: preview });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { message } }, message === 'Session not found' ? 404 : 400);
    }
  });

  authenticated.get('/api/sessions/:key/shares', async (c) => {
    const metadata = await service.sessionIndexInstance.getSessionMetadata(c.req.param('key'));
    if (!metadata?.transcriptId) return c.json({ ok: false, error: { message: 'Session not found' } }, 404);
    const urlCtx = getShareUrlContext(service);
    const now = Date.now();
    const items = sessionShares.list(metadata.transcriptId).map((record) => {
      const resolved = resolveShareUrl(record.token, urlCtx);
      return {
        id: record.id,
        kind: record.kind,
        delivery: 'local',
        fileName: record.fileName,
        shareUrl: resolved.shareUrl,
        lanUrl: resolved.lanUrl,
        reachability: resolved.reachability,
        reachabilityHint: resolved.reachabilityHint,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
        viewCount: record.downloadCount,
        maxViews: record.maxViews,
        revoked: record.revoked,
        expired: now >= new Date(record.expiresAt).getTime(),
        description: record.description ?? null,
        cutoffSeq: record.cutoffSeq,
        snapshotRevision: record.snapshotRevision,
        messageCount: record.messageCount,
        attachmentCount: record.attachmentCount,
        includeToolActivities: record.includeToolActivities,
      };
    });
    return c.json({ ok: true, payload: { shares: items } });
  });

  authenticated.post('/api/sessions/:key/shares', async (c) => {
    const principalId = getGatewayPrincipal(c).principalId;
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    if (typeof body.expectedTranscriptId !== 'string' || typeof body.expectedCutoffSeq !== 'number' || typeof body.expectedMetadataUpdatedAt !== 'string') {
      return c.json({ ok: false, error: { message: 'Share preview fingerprint is required' } }, 400);
    }
    try {
      const record = await sessionShares.create(c.req.param('key'), {
        expectedTranscriptId: body.expectedTranscriptId,
        expectedCutoffSeq: body.expectedCutoffSeq,
        expectedMetadataUpdatedAt: body.expectedMetadataUpdatedAt,
        ttlMs: typeof body.ttlMs === 'number' ? body.ttlMs : undefined,
        maxViews: body.maxViews === null ? null : typeof body.maxViews === 'number' ? body.maxViews : undefined,
        description: typeof body.description === 'string' ? body.description.trim() || undefined : undefined,
        includeToolActivities: body.includeToolActivities === true,
        attachmentIds: Array.isArray(body.attachmentIds)
          ? body.attachmentIds.filter((id): id is string => typeof id === 'string')
          : undefined,
        gatewayTokenHash: hashPrincipal(principalId),
      });
      const resolved = resolveShareUrl(record.token, getShareUrlContext(service));
      return c.json({
        ok: true,
        payload: {
          id: record.id,
          kind: record.kind,
          delivery: 'local',
          shareUrl: resolved.shareUrl,
          lanUrl: resolved.lanUrl,
          reachability: resolved.reachability,
          reachabilityHint: resolved.reachabilityHint,
          expiresAt: record.expiresAt,
          maxViews: record.maxViews,
          fileName: record.fileName,
          messageCount: record.messageCount,
          attachmentCount: record.attachmentCount,
          snapshotRevision: record.snapshotRevision,
          includeToolActivities: record.includeToolActivities,
        },
      }, 201);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = err instanceof SessionShareSnapshotConflictError
        ? 409
        : message === 'Session not found' ? 404 : 400;
      return c.json({ ok: false, error: { message, code: status === 409 ? 'session_snapshot_conflict' : undefined } }, status);
    }
  });

  authenticated.post('/api/sessions/:key/shares/:shareId/refresh', async (c) => {
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    if (typeof body.expectedTranscriptId !== 'string' || typeof body.expectedCutoffSeq !== 'number' || typeof body.expectedMetadataUpdatedAt !== 'string') {
      return c.json({ ok: false, error: { message: 'Share preview fingerprint is required' } }, 400);
    }
    try {
      const record = await sessionShares.refresh(c.req.param('key'), c.req.param('shareId'), {
        expectedTranscriptId: body.expectedTranscriptId,
        expectedCutoffSeq: body.expectedCutoffSeq,
        expectedMetadataUpdatedAt: body.expectedMetadataUpdatedAt,
        includeToolActivities: typeof body.includeToolActivities === 'boolean' ? body.includeToolActivities : undefined,
        attachmentIds: Array.isArray(body.attachmentIds)
          ? body.attachmentIds.filter((id): id is string => typeof id === 'string')
          : undefined,
      });
      const resolved = resolveShareUrl(record.token, getShareUrlContext(service));
      return c.json({
        ok: true,
        payload: {
          id: record.id,
          kind: record.kind,
          delivery: 'local',
          shareUrl: resolved.shareUrl,
          lanUrl: resolved.lanUrl,
          reachability: resolved.reachability,
          reachabilityHint: resolved.reachabilityHint,
          expiresAt: record.expiresAt,
          maxViews: record.maxViews,
          fileName: record.fileName,
          messageCount: record.messageCount,
          attachmentCount: record.attachmentCount,
          snapshotRevision: record.snapshotRevision,
          includeToolActivities: record.includeToolActivities,
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = err instanceof SessionShareSnapshotConflictError
        ? 409
        : message === 'Session share not found' || message === 'Session not found' ? 404 : 400;
      return c.json({ ok: false, error: { message, code: status === 409 ? 'session_snapshot_conflict' : undefined } }, status);
    }
  });
}
