import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  SpaceRecipeDeclarationSchema,
  SpaceRecipeIdSchema,
  SpaceRecipePatchSchema,
  type SpaceDecisionPack,
  type SpaceDecisionPackListResponse,
  type SpaceDecisionPackStatus,
  type SpaceRecipeBinding,
  type SpaceRecipeDeclaration,
  type SpaceRecipeListResponse,
  type SpaceRecipePatch,
  type SpaceRecipeRunSnapshot,
  type SpaceRecipeRunStatus,
} from '@xopcai/gateway-contract';

import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/index.js';

type RecipeRow = {
  id: string;
  app_id: string;
  extension_id: string;
  recipe_id: string;
  title: string;
  recipe_kind: SpaceRecipeBinding['recipeKind'];
  config_json: string;
  enabled: number;
  grant_revision: string | null;
  max_cost_micro_usd: number;
  expires_at_ms: number | null;
  created_at_ms: number;
  updated_at_ms: number;
};

type RunRow = {
  run_id: string;
  app_id: string;
  extension_id: string;
  recipe_id: string;
  trigger_kind: SpaceRecipeRunSnapshot['triggerKind'];
  status: SpaceRecipeRunStatus;
  input_json: string;
  summary: string | null;
  affected_records_count: number;
  decision_pack_id: string | null;
  reserved_micro_usd: number;
  error_code: string | null;
  started_at_ms: number;
  finished_at_ms: number | null;
};

type DecisionPackRow = {
  id: string;
  app_id: string;
  extension_id: string;
  recipe_run_id: string | null;
  title: string;
  summary: string;
  evidence_json: string;
  proposed_actions_json: string;
  digest: string;
  status: SpaceDecisionPackStatus;
  resource_request_ids_json: string;
  reviewer_principal_id: string | null;
  expires_at_ms: number;
  created_at_ms: number;
  resolved_at_ms: number | null;
};

function parseObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseObjectArray(raw: string | null | undefined): Array<Record<string, unknown>> {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
      : [];
  } catch {
    return [];
  }
}

function rowToBinding(row: RecipeRow): SpaceRecipeBinding {
  return {
    id: row.id,
    appId: row.app_id,
    extensionId: row.extension_id,
    recipeId: row.recipe_id,
    title: row.title,
    recipeKind: row.recipe_kind,
    config: parseObject(row.config_json) as SpaceRecipeBinding['config'],
    enabled: row.enabled === 1,
    grantRevision: row.grant_revision,
    maxCostMicroUsd: Number(row.max_cost_micro_usd),
    expiresAtMs: row.expires_at_ms,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

function rowToRun(row: RunRow): SpaceRecipeRunSnapshot {
  return {
    runId: row.run_id,
    appId: row.app_id,
    extensionId: row.extension_id,
    recipeId: row.recipe_id,
    triggerKind: row.trigger_kind,
    status: row.status,
    input: parseObject(row.input_json) as SpaceRecipeRunSnapshot['input'],
    summary: row.summary,
    affectedRecordsCount: Number(row.affected_records_count ?? 0),
    decisionPackId: row.decision_pack_id,
    reservedMicroUsd: Number(row.reserved_micro_usd ?? 0),
    errorCode: row.error_code,
    startedAtMs: row.started_at_ms,
    finishedAtMs: row.finished_at_ms,
  };
}

function rowToDecisionPack(row: DecisionPackRow): SpaceDecisionPack {
  return {
    id: row.id,
    appId: row.app_id,
    extensionId: row.extension_id,
    recipeRunId: row.recipe_run_id,
    title: row.title,
    summary: row.summary,
    evidence: parseObjectArray(row.evidence_json) as SpaceDecisionPack['evidence'],
    proposedActions: parseObjectArray(row.proposed_actions_json) as SpaceDecisionPack['proposedActions'],
    digest: row.digest,
    status: row.status,
    reviewerPrincipalId: row.reviewer_principal_id,
    expiresAtMs: row.expires_at_ms,
    createdAtMs: row.created_at_ms,
    resolvedAtMs: row.resolved_at_ms,
  };
}

export function readDeclaredRecipesFromManifestJson(manifestJson: string): SpaceRecipeDeclaration[] {
  try {
    const parsed = JSON.parse(manifestJson) as { ui?: { recipes?: unknown } };
    if (!Array.isArray(parsed.ui?.recipes)) return [];
    const result: SpaceRecipeDeclaration[] = [];
    for (const item of parsed.ui.recipes) {
      const checked = SpaceRecipeDeclarationSchema.safeParse(item);
      if (checked.success) result.push(checked.data);
    }
    return result;
  } catch {
    return [];
  }
}

export function readDeclaredRecipesFromWorkspace(workspaceRoot: string): SpaceRecipeDeclaration[] {
  const manifestPath = join(workspaceRoot, 'xopc.extension.json');
  if (!existsSync(manifestPath)) return [];
  try {
    return readDeclaredRecipesFromManifestJson(readFileSync(manifestPath, 'utf8'));
  } catch {
    return [];
  }
}

export function computeDecisionPackDigest(payload: {
  extensionId: string;
  title: string;
  summary: string;
  proposedActions: unknown[];
}): string {
  return createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex')
    .slice(0, 32);
}

export class SpaceDecisionPackConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpaceDecisionPackConflictError';
  }
}

export class SpaceRecipeStore {
  listByApp(appId: string, extensionId: string, workspaceRoot?: string): SpaceRecipeListResponse {
    const db = getSqliteDatabase();
    const rows = db.prepare(`
      SELECT *
      FROM local_app_recipes
      WHERE app_id = ? OR extension_id = ?
      ORDER BY created_at_ms ASC, recipe_id ASC
    `).all(appId, extensionId) as RecipeRow[];

    const recipes = rows.map(rowToBinding);
    const boundIds = new Set(recipes.map((r) => r.recipeId));
    const declared = workspaceRoot ? readDeclaredRecipesFromWorkspace(workspaceRoot) : [];
    const declaredOnly = declared.filter((item) => !boundIds.has(item.id));
    return { appId, extensionId, recipes, declaredOnly };
  }

  get(extensionId: string, recipeId: string): SpaceRecipeBinding | null {
    const safeId = SpaceRecipeIdSchema.parse(recipeId);
    const db = getSqliteDatabase();
    const row = db.prepare(`
      SELECT *
      FROM local_app_recipes
      WHERE extension_id = ? AND recipe_id = ?
    `).get(extensionId, safeId) as RecipeRow | undefined;
    return row ? rowToBinding(row) : null;
  }

  ensureFromDeclaration(
    appId: string,
    extensionId: string,
    declaration: SpaceRecipeDeclaration,
    options?: { enabled?: boolean },
  ): SpaceRecipeBinding {
    const safeDecl = SpaceRecipeDeclarationSchema.parse(declaration);
    return runSqliteWriteTransaction(() => {
      const existing = this.get(extensionId, safeDecl.id);
      if (existing) return existing;

      const db = getSqliteDatabase();
      const now = Date.now();
      const id = `rcp_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const config = {
        ...(safeDecl.description ? { description: safeDecl.description } : {}),
        ...(safeDecl.targetCollection ? { targetCollection: safeDecl.targetCollection } : {}),
        triggers: safeDecl.triggers,
        allowedWriteActions: safeDecl.allowedWriteActions,
      };
      db.prepare(`
        INSERT INTO local_app_recipes (
          id, app_id, extension_id, recipe_id, title, recipe_kind, config_json,
          enabled, max_cost_micro_usd, created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        appId,
        extensionId,
        safeDecl.id,
        safeDecl.title,
        safeDecl.kind,
        JSON.stringify(config),
        options?.enabled ? 1 : 0,
        safeDecl.maxCostMicroUsd,
        now,
        now,
      );
      return this.get(extensionId, safeDecl.id)!;
    });
  }

  patch(
    appId: string,
    extensionId: string,
    recipeId: string,
    rawPatch: SpaceRecipePatch,
    declarationFallback?: SpaceRecipeDeclaration,
  ): SpaceRecipeBinding {
    const safeId = SpaceRecipeIdSchema.parse(recipeId);
    const patch = SpaceRecipePatchSchema.parse(rawPatch);

    return runSqliteWriteTransaction(() => {
      let current = this.get(extensionId, safeId);
      if (!current) {
        if (!declarationFallback) {
          throw new Error(`Recipe '${safeId}' is not declared or configured for app '${appId}'`);
        }
        current = this.ensureFromDeclaration(appId, extensionId, declarationFallback);
      }

      const nextConfig: Record<string, unknown> = { ...current.config };
      if (patch.targetCollection !== undefined) nextConfig.targetCollection = patch.targetCollection;
      if (patch.url !== undefined) nextConfig.url = patch.url;
      if (patch.allowedWriteActions !== undefined) nextConfig.allowedWriteActions = patch.allowedWriteActions;

      const nextEnabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : (current.enabled ? 1 : 0);
      const nextBudget = patch.maxCostMicroUsd ?? current.maxCostMicroUsd;
      const nextExpiry = patch.expiresAtMs !== undefined ? patch.expiresAtMs : (current.expiresAtMs ?? null);
      const now = Date.now();

      const db = getSqliteDatabase();
      db.prepare(`
        UPDATE local_app_recipes
        SET config_json = ?,
            enabled = ?,
            max_cost_micro_usd = ?,
            expires_at_ms = ?,
            updated_at_ms = ?
        WHERE extension_id = ? AND recipe_id = ?
      `).run(JSON.stringify(nextConfig), nextEnabled, nextBudget, nextExpiry, now, extensionId, safeId);

      return this.get(extensionId, safeId)!;
    });
  }

  countRecentRuns(extensionId: string, sinceMs: number): number {
    const db = getSqliteDatabase();
    const row = db.prepare(`
      SELECT COUNT(*) AS cnt
      FROM local_app_recipe_runs
      WHERE extension_id = ? AND started_at_ms >= ?
    `).get(extensionId, sinceMs) as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  createRun(params: {
    appId: string;
    extensionId: string;
    recipeId: string;
    triggerKind: SpaceRecipeRunSnapshot['triggerKind'];
    input: Record<string, unknown>;
    reservedMicroUsd: number;
  }): SpaceRecipeRunSnapshot {
    const runId = `rcprun_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const now = Date.now();
    return runSqliteWriteTransaction(() => {
      const db = getSqliteDatabase();
      db.prepare(`
        INSERT INTO local_app_recipe_runs (
          run_id, app_id, extension_id, recipe_id, trigger_kind, status,
          input_json, reserved_micro_usd, started_at_ms
        ) VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?)
      `).run(
        runId,
        params.appId,
        params.extensionId,
        params.recipeId,
        params.triggerKind,
        JSON.stringify(params.input),
        params.reservedMicroUsd,
        now,
      );
      return this.getRun(runId)!;
    });
  }

  finishRun(
    runId: string,
    outcome: {
      status: Exclude<SpaceRecipeRunStatus, 'queued' | 'running'>;
      summary?: string;
      affectedRecordsCount?: number;
      decisionPackId?: string;
      errorCode?: string;
    },
  ): SpaceRecipeRunSnapshot {
    const now = Date.now();
    return runSqliteWriteTransaction(() => {
      const db = getSqliteDatabase();
      db.prepare(`
        UPDATE local_app_recipe_runs
        SET status = ?,
            summary = ?,
            affected_records_count = ?,
            decision_pack_id = ?,
            error_code = ?,
            finished_at_ms = ?
        WHERE run_id = ?
      `).run(
        outcome.status,
        outcome.summary ?? null,
        outcome.affectedRecordsCount ?? 0,
        outcome.decisionPackId ?? null,
        outcome.errorCode ?? null,
        now,
        runId,
      );
      return this.getRun(runId)!;
    });
  }

  getRun(runId: string): SpaceRecipeRunSnapshot | null {
    const db = getSqliteDatabase();
    const row = db.prepare(`SELECT * FROM local_app_recipe_runs WHERE run_id = ?`).get(runId) as RunRow | undefined;
    return row ? rowToRun(row) : null;
  }

  listRuns(extensionId: string, limit = 20): SpaceRecipeRunSnapshot[] {
    const db = getSqliteDatabase();
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    const rows = db.prepare(`
      SELECT *
      FROM local_app_recipe_runs
      WHERE extension_id = ?
      ORDER BY started_at_ms DESC
      LIMIT ?
    `).all(extensionId, safeLimit) as RunRow[];
    return rows.map(rowToRun);
  }

  createDecisionPack(params: {
    appId: string;
    extensionId: string;
    recipeRunId?: string;
    title: string;
    summary: string;
    evidence: Array<Record<string, unknown>>;
    proposedActions: Array<Record<string, unknown>>;
    ttlMs?: number;
  }): SpaceDecisionPack {
    const id = `dpack_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const now = Date.now();
    const expiresAtMs = now + (params.ttlMs ?? 24 * 60 * 60_000);
    const digest = computeDecisionPackDigest({
      extensionId: params.extensionId,
      title: params.title,
      summary: params.summary,
      proposedActions: params.proposedActions,
    });

    return runSqliteWriteTransaction(() => {
      const db = getSqliteDatabase();
      db.prepare(`
        INSERT INTO local_app_decision_packs (
          id, app_id, extension_id, recipe_run_id, title, summary,
          evidence_json, proposed_actions_json, digest, status,
          expires_at_ms, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
      `).run(
        id,
        params.appId,
        params.extensionId,
        params.recipeRunId ?? null,
        params.title.slice(0, 160),
        params.summary.slice(0, 1200),
        JSON.stringify(params.evidence),
        JSON.stringify(params.proposedActions),
        digest,
        expiresAtMs,
        now,
      );
      return this.getDecisionPack(params.extensionId, id)!;
    });
  }

  getDecisionPack(extensionId: string, packId: string): SpaceDecisionPack | null {
    const db = getSqliteDatabase();
    const row = db.prepare(`
      SELECT *
      FROM local_app_decision_packs
      WHERE extension_id = ? AND id = ?
    `).get(extensionId, packId) as DecisionPackRow | undefined;
    return row ? rowToDecisionPack(row) : null;
  }

  countPendingDecisionPacks(extensionId: string): number {
    const db = getSqliteDatabase();
    const row = db.prepare(`
      SELECT COUNT(*) AS cnt
      FROM local_app_decision_packs
      WHERE extension_id = ? AND status = 'pending' AND expires_at_ms > ?
    `).get(extensionId, Date.now()) as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  listDecisionPacks(
    appId: string,
    extensionId: string,
    status?: 'pending' | 'all',
  ): SpaceDecisionPackListResponse {
    const db = getSqliteDatabase();
    const now = Date.now();
    // Mark expired pending packs lazily.
    db.prepare(`
      UPDATE local_app_decision_packs
      SET status = 'expired'
      WHERE extension_id = ? AND status = 'pending' AND expires_at_ms <= ?
    `).run(extensionId, now);

    const rows = (
      status === 'pending'
        ? db.prepare(`
            SELECT *
            FROM local_app_decision_packs
            WHERE extension_id = ? AND status = 'pending'
            ORDER BY created_at_ms DESC
            LIMIT 50
          `).all(extensionId)
        : db.prepare(`
            SELECT *
            FROM local_app_decision_packs
            WHERE extension_id = ?
            ORDER BY created_at_ms DESC
            LIMIT 50
          `).all(extensionId)
    ) as DecisionPackRow[];

    return {
      appId,
      extensionId,
      packs: rows.map(rowToDecisionPack),
      pendingCount: this.countPendingDecisionPacks(extensionId),
    };
  }

  resolveDecisionPack(
    extensionId: string,
    packId: string,
    params: {
      decision: 'approve' | 'reject';
      digest: string;
      reviewerPrincipalId: string;
      executedStatus?: 'approved' | 'executed' | 'partial';
    },
  ): { pack: SpaceDecisionPack; deduplicated: boolean; pendingCount: number } {
    return runSqliteWriteTransaction(() => {
      const current = this.getDecisionPack(extensionId, packId);
      if (!current) {
        throw new Error(`Decision pack '${packId}' not found`);
      }
      if (current.digest !== params.digest) {
        throw new SpaceDecisionPackConflictError('Decision pack digest mismatch; refresh before reviewing');
      }

      const targetStatus: SpaceDecisionPackStatus =
        params.decision === 'reject' ? 'rejected' : (params.executedStatus ?? 'approved');

      if (current.status !== 'pending') {
        const sameDirection =
          (params.decision === 'reject' && current.status === 'rejected')
          || (params.decision === 'approve' && (current.status === 'approved' || current.status === 'executed' || current.status === 'partial'));
        if (sameDirection) {
          return {
            pack: current,
            deduplicated: true,
            pendingCount: this.countPendingDecisionPacks(extensionId),
          };
        }
        throw new SpaceDecisionPackConflictError(
          `Decision pack '${packId}' is already finalized with status '${current.status}'`,
        );
      }

      const now = Date.now();
      if (current.expiresAtMs <= now) {
        const db = getSqliteDatabase();
        db.prepare(`UPDATE local_app_decision_packs SET status = 'expired' WHERE id = ?`).run(packId);
        throw new SpaceDecisionPackConflictError('Decision pack has expired');
      }

      const db = getSqliteDatabase();
      db.prepare(`
        UPDATE local_app_decision_packs
        SET status = ?,
            reviewer_principal_id = ?,
            resolved_at_ms = ?
        WHERE extension_id = ? AND id = ? AND status = 'pending'
      `).run(targetStatus, params.reviewerPrincipalId, now, extensionId, packId);

      const saved = this.getDecisionPack(extensionId, packId)!;
      return {
        pack: saved,
        deduplicated: false,
        pendingCount: this.countPendingDecisionPacks(extensionId),
      };
    });
  }

  markDecisionPackExecutionStatus(
    extensionId: string,
    packId: string,
    status: 'executed' | 'partial',
  ): SpaceDecisionPack | null {
    return runSqliteWriteTransaction(() => {
      const db = getSqliteDatabase();
      db.prepare(`
        UPDATE local_app_decision_packs
        SET status = ?
        WHERE extension_id = ? AND id = ? AND status = 'approved'
      `).run(status, extensionId, packId);
      return this.getDecisionPack(extensionId, packId);
    });
  }
}
