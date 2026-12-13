import type {
  SpaceDecisionPackReviewRequest,
  SpaceDecisionPackReviewResponse,
  SpaceRecord,
  SpaceRecipeBinding,
  SpaceRecipeRunRequest,
  SpaceRecipeRunSnapshot,
} from '@xopcai/gateway-contract';

import { fetchPublicText } from '../agent/tools/fetch-text.js';
import { checkUrlSafety, checkWebsiteBlocklist, type WebsiteBlocklistConfig } from '../agent/tools/url-safety.js';
import { CapabilityError } from '../capabilities/runtime/errors.js';
import type { Config } from '../config/schema.js';
import { normalizeWebWatchText, type WebWatchFetchResult } from '../proactive-hub/web-watch.js';
import { createLogger } from '../utils/logger.js';
import { mapSignalToCollectionData } from './feed-ingestion-service.js';
import { readCollectionsFromWorkspace, type SpaceRecordsStore } from './records-store.js';
import { readDeclaredRecipesFromWorkspace, SpaceRecipeStore } from './recipe-store.js';
import type { LocalApp } from './types.js';

const log = createLogger('LocalApps:RecipeExecutor');

const MAX_RECIPE_RUNS_PER_HOUR = 10;
const BLOCKED_BROWSER_READ_PATTERNS = [/checkout/i, /payment/i, /billing\/pay/i, /login/i, /signin/i, /password/i, /oauth/i];

const ESTIMATED_COST_BY_KIND: Record<SpaceRecipeBinding['recipeKind'], number> = {
  records_analysis: 15_000,
  decision_pack_draft: 35_000,
  web_research_sync: 40_000,
  media_briefing: 50_000,
  browser_read_recipe: 45_000,
};

export interface SpaceRecipeExecutorDeps {
  recipes: SpaceRecipeStore;
  records: SpaceRecordsStore;
  emit?: (event: string, payload: unknown) => void;
  getConfig?: () => Config;
  fetchPage?: (url: string, blocklist: WebsiteBlocklistConfig | undefined) => Promise<WebWatchFetchResult>;
  executeApprovedAction?: (params: {
    app: Pick<LocalApp, 'id' | 'extensionId'>;
    packId: string;
    action: Record<string, unknown>;
    reviewerPrincipalId: string;
  }) => Promise<{ ok: boolean; detail?: string }>;
}

export class SpaceRecipeExecutor {
  constructor(private readonly deps: SpaceRecipeExecutorDeps) {}

  async runRecipe(params: {
    app: Pick<LocalApp, 'id' | 'extensionId' | 'workspaceRoot' | 'name'>;
    recipeId: string;
    request: SpaceRecipeRunRequest;
  }): Promise<SpaceRecipeRunSnapshot> {
    let binding = this.deps.recipes.get(params.app.extensionId, params.recipeId);
    if (!binding && params.app.workspaceRoot) {
      const declared = readDeclaredRecipesFromWorkspace(params.app.workspaceRoot)
        .find((item) => item.id === params.recipeId);
      if (declared) {
        binding = this.deps.recipes.ensureFromDeclaration(params.app.id, params.app.extensionId, declared);
      }
    }
    if (!binding) {
      throw new CapabilityError('NOT_FOUND', `Recipe '${params.recipeId}' not found for Space '${params.app.id}'`);
    }
    if (!binding.enabled) {
      throw new CapabilityError('FORBIDDEN', `Recipe '${binding.recipeId}' is disabled; enable it before running`);
    }

    const now = Date.now();
    if (binding.expiresAtMs && binding.expiresAtMs <= now) {
      throw new CapabilityError('FORBIDDEN', `Recipe '${binding.recipeId}' authorization has expired`);
    }

    const recentRuns = this.deps.recipes.countRecentRuns(params.app.extensionId, now - 3_600_000);
    if (recentRuns >= MAX_RECIPE_RUNS_PER_HOUR) {
      throw new CapabilityError('UNAVAILABLE', `Hourly recipe limit (${MAX_RECIPE_RUNS_PER_HOUR}) reached for this Space`);
    }

    const reservedMicroUsd = ESTIMATED_COST_BY_KIND[binding.recipeKind];
    if (reservedMicroUsd > binding.maxCostMicroUsd) {
      throw new CapabilityError(
        'FORBIDDEN',
        `Estimated recipe cost (${reservedMicroUsd} micro-USD) exceeds configured cap (${binding.maxCostMicroUsd})`,
      );
    }

    const run = this.deps.recipes.createRun({
      appId: params.app.id,
      extensionId: params.app.extensionId,
      recipeId: binding.recipeId,
      triggerKind: params.request.triggerKind,
      input: params.request.input,
      reservedMicroUsd,
    });
    this.emitRun(run);

    try {
      const outcome = await this.executeByKind(params.app, binding, run.runId, params.request.input);
      const finished = this.deps.recipes.finishRun(run.runId, {
        status: 'succeeded',
        summary: outcome.summary,
        affectedRecordsCount: outcome.affectedRecordsCount,
        decisionPackId: outcome.decisionPackId,
      });
      this.emitRun(finished);
      return finished;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.warn({ err: error, appId: params.app.id, recipeId: binding.recipeId, runId: run.runId }, `Recipe run failed: ${message}`);
      const failed = this.deps.recipes.finishRun(run.runId, {
        status: 'failed',
        summary: message.slice(0, 500),
        errorCode: error instanceof CapabilityError ? error.code : 'RECIPE_FAILED',
      });
      this.emitRun(failed);
      return failed;
    }
  }

  async reviewDecisionPack(params: {
    app: Pick<LocalApp, 'id' | 'extensionId'>;
    packId: string;
    input: SpaceDecisionPackReviewRequest;
    reviewerPrincipalId: string;
  }): Promise<SpaceDecisionPackReviewResponse> {
    // Atomically validate digest, expiry, and claim the decision BEFORE executing any external side effect.
    let result = this.deps.recipes.resolveDecisionPack(params.app.extensionId, params.packId, {
      decision: params.input.decision,
      digest: params.input.digest,
      reviewerPrincipalId: params.reviewerPrincipalId,
      executedStatus: 'approved',
    });

    if (!result.deduplicated && params.input.decision === 'approve' && this.deps.executeApprovedAction && result.pack.proposedActions.length > 0) {
      let okCount = 0;
      for (const action of result.pack.proposedActions) {
        const res = await this.deps.executeApprovedAction({
          app: params.app,
          packId: params.packId,
          action,
          reviewerPrincipalId: params.reviewerPrincipalId,
        });
        if (res.ok) okCount += 1;
      }
      if (okCount > 0) {
        const finalStatus = okCount === result.pack.proposedActions.length ? 'executed' : 'partial';
        const updated = this.deps.recipes.markDecisionPackExecutionStatus(params.app.extensionId, params.packId, finalStatus);
        if (updated) {
          result = { ...result, pack: updated };
        }
      }
    }

    if (!result.deduplicated) {
      this.deps.emit?.('local_app.decision_pack.updated', {
        appId: params.app.id,
        extensionId: params.app.extensionId,
        packId: result.pack.id,
        status: result.pack.status,
        pendingCount: result.pendingCount,
      });
    }

    return result;
  }

  private async executeByKind(
    app: Pick<LocalApp, 'id' | 'extensionId' | 'workspaceRoot' | 'name'>,
    binding: SpaceRecipeBinding,
    runId: string,
    input: Record<string, unknown>,
  ): Promise<{ summary: string; affectedRecordsCount: number; decisionPackId?: string }> {
    const collections = readCollectionsFromWorkspace(app.workspaceRoot);
    const targetCollection =
      (typeof binding.config.targetCollection === 'string' && binding.config.targetCollection)
      || collections[0]?.name
      || this.deps.records.listCollectionNames(app.extensionId)[0]
      || 'items';
    const schema = collections.find((c) => c.name === targetCollection);

    if (binding.recipeKind === 'records_analysis') {
      const listed = this.deps.records.list(app.extensionId, targetCollection, { reviewState: 'accepted', limit: 500 });
      const pendingInbox = this.deps.records.countPendingInbox(app.extensionId, targetCollection);
      let numericTotal = 0;
      let numericCount = 0;
      for (const rec of listed.records) {
        for (const key of ['amount', 'price', 'cost', 'minutes', 'ml', 'value']) {
          const val = rec.data[key];
          if (typeof val === 'number' && Number.isFinite(val)) {
            numericTotal += val;
            numericCount += 1;
          }
        }
      }
      const summary = numericCount > 0
        ? `Analyzed ${listed.records.length} records in ${targetCollection} (total: ${Math.round(numericTotal * 100) / 100}, pending inbox: ${pendingInbox}).`
        : `Analyzed ${listed.records.length} records in ${targetCollection} (pending inbox: ${pendingInbox}).`;
      return { summary, affectedRecordsCount: 0 };
    }

    if (binding.recipeKind === 'decision_pack_draft') {
      const listed = this.deps.records.list(app.extensionId, targetCollection, { reviewState: 'accepted', limit: 20 });
      const allowedActions = Array.isArray(binding.config.allowedWriteActions)
        ? binding.config.allowedWriteActions.filter((a): a is string => typeof a === 'string')
        : [];
      const evidence = listed.records.slice(0, 5).map((rec) => ({
        recordId: rec.recordId,
        collection: rec.collection,
        preview: String(rec.data.title ?? rec.data.name ?? rec.data.merchant ?? rec.recordId).slice(0, 120),
        updatedAtMs: rec.updatedAtMs,
      }));
      const proposedActions = allowedActions.length > 0
        ? allowedActions.map((toolRef) => ({
            toolRef,
            reason: `Proposed by recipe '${binding.title}' for ${app.name}`,
            arguments: input,
          }))
        : [{
            toolRef: 'local.confirm_only',
            reason: `Review summary prepared by '${binding.title}'`,
            arguments: input,
          }];

      const pack = this.deps.recipes.createDecisionPack({
        appId: app.id,
        extensionId: app.extensionId,
        recipeRunId: runId,
        title: `${binding.title} · 决策建议`,
        summary: `基于 ${targetCollection} 中 ${listed.records.length} 条记录生成的待审批操作建议，仅在你明确批准后执行。`,
        evidence,
        proposedActions,
      });

      this.deps.emit?.('local_app.decision_pack.updated', {
        appId: app.id,
        extensionId: app.extensionId,
        packId: pack.id,
        status: pack.status,
        pendingCount: this.deps.recipes.countPendingDecisionPacks(app.extensionId),
      });

      return {
        summary: `Created pending decision pack '${pack.title}' (${pack.id}) awaiting host approval.`,
        affectedRecordsCount: 0,
        decisionPackId: pack.id,
      };
    }

    if (binding.recipeKind === 'web_research_sync' || binding.recipeKind === 'browser_read_recipe') {
      const url = (typeof input.url === 'string' && input.url.trim())
        || (typeof binding.config.url === 'string' && binding.config.url.trim())
        || '';
      if (!url) {
        throw new CapabilityError('INVALID_INPUT', 'A target URL is required for web/browser read recipes');
      }
      const safety = checkUrlSafety(url);
      if (!safety.safe) {
        throw new CapabilityError('FORBIDDEN', `Unsafe URL blocked: ${safety.reason ?? 'invalid URL'}`);
      }
      const blocklist = this.deps.getConfig?.()?.tools?.web?.blocklist;
      const blocked = checkWebsiteBlocklist(url, blocklist);
      if (blocked) {
        throw new CapabilityError('FORBIDDEN', `Blocked URL: ${blocked.message}`);
      }
      if (binding.recipeKind === 'browser_read_recipe' && BLOCKED_BROWSER_READ_PATTERNS.some((re) => re.test(url))) {
        throw new CapabilityError('FORBIDDEN', 'Authentication, password, and payment pages are blocked in browser read recipes');
      }

      const fetcher = this.deps.fetchPage ?? ((targetUrl, bl) => fetchPublicText(targetUrl, bl));
      const fetched = await fetcher(url, blocklist);
      const normalized = normalizeWebWatchText(fetched.text, fetched.contentType);
      const now = Date.now();
      const mapped = mapSignalToCollectionData(
        {
          title: normalized.title || binding.title,
          url,
          summary: normalized.text.slice(0, 400),
          date: new Date(now).toISOString().slice(0, 10),
        },
        schema,
      );

      const outcome = this.deps.records.upsert(
        app.extensionId,
        targetCollection,
        {
          data: mapped as SpaceRecord['data'],
          reviewState: 'pending',
          sourceOrigin: {
            sourceKind: 'recipe',
            recipeId: binding.recipeId,
            title: (normalized.title || binding.title).slice(0, 200),
            url,
            excerpt: normalized.text.slice(0, 240),
            capturedAtMs: now,
          },
        },
        'automation',
        schema,
      );

      this.deps.emit?.('local_app.records.delta', {
        appId: app.id,
        extensionId: app.extensionId,
        collection: outcome.record.collection,
        recordId: outcome.record.recordId,
        version: outcome.record.version,
        reviewState: outcome.record.reviewState ?? 'pending',
        pendingInboxCount: this.deps.records.countPendingInbox(app.extensionId, targetCollection),
        record: outcome.record,
      });

      return {
        summary: `Fetched '${normalized.title || url}' and staged 1 pending record in '${targetCollection}'.`,
        affectedRecordsCount: outcome.deduplicated ? 0 : 1,
      };
    }

    // media_briefing: compiles spoken digest script from accepted records into a briefing record.
    const listed = this.deps.records.list(app.extensionId, targetCollection, { reviewState: 'accepted', limit: 10 });
    const headlines = listed.records.map((rec, idx) => {
      const title = String(rec.data.title ?? rec.data.name ?? rec.recordId).slice(0, 100);
      return `${idx + 1}. ${title}`;
    });
    const script = headlines.length > 0
      ? `${app.name} 简报：共 ${headlines.length} 条重点动态。${headlines.join('；')}。`
      : `${app.name} 简报：当前暂无最新记录。`;
    const now = Date.now();
    const briefingCollection = collections.find((c) => c.name === 'briefings')?.name ?? targetCollection;
    const briefingSchema = collections.find((c) => c.name === briefingCollection);
    const data = mapSignalToCollectionData(
      {
        title: `${app.name} 简报 (${new Date(now).toISOString().slice(0, 10)})`,
        summary: script,
        date: new Date(now).toISOString().slice(0, 10),
        extra: { script },
      },
      briefingSchema,
    );
    const outcome = this.deps.records.upsert(
      app.extensionId,
      briefingCollection,
      {
        data: data as SpaceRecord['data'],
        reviewState: 'accepted',
        sourceOrigin: {
          sourceKind: 'recipe',
          recipeId: binding.recipeId,
          title: binding.title,
          excerpt: script.slice(0, 240),
          capturedAtMs: now,
        },
      },
      'automation',
      briefingSchema,
    );
    return {
      summary: `Generated briefing script (${script.length} chars) in '${briefingCollection}'.`,
      affectedRecordsCount: outcome.deduplicated ? 0 : 1,
    };
  }

  private emitRun(run: SpaceRecipeRunSnapshot): void {
    this.deps.emit?.('local_app.recipe.run', {
      appId: run.appId,
      extensionId: run.extensionId,
      recipeId: run.recipeId,
      runId: run.runId,
      status: run.status,
      summary: run.summary,
      decisionPackId: run.decisionPackId,
    });
  }
}
