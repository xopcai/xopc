import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';

import {
  MobileAppBlueprintConfirmRequestSchema,
  MobileAppCreateRequestSchema,
  SpaceBlueprintImportRequestSchema,
  SpaceCaptureRequestSchema,
  SpaceDecisionPackReviewRequestSchema,
  SpaceFeedPatchSchema,
  SpaceMobileRefineRequestSchema,
  SpacePromoteRequestSchema,
  SpaceQuickSettingsPatchSchema,
  SpaceRecipePatchSchema,
  SpaceRecipeRunRequestSchema,
  SpaceRecordReviewInputSchema,
  SpaceRecordsSyncRequestSchema,
  SpaceRecordUpsertInputSchema,
  SpaceRollbackRequestSchema,
  SpaceShareCreateRequestSchema,
  SpacesLayoutPatchSchema,
} from '@xopcai/gateway-contract';

import { capabilityHttpError } from '../../../capabilities/adapters/http.js';
import { CapabilityError } from '../../../capabilities/runtime/errors.js';
import { readDeclaredFeedsFromWorkspace } from '../../../local-apps/feed-store.js';
import { readScopedSpaceMemorySlices } from '../../../local-apps/memory-slice.js';
import {
  readDeclaredRecipesFromWorkspace,
  SpaceDecisionPackConflictError,
} from '../../../local-apps/recipe-store.js';
import {
  readCollectionsFromWorkspace,
  SpaceRecordQuotaExceededError,
  SpaceRecordVersionConflictError,
} from '../../../local-apps/records-store.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from './deps.js';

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

  app.get('/api/spaces/glances', (c) => {
    try {
      return c.json(deps.service.localApps.getGlances());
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
      const outcome = deps.service.localApps.feedIngestion.reviewInboxRecord({
        app: target,
        collection: c.req.param('collection'),
        recordId: c.req.param('recordId'),
        input: parsed.data,
      });
      return c.json(outcome);
    } catch (error) {
      if (error instanceof SpaceRecordVersionConflictError) {
        return c.json({ error: error.message, code: 'VERSION_CONFLICT', serverRecord: error.serverRecord }, 409);
      }
      return capabilityHttpError(c, error);
    }
  });

  app.get('/api/local-apps/:appId/feeds', (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      return c.json(deps.service.localApps.feeds.listByApp(target.id, target.extensionId, target.workspaceRoot));
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.patch('/api/local-apps/:appId/feeds/:feedId', async (c) => {
    try {
      const principal = getGatewayPrincipal(c);
      if (!hasGatewayScope(principal.scopes, 'gateway.admin')) {
        return c.json({ error: 'Admin scope required to configure Space feeds' }, 403);
      }
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => null);
      const parsed = SpaceFeedPatchSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid feed patch payload', issues: parsed.error.issues }, 400);
      }
      const feedId = c.req.param('feedId');
      const declared = readDeclaredFeedsFromWorkspace(target.workspaceRoot).find((item) => item.id === feedId);
      const updated = deps.service.localApps.feeds.patch(
        target.id,
        target.extensionId,
        feedId,
        parsed.data,
        declared,
      );
      deps.service.emit('local_app.feed.status', {
        appId: target.id,
        extensionId: target.extensionId,
        feedId: updated.feedId,
        status: updated.lastStatus,
        enabled: updated.enabled,
        autoAccept: updated.autoAccept,
        lastSyncedAtMs: updated.lastSyncedAtMs,
      });
      return c.json({ feed: updated });
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/feeds/:feedId/sync', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const result = await deps.service.localApps.feedIngestion.syncFeedNow({
        app: target,
        feedId: c.req.param('feedId'),
      });
      return c.json(result);
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.get('/api/local-apps/:appId/recipes', (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      return c.json(deps.service.localApps.recipes.listByApp(target.id, target.extensionId, target.workspaceRoot));
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.patch('/api/local-apps/:appId/recipes/:recipeId', async (c) => {
    try {
      const principal = getGatewayPrincipal(c);
      if (!hasGatewayScope(principal.scopes, 'gateway.admin')) {
        return c.json({ error: 'Admin scope required to configure Space recipes' }, 403);
      }
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => null);
      const parsed = SpaceRecipePatchSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid recipe patch payload', issues: parsed.error.issues }, 400);
      }
      const recipeId = c.req.param('recipeId');
      const declared = readDeclaredRecipesFromWorkspace(target.workspaceRoot).find((item) => item.id === recipeId);
      const updated = deps.service.localApps.recipes.patch(
        target.id,
        target.extensionId,
        recipeId,
        parsed.data,
        declared,
      );
      return c.json({ recipe: updated });
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/recipes/:recipeId/runs', async (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => ({}));
      const parsed = SpaceRecipeRunRequestSchema.safeParse(raw ?? {});
      if (!parsed.success) {
        return c.json({ error: 'Invalid recipe run payload', issues: parsed.error.issues }, 400);
      }
      const run = await deps.service.localApps.recipeExecutor.runRecipe({
        app: target,
        recipeId: c.req.param('recipeId'),
        request: parsed.data,
      });
      return c.json({ run }, run.status === 'succeeded' ? 200 : 202);
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.get('/api/local-apps/:appId/recipe-runs', (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const limitRaw = c.req.query('limit');
      const limit = limitRaw !== undefined && Number.isFinite(Number(limitRaw)) ? Number(limitRaw) : 20;
      return c.json({ runs: deps.service.localApps.recipes.listRuns(target.extensionId, limit) });
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.get('/api/local-apps/:appId/decision-packs', (c) => {
    try {
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const statusRaw = c.req.query('status');
      const status = statusRaw === 'pending' ? 'pending' : 'all';
      return c.json(deps.service.localApps.recipes.listDecisionPacks(target.id, target.extensionId, status));
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/decision-packs/:packId/review', async (c) => {
    try {
      const principal = getGatewayPrincipal(c);
      if (!hasGatewayScope(principal.scopes, 'gateway.admin')) {
        return c.json({ error: 'Admin scope required to review Space decision packs' }, 403);
      }
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => null);
      const parsed = SpaceDecisionPackReviewRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid decision pack review payload', issues: parsed.error.issues }, 400);
      }
      const outcome = await deps.service.localApps.recipeExecutor.reviewDecisionPack({
        app: target,
        packId: c.req.param('packId'),
        input: parsed.data,
        reviewerPrincipalId: principal.principalId,
      });
      return c.json(outcome);
    } catch (error) {
      if (error instanceof SpaceDecisionPackConflictError) {
        return c.json({ error: error.message, code: 'DECISION_CONFLICT' }, 409);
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

  app.get('/api/local-apps/:appId/shares', (c) => {
    try {
      const principal = getGatewayPrincipal(c);
      if (!hasGatewayScope(principal.scopes, 'gateway.admin')) {
        return c.json({ error: 'Admin scope required to list Space shares' }, 403);
      }
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      return c.json(deps.service.localApps.shares.listShares(target.id));
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:appId/shares', async (c) => {
    try {
      const principal = getGatewayPrincipal(c);
      if (!hasGatewayScope(principal.scopes, 'gateway.admin')) {
        return c.json({ error: 'Admin scope required to create Space shares' }, 403);
      }
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const raw = await c.req.json().catch(() => null);
      const parsed = SpaceShareCreateRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid space share payload', issues: parsed.error.issues }, 400);
      }
      const created = deps.service.localApps.shares.createShare(target, parsed.data);
      return c.json(created, 201);
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.delete('/api/local-apps/:appId/shares/:shareId', (c) => {
    try {
      const principal = getGatewayPrincipal(c);
      if (!hasGatewayScope(principal.scopes, 'gateway.admin')) {
        return c.json({ error: 'Admin scope required to revoke Space shares' }, 403);
      }
      const target = resolveAppOr404(deps, c.req.param('appId'));
      if (!target) return c.json({ error: 'Space not found' }, 404);
      const outcome = deps.service.localApps.shares.revokeShare(target.id, c.req.param('shareId'));
      if (!outcome.revoked) return c.json({ error: 'Share not found or already revoked' }, 404);
      return c.json(outcome);
    } catch (error) {
      return capabilityHttpError(c, error);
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
