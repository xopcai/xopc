import { createHash } from 'node:crypto';
import {
  shareBulkRevokeBodySchema,
  siteShareCreateBodySchema,
  siteSharePatchBodySchema,
} from '@xopcai/gateway-contract';
import type { Hono } from 'hono';

import { resolveGatewayEffectiveHost } from '../../../config/gateway-bind.js';
import { resolveSiteShareConfig } from '../../../share/site-share-config.js';
import { getSiteShareStore } from '../../../share/site-share-store.js';
import { resolveSiteShareUrl } from '../../../share/share-url.js';
import { resolveReverseProxyPublicUrl } from '../../public-url.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import type { GatewayService } from '../../service.js';
import { defineGatewayRoute } from './define-route.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const BUNDLE_ID = 'site-shares';

function hashPrincipal(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 12);
}

function buildShareUrls(
  record: import('../../../share/site-share-types.js').SiteShareRecord,
  publicHostSuffix: string,
  service: GatewayService,
): { publicUrl: string; subpathUrl: string } {
  const label = record.subdomain ?? record.token;
  const gatewayHost = resolveGatewayEffectiveHost(service.currentConfig);
  const gatewayPort = service.currentConfig.gateway.port ?? 18790;
  const subpathUrl = `http://${gatewayHost}:${gatewayPort}/site/${record.token}/`;
  const resolved = resolveSiteShareUrl({
    gatewayHost,
    gatewayPort,
    reverseProxyPublicUrl: resolveReverseProxyPublicUrl(service.currentConfig),
    token: record.token,
    subdomainLabel: label,
    publicHostSuffix,
  });
  return { publicUrl: resolved.shareUrl, subpathUrl };
}

export function registerSiteShareRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;
  const store = getSiteShareStore(resolveSiteShareConfig(service));

  async function resolveWorkspaceRoot(
    conversationId: string | undefined,
    agentId: string | undefined,
  ): Promise<string | null> {
    const cfg = service.currentConfig;
    if (conversationId) {
      try {
        return await service.sessions.getEffectiveWorkspacePath(conversationId);
      } catch {
        /* fall through */
      }
    }
    const { getWorkspacePath } = await import('../../../config/workspace-path-helpers.js');
    const { resolveAgentWorkspaceDir, normalizeAgentId, resolveDefaultAgentId } = await import(
      '../../../agent/agent-scope.js'
    );
    if (agentId) {
      const normalized = normalizeAgentId(agentId);
      return resolveAgentWorkspaceDir(normalized);
    }
    const root = getWorkspacePath(cfg);
    if (root) return root;
    const defaultId = resolveDefaultAgentId();
    return resolveAgentWorkspaceDir(defaultId);
  }

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/site-shares',
    bundleId: BUNDLE_ID,
    bodySchema: siteShareCreateBodySchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const principalId = getGatewayPrincipal(c).principalId;

      let workspaceRoot: string | null = null;
      if (body.kind === 'static') {
        workspaceRoot = await resolveWorkspaceRoot(body.conversationId, body.agentId);
        if (!workspaceRoot) {
          return c.json({ ok: false, error: { message: 'Workspace not configured' } }, 400);
        }
      }

      try {
        store.updateConfig(resolveSiteShareConfig(service));
        const record = await store.create({
          kind: body.kind,
          path: body.path,
          upstreamUrl: body.upstreamUrl,
          ttlMs: body.ttlMs,
          description: body.description,
          subdomain: body.subdomain,
          maxRequests: body.maxRequests,
          spaFallback: body.spaFallback,
          rewriteMode: body.rewriteMode,
          forwardWebSocket: body.forwardWebSocket,
          conversationId: body.conversationId,
          agentId: body.agentId,
          workspaceRoot,
          gatewayTokenHash: hashPrincipal(principalId),
        });

        const cfg = store.getConfig();
        const urls = buildShareUrls(record, cfg.publicHostSuffix, service);

        return c.json(
          {
            ok: true,
            payload: {
              id: record.id,
              token: record.token,
              subdomain: record.subdomain,
              kind: record.source.kind,
              createdAt: record.createdAt,
              expiresAt: record.expiresAt,
              description: record.description ?? null,
              maxRequests: record.maxRequests,
              publicUrl: urls.publicUrl,
              subpathUrl: urls.subpathUrl,
            },
          },
          201,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return c.json({ ok: false, error: { message } }, 400);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/site-shares',
    bundleId: BUNDLE_ID,
    handler: ({ c }) => {
      store.updateConfig(resolveSiteShareConfig(service));
      const cfg = store.getConfig();
      const items = store.getAllShares().map((r) => {
        const urls = buildShareUrls(r, cfg.publicHostSuffix, service);
        const expired = Date.now() >= new Date(r.expiresAt).getTime();
        return {
          id: r.id,
          token: r.token,
          subdomain: r.subdomain,
          kind: r.source.kind,
          createdAt: r.createdAt,
          expiresAt: r.expiresAt,
          revoked: r.revoked,
          expired,
          description: r.description ?? null,
          requestCount: r.requestCount,
          uniqueClientCount: r.uniqueClientCount,
          maxRequests: r.maxRequests,
          source: r.source,
          publicUrl: urls.publicUrl,
          subpathUrl: urls.subpathUrl,
        };
      });
      return c.json({ ok: true, payload: { shares: items } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/site-shares/:id',
    bundleId: BUNDLE_ID,
    handler: ({ c }) => {
      const id = c.req.param('id');
      const record = store.getById(id);
      if (!record) return c.json({ ok: false, error: { message: 'Not found' } }, 404);
      const cfg = store.getConfig();
      const urls = buildShareUrls(record, cfg.publicHostSuffix, service);
      return c.json({
        ok: true,
        payload: {
          ...record,
          ...urls,
          expired: Date.now() >= new Date(record.expiresAt).getTime(),
        },
      });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/site-shares/:id',
    bundleId: BUNDLE_ID,
    handler: ({ c }) => {
      const id = c.req.param('id');
      const ok = store.revoke(id);
      if (!ok) return c.json({ ok: false, error: { message: 'Not found' } }, 404);
      return c.json({ ok: true });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/site-shares',
    bundleId: BUNDLE_ID,
    bodySchema: shareBulkRevokeBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-object',
    handler: ({ c, body }) => {
      if (body.expired === true) {
        const count = store.revokeExpired();
        return c.json({ ok: true, payload: { revokedCount: count } });
      }
      const count = store.revokeMany(body.ids ?? []);
      return c.json({ ok: true, payload: { revokedCount: count } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'patch',
    path: '/api/site-shares/:id',
    bundleId: BUNDLE_ID,
    bodySchema: siteSharePatchBodySchema,
    errorFormat: 'legacy-error-object',
    handler: ({ c, body }) => {
      const id = c.req.param('id');
      const patch: { extendTtlMs?: number; maxRequests?: number | null } = {};
      if (body.extendTtlMs !== undefined) patch.extendTtlMs = body.extendTtlMs;
      if (body.maxRequests !== undefined) patch.maxRequests = body.maxRequests;
      const updated = store.update(id, patch);
      if (!updated) return c.json({ ok: false, error: { message: 'Not found' } }, 404);
      return c.json({
        ok: true,
        payload: { id: updated.id, expiresAt: updated.expiresAt, maxRequests: updated.maxRequests },
      });
    },
  });
}
