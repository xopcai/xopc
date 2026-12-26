import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resetMemoryFileStoreForTest } from '../../../../memory-store/index.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../../storage/sqlite/connection.js';
import type { AuthenticatedRouteDeps } from '../deps.js';
import { registerMemoryV2Routes } from '../memory-v2.js';

describe('Memory 2.0 Markdown HTTP routes (/api/memory/*)', () => {
  let tempDir: string;
  let prevStateDir: string | undefined;
  let app: Hono;

  let currentConfig: {
    userContext: {
      enabled: boolean;
      userModel: { enabled: boolean; showMemoryReferences: boolean; sensitiveWritePolicy: 'deny' | 'confirm' | 'allow' };
      knowledgeMemory: { enabled: boolean };
    };
  };

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-memory-routes-'));
    prevStateDir = process.env.XOPC_STATE_DIR;
    process.env.XOPC_STATE_DIR = tempDir;
    resetMemoryFileStoreForTest();
    openXopcDatabase(join(tempDir, 'xopc.db'));
    currentConfig = {
      userContext: {
        enabled: true,
        userModel: { enabled: true, showMemoryReferences: true, sensitiveWritePolicy: 'confirm' },
        knowledgeMemory: { enabled: true },
      },
    };
    app = new Hono();
    registerMemoryV2Routes(app, {
      service: {
        getConfig: () => undefined,
        get currentConfig() {
          return currentConfig;
        },
        saveConfig: async (next: typeof currentConfig) => {
          currentConfig = next;
          return { saved: true };
        },
      } as unknown as AuthenticatedRouteDeps['service'],
    } as AuthenticatedRouteDeps);
  });

  afterEach(() => {
    resetMemoryFileStoreForTest();
    closeXopcDatabase();
    if (prevStateDir === undefined) delete process.env.XOPC_STATE_DIR;
    else process.env.XOPC_STATE_DIR = prevStateDir;
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('serves tree, CRUD docs, patch, search, revisions with 1-click revert, consolidate, and debug-recall', async () => {
    // 1. Tree & initial profile
    const treeRes = await app.request('/api/memory/tree');
    expect(treeRes.status).toBe(200);
    const tree = (await treeRes.json()) as { profile: { docId: string; title: string }; projects: unknown[] };
    expect(tree.profile.docId).toBe('profile');
    expect(tree.profile.title).toBe('关于你');

    // 2. Create project memory doc
    const createRes = await app.request('/api/memory/docs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'project', title: 'xopc', summary: '发布流程与架构规范' }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { doc: { docId: string } };
    expect(created.doc.docId).toBe('project-xopc');

    // 3. Patch entry into project doc
    const patchRes = await app.request(`/api/memory/docs/${created.doc.docId}/patch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'add',
        section: '决策与规范',
        content: '发布统一走 release 分支，禁止直接 push main',
        pinned: true,
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { receipt: { status: string; revisionId: string } };
    expect(patched.receipt.status).toBe('saved');

    // 4. Search via FTS5
    const searchRes = await app.request('/api/memory/search?q=release');
    expect(searchRes.status).toBe(200);
    const searchBody = (await searchRes.json()) as { hits: Array<{ docId: string; entryKey: string; cleanText: string }> };
    expect(searchBody.hits.length).toBeGreaterThan(0);
    expect(searchBody.hits[0].docId).toBe('project-xopc');

    // 5. Item-level feedback
    const fbRes = await app.request('/api/memory/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entryKey: searchBody.hits[0].entryKey, docId: 'project-xopc', rating: 'helpful' }),
    });
    expect(fbRes.status).toBe(200);

    // 6. Debug recall sandbox
    const debugRes = await app.request('/api/memory/debug-recall', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '发布分支有什么要求', projectSlug: 'xopc' }),
    });
    expect(debugRes.status).toBe(200);
    const debugBody = (await debugRes.json()) as { tier0: { rendered: string }; tier1Items: Array<{ text: string }> };
    expect(debugBody.tier0.rendered).toContain('projects/xopc.md');
    expect(debugBody.tier1Items.some((item) => item.text.includes('release'))).toBe(true);

    // 7. Quick-correct on PROFILE.md (deterministic fallback when no LLM config)
    const quickRes = await app.request('/api/memory/quick-correct', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction: '以后回复先给结论再给细节' }),
    });
    expect(quickRes.status).toBe(200);

    // 8. Revisions timeline & 1-click revert
    const revRes = await app.request('/api/memory/revisions?limit=10');
    expect(revRes.status).toBe(200);
    const revBody = (await revRes.json()) as { revisions: Array<{ revisionId: string; diffUnified: string }> };
    expect(revBody.revisions.length).toBeGreaterThan(0);
    expect(revBody.revisions[0].diffUnified).toContain('+');

    const revertRes = await app.request(`/api/memory/revisions/${patched.receipt.revisionId}/revert`, {
      method: 'POST',
    });
    expect(revertRes.status).toBe(200);
    const revertBody = (await revertRes.json()) as { reverted: boolean };
    expect(revertBody.reverted).toBe(true);

    // 9. Consolidate (Dreaming 2.0 deterministic hygiene)
    const dreamRes = await app.request('/api/memory/consolidate', { method: 'POST' });
    expect(dreamRes.status).toBe(200);
    const dreamBody = (await dreamRes.json()) as { batchId: string; summary: string };
    expect(dreamBody.batchId).toContain('dream-');
  });

  it('re-enables userContext.enabled when toggling memoryEnabled from false to true via /api/memory/settings', async () => {
    currentConfig.userContext.enabled = false;
    currentConfig.userContext.userModel.enabled = false;
    currentConfig.userContext.knowledgeMemory.enabled = false;

    const beforeRes = await app.request('/api/memory/settings');
    expect(beforeRes.status).toBe(200);
    expect(await beforeRes.json()).toEqual({
      settings: { memoryEnabled: false, showMemoryReferences: true, sensitiveWritePolicy: 'confirm' },
    });

    const patchRes = await app.request('/api/memory/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memoryEnabled: true, showMemoryReferences: false, sensitiveWritePolicy: 'deny' }),
    });
    expect(patchRes.status).toBe(200);
    expect(await patchRes.json()).toEqual({
      settings: { memoryEnabled: true, showMemoryReferences: false, sensitiveWritePolicy: 'deny' },
    });
    expect(currentConfig.userContext.enabled).toBe(true);
    expect(currentConfig.userContext.userModel.enabled).toBe(true);
    expect(currentConfig.userContext.knowledgeMemory.enabled).toBe(true);
  });
});
