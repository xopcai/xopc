import { basename, dirname } from 'node:path';
import {
  autoShareCreateBodySchema,
  fileShareCreateBodySchema,
  fileSharePatchBodySchema,
  shareBulkRevokeBodySchema,
} from '@xopcai/gateway-contract';
import type { Context, Hono } from 'hono';

import { FileServiceError } from '../../../../files/file-service.js';
import type { HostedNotePublicationBuilder } from '../../../../share/hosted-note-publication.js';
import {
  HostedShareAuthorizationError,
  type HostedPublicationPublisher,
  type HostedShareBindingStore,
} from '../../../../share/hosted-session-share.js';
import { publishHostedStaticSite } from '../../../../share/hosted-static-site-publish.js';
import type { HostedStaticSitePublicationBuilder } from '../../../../share/hosted-static-site-publication.js';
import type { NoteShareService } from '../../../../share/note-share-service.js';
import type { SessionShareService } from '../../../../share/session-share-service.js';
import {
  audienceDefaults,
  decideShareKind,
  makeDescription,
  makeTitle,
  probeShareTarget,
  rememberStagedSite,
  stageSingleHtmlAsSite,
  type ShareAudience,
} from '../../../../share/share-auto.js';
import { scheduleThumbnail } from '../../../../share/share-thumbnail.js';
import {
  SHARE_CONFIG_DEFAULTS,
  type NoteShareRecord,
  type SessionShareRecord,
} from '../../../../share/share-types.js';
import { resolveShareUrl, resolveSiteShareUrl } from '../../../../share/share-url.js';
import { resolveSiteShareConfig } from '../../../../share/site-share-config.js';
import { getSiteShareStore } from '../../../../share/site-share-store.js';
import { getGatewayFileSpaceService } from '../../../file-space-service.js';
import { resolveScopedMediaReference } from '../../../media-access.js';
import { getGatewayPrincipal } from '../../../security/gateway-principal.js';
import type { GatewayService } from '../../../service.js';
import { defineGatewayRoute } from '../define-route.js';
import {
  getShareUrlContext,
  getSpaceShareTarget,
  hashPrincipal,
  relPathFromAbs,
  resolveShareConfig,
  resolveWorkspaceRootForShare,
  thumbnailRenderContext,
  type ShareStoreInstance,
} from './shared.js';

const BUNDLE_ID = 'shares';

export interface FileAndAutoShareRouteDeps {
  store: ShareStoreInstance;
  noteShares: NoteShareService;
  sessionShares: SessionShareService;
  hostedNoteBuilder?: HostedNotePublicationBuilder;
  hostedSiteBuilder: HostedStaticSitePublicationBuilder;
  hostedPublisher: HostedPublicationPublisher;
  hostedBindings: HostedShareBindingStore;
}

export function registerFileAndAutoShareRoutes(
  authenticated: Hono,
  service: GatewayService,
  deps: FileAndAutoShareRouteDeps,
): void {
  const { store, noteShares, sessionShares, hostedSiteBuilder, hostedPublisher, hostedBindings } = deps;

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/shares',
    bundleId: BUNDLE_ID,
    bodySchema: fileShareCreateBodySchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const principalId = getGatewayPrincipal(c).principalId;

      let path = body.path;
      let fileName = body.fileName !== undefined
        ? basename(body.fileName.trim().replace(/\\/g, '/'))
        : undefined;

      let workspaceRoot: string | null;
      let libraryMimeType: string | undefined;
      try {
        if (body.spaceVersion) {
          const target = await getSpaceShareTarget(body.spaceVersion);
          workspaceRoot = dirname(target.path);
          path = basename(target.path);
          fileName = target.version.fileName;
          libraryMimeType = target.version.mimeType;
        } else if (body.fileId) {
          const target = await getGatewayFileSpaceService(service).resource(body.fileId);
          workspaceRoot = target.space.root;
          path = target.resource.relativePath || '.';
        } else if (body.uri) {
          const media = await resolveScopedMediaReference(service, body.uri, {
            conversationId: body.conversationId,
            taskId: body.taskId,
          });
          workspaceRoot = dirname(media.path);
          path = basename(media.path);
        } else {
          workspaceRoot = await resolveWorkspaceRootForShare(service, body.conversationId, body.agentId);
        }
        if (!workspaceRoot) throw new Error('Workspace not configured');
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return c.json({ ok: false, error: { message } }, err instanceof FileServiceError ? err.status : 400);
      }

      try {
        store.updateConfig(resolveShareConfig(service));
        const record = await store.create({
          path,
          fileName,
          libraryMimeType,
          ttlMs: body.ttlMs,
          maxViews: body.maxViews,
          description: body.description,
          conversationId: body.conversationId,
          agentId: body.agentId,
          workspaceRoot,
          gatewayTokenHash: hashPrincipal(principalId),
          kind: body.kind,
          directoryMode: body.directoryMode,
          followSymlinks: body.followSymlinks === true,
          maxFileCount: body.maxFileCount,
          maxFolderSize: body.maxFolderSize,
          maxDepth: body.maxDepth,
        });

        const urlCtx = getShareUrlContext(service);
        const resolved = resolveShareUrl(record.token, urlCtx);

        return c.json(
          {
            ok: true,
            payload: {
              id: record.id,
              token: record.token,
              kind: record.kind,
              shareUrl: resolved.shareUrl,
              lanUrl: resolved.lanUrl,
              reachability: resolved.reachability,
              reachabilityHint: resolved.reachabilityHint,
              expiresAt: record.expiresAt,
              maxViews: record.maxViews,
              fileName: record.fileName,
              fileSize: record.fileSize,
              directory: record.directory ?? null,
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
    method: 'post',
    path: '/api/shares/auto',
    bundleId: BUNDLE_ID,
    bodySchema: autoShareCreateBodySchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const principalId = getGatewayPrincipal(c).principalId;

      let path = body.path;
      const wantThumbnail = body.thumbnail !== false;

      let workspaceRoot: string | null;
      let libraryVersion: Awaited<ReturnType<typeof getSpaceShareTarget>>['version'] | undefined;
      let probe;
      try {
        if (body.spaceVersion) {
          const target = await getSpaceShareTarget(body.spaceVersion);
          workspaceRoot = dirname(target.path);
          path = basename(target.path);
          libraryVersion = target.version;
        } else if (body.fileId) {
          const target = await getGatewayFileSpaceService(service).resource(body.fileId);
          workspaceRoot = target.space.root;
          path = target.resource.relativePath || '.';
        } else {
          workspaceRoot = await resolveWorkspaceRootForShare(service, body.conversationId, body.agentId);
        }
        if (!workspaceRoot) {
          return c.json({ ok: false, error: { message: 'Workspace not configured' } }, 400);
        }
        probe = await probeShareTarget(workspaceRoot, path);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return c.json({ ok: false, error: { message } }, err instanceof FileServiceError ? err.status : 400);
      }

      let decision;
      try {
        decision = decideShareKind(probe, libraryVersion ? 'force-file' : body.mode);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return c.json({ ok: false, error: { message } }, 400);
      }

      const defaults = audienceDefaults(body.audience);
      const ttlMs = body.ttlMs ?? defaults.ttlMs;
      const maxViews = body.maxViews !== undefined ? body.maxViews : defaults.maxViews;
      const tokenHash = hashPrincipal(principalId);
      const urlCtx = getShareUrlContext(service);

      try {
        if (decision.kind === 'site') {
          const siteStore = getSiteShareStore(resolveSiteShareConfig(service));
          let sitePath = path;
          let stagedDir: string | null = null;
          const titleOut = makeTitle(probe.kind === 'directory' ? path.split('/').pop() || path : path, body.title);
          const directUrl = resolveSiteShareUrl({
            ...urlCtx,
            token: 'reachability-check',
            subdomainLabel: 'reachability-check',
            publicHostSuffix: siteStore.getConfig().publicHostSuffix,
          });
          let fallBackToFileShare = false;
          if (directUrl.reachability !== 'public') {
            try {
              const { binding } = await publishHostedStaticSite({
                workspaceRoot,
                path: sitePath,
                title: titleOut,
                description: body.description,
                spaFallback: true,
                ttlMs,
                maxViews: maxViews ?? null,
                conversationId: body.conversationId,
                agentId: body.agentId,
              }, { builder: hostedSiteBuilder, publisher: hostedPublisher, bindings: hostedBindings });
              return c.json({
                ok: true,
                payload: {
                  share: {
                    id: binding.id,
                    kind: 'site',
                    delivery: 'hosted',
                    title: binding.title,
                    description: makeDescription({ audience: body.audience, expiresAt: binding.expiresAt, override: body.description }),
                    shareUrl: binding.shareUrl,
                    lanUrl: null,
                    reachability: 'public',
                    reachabilityHint: null,
                    expiresAt: binding.expiresAt,
                    maxViews: binding.maxViews,
                  },
                  thumbnail: {
                    url: '',
                    status: 'unavailable',
                    width: SHARE_CONFIG_DEFAULTS.thumbnail.viewportWidth,
                    height: SHARE_CONFIG_DEFAULTS.thumbnail.viewportHeight,
                  },
                  routing: { reason: decision.reason, hint: decision.hint },
                },
              }, 201);
            } catch (err) {
              const canFallbackToPublicFileShare =
                err instanceof HostedShareAuthorizationError
                && (body.mode === undefined || body.mode === 'auto')
                && probe.kind === 'file'
                && probe.mimeType === 'text/html'
                && resolveShareUrl('reachability-check', urlCtx).reachability === 'public';
              if (!canFallbackToPublicFileShare) throw err;
              fallBackToFileShare = true;
            }
          }
          if (!fallBackToFileShare) {
            if (probe.kind === 'file') {
              const staged = await stageSingleHtmlAsSite(workspaceRoot, probe.absolutePath);
              sitePath = staged.relativePath;
              stagedDir = staged.stagingDir;
            }
            const siteRec = await siteStore.create({
              kind: 'static',
              path: sitePath,
              ttlMs,
              description: body.description,
              subdomain: body.subdomain,
              spaFallback: true,
              rewriteMode: 'html-css',
              conversationId: body.conversationId,
              agentId: body.agentId,
              workspaceRoot,
              gatewayTokenHash: tokenHash,
            });
            if (stagedDir) rememberStagedSite(siteRec.id, stagedDir);
            const cfg = siteStore.getConfig();
            const subdomainLabel = siteRec.subdomain ?? siteRec.token;
            const resolved = resolveSiteShareUrl({
              ...urlCtx,
              token: siteRec.token,
              subdomainLabel,
              publicHostSuffix: cfg.publicHostSuffix,
            });
            if (wantThumbnail) {
              scheduleThumbnail({ scope: 'site', token: siteRec.token, recordId: siteRec.id }, thumbnailRenderContext(service));
              siteStore.setThumbnailStatus(siteRec.id, 'pending');
            }
            return c.json({
              ok: true,
              payload: {
                share: {
                  id: siteRec.id,
                  kind: 'site',
                  title: titleOut,
                  description: makeDescription({ audience: body.audience, expiresAt: siteRec.expiresAt, override: body.description }),
                  shareUrl: resolved.shareUrl,
                  lanUrl: null,
                  reachability: resolved.reachability,
                  reachabilityHint: resolved.reachabilityHint,
                  expiresAt: siteRec.expiresAt,
                  maxViews: null,
                },
                thumbnail: {
                  url: wantThumbnail ? resolved.thumbnailUrl : '',
                  status: wantThumbnail ? 'pending' : 'unavailable',
                  width: SHARE_CONFIG_DEFAULTS.thumbnail.viewportWidth,
                  height: SHARE_CONFIG_DEFAULTS.thumbnail.viewportHeight,
                },
                routing: { reason: decision.reason, hint: decision.hint },
              },
            }, 201);
          }
        }

        const effectiveDecision = decision.kind === 'site'
          ? {
            ...decision,
            kind: 'file' as const,
            hint: '未连接云端托管分享，已降级为文件分享链接（点「在线打开」可直接渲染）',
          }
          : decision;
        return await createFileShareResponse({
          c,
          service,
          store,
          probe,
          decision: effectiveDecision,
          ttlMs,
          maxViews,
          title: body.title,
          description: body.description,
          audience: body.audience,
          workspaceRoot,
          tokenHash,
          urlCtx,
          wantThumbnail,
          libraryVersion,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return c.json({ ok: false, error: { message } }, 400);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/shares',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      store.updateConfig(resolveShareConfig(service));
      const shares = store.getAllShares();
      const urlCtx = getShareUrlContext(service);
      const now = Date.now();

      const items = shares.map((r) => {
        const resolved = resolveShareUrl(r.token, urlCtx);
        const expired = now >= new Date(r.expiresAt).getTime();
        return {
          id: r.id,
          kind: r.kind,
          fileName: r.fileName,
          workspaceRelativePath: r.workspaceRelativePath,
          shareUrl: resolved.shareUrl,
          lanUrl: resolved.lanUrl,
          reachability: resolved.reachability,
          createdAt: r.createdAt,
          expiresAt: r.expiresAt,
          downloadCount: r.downloadCount,
          maxViews: r.maxViews,
          revoked: r.revoked,
          expired,
          description: r.description ?? null,
          fileSize: r.fileSize,
          mimeType: r.mimeType,
          directory: r.directory ?? null,
          ...(r.kind === 'note' ? {
            sourceNoteId: r.sourceNoteId,
            sourceVersion: r.sourceVersion,
            snapshotRevision: r.snapshotRevision,
            attachmentCount: r.attachmentCount,
          } : r.kind === 'session' ? {
            sourceTranscriptId: r.sourceTranscriptId,
            cutoffSeq: r.cutoffSeq,
            snapshotRevision: r.snapshotRevision,
            messageCount: r.messageCount,
            attachmentCount: r.attachmentCount,
            includeToolActivities: r.includeToolActivities,
          } : {}),
        };
      });

      return c.json({ ok: true, payload: { shares: items } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/shares/:id',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const id = c.req.param('id');
      const record = store.getById(id);
      if (!record) return c.json({ ok: false, error: { message: 'Not found' } }, 404);

      const urlCtx = getShareUrlContext(service);
      const resolved = resolveShareUrl(record.token, urlCtx);
      const expired = Date.now() >= new Date(record.expiresAt).getTime();
      const { token: _token, createdByTokenHash: _createdByTokenHash, ...safeRecord } = record;
      if ('assetTicketSecret' in safeRecord) delete (safeRecord as Partial<typeof safeRecord>).assetTicketSecret;

      return c.json({
        ok: true,
        payload: {
          ...safeRecord,
          shareUrl: resolved.shareUrl,
          lanUrl: resolved.lanUrl,
          reachability: resolved.reachability,
          expired,
        },
      });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/shares/:id',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const id = c.req.param('id');
      const record = store.getById(id);
      const success = store.revoke(id);
      if (!success) return c.json({ ok: false, error: { message: 'Not found' } }, 404);
      if (record?.kind === 'note') await noteShares.removeArtifact(record.id);
      if (record?.kind === 'session') await sessionShares.removeArtifact(record.id);
      return c.json({ ok: true });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/shares',
    bundleId: BUNDLE_ID,
    bodySchema: shareBulkRevokeBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      if (body.expired === true) {
        const expiredStateShares = store.getAllShares().filter(
          (record) => (record.kind === 'note' || record.kind === 'session') && !record.revoked && Date.now() >= new Date(record.expiresAt).getTime(),
        );
        const count = store.revokeExpired();
        await Promise.all(expiredStateShares.map((record) => record.kind === 'note'
          ? noteShares.removeArtifact(record.id)
          : sessionShares.removeArtifact(record.id)));
        return c.json({ ok: true, payload: { revokedCount: count } });
      }

      const ids = body.ids ?? [];
      const stateRecords = ids.map((id) => store.getById(id)).filter(
        (record): record is NoteShareRecord | SessionShareRecord =>
          record?.kind === 'note' || record?.kind === 'session',
      );
      const count = store.revokeMany(ids);
      await Promise.all(stateRecords.map((record) => record.kind === 'note'
        ? noteShares.removeArtifact(record.id)
        : sessionShares.removeArtifact(record.id)));
      return c.json({ ok: true, payload: { revokedCount: count } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'patch',
    path: '/api/shares/:id',
    bundleId: BUNDLE_ID,
    bodySchema: fileSharePatchBodySchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const id = c.req.param('id');
      const patch: { extendTtlMs?: number; maxViews?: number | null } = {};
      if (body.extendTtlMs !== undefined) patch.extendTtlMs = body.extendTtlMs;
      if (body.maxViews !== undefined) patch.maxViews = body.maxViews;

      const existing = store.getById(id);
      if (patch.extendTtlMs !== undefined && existing) {
        if (existing.revoked) return c.json({ ok: false, error: { message: 'This share was revoked and cannot be restored' } }, 409);
        if (existing.kind === 'file' || existing.kind === 'directory') {
          const integrity = await store.validateFileIntegrity(existing);
          if (!integrity.valid) return c.json({ ok: false, error: { message: 'The original artifact is missing or was replaced. Generate a new artifact from the task.' } }, 410);
        }
      }
      let updated;
      try {
        updated = store.update(id, patch);
      } catch (error) {
        return c.json({ ok: false, error: { message: error instanceof Error ? error.message : 'Cannot renew share' } }, 400);
      }
      if (!updated) return c.json({ ok: false, error: { message: 'Not found' } }, 404);

      const urlCtx = getShareUrlContext(service);
      const resolved = resolveShareUrl(updated.token, urlCtx);

      return c.json({
        ok: true,
        payload: {
          id: updated.id,
          expiresAt: updated.expiresAt,
          maxViews: updated.maxViews,
          shareUrl: resolved.shareUrl,
        },
      });
    },
  });
}

async function createFileShareResponse(args: {
  c: Context;
  service: GatewayService;
  store: ShareStoreInstance;
  probe: Awaited<ReturnType<typeof probeShareTarget>>;
  decision: ReturnType<typeof decideShareKind>;
  ttlMs: number;
  maxViews: number | null | undefined;
  title?: string;
  description?: string;
  audience?: ShareAudience;
  workspaceRoot: string;
  tokenHash: string;
  urlCtx: ReturnType<typeof getShareUrlContext>;
  wantThumbnail: boolean;
  libraryVersion?: { fileName: string; mimeType: string };
}): Promise<Response> {
  const { c, service, store, probe, decision, ttlMs, maxViews, title, description, audience, workspaceRoot, tokenHash, urlCtx, wantThumbnail, libraryVersion } = args;
  store.updateConfig(resolveShareConfig(service));
  const record = await store.create({
    path: relPathFromAbs(workspaceRoot, probe.absolutePath),
    fileName: libraryVersion?.fileName,
    libraryMimeType: libraryVersion?.mimeType,
    workspaceRoot,
    gatewayTokenHash: tokenHash,
    ttlMs,
    maxViews: maxViews === undefined ? undefined : maxViews,
    description,
    kind: probe.kind === 'directory' ? 'directory' : 'file',
    directoryMode: decision.kind === 'zip' ? 'zip-only' : (probe.kind === 'directory' ? 'browse' : undefined),
  });
  const resolved = resolveShareUrl(record.token, urlCtx);
  const titleOut = makeTitle(record.fileName, title);
  const descOut = makeDescription({ audience, expiresAt: record.expiresAt, override: description });
  const thumbnailUrl = wantThumbnail ? `${resolved.shareUrl}/thumbnail` : '';
  if (wantThumbnail) {
    scheduleThumbnail({ scope: 'file', token: record.token, recordId: record.id }, thumbnailRenderContext(service));
    store.setThumbnailStatus(record.id, 'pending');
  }
  return c.json({
    ok: true,
    payload: {
      share: {
        id: record.id,
        kind: decision.kind,
        title: titleOut,
        description: descOut,
        shareUrl: resolved.shareUrl,
        lanUrl: resolved.lanUrl,
        reachability: resolved.reachability,
        reachabilityHint: resolved.reachabilityHint,
        expiresAt: record.expiresAt,
        maxViews: record.maxViews,
      },
      thumbnail: {
        url: thumbnailUrl,
        status: wantThumbnail ? 'pending' : 'unavailable',
        width: SHARE_CONFIG_DEFAULTS.thumbnail.viewportWidth,
        height: SHARE_CONFIG_DEFAULTS.thumbnail.viewportHeight,
      },
      routing: { reason: decision.reason, hint: decision.hint },
    },
  }, 201) as unknown as Response;
}
