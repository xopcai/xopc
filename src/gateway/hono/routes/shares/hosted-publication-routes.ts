import { dirname, basename, resolve } from 'node:path';

import {
  hostedFilePublicationCreateBodySchema,
  hostedNotePublicationCreateBodySchema,
  hostedPublicationPatchBodySchema,
  hostedPublicationRenewBodySchema,
  hostedPublicationRollbackBodySchema,
  hostedStaticSiteCreateBodySchema,
  noteShareRefreshBodySchema,
  sessionShareCreateBodySchema,
  sessionShareRefreshBodySchema,
  type SessionShareCreateBody,
  type SessionShareRefreshBody,
} from '@xopcai/gateway-contract';
import type { Context, Hono } from 'hono';

import { FileServiceError } from '../../../../files/file-service.js';
import {
  HostedFileArtifactBuilder,
  HostedFileArtifactError,
  publishHostedFileArtifact,
} from '../../../../share/hosted-file-publication.js';
import {
  HostedNoteVersionConflictError,
  type HostedNotePublicationBuilder,
} from '../../../../share/hosted-note-publication.js';
import {
  HostedShareAuthorizationError,
  HostedShareRemoteError,
  SessionShareSnapshotConflictError,
  type HostedPublicationPublisher,
  type HostedSessionShareBuilder,
  type HostedShareBinding,
  type HostedShareBindingStore,
} from '../../../../share/hosted-session-share.js';
import { publishHostedStaticSite } from '../../../../share/hosted-static-site-publish.js';
import type { HostedStaticSitePublicationBuilder } from '../../../../share/hosted-static-site-publication.js';
import { getGatewayFileSpaceService } from '../../../files/file-space-service.js';
import { resolveScopedMediaReference } from '../../../media-access.js';
import type { GatewayService } from '../../../service.js';
import { defineGatewayRoute } from '../define-route.js';
import { getSpaceShareTarget, resolveWorkspaceRootForShare } from './shared.js';

const BUNDLE_ID = 'shares-hosted';

export interface HostedPublicationRouteDeps {
  hostedBuilder: HostedSessionShareBuilder;
  hostedNoteBuilder: HostedNotePublicationBuilder;
  hostedSiteBuilder: HostedStaticSitePublicationBuilder;
  hostedFileBuilder: HostedFileArtifactBuilder;
  hostedPublisher: HostedPublicationPublisher;
  hostedBindings: HostedShareBindingStore;
}

export function registerHostedPublicationRoutes(
  authenticated: Hono,
  service: GatewayService,
  deps: HostedPublicationRouteDeps,
): void {
  const { hostedBuilder, hostedNoteBuilder, hostedSiteBuilder, hostedFileBuilder, hostedPublisher, hostedBindings } = deps;

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/sessions/:key/share-preview',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      try {
        const preview = await hostedBuilder.preview(c.req.param('key'));
        return c.json({ ok: true, payload: preview });
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/sessions/:key/hosted-shares',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const metadata = await service.sessionIndexInstance.getSessionMetadata(c.req.param('key'));
      if (!metadata?.transcriptId) return c.json({ ok: false, error: { message: 'Session not found' } }, 404);
      try {
        await hostedBindings.reconcile(await hostedPublisher.listPublications());
        return c.json({
          ok: true,
          payload: { shares: (await hostedBindings.list(metadata.transcriptId)).map(hostedBindingResponse) },
        });
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/sessions/:key/hosted-shares',
    bundleId: BUNDLE_ID,
    bodySchema: sessionShareCreateBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      try {
        const snapshot = await hostedBuilder.build(c.req.param('key'), hostedBuildInput(body));
        const result = await hostedPublisher.create(snapshot, {
          ttlMs: body.ttlMs ?? 86_400_000,
          maxViews: body.maxViews !== undefined ? body.maxViews : null,
        });
        const now = new Date().toISOString();
        const binding: HostedShareBinding = {
          ...result,
          kind: 'session_document',
          source: { kind: 'session', id: snapshot.transcriptId, version: String(snapshot.cutoffSeq) },
          revisionSources: {
            [String(result.snapshotRevision)]: { kind: 'session', id: snapshot.transcriptId, version: String(snapshot.cutoffSeq) },
          },
          transcriptId: snapshot.transcriptId,
          cutoffSeq: snapshot.cutoffSeq,
          title: snapshot.manifest.title,
          description: snapshot.manifest.description ?? null,
          messageCount: snapshot.manifest.messages.length,
          attachmentCount: snapshot.manifest.attachments.length,
          includeToolActivities: body.includeToolActivities === true,
          attachmentIds: snapshot.manifest.attachments.map((attachment) => attachment.id),
          createdAt: now,
          updatedAt: now,
          revoked: false,
        };
        await hostedBindings.upsert(binding);
        return c.json({ ok: true, payload: hostedBindingResponse(binding) }, 201);
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/sessions/:key/hosted-shares/:shareId/refresh',
    bundleId: BUNDLE_ID,
    bodySchema: sessionShareRefreshBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const previous = (await hostedBindings.list(body.expectedTranscriptId))
        .find((binding) => binding.id === c.req.param('shareId') && !binding.revoked);
      if (!previous) return c.json({ ok: false, error: { message: 'Hosted share not found' } }, 404);
      try {
        const snapshot = await hostedBuilder.build(c.req.param('key'), {
          ...hostedBuildInput(body),
          description: previous.description ?? undefined,
          includeToolActivities: body.includeToolActivities ?? previous.includeToolActivities,
          attachmentIds: body.attachmentIds ?? previous.attachmentIds,
        });
        const result = await hostedPublisher.refresh(previous.id, previous.snapshotRevision, previous.shareUrl, snapshot);
        const binding: HostedShareBinding = {
          ...previous,
          ...result,
          kind: 'session_document',
          source: { kind: 'session', id: snapshot.transcriptId, version: String(snapshot.cutoffSeq) },
          revisionSources: {
            ...previous.revisionSources,
            [String(result.snapshotRevision)]: { kind: 'session', id: snapshot.transcriptId, version: String(snapshot.cutoffSeq) },
          },
          cutoffSeq: snapshot.cutoffSeq,
          title: snapshot.manifest.title,
          messageCount: snapshot.manifest.messages.length,
          attachmentCount: snapshot.manifest.attachments.length,
          includeToolActivities: body.includeToolActivities ?? previous.includeToolActivities,
          attachmentIds: snapshot.manifest.attachments.map((attachment) => attachment.id),
          updatedAt: new Date().toISOString(),
        };
        await hostedBindings.upsert(binding);
        return c.json({ ok: true, payload: hostedBindingResponse(binding) });
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/sessions/:key/hosted-shares/:shareId',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const metadata = await service.sessionIndexInstance.getSessionMetadata(c.req.param('key'));
      if (!metadata?.transcriptId) return c.json({ ok: false, error: { message: 'Session not found' } }, 404);
      const binding = (await hostedBindings.list(metadata.transcriptId)).find((item) => item.id === c.req.param('shareId'));
      if (!binding) return c.json({ ok: false, error: { message: 'Hosted share not found' } }, 404);
      try {
        await hostedPublisher.revoke(binding.id);
        await hostedBindings.upsert({ ...binding, revoked: true, updatedAt: new Date().toISOString() });
        return c.json({ ok: true, payload: { revoked: binding.id } });
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/hosted-publications/capabilities',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      try {
        return c.json({ ok: true, payload: await hostedPublisher.capabilities() });
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/notes/:id/hosted-publications',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      try {
        return c.json({
          ok: true,
          payload: {
            publications: (await hostedBindings.listBySource('note', c.req.param('id'))).map(hostedPublicationBindingResponse),
          },
        });
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/hosted-publications',
    bundleId: BUNDLE_ID,
    bodySchema: hostedNotePublicationCreateBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      try {
        const snapshot = await hostedNoteBuilder.build(c.req.param('id'), {
          expectedNoteVersion: body.expectedNoteVersion,
          attachmentIds: body.attachmentIds,
          description: body.description,
        });
        const result = await hostedPublisher.createPublication(snapshot, {
          ttlMs: body.ttlMs ?? 86_400_000,
          maxViews: body.maxViews !== undefined ? body.maxViews : null,
        });
        const now = new Date().toISOString();
        const binding: HostedShareBinding = {
          ...result,
          kind: 'note_document',
          source: { kind: 'note', id: snapshot.sourceNoteId, version: String(snapshot.sourceVersion) },
          revisionSources: {
            [String(result.snapshotRevision)]: { kind: 'note', id: snapshot.sourceNoteId, version: String(snapshot.sourceVersion) },
          },
          title: snapshot.title,
          description: body.description ? body.description.trim() || null : null,
          attachmentCount: snapshot.attachmentCount,
          attachmentIds: snapshot.assets.map((asset) => asset.id),
          createdAt: now,
          updatedAt: now,
          revoked: false,
        };
        await hostedBindings.upsert(binding);
        return c.json({ ok: true, payload: hostedPublicationBindingResponse(binding) }, 201);
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/notes/:id/hosted-publications/:publicationId/refresh',
    bundleId: BUNDLE_ID,
    bodySchema: noteShareRefreshBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const previous = (await hostedBindings.listBySource('note', c.req.param('id')))
        .find((binding) => binding.id === c.req.param('publicationId') && !binding.revoked);
      if (!previous) return c.json({ ok: false, error: { message: 'Hosted publication not found' } }, 404);
      try {
        const snapshot = await hostedNoteBuilder.build(c.req.param('id'), {
          expectedNoteVersion: body.expectedNoteVersion,
          attachmentIds: body.attachmentIds ?? previous.attachmentIds,
          description: previous.description ?? undefined,
        });
        const result = await hostedPublisher.refreshPublication(previous.id, previous.snapshotRevision, previous.shareUrl, snapshot);
        const binding: HostedShareBinding = {
          ...previous,
          ...result,
          kind: 'note_document',
          source: { kind: 'note', id: snapshot.sourceNoteId, version: String(snapshot.sourceVersion) },
          revisionSources: {
            ...previous.revisionSources,
            [String(result.snapshotRevision)]: { kind: 'note', id: snapshot.sourceNoteId, version: String(snapshot.sourceVersion) },
          },
          title: snapshot.title,
          attachmentCount: snapshot.attachmentCount,
          attachmentIds: snapshot.assets.map((asset) => asset.id),
          updatedAt: new Date().toISOString(),
        };
        await hostedBindings.upsert(binding);
        return c.json({ ok: true, payload: hostedPublicationBindingResponse(binding) });
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/hosted-publications/static-sites',
    bundleId: BUNDLE_ID,
    bodySchema: hostedStaticSiteCreateBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      try {
        const workspaceRoot = await resolveWorkspaceRootForShare(
          service,
          body.conversationId,
          body.agentId,
        );
        if (!workspaceRoot) return c.json({ ok: false, error: { message: 'Workspace not configured' } }, 400);
        const { binding, snapshot } = await publishHostedStaticSite({
          workspaceRoot,
          path: body.path,
          title: body.title,
          description: body.description,
          spaFallback: body.spaFallback,
          ttlMs: body.ttlMs ?? 86_400_000,
          maxViews: body.maxViews !== undefined ? body.maxViews : null,
          conversationId: body.conversationId,
          agentId: body.agentId,
        }, { builder: hostedSiteBuilder, publisher: hostedPublisher, bindings: hostedBindings });
        return c.json({ ok: true, payload: { ...hostedPublicationBindingResponse(binding), fileCount: snapshot.fileCount, totalBytes: snapshot.totalBytes } }, 201);
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/hosted-publications/static-sites/:publicationId/refresh',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const previous = (await hostedBindings.listAll()).find((binding) =>
        binding.id === c.req.param('publicationId') && binding.kind === 'static_site' && !binding.revoked);
      if (!previous || previous.source.kind !== 'static_site') {
        return c.json({ ok: false, error: { message: 'Hosted publication not found' } }, 404);
      }
      try {
        const workspaceRoot = previous.workspaceContext?.workspaceRoot ?? await resolveWorkspaceRootForShare(
          service,
          previous.workspaceContext?.conversationId,
          previous.workspaceContext?.agentId,
        );
        if (!workspaceRoot) return c.json({ ok: false, error: { message: 'Workspace not configured' } }, 400);
        const snapshot = await hostedSiteBuilder.build(workspaceRoot, {
          path: previous.source.id,
          title: previous.title,
          description: previous.description ?? undefined,
          spaFallback: true,
        });
        const result = await hostedPublisher.refreshPublication(
          previous.id,
          previous.snapshotRevision,
          previous.shareUrl,
          snapshot,
        );
        const now = new Date().toISOString();
        const binding: HostedShareBinding = {
          ...previous,
          ...result,
          source: { kind: 'static_site', id: previous.source.id, version: now },
          revisionSources: {
            ...previous.revisionSources,
            [String(result.snapshotRevision)]: { kind: 'static_site', id: previous.source.id, version: now },
          },
          attachmentCount: snapshot.fileCount,
          attachmentIds: snapshot.assets.map((asset) => asset.id),
          updatedAt: now,
        };
        await hostedBindings.upsert(binding);
        return c.json({
          ok: true,
          payload: {
            ...hostedPublicationBindingResponse(binding),
            fileCount: snapshot.fileCount,
            totalBytes: snapshot.totalBytes,
          },
        });
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/hosted-publications/:publicationId/revisions',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      try {
        return c.json({
          ok: true,
          payload: {
            revisions: await hostedPublisher.listRevisions(c.req.param('publicationId')),
          },
        });
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/hosted-publications/:publicationId/rollback',
    bundleId: BUNDLE_ID,
    bodySchema: hostedPublicationRollbackBodySchema,
    bodyParseMode: 'lenient-json',
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      try {
        const id = c.req.param('publicationId');
        const binding = (await hostedBindings.listAll()).find((item) => item.id === id);
        const targetSource = binding?.revisionSources[String(body.targetRevision)];
        if (binding && !targetSource) {
          return c.json({ ok: false, error: { message: 'Publication revision source not found' } }, 409);
        }
        const item = await hostedPublisher.rollbackPublication(id, body.expectedRevision, body.targetRevision);
        if (binding) {
          await hostedBindings.upsert({
            ...binding,
            source: targetSource!,
            snapshotRevision: item.revision!,
            title: item.title,
            description: item.description,
            expiresAt: item.expiresAt,
            maxViews: item.maxViews,
            viewCount: item.viewCount,
            updatedAt: item.updatedAt,
          });
        }
        return c.json({ ok: true, payload: { publicationId: id, revision: body.targetRevision } });
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/hosted-publications',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      try {
        const [remote, localBindings] = await Promise.all([
          hostedPublisher.listPublications(),
          hostedBindings.listAll(),
        ]);
        const bindingById = new Map(localBindings.map((binding) => [binding.id, binding]));
        return c.json({
          ok: true,
          payload: {
            publications: remote.map((item) => {
              const binding = bindingById.get(item.id);
              return {
                id: item.id,
                kind: item.kind,
                delivery: item.deliveryMode,
                title: item.title,
                description: item.description,
                status: item.status,
                revision: item.revision,
                expiresAt: item.expiresAt,
                maxViews: item.maxViews,
                viewCount: item.viewCount,
                createdAt: item.createdAt,
                updatedAt: item.updatedAt,
                owner: item.owner ?? null,
                workspaceId: item.workspaceId ?? null,
                createdByPrincipalId: item.createdByPrincipalId ?? null,
                shareUrl: binding?.shareUrl ?? null,
                managedFromThisDevice: Boolean(binding),
              };
            }),
          },
        });
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/hosted-publications/files',
    bundleId: BUNDLE_ID,
    bodySchema: hostedFilePublicationCreateBodySchema,
    bodyParseMode: 'lenient-json',
    handler: async ({ c, body }) => {
      try {
        let absolutePath: string;
        let workspaceRoot: string | undefined;
        let fileName = body.fileName;
        let mimeType: string | undefined;
        let sourceHint: 'workspace' | 'space_library' | 'chat_attachment' = 'workspace';
        let sourceId: string | undefined;

        if (body.spaceVersion) {
          const target = await getSpaceShareTarget(body.spaceVersion);
          absolutePath = target.path;
          workspaceRoot = dirname(target.path);
          fileName = fileName ?? target.version.fileName ?? basename(target.path);
          mimeType = target.version.mimeType;
          sourceHint = 'space_library';
          sourceId = `space:${target.version.id}`;
        } else if (body.fileId) {
          const target = await getGatewayFileSpaceService(service).resource(body.fileId);
          workspaceRoot = target.space.root;
          absolutePath = target.absolutePath;
          fileName = fileName ?? basename(target.absolutePath);
          sourceId = `file:${body.fileId}`;
        } else if (body.uri) {
          const media = await resolveScopedMediaReference(service, body.uri, {
            conversationId: body.conversationId,
            taskId: body.taskId,
          });
          absolutePath = media.path;
          fileName = fileName ?? basename(media.path);
          sourceHint = 'chat_attachment';
          sourceId = `uri:${body.uri}`;
        } else {
          const root = await resolveWorkspaceRootForShare(service, body.conversationId, body.agentId);
          if (!root) return c.json({ ok: false, error: { message: 'Workspace not configured' } }, 400);
          workspaceRoot = root;
          absolutePath = resolve(root, body.path);
          sourceId = body.path;
        }

        const { binding, snapshot } = await publishHostedFileArtifact(
          {
            workspaceRoot,
            absolutePath,
            fileName,
            mimeType,
            title: body.title,
            description: body.description,
            sourceHint,
            sourceId,
            ttlMs: body.ttlMs ?? 7 * 86_400_000,
            maxViews: body.maxViews !== undefined ? body.maxViews : null,
            conversationId: body.conversationId,
            agentId: body.agentId,
          },
          { builder: hostedFileBuilder, publisher: hostedPublisher, bindings: hostedBindings },
        );
        return c.json(
          {
            ok: true,
            payload: {
              ...hostedPublicationBindingResponse(binding),
              fileName: snapshot.manifest.file.fileName,
              mimeType: snapshot.manifest.file.mimeType,
              fileSize: snapshot.manifest.file.size,
            },
          },
          201,
        );
      } catch (err) {
        if (err instanceof FileServiceError) {
          return c.json({ ok: false, error: { message: err.message } }, err.status);
        }
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'patch',
    path: '/api/hosted-publications/:publicationId',
    bundleId: BUNDLE_ID,
    bodySchema: hostedPublicationPatchBodySchema,
    bodyParseMode: 'lenient-json',
    handler: async ({ c, body }) => {
      try {
        const id = c.req.param('publicationId');
        const item = await hostedPublisher.patchPublication(id, {
          maxViews: body.maxViews,
          description: body.description,
        });
        const existing = (await hostedBindings.listAll()).find((b) => b.id === id);
        if (existing) {
          await hostedBindings.upsert({
            ...existing,
            maxViews: item.maxViews,
            description: item.description,
            updatedAt: item.updatedAt,
          });
        }
        return c.json({ ok: true, payload: item });
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/hosted-publications/:publicationId/renew',
    bundleId: BUNDLE_ID,
    bodySchema: hostedPublicationRenewBodySchema,
    bodyParseMode: 'lenient-json',
    handler: async ({ c, body }) => {
      try {
        const id = c.req.param('publicationId');
        const item = await hostedPublisher.renewPublication(id, body.ttlMs);
        const existing = (await hostedBindings.listAll()).find((b) => b.id === id);
        if (existing) {
          await hostedBindings.upsert({
            ...existing,
            expiresAt: item.expiresAt,
            updatedAt: item.updatedAt,
          });
        }
        return c.json({ ok: true, payload: item });
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/hosted-publications/:publicationId',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      try {
        const id = c.req.param('publicationId');
        await hostedPublisher.revokePublication(id);
        await hostedBindings.markRevoked(id);
        return c.json({ ok: true, payload: { revoked: id } });
      } catch (err) {
        return hostedShareErrorResponse(c, err);
      }
    },
  });
}

function hostedBuildInput(body: SessionShareCreateBody | SessionShareRefreshBody) {
  return {
    expectedTranscriptId: body.expectedTranscriptId,
    expectedCutoffSeq: body.expectedCutoffSeq,
    expectedMetadataUpdatedAt: body.expectedMetadataUpdatedAt,
    description: 'description' in body ? body.description : undefined,
    includeToolActivities: body.includeToolActivities === true,
    attachmentIds: body.attachmentIds,
  };
}

function hostedBindingResponse(binding: HostedShareBinding) {
  return {
    id: binding.id,
    kind: 'session' as const,
    delivery: 'hosted' as const,
    shareUrl: binding.shareUrl,
    lanUrl: null,
    reachability: 'public' as const,
    reachabilityHint: null,
    expiresAt: binding.expiresAt,
    maxViews: binding.maxViews,
    fileName: binding.title,
    messageCount: binding.messageCount,
    attachmentCount: binding.attachmentCount,
    snapshotRevision: binding.snapshotRevision,
    includeToolActivities: binding.includeToolActivities,
    createdAt: binding.createdAt,
    viewCount: binding.viewCount,
    revoked: binding.revoked,
    expired: Date.now() >= new Date(binding.expiresAt).getTime(),
    description: binding.description,
    cutoffSeq: binding.cutoffSeq,
  };
}

function hostedPublicationBindingResponse(binding: HostedShareBinding) {
  return {
    id: binding.id,
    kind: binding.kind,
    delivery: 'hosted_snapshot' as const,
    shareUrl: binding.shareUrl,
    expiresAt: binding.expiresAt,
    maxViews: binding.maxViews,
    viewCount: binding.viewCount,
    revision: binding.snapshotRevision,
    title: binding.title,
    description: binding.description,
    attachmentCount: binding.attachmentCount,
    createdAt: binding.createdAt,
    updatedAt: binding.updatedAt,
    revoked: binding.revoked,
    expired: Date.now() >= new Date(binding.expiresAt).getTime(),
    source: binding.source,
  };
}

function hostedShareErrorResponse(c: Context, err: unknown): Response {
  const message = err instanceof Error ? err.message : String(err);
  const status = err instanceof HostedShareAuthorizationError
    ? 401
    : err instanceof HostedShareRemoteError && err.status === 403
      ? 403
    : err instanceof SessionShareSnapshotConflictError || err instanceof HostedNoteVersionConflictError
      ? 409
      : message === 'Session not found' || message === 'Hosted share not found' || message === 'Hosted publication not found' || message === 'Note not found'
        ? 404
        : 400;
  return c.json({
    ok: false,
    error: {
      message,
      code: err instanceof HostedShareAuthorizationError
        ? 'hosted_share_auth_required'
        : err instanceof HostedFileArtifactError
          ? err.code
        : err instanceof HostedShareRemoteError && err.status === 403
          ? err.code ?? 'hosted_share_forbidden'
        : status === 409 ? 'session_snapshot_conflict' : undefined,
    },
  }, status);
}
