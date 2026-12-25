import {
  sessionShareCreateBodySchema,
  sessionShareRefreshBodySchema,
} from '@xopcai/gateway-contract';
import type { Hono } from 'hono';

import { SessionShareSnapshotConflictError, type SessionShareService } from '../../../../share/session-share-service.js';
import { resolveShareUrl } from '../../../../share/share-url.js';
import { getGatewayPrincipal } from '../../../security/gateway-principal.js';
import type { GatewayService } from '../../../service.js';
import { defineGatewayRoute } from '../define-route.js';
import { getShareUrlContext, hashPrincipal } from './shared.js';

const BUNDLE_ID = 'shares';

export function registerSessionShareRoutes(
  authenticated: Hono,
  service: GatewayService,
  sessionShares: SessionShareService,
): void {
  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/sessions/:key/share-preview',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      try {
        const preview = await sessionShares.preview(c.req.param('key'));
        return c.json({ ok: true, payload: preview });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return c.json({ ok: false, error: { message } }, message === 'Session not found' ? 404 : 400);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/sessions/:key/shares',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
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
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/sessions/:key/shares',
    bundleId: BUNDLE_ID,
    bodySchema: sessionShareCreateBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const principalId = getGatewayPrincipal(c).principalId;
      try {
        const record = await sessionShares.create(c.req.param('key'), {
          expectedTranscriptId: body.expectedTranscriptId,
          expectedCutoffSeq: body.expectedCutoffSeq,
          expectedMetadataUpdatedAt: body.expectedMetadataUpdatedAt,
          ttlMs: body.ttlMs,
          maxViews: body.maxViews,
          description: body.description,
          includeToolActivities: body.includeToolActivities === true,
          attachmentIds: body.attachmentIds,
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
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/sessions/:key/shares/:shareId/refresh',
    bundleId: BUNDLE_ID,
    bodySchema: sessionShareRefreshBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      try {
        const record = await sessionShares.refresh(c.req.param('key'), c.req.param('shareId'), {
          expectedTranscriptId: body.expectedTranscriptId,
          expectedCutoffSeq: body.expectedCutoffSeq,
          expectedMetadataUpdatedAt: body.expectedMetadataUpdatedAt,
          includeToolActivities: body.includeToolActivities,
          attachmentIds: body.attachmentIds,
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
    },
  });
}
