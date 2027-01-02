import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { z } from 'zod';

import {
  MobileAppBlueprintConfirmRequestSchema,
  MobileAppCreateRequestSchema,
  SpaceBlueprintImportRequestSchema,
  SpaceCaptureRequestSchema,
  SpaceMobileRefineRequestSchema,
  SpacePromoteRequestSchema,
  SpaceQuickSettingsPatchSchema,
  SpaceRecordReviewInputSchema,
  SpaceRecordsSyncRequestSchema,
  SpaceRecordUpsertInputSchema,
  SpaceRollbackRequestSchema,
  SpacesLayoutPatchSchema,
} from '@xopcai/gateway-contract';

import { capabilityHttpError } from '../../../capabilities/adapters/http.js';
import { CapabilityError } from '../../../capabilities/runtime/errors.js';
import { businessHandoff, HandoffInput } from '../../../local-apps/business-handoff.js';
import { readScopedSpaceMemorySlices } from '../../../local-apps/memory-slice.js';
import {
  readCollectionsFromWorkspace,
  SpaceRecordQuotaExceededError,
  SpaceRecordVersionConflictError,
} from '../../../local-apps/records-store.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import {
  HostedShareAuthorizationError,
  HostedShareRemoteError,
} from '../../../share/hosted-session-share.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const SpaceSharePublishRequestSchema = z.object({
  spaceMode: z.enum(['snapshot', 'collaborative']).optional(),
  accessPolicy: z.enum(['public_ro', 'link_edit', 'invite_only']).optional(),
  allowGuestSandboxPlay: z.boolean().optional(),
  allowRemix: z.boolean().optional(),
  includeRealRecords: z.boolean().optional(),
  publicCollections: z.array(z.string().min(1).max(64)).max(30).optional(),
  appSlug: z.string().trim().min(1).max(48).optional(),
  authorDisplayName: z.string().trim().max(80).optional(),
  ttlMs: z.number().int().min(60_000).max(365 * 86_400_000).optional(),
  maxViews: z.number().int().min(1).max(1_000).nullable().optional(),
}).strict();

const SpaceShareRenewRequestSchema = z.object({
  ttlMs: z.number().int().min(60_000).max(365 * 86_400_000).optional(),
}).strict();

const SpaceSharePolicyPatchSchema = z.object({
  spaceMode: z.enum(['snapshot', 'collaborative']).optional(),
  accessPolicy: z.enum(['public_ro', 'link_edit', 'invite_only']).optional(),
  allowedCollections: z.array(z.string().min(1).max(64)).max(30).optional(),
}).strict();

const SpaceShareCollaboratorInviteSchema = z.object({
  email: z.string().trim().email().max(200),
  role: z.enum(['viewer', 'editor']).default('editor'),
}).strict();

const SpaceShareSyncRequestSchema = z.object({
  reviewMode: z.enum(['inbox', 'auto_accept']).default('inbox'),
  pushOwnerRecords: z.boolean().default(false),
}).strict();

const SpaceBlueprintFetchRemoteSchema = z.object({
  url: z.string().url().max(2000),
}).strict();

function shareHttpError(c: Parameters<typeof capabilityHttpError>[0], error: unknown) {
  if (error instanceof HostedShareAuthorizationError) {
    return c.json({ error: error.message, code: 'SHARE_AUTH_REQUIRED' }, 401);
  }
  if (error instanceof HostedShareRemoteError) {
    return c.json({ error: error.message, code: error.code ?? 'SHARE_REMOTE_ERROR' }, error.status as never);
  }
  return capabilityHttpError(c, error);
}

function sanitizeAppForPrincipal<T extends { draftPreviewUrl?: string }>(
  app: T,
  isAdmin: boolean,
): T | Omit<T, 'draftPreviewUrl'> {
  if (isAdmin) return app;
  const { draftPreviewUrl: _draftPreviewUrl, ...rest } = app;
  return rest;
}

function resolveAppOr404(deps: AuthenticatedRouteDeps, appIdOrExtId: string) {
  return deps.service.localApps.get(appIdOrExtId)
    ?? deps.service.localApps.findByExtensionId(appIdOrExtId);
}

export function registerLocalAppSpacesRoutes(app: Hono, deps: AuthenticatedRouteDeps): void {
  app.get('/api/spaces/layout', (c) => {
    try {
      return c.json(deps.service.localApps.layout.getLayout());
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.patch('/api/spaces/layout', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = SpacesLayoutPatchSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: 'Invalid spaces layout patch', issues: parsed.error.issues }, 400);
    }
    try {
      const layout = deps.service.localApps.layout.patchLayout(parsed.data);
      deps.service.emit('spaces.layout.updated', layout);
      return c.json(layout);
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/promote', async (c) => {
    try {
      const raw = await c.req.json().catch(() => null);
      const parsed = SpacePromoteRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid space promote payload', issues: parsed.error.issues }, 400);
      }
      const result = await deps.service.localApps.promotion.promote(parsed.data);
      return c.json(result, 201);
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/capture', async (c) => {
    try {
      const raw = await c.req.json().catch(() => null);
      const parsed = SpaceCaptureRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid space capture payload', issues: parsed.error.issues }, 400);
      }
      const result = deps.service.localApps.promotion.capture(parsed.data);
      return c.json(result, result.deduplicated ? 200 : 201);
    } catch (error) {
      if (error instanceof SpaceRecordQuotaExceededError) {
        return c.json({ error: error.message, code: 'QUOTA_EXCEEDED' }, 413);
      }
      return capabilityHttpError(c, error);
    }
  });

  app.get('/api/local-apps/:appId/bundle/:releaseId', (c) => {
    try {
      const appId = c.req.param('appId');
      const releaseId = c.req.param('releaseId');
      const target = resolveAppOr404(deps, appId);
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const manifest = deps.service.localApps.getBundleManifest(target.id, releaseId);
      const ifNoneMatch = c.req.header('if-none-match');
      if (ifNoneMatch && ifNoneMatch === manifest.etag) {
        return new Response(null, {
          status: 304,
          headers: { ETag: manifest.etag, 'Cache-Control': 'private, max-age=31536000, immutable' },
        });
      }
      return c.json(manifest, 200, {
        ETag: manifest.etag,
        'Cache-Control': 'private, max-age=31536000, immutable',
      });
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/records/sync', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => null);
      const parsed = SpaceRecordsSyncRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid sync payload', issues: parsed.error.issues }, 400);
      }
      const collections = readCollectionsFromWorkspace(target.workspaceRoot);
      const byName = new Map(collections.map((item) => [item.name, item]));
      const result = deps.service.localApps.records.syncMutations(
        target.extensionId,
        parsed.data.mutations,
        'user',
        byName,
      );
      const freshApplied = result.applied.filter((item) => !item.deduplicated);
      if (freshApplied.length > 0) {
        const grouped = new Map<string, typeof freshApplied[number]['record'][]>();
        for (const item of freshApplied) {
          const list = grouped.get(item.record.collection) ?? [];
          list.push(item.record);
          grouped.set(item.record.collection, list);
        }
        for (const [collection, records] of grouped) {
          deps.service.emit('local_app.records.delta', {
            appId: target.id,
            extensionId: target.extensionId,
            collection,
            records,
          });
        }
      }
      return c.json(result);
    } catch (error) {
      if (error instanceof SpaceRecordQuotaExceededError) {
        return c.json({ error: error.message, code: 'QUOTA_EXCEEDED' }, 413);
      }
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/business-handoff', async c => {
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'workspace.write')) return c.json({ error: 'Workspace write access required' }, 403);
    const parsed = HandoffInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: '交接参数无效' }, 400);
    try {
      const id = c.req.param('appId');
      deps.service.localApps.assertUiPermission(id, c.req.header('X-Xopc-Extension-Manifest'), c.req.header('X-Xopc-Extension-Grant'), 'storage');
      const result = businessHandoff(deps.service.localApps, id, parsed.data);
      if (result.preview) return c.json(result.preview);
      const { target, record, deduplicated } = result;
      if (!deduplicated) deps.service.emit('local_app.records.delta', {
        appId: target.id, extensionId: target.extensionId, collection: record.collection, records: [record],
      });
      return c.json({ extensionId: target.extensionId, recordId: record.recordId, deduplicated });
    } catch (error) {
      if (error instanceof SpaceRecordQuotaExceededError) {
        return c.json({ error: error.message, code: 'QUOTA_EXCEEDED' }, 413);
      }
      if (error instanceof z.ZodError) return c.json({ error: '请核对项目、费率及验收金额' }, 400);
      return capabilityHttpError(c, error);
    }
  });

  app.get('/api/local-apps/:appId/records/:collection', (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const sinceRaw = c.req.query('sinceMs');
      const limitRaw = c.req.query('limit');
      const offsetRaw = c.req.query('offset');
      const reviewStateRaw = c.req.query('reviewState');
      const reviewState =
        reviewStateRaw === 'accepted'
        || reviewStateRaw === 'pending'
        || reviewStateRaw === 'dismissed'
        || reviewStateRaw === 'all'
          ? reviewStateRaw
          : undefined;
      const includeDeleted = c.req.query('includeDeleted') === '1' || c.req.query('includeDeleted') === 'true';
      const sinceMs = sinceRaw !== undefined ? Number(sinceRaw) : undefined;
      const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
      const offset = offsetRaw !== undefined ? Number(offsetRaw) : undefined;
      const response = deps.service.localApps.records.list(target.extensionId, c.req.param('collection'), {
        sinceMs: Number.isFinite(sinceMs) ? sinceMs : undefined,
        includeDeleted,
        reviewState,
        limit: Number.isFinite(limit) ? limit : undefined,
        offset: Number.isFinite(offset) ? offset : undefined,
      });
      return c.json(response);
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/records/:collection', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => null);
      const parsed = SpaceRecordUpsertInputSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid record payload', issues: parsed.error.issues }, 400);
      }
      const collection = c.req.param('collection');
      const schema = readCollectionsFromWorkspace(target.workspaceRoot).find((item) => item.name === collection);
      const outcome = deps.service.localApps.records.upsert(
        target.extensionId,
        collection,
        parsed.data,
        'user',
        schema,
      );
      if (!outcome.deduplicated) {
        deps.service.emit('local_app.records.delta', {
          appId: target.id,
          extensionId: target.extensionId,
          collection: outcome.record.collection,
          records: [outcome.record],
        });
      }
      return c.json(outcome, outcome.deduplicated ? 200 : 201);
    } catch (error) {
      if (error instanceof SpaceRecordVersionConflictError) {
        return c.json({ error: error.message, code: 'VERSION_CONFLICT', serverRecord: error.serverRecord }, 409);
      }
      if (error instanceof SpaceRecordQuotaExceededError) {
        return c.json({ error: error.message, code: 'QUOTA_EXCEEDED' }, 413);
      }
      return capabilityHttpError(c, error);
    }
  });

  app.patch('/api/local-apps/:appId/records/:collection/:recordId', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      const parsed = SpaceRecordUpsertInputSchema.safeParse({
        ...(raw ?? {}),
        recordId: c.req.param('recordId'),
      });
      if (!parsed.success) {
        return c.json({ error: 'Invalid record update payload', issues: parsed.error.issues }, 400);
      }
      const collection = c.req.param('collection');
      const schema = readCollectionsFromWorkspace(target.workspaceRoot).find((item) => item.name === collection);
      const outcome = deps.service.localApps.records.upsert(
        target.extensionId,
        collection,
        parsed.data,
        'user',
        schema,
      );
      if (!outcome.deduplicated) {
        deps.service.emit('local_app.records.delta', {
          appId: target.id,
          extensionId: target.extensionId,
          collection: outcome.record.collection,
          records: [outcome.record],
        });
      }
      return c.json(outcome);
    } catch (error) {
      if (error instanceof SpaceRecordVersionConflictError) {
        return c.json({ error: error.message, code: 'VERSION_CONFLICT', serverRecord: error.serverRecord }, 409);
      }
      if (error instanceof SpaceRecordQuotaExceededError) {
        return c.json({ error: error.message, code: 'QUOTA_EXCEEDED' }, 413);
      }
      return capabilityHttpError(c, error);
    }
  });

  app.delete('/api/local-apps/:appId/records/:collection/:recordId', (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const expectedVersionRaw = c.req.query('expectedVersion');
      const expectedVersion = expectedVersionRaw !== undefined ? Number(expectedVersionRaw) : undefined;
      const clientMutationId = c.req.query('clientMutationId');
      const outcome = deps.service.localApps.records.delete(
        target.extensionId,
        c.req.param('collection'),
        c.req.param('recordId'),
        'user',
        {
          expectedVersion: Number.isFinite(expectedVersion) ? expectedVersion : undefined,
          clientMutationId: clientMutationId || undefined,
        },
      );
      if (!outcome.deduplicated && outcome.record) {
        deps.service.emit('local_app.records.delta', {
          appId: target.id,
          extensionId: target.extensionId,
          collection: outcome.record.collection,
          records: [outcome.record],
        });
      }
      return c.json(outcome);
    } catch (error) {
      if (error instanceof SpaceRecordVersionConflictError) {
        return c.json({ error: error.message, code: 'VERSION_CONFLICT', serverRecord: error.serverRecord }, 409);
      }
      if (error instanceof SpaceRecordQuotaExceededError) {
        return c.json({ error: error.message, code: 'QUOTA_EXCEEDED' }, 413);
      }
      return capabilityHttpError(c, error);
    }
  });

  app.get('/api/local-apps/mobile-jobs', (c) => {
    try {
      const jobs = deps.service.mobileAppBuilds?.listActiveJobs() ?? [];
      return c.json({ jobs });
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/mobile-create', deps.chatRateLimitMiddleware, async (c) => {
    try {
      const raw = await c.req.json().catch(() => null);
      const parsed = MobileAppCreateRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid mobile create payload', issues: parsed.error.issues }, 400);
      }
      const result = await deps.service.mobileAppBuilds.startMobileCreate(parsed.data);
      return c.json(result, result.status === 'started' ? 202 : 200);
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/blueprint/confirm', deps.chatRateLimitMiddleware, async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => null);
      const parsed = MobileAppBlueprintConfirmRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid blueprint confirmation payload', issues: parsed.error.issues }, 400);
      }
      const job = await deps.service.mobileAppBuilds.confirmBlueprint(target.id, parsed.data);
      return c.json({ job }, 202);
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/mobile-publish', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const job = await deps.service.mobileAppBuilds.confirmPermissionAndPublish(target.id);
      return c.json({ job });
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.delete('/api/local-apps/:appId/mobile-job', (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ cancelled: true, deletedDraft: false });
      return c.json(deps.service.mobileAppBuilds.cancelJob(target.id));
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.patch('/api/local-apps/:appId/quick-settings', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => null);
      const parsed = SpaceQuickSettingsPatchSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid quick settings payload', issues: parsed.error.issues }, 400);
      }
      const updated = deps.service.localApps.updateQuickSettings(target.id, parsed.data);
      const principal = getGatewayPrincipal(c);
      const isAdmin = hasGatewayScope(principal.scopes, 'gateway.admin');
      return c.json({ app: sanitizeAppForPrincipal(updated, isAdmin) });
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/rollback', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => ({}));
      const parsed = SpaceRollbackRequestSchema.safeParse(raw ?? {});
      if (!parsed.success) {
        return c.json({ error: 'Invalid rollback payload', issues: parsed.error.issues }, 400);
      }
      const updated = await deps.service.localApps.rollbackToPrevious(target.id, parsed.data.releaseId);
      const principal = getGatewayPrincipal(c);
      const isAdmin = hasGatewayScope(principal.scopes, 'gateway.admin');
      return c.json({ app: sanitizeAppForPrincipal(updated, isAdmin) });
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/records/:collection/:recordId/review', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => null);
      const parsed = SpaceRecordReviewInputSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid record review payload', issues: parsed.error.issues }, 400);
      }
      const collection = c.req.param('collection');
      const schema = readCollectionsFromWorkspace(target.workspaceRoot).find((item) => item.name === collection);
      const outcome = deps.service.localApps.records.review(
        target.extensionId,
        collection,
        c.req.param('recordId'),
        parsed.data,
        schema,
      );
      if (!outcome.deduplicated) {
        deps.service.emit('local_app.records.delta', {
          appId: target.id,
          extensionId: target.extensionId,
          collection: outcome.record.collection,
          recordId: outcome.record.recordId,
          version: outcome.record.version,
          reviewState: outcome.record.reviewState ?? 'accepted',
          pendingInboxCount: outcome.pendingInboxCount,
          record: outcome.record,
        });
      }
      return c.json(outcome);
    } catch (error) {
      if (error instanceof SpaceRecordVersionConflictError) {
        return c.json({ error: error.message, code: 'VERSION_CONFLICT', serverRecord: error.serverRecord }, 409);
      }
      return capabilityHttpError(c, error);
    }
  });

  app.get('/api/local-apps/:appId/memory-slices', (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const rawSlices = (c.req.query('slices') ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return c.json(readScopedSpaceMemorySlices({
        appId: target.id,
        extensionId: target.extensionId,
        requestedSlices: rawSlices,
      }));
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.get('/api/local-apps/:appId/blueprint/export', (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      return c.json({ blueprint: deps.service.localApps.blueprints.exportBlueprint(target) });
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/blueprint/import', async (c) => {
    try {
      const raw = await c.req.json().catch(() => null);
      const parsed = SpaceBlueprintImportRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid blueprint import payload', issues: parsed.error.issues }, 400);
      }
      const imported = await deps.service.localApps.blueprints.importBlueprint(parsed.data);
      return c.json(imported, 201);
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/blueprint/fetch-remote', async (c) => {
    try {
      const raw = await c.req.json().catch(() => null);
      const parsed = SpaceBlueprintFetchRemoteSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid remote blueprint URL', issues: parsed.error.issues }, 400);
      }
      const blueprint = await deps.service.localApps.shares.fetchRemoteBlueprint(parsed.data.url);
      return c.json({ blueprint });
    } catch (error) {
      return shareHttpError(c, error);
    }
  });

  app.get('/api/local-apps/:appId/share', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const status = await deps.service.localApps.shares.getStatus(target);
      return c.json(status);
    } catch (error) {
      return shareHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/share/publish', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => ({}));
      const parsed = SpaceSharePublishRequestSchema.safeParse(raw ?? {});
      if (!parsed.success) {
        return c.json({ error: 'Invalid share publish payload', issues: parsed.error.issues }, 400);
      }
      const binding = await deps.service.localApps.shares.publishOrUpdate(target, parsed.data);
      return c.json({ binding }, 201);
    } catch (error) {
      return shareHttpError(c, error);
    }
  });

  app.patch('/api/local-apps/:appId/share/policy', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => null);
      const parsed = SpaceSharePolicyPatchSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid share policy payload', issues: parsed.error.issues }, 400);
      }
      const binding = await deps.service.localApps.shares.updatePolicy(target.id, parsed.data);
      return c.json({ binding });
    } catch (error) {
      return shareHttpError(c, error);
    }
  });

  app.delete('/api/local-apps/:appId/share', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      return c.json(await deps.service.localApps.shares.revoke(target.id));
    } catch (error) {
      return shareHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/share/renew', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => ({}));
      const parsed = SpaceShareRenewRequestSchema.safeParse(raw ?? {});
      if (!parsed.success) {
        return c.json({ error: 'Invalid share renew payload', issues: parsed.error.issues }, 400);
      }
      const binding = await deps.service.localApps.shares.renew(target.id, parsed.data.ttlMs);
      return c.json({ binding });
    } catch (error) {
      return shareHttpError(c, error);
    }
  });

  app.get('/api/local-apps/:appId/share/collaborators', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const items = await deps.service.localApps.shares.listCollaborators(target.id);
      return c.json({ items });
    } catch (error) {
      return shareHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/share/collaborators', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => null);
      const parsed = SpaceShareCollaboratorInviteSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid collaborator invite payload', issues: parsed.error.issues }, 400);
      }
      const invited = await deps.service.localApps.shares.inviteCollaborator(target.id, parsed.data);
      return c.json(invited, 201);
    } catch (error) {
      return shareHttpError(c, error);
    }
  });

  app.delete('/api/local-apps/:appId/share/collaborators/:email', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      await deps.service.localApps.shares.revokeCollaborator(target.id, decodeURIComponent(c.req.param('email')));
      return c.json({ ok: true });
    } catch (error) {
      return shareHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/share/sync', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => ({}));
      const parsed = SpaceShareSyncRequestSchema.safeParse(raw ?? {});
      if (!parsed.success) {
        return c.json({ error: 'Invalid sync payload', issues: parsed.error.issues }, 400);
      }
      const result = await deps.service.localApps.shares.syncCollaborativeRecords(target, parsed.data);
      return c.json(result);
    } catch (error) {
      return shareHttpError(c, error);
    }
  });

  app.delete('/api/local-apps/:appId/records/seed', (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      return c.json(deps.service.localApps.clearSeedRecords(target.id));
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/mobile-refine', deps.chatRateLimitMiddleware, async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => null);
      const parsed = SpaceMobileRefineRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid refine payload', issues: parsed.error.issues }, 400);
      }
      if (deps.service.mobileAppBuilds) {
        const result = await deps.service.mobileAppBuilds.startMobileRefine(target.id, parsed.data);
        return c.json({
          appId: result.appId,
          conversationId: result.conversationId,
          runId: result.runId,
          jobId: result.job.jobId,
          accepted: true as const,
        }, 202);
      }

      const conversationId = deps.service.localApps.resolveDevelopmentConversation(target.id);
      const collections = readCollectionsFromWorkspace(target.workspaceRoot).map((item) => item.name);
      const contextLines = [
        `[Space Refine Request — viewport: ${parsed.data.viewport}]`,
        collections.length ? `Declared collections: ${collections.join(', ')}` : undefined,
        parsed.data.activePath ? `Active UI path: ${parsed.data.activePath}` : undefined,
        parsed.data.recentError ? `Recent runtime error: ${parsed.data.recentError}` : undefined,
        '',
        parsed.data.instruction,
      ].filter((line): line is string => line !== undefined);

      const submitted = await deps.service.submitSessionInput({
        conversationId,
        clientMessageId: `space-refine-${randomUUID()}`,
        delivery: 'next',
        content: contextLines.join('\n'),
        origin: { type: 'system', source: 'internal' },
      });
      if (submitted && typeof submitted === 'object' && 'ok' in submitted && submitted.ok === false) {
        const code = 'code' in submitted && typeof submitted.code === 'string' ? submitted.code : 'BAD_REQUEST';
        throw new CapabilityError(
          code === 'QUEUE_FULL' || code === 'SESSION_CHANGED' ? 'REVISION_CONFLICT' : 'INVALID_INPUT',
          `Mobile refine input rejected (${code})`,
        );
      }

      const runId = submitted && typeof submitted === 'object'
        ? ('runId' in submitted && typeof submitted.runId === 'string'
          ? submitted.runId
          : ('state' in submitted && submitted.state && typeof submitted.state === 'object'
            && 'activeRunId' in submitted.state && typeof submitted.state.activeRunId === 'string'
            ? submitted.state.activeRunId
            : undefined))
        : undefined;
      deps.service.emit('local_app.refine.started', {
        appId: target.id,
        extensionId: target.extensionId,
        conversationId,
        runId,
      });
      return c.json({
        appId: target.id,
        conversationId,
        runId,
        accepted: true as const,
      }, 202);
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });
}
