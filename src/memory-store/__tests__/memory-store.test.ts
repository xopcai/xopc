import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/index.js';
import { inferMemorySensitivity } from '../../agent/memory/sensitivity.js';
import { MemoryFileStore, resetMemoryFileStoreForTest } from '../index.js';

describe('MemoryFileStore (Markdown-first + SQLite FTS5 shadow index)', () => {
  let tempDir: string;
  let store: MemoryFileStore;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-memory-v2-'));
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });
    resetMemoryFileStoreForTest();
    store = new MemoryFileStore(join(tempDir, 'memory'));
  });

  afterEach(() => {
    store.stopWatcher();
    resetMemoryFileStoreForTest();
    closeXopcDatabase();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('initializes PROFILE.md and INDEX.md cleanly and exposes tree metadata', () => {
    const tree = store.getTree();
    expect(tree.profile?.docId).toBe('profile');
    expect(tree.profile?.title).toBe('关于你');
    const profile = store.readProfile();
    expect(profile.narrativeSummary).toBeTruthy();
    expect(store.readIndex()).toContain('# Memory Index');
  });

  it('supports atomic add, replace with history, toggle_pin, remove with suppression, and 1-click revert', async () => {
    const addReceipt = await store.patchTarget(
      'project:xopc',
      {
        action: 'add',
        section: '决策与规范',
        content: '发布必须统一走 release 分支，禁止直接推 main',
        origin: 'explicit',
      },
      { actor: 'agent_tool', conversationId: 'conv-101' },
    );

    expect(addReceipt.status).toBe('saved');
    expect(addReceipt.revisionId).toBeTruthy();
    expect(addReceipt.docId).toBe('project-xopc');

    // Duplicate add is a clean noop
    const dup = await store.patchDoc(
      addReceipt.docId,
      { action: 'add', section: '决策与规范', content: '发布必须统一走 release 分支，禁止直接推 main' },
      { actor: 'agent_tool' },
    );
    expect(dup.status).toBe('noop');

    // Search via FTS5 (Chinese + English)
    const hits = store.search('release 分支', { projectSlug: 'xopc' });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].cleanText).toContain('release 分支');
    expect(hits[0].sourceRef).toBe('xopc://chat/conv-101');

    // Replace with history tracking
    const replaceReceipt = await store.patchDoc(
      addReceipt.docId,
      {
        action: 'replace',
        entryKey: hits[0].entryKey,
        content: '发布统一走 stable 分支',
        recordHistory: true,
      },
      { actor: 'user' },
    );
    expect(replaceReceipt.status).toBe('updated');
    const docAfterReplace = store.readDoc(addReceipt.docId)!;
    expect(docAfterReplace.rawMarkdown).toContain('发布统一走 stable 分支');
    expect(docAfterReplace.rawMarkdown).toContain('## 历史变更');
    expect(docAfterReplace.rawMarkdown).toContain('~~[');

    // Revert the replacement
    const reverted = await store.revertRevision(replaceReceipt.revisionId!);
    expect(reverted.reverted).toBe(true);
    const docAfterRevert = store.readDoc(addReceipt.docId)!;
    expect(docAfterRevert.rawMarkdown).toContain('release 分支');

    // Remove and verify suppression blocks automatic re-addition
    const entryToRemove = docAfterRevert.entries.find((e) => e.cleanText.includes('release 分支'))!;
    const removed = await store.patchDoc(
      addReceipt.docId,
      { action: 'remove', entryKey: entryToRemove.entryKey },
      { actor: 'user' },
    );
    expect(removed.status).toBe('removed');

    const suppressed = await store.patchDoc(
      addReceipt.docId,
      { action: 'add', section: '决策与规范', content: '发布必须统一走 release 分支，禁止直接推 main' },
      { actor: 'background_learn' },
    );
    expect(suppressed.status).toBe('suppressed');
  });

  it('builds Tier 0 stable context (PROFILE + INDEX) and Tier 1 dynamic recall with bound project + FTS5', async () => {
    await store.patchDoc(
      'profile',
      { action: 'set_summary', content: '你是 Alex，常驻上海的全栈架构师，喜欢简洁直接的中文回复。' },
      { actor: 'user' },
    );
    await store.patchTarget(
      'project:xopc',
      { action: 'add', section: '踩坑与经验', content: '新增认证接口时必须同步更新 lazy-bundles.ts' },
      { actor: 'user' },
    );
    await store.patchTarget(
      'topic:工程习惯',
      { action: 'add', section: '核心要点', content: '代码库统一使用 pnpm，严禁提交 package-lock.json' },
      { actor: 'user' },
    );

    const tier0 = store.buildTier0PromptContext();
    expect(tier0.rendered).toContain('Alex');
    expect(tier0.rendered).toContain('projects/xopc.md');
    expect(tier0.rendered).toContain('topics/工程习惯.md');

    const debug = store.debugRecall({
      query: 'pnpm 依赖管理有什么规范',
      projectSlug: 'xopc',
    });
    expect(debug.tier1Items.some((item) => item.reason === 'bound_project' && item.text.includes('lazy-bundles'))).toBe(true);
    expect(debug.tier1Items.some((item) => item.reason === 'fts_search' && item.text.includes('pnpm'))).toBe(true);
    expect(debug.renderedDynamicContext).toContain('<recalled_memory>');
  });

  it('syncs manual external edits on disk cleanly during reindexAll', async () => {
    const doc = await store.createDoc({ kind: 'topic', title: '阅读清单', summary: '技术书籍与论文' });
    const filePath = join(tempDir, 'memory', doc.relPath);
    const updated = `${readFileSync(filePath, 'utf8')}\n- [2026-12-12] 深入理解分布式系统设计\n`;
    writeFileSync(filePath, updated, 'utf8');

    const res = store.reindexAll();
    expect(res.indexed).toBe(1);
    const hits = store.search('分布式系统');
    expect(hits.length).toBe(1);
    expect(hits[0].docTitle).toBe('阅读清单');
  });

  it('allows normal engineering terms (token, password, health, address) while blocking real secrets', () => {
    expect(inferMemorySensitivity('JWT token 过期时间设为 15 分钟')).toBe('normal');
    expect(inferMemorySensitivity('password reset flow uses short-lived links')).toBe('normal');
    expect(inferMemorySensitivity('接口健康检查路径为 /healthz，IP address 绑定 127.0.0.1')).toBe('normal');

    expect(inferMemorySensitivity('api_key=sk-1234567890abcdef')).toBe('secret');
    expect(inferMemorySensitivity('my key is ghp_abcdef1234567890')).toBe('secret');
    expect(inferMemorySensitivity('password=MySuperSecret99!')).toBe('secret');
    expect(inferMemorySensitivity('-----BEGIN PRIVATE KEY-----')).toBe('secret');
  });
});
