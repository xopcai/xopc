import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getSqliteDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { readScopedSpaceMemorySlices } from '../memory-slice.js';
import { SpaceRecordsStore } from '../records-store.js';
import { SpaceRecipeExecutor } from '../recipe-executor.js';
import { SpaceDecisionPackConflictError, SpaceRecipeStore } from '../recipe-store.js';
import type { LocalApp } from '../types.js';

function seedApp(workspaceRoot: string): LocalApp {
  const db = getSqliteDatabase();
  const now = Date.now();
  db.prepare(`
    INSERT INTO projects (project_id, name, slug, status, workspace_root, created_at, updated_at)
    VALUES ('proj-m2', '财务与比价空间', 'proj-m2', 'active', ?, ?, ?)
  `).run(workspaceRoot, now, now);
  db.prepare(`
    INSERT INTO local_apps (
      app_id, extension_id, project_id, name, idea, status, workspace_root, preview_token,
      draft_version, active_version, created_at, updated_at, installed_at, installation_state, enabled
    ) VALUES ('app-m2', 'local-m2-1', 'proj-m2', '财务与比价空间', 'test', 'installed', ?, 'tok-m2', 1, 1, ?, ?, ?, 'installed', 1)
  `).run(workspaceRoot, now, now, now);
  return {
    id: 'app-m2',
    extensionId: 'local-m2-1',
    projectId: 'proj-m2',
    name: '财务与比价空间',
    idea: 'test',
    status: 'installed',
    workspaceRoot,
    draftVersion: 1,
    activeVersion: 1,
    installationState: 'installed',
    enabled: true,
    createdAt: now,
    updatedAt: now,
    installedAt: now,
  };
}

describe('Living Spaces M2: bounded action recipes, decision packs, and scoped memory slices', () => {
  let tempDir: string;
  let workspaceRoot: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-living-m2-'));
    workspaceRoot = join(tempDir, 'm2-app');
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(
      join(workspaceRoot, 'xopc.extension.json'),
      JSON.stringify({
        id: 'local-m2-1',
        name: '财务与比价空间',
        version: '1.0.0',
        ui: {
          main: 'ui/index.html',
          permissions: ['theme', 'storage'],
          collections: [
            {
              name: 'watches',
              title: '商品盯盘',
              fields: [
                { key: 'title', type: 'string', required: true },
                { key: 'price', type: 'number' },
                { key: 'url', type: 'string' },
                { key: 'note', type: 'string' },
                { key: 'date', type: 'date' },
              ],
            },
          ],
          recipes: [
            {
              id: 'analyze-spend',
              title: '月度汇总分析',
              kind: 'records_analysis',
              targetCollection: 'watches',
            },
            {
              id: 'draft-price-match',
              title: '起草降价保价申诉',
              kind: 'decision_pack_draft',
              targetCollection: 'watches',
              allowedWriteActions: ['cli:gmail.send_draft'],
            },
            {
              id: 'check-price',
              title: '公开页重新比价',
              kind: 'browser_read_recipe',
              targetCollection: 'watches',
            },
            {
              id: 'morning-brief',
              title: '生成晨间口播简报',
              kind: 'media_briefing',
              targetCollection: 'watches',
            },
          ],
        },
      }),
      'utf8',
    );
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });
  });

  afterEach(() => {
    resetXopcDatabaseSingletonForTest();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('enforces enablement/budget gates and runs analysis + decision pack approval atomically', async () => {
    const app = seedApp(workspaceRoot);
    const records = new SpaceRecordsStore();
    const recipes = new SpaceRecipeStore();
    const executeApprovedAction = vi.fn(async () => ({ ok: true }));
    const executor = new SpaceRecipeExecutor({ recipes, records, executeApprovedAction });

    records.upsert(app.extensionId, 'watches', { data: { title: 'Watch Pro', price: 249 } }, 'user');
    records.upsert(app.extensionId, 'watches', { data: { title: 'Keyboard', price: 151 } }, 'user');

    const listed = recipes.listByApp(app.id, app.extensionId, workspaceRoot);
    expect(listed.declaredOnly).toHaveLength(4);

    // Disabled recipe is rejected.
    await expect(
      executor.runRecipe({ app, recipeId: 'analyze-spend', request: { input: {}, triggerKind: 'manual' } }),
    ).rejects.toThrow(/disabled/i);

    // Budget cap below estimated cost is rejected.
    recipes.patch(app.id, app.extensionId, 'analyze-spend', { enabled: true, maxCostMicroUsd: 1000 }, listed.declaredOnly[0]);
    await expect(
      executor.runRecipe({ app, recipeId: 'analyze-spend', request: { input: {}, triggerKind: 'manual' } }),
    ).rejects.toThrow(/exceeds configured cap/i);

    // Enable with valid budget and run analysis.
    recipes.patch(app.id, app.extensionId, 'analyze-spend', { maxCostMicroUsd: 200_000 });
    const analysisRun = await executor.runRecipe({
      app,
      recipeId: 'analyze-spend',
      request: { input: {}, triggerKind: 'manual' },
    });
    expect(analysisRun.status).toBe('succeeded');
    expect(analysisRun.summary).toContain('400');

    // Run decision_pack_draft -> creates pending pack without executing external action!
    const draftDecl = listed.declaredOnly.find((d) => d.id === 'draft-price-match')!;
    recipes.patch(app.id, app.extensionId, 'draft-price-match', { enabled: true }, draftDecl);
    const draftRun = await executor.runRecipe({
      app,
      recipeId: 'draft-price-match',
      request: { input: { recordId: 'rec-watch' }, triggerKind: 'manual' },
    });
    expect(draftRun.status).toBe('succeeded');
    expect(draftRun.decisionPackId).toBeTruthy();
    expect(executeApprovedAction).not.toHaveBeenCalled();

    const packs = recipes.listDecisionPacks(app.id, app.extensionId, 'pending');
    expect(packs.pendingCount).toBe(1);
    const pack = packs.packs[0]!;

    // Wrong digest rejected.
    await expect(
      executor.reviewDecisionPack({
        app,
        packId: pack.id,
        input: { decision: 'approve', digest: 'wrong-digest' },
        reviewerPrincipalId: 'owner-1',
      }),
    ).rejects.toThrow(SpaceDecisionPackConflictError);

    // Approve executes action and marks executed.
    const approved = await executor.reviewDecisionPack({
      app,
      packId: pack.id,
      input: { decision: 'approve', digest: pack.digest },
      reviewerPrincipalId: 'owner-1',
    });
    expect(approved.pack.status).toBe('executed');
    expect(approved.deduplicated).toBe(false);
    expect(approved.pendingCount).toBe(0);
    expect(executeApprovedAction).toHaveBeenCalledTimes(1);

    // Idempotent replay of same approval does not re-execute action.
    const replay = await executor.reviewDecisionPack({
      app,
      packId: pack.id,
      input: { decision: 'approve', digest: pack.digest },
      reviewerPrincipalId: 'owner-1',
    });
    expect(replay.deduplicated).toBe(true);
    expect(executeApprovedAction).toHaveBeenCalledTimes(1);

    // Conflicting decision after approval fails.
    await expect(
      executor.reviewDecisionPack({
        app,
        packId: pack.id,
        input: { decision: 'reject', digest: pack.digest },
        reviewerPrincipalId: 'owner-1',
      }),
    ).rejects.toThrow(SpaceDecisionPackConflictError);
  });

  it('blocks payment/login URLs in browser_read_recipe, stages valid public fetches to pending inbox, and generates briefing', async () => {
    const app = seedApp(workspaceRoot);
    const records = new SpaceRecordsStore();
    const recipes = new SpaceRecipeStore();
    const executor = new SpaceRecipeExecutor({
      recipes,
      records,
      fetchPage: async () => ({
        text: '<html><title>Watch Sale</title><body>Now 249 USD limited offer</body></html>',
        contentType: 'text/html',
      }),
    });

    const listed = recipes.listByApp(app.id, app.extensionId, workspaceRoot);
    const checkDecl = listed.declaredOnly.find((d) => d.id === 'check-price')!;
    const briefDecl = listed.declaredOnly.find((d) => d.id === 'morning-brief')!;
    recipes.patch(app.id, app.extensionId, 'check-price', { enabled: true }, checkDecl);
    recipes.patch(app.id, app.extensionId, 'morning-brief', { enabled: true }, briefDecl);

    const blockedRun = await executor.runRecipe({
      app,
      recipeId: 'check-price',
      request: { input: { url: 'https://shop.example.com/checkout/pay' }, triggerKind: 'manual' },
    });
    expect(blockedRun.status).toBe('failed');
    expect(blockedRun.errorCode).toBe('FORBIDDEN');

    const okRun = await executor.runRecipe({
      app,
      recipeId: 'check-price',
      request: { input: { url: 'https://shop.example.com/watch-pro' }, triggerKind: 'manual' },
    });
    expect(okRun.status).toBe('succeeded');
    expect(okRun.affectedRecordsCount).toBe(1);
    expect(records.countPendingInbox(app.extensionId, 'watches')).toBe(1);

    const briefRun = await executor.runRecipe({
      app,
      recipeId: 'morning-brief',
      request: { input: {}, triggerKind: 'manual' },
    });
    expect(briefRun.status).toBe('succeeded');
    expect(briefRun.affectedRecordsCount).toBe(1);
  });

  it('reads only granted safe memory slices without exposing unrelated entries', () => {
    const app = seedApp(workspaceRoot);
    const db = getSqliteDatabase();
    const now = Date.now();
    db.prepare(`
      INSERT INTO memory_docs (doc_id, rel_path, kind, title, scope_type, scope_id, summary, content_hash, updated_at, indexed_at)
      VALUES ('doc-prof', 'profile.md', 'profile', 'Profile', 'global', '', 'User profile', 'h1', ?, ?)
    `).run(now, now);
    db.prepare(`
      INSERT INTO memory_entries (entry_key, doc_id, section_title, line_start, line_end, origin, raw_text, clean_text, normalized_hash, updated_at)
      VALUES
        ('e1', 'doc-prof', '饮食偏好', 1, 1, 'explicit', '- 不吃香菜，喜欢美式咖啡', '不吃香菜，喜欢美式咖啡', 'nh1', ?),
        ('e2', 'doc-prof', '财务币种', 2, 2, 'explicit', '- 默认结算币种 CNY', '默认结算币种 CNY', 'nh2', ?)
    `).run(now, now);

    const result = readScopedSpaceMemorySlices({
      appId: app.id,
      extensionId: app.extensionId,
      requestedSlices: ['preferences.diet', 'finance.currency'],
      grantedSlices: ['preferences.diet'],
    });
    expect(result.grantedSlices).toEqual(['preferences.diet']);
    expect(result.slices['preferences.diet']).toEqual(['不吃香菜，喜欢美式咖啡']);
    expect(result.slices['finance.currency']).toBeUndefined();
  });
});
