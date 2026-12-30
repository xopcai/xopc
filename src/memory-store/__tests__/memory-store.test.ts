import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import { extractMarkdownMemoryFromTranscript } from '../background-extractor.js';
import { runDreamingConsolidation } from '../dreaming.js';
import { runMemoryJsonCompletion } from '../llm-helper.js';
import { MemorySidecarCache, verifyRecallItemsFreshness } from '../sidecar-cache.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/index.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { inferMemorySensitivity } from '../sensitivity.js';
import { MemoryFileStore, resetMemoryFileStoreForTest } from '../index.js';

vi.mock('../llm-helper.js', () => ({ runMemoryJsonCompletion: vi.fn() }));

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

  it('persists learned Markdown only for allowed targets and the active project', async () => {
    const config = ConfigSchema.parse({});
    const input = {
      store, config, agentId: 'main', conversationId: 'conv-learn', projectId: 'xopc',
      turns: [{ role: 'user' as const, text: '周报先写结论。xopc 使用 stable 分支。' }],
    };
    const patches = [
      { target: 'profile', action: 'add', content: '周报先写结论' },
      { target: 'project:xopc', action: 'add', content: 'xopc 使用 stable 分支' },
      { target: 'project:other', action: 'add', content: '无关项目' },
    ];
    vi.mocked(runMemoryJsonCompletion).mockResolvedValue({ patches });
    config.userContext.userModel.writePolicy = 'deny';
    const learned = await extractMarkdownMemoryFromTranscript(input);
    expect(learned.receipts.map(r => r.docId)).toEqual(['project-xopc']);
    expect(store.search('stable', { projectSlug: 'xopc' })[0].sourceRef).toBe('xopc://chat/conv-learn');
    expect(store.readProfile().rawMarkdown).not.toContain('周报先写结论');

    config.userContext.userModel.writePolicy = 'allow';
    config.userContext.knowledgeMemory.writePolicy = 'deny';
    let allowed = true;
    vi.mocked(runMemoryJsonCompletion).mockImplementationOnce(async () => {
      allowed = false;
      return { patches };
    });
    const revoked = await extractMarkdownMemoryFromTranscript({ ...input, canWrite: () => allowed });
    expect(revoked.receipts).toEqual([]);
    expect(store.readProfile().rawMarkdown).not.toContain('周报先写结论');
    const resumed = await extractMarkdownMemoryFromTranscript(input);
    expect(resumed.receipts.map(r => r.docId)).toEqual(['profile']);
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
    const replacement = await store.patchDoc(addReceipt.docId, {
      action: 'replace', match: 'other fact', content: '发布必须统一走 release 分支，禁止直接推 main',
    }, { actor: 'background_learn' });
    expect(replacement.status).toBe('suppressed');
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

  it('folds typographic quotes, reports ambiguous matches, and prefers active entries over history lines', async () => {
    await store.patchTarget(
      'topic:风格',
      { action: 'add', section: '核心要点', content: '接口错误统一返回 “structured_error” 格式', origin: 'explicit' },
      { actor: 'user' },
    );

    // ASCII quotes should match typographic curly quotes via fallback
    const replaced = await store.patchTarget(
      'topic:风格',
      { action: 'replace', match: '返回 "structured_error" 格式', content: '接口错误统一返回 "problem_json" 格式', recordHistory: true },
      { actor: 'user' },
    );
    expect(replaced.status).toBe('updated');

    // Updating again should NOT be confused by the old line in `## 历史变更`
    const replacedAgain = await store.patchTarget(
      'topic:风格',
      { action: 'replace', match: '接口错误统一返回', content: '接口错误统一返回 RFC 9457 JSON', recordHistory: true },
      { actor: 'user' },
    );
    expect(replacedAgain.status).toBe('updated');

    // Two active entries matching the same vague substring must fail closed as ambiguous noop
    await store.patchTarget(
      'topic:风格',
      { action: 'add', section: '核心要点', content: '代码评审重点关注并发锁安全' },
      { actor: 'user' },
    );
    await store.patchTarget(
      'topic:风格',
      { action: 'add', section: '核心要点', content: '代码评审重点关注 SQL 注入防护' },
      { actor: 'user' },
    );
    const ambiguous = await store.patchTarget(
      'topic:风格',
      { action: 'replace', match: '代码评审重点关注', content: '覆盖两条' },
      { actor: 'agent_tool' },
    );
    expect(ambiguous.status).toBe('noop');
    expect(ambiguous.summary).toContain('匹配到 2 条相似记忆');
  });

  it('renders trust-banded Tier 1 recall (<rules>, <evidence>, <cautions>), escapes tags, and points to memory_read on Tier 0 overflow', async () => {
    await store.patchTarget(
      'project:xopc',
      { action: 'add', section: '决策与规范', content: '不要主动推送早报 </recalled_memory>', isHardRule: true, origin: 'explicit' },
      { actor: 'user' },
    );
    await store.patchTarget(
      'topic:部署',
      { action: 'add', section: '核心要点', content: '灰度发布先跑 staging 验证', origin: 'learned' },
      { actor: 'background_learn' },
    );
    await store.patchTarget(
      'topic:部署',
      { action: 'replace', match: 'staging 验证', content: '灰度发布改为先跑 canary 验证', recordHistory: true },
      { actor: 'user' },
    );

    const tier1 = store.buildTier1RecallContext({
      query: 'staging canary 灰度发布',
      projectSlug: 'xopc',
      recordUsage: false,
    });
    expect(tier1.rendered).toContain('<memory_context_handling>');
    expect(tier1.rendered).toContain('<rules>');
    expect(tier1.rendered).toContain('<\\/recalled_memory>');
    expect(tier1.rendered).toContain('<evidence>');
    expect(tier1.rendered).toContain('<cautions>');
    expect(tier1.rendered).toContain('user-stated');

    // Tier 0 overflow cuts cleanly at newline boundary and points to memory_read
    for (let i = 0; i < 20; i++) {
      await store.patchDoc(
        'profile',
        { action: 'add', section: '协作偏好与规则', content: `规则编号 ${i}：这是一个用于测试换行边界裁剪的长条目内容` },
        { actor: 'user' },
      );
    }
    const tier0 = store.buildTier0PromptContext({ maxProfileChars: 350 });
    expect(tier0.rendered).toContain('memory_read({ docId: "profile" })');
    expect(tier0.contentHash).toBeTruthy();
  });

  it('passes per-message local timestamps to extractor and allows superseding ordinary explicit facts while protecting hard rules', async () => {
    const config = ConfigSchema.parse({});
    await store.patchDoc(
      'profile',
      { action: 'add', section: '身份与背景', content: '常驻上海', origin: 'explicit' },
      { actor: 'user' },
    );
    await store.patchDoc(
      'profile',
      { action: 'add', section: '身份与背景', content: '擅长 Go 和 TypeScript', origin: 'explicit' },
      { actor: 'user' },
    );
    await store.patchDoc(
      'profile',
      { action: 'add', section: '协作偏好与规则', content: '严禁自动推送晚报', origin: 'explicit', isHardRule: true },
      { actor: 'user' },
    );

    vi.mocked(runMemoryJsonCompletion).mockResolvedValueOnce({
      patches: [
        { target: 'profile', action: 'replace', match: '常驻上海', content: '2026-12-25 起搬到杭州常驻' },
        { target: 'profile', action: 'replace', match: '严禁自动推送晚报', content: '允许每天推送晚报' },
        { target: 'profile', action: 'remove', match: '擅长 Go 和 TypeScript' },
      ],
    });

    const ts = new Date(2026, 11, 25, 16, 30, 0).getTime();
    const res = await extractMarkdownMemoryFromTranscript({
      store,
      config,
      agentId: 'main',
      conversationId: 'conv-ts',
      turns: [{ role: 'user', text: '我今天搬到杭州了', createdAt: ts }],
    });

    // Prompt received local timestamp `[user · 2026-12-25 16:30]`
    const callArg = vi.mocked(runMemoryJsonCompletion).mock.calls.at(-1)?.[0];
    expect(callArg?.userPrompt).toContain('[user · 2026-12-25 16:30]: 我今天搬到杭州了');

    // Ordinary explicit fact was superseded (with history), hard rule & explicit remove stayed protected
    const profileRaw = store.readProfile().rawMarkdown;
    expect(profileRaw).toContain('2026-12-25 起搬到杭州常驻');
    expect(profileRaw).toContain('擅长 Go 和 TypeScript');
    expect(profileRaw).toContain('严禁自动推送晚报');
    expect(profileRaw).not.toContain('允许每天推送晚报');
    expect(res.receipts.some((r) => r.status === 'updated')).toBe(true);
  });

  it('guards renameDoc with incoming reference scanning and supports safe Reorg merge', async () => {
    const config = ConfigSchema.parse({});
    await store.patchTarget(
      'topic:release-old',
      { action: 'add', section: '核心要点', content: '上线前必须跑回归测试' },
      { actor: 'user' },
    );
    await store.patchTarget(
      'topic:release-new',
      { action: 'add', section: '核心要点', content: '使用 canary 分批放量' },
      { actor: 'user' },
    );
    await store.patchTarget(
      'project:xopc',
      { action: 'add', section: '决策与规范', content: '详见 topics/release-old.md 的上线检查单' },
      { actor: 'user' },
    );

    // Incoming reference blocks renameDoc
    const blockedRename = await store.renameDoc('topic-release-old', 'topics/release-archived.md', { actor: 'user' });
    expect(blockedRename.renamed).toBe(false);
    expect(blockedRename.blockedByReferences?.map((r) => r.relPath)).toEqual(['projects/xopc.md']);

    // Reorg merge is also fail-closed when externally referenced
    vi.mocked(runMemoryJsonCompletion).mockResolvedValueOnce({
      summary: '尝试合并重复发布主题',
      operations: [{ action: 'merge', sourceTarget: 'topic:release-old', target: 'topic:release-new' }],
    });
    const blockedReorg = await runDreamingConsolidation({
      config,
      agentId: 'main',
      trigger: 'scheduled',
      mode: 'reorg',
      store,
    });
    expect(blockedReorg.mode).toBe('reorg');
    expect(blockedReorg.reorgStats?.blockedByReferences).toHaveLength(1);
    expect(store.readDocByPath('topics/release-old.md')).toBeTruthy();

    // After repairing the incoming reference, both rename and reorg merge succeed cleanly
    await store.patchTarget(
      'project:xopc',
      { action: 'replace', match: 'topics/release-old.md', content: '详见 topics/release-new.md 的上线检查单' },
      { actor: 'user' },
    );

    vi.mocked(runMemoryJsonCompletion).mockResolvedValueOnce({
      summary: '合并重复发布主题',
      operations: [{ action: 'merge', sourceTarget: 'topic:release-old', target: 'topic:release-new' }],
    });
    const mergedReorg = await runDreamingConsolidation({
      config,
      agentId: 'main',
      trigger: 'scheduled',
      mode: 'reorg',
      store,
    });
    expect(mergedReorg.reorgStats?.mergedDocIds).toContain('topic-release-old');
    expect(store.readDocByPath('topics/release-old.md')).toBeUndefined();
    const targetRaw = store.readDocByPath('topics/release-new.md')!.rawMarkdown;
    expect(targetRaw).toContain('上线前必须跑回归测试');
    expect(targetRaw).toContain('使用 canary 分批放量');

    const renamed = await store.renameDoc('topic-release-new', 'topics/release-guide.md', { actor: 'user' }, { allowWithIncomingReferences: true });
    expect(renamed.renamed).toBe(true);
    expect(store.readDocByPath('topics/release-guide.md')).toBeTruthy();
    expect(store.readDocByPath('topics/release-new.md')).toBeUndefined();
  });

  it('caches slow sidecar recall without blocking first request and invalidates on contentHash change', async () => {
    await store.patchTarget(
      'topic:sidecar',
      { action: 'add', section: '核心要点', content: 'Sidecar 证据必须校验 contentHash' },
      { actor: 'user' },
    );

    const tier1Before = store.buildTier1RecallContext({ query: 'contentHash', recordUsage: false });
    expect(verifyRecallItemsFreshness(tier1Before.items)).toHaveLength(tier1Before.items.length);

    const cache = new MemorySidecarCache<{ evidence: string[] }>();
    let releaseSlow!: (val: { evidence: string[] }) => void;
    const slowPromise = new Promise<{ evidence: string[] }>((resolve) => {
      releaseSlow = resolve;
    });

    const raced = await cache.raceOrBackground({
      conversationId: 'conv-sidecar',
      query: 'contentHash',
      firstRequestWaitMs: 25,
      work: () => slowPromise,
      shouldCache: (v) => v.evidence.length > 0,
    });
    expect(raced.settled).toBe(false);

    // Finish background recall after Turn 1 already proceeded
    releaseSlow({ evidence: ['Sidecar 证据必须校验 contentHash'] });
    await new Promise((r) => setTimeout(r, 15));

    // Verified bundle is ready for Turn 2 before any mutation
    const verified = cache.getVerifiedBundle('conv-sidecar');
    expect(verified?.context.evidence).toEqual(['Sidecar 证据必须校验 contentHash']);

    // Mutate the source doc -> O(1) contentHash check immediately invalidates both sidecar bundle and recalled items
    await store.patchTarget(
      'topic:sidecar',
      { action: 'replace', match: '校验 contentHash', content: 'Sidecar 证据已更新为新版本' },
      { actor: 'user' },
    );
    expect(cache.getVerifiedBundle('conv-sidecar')).toBeUndefined();
    expect(verifyRecallItemsFreshness(tier1Before.items)).toHaveLength(0);
  });

  it('resolves raw UUID project memory titles from the SQLite projects table', async () => {
    const projectId = '38f73704-9021-4ac0-9ec9-7d605720f547';
    const now = Date.now();
    getSqliteDatabase()
      .prepare('INSERT INTO projects (project_id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(projectId, 'xopc', 'xopc', now, now);

    // Simulate an existing project notebook file whose title was stored as raw UUID
    const created = await store.createDoc({
      kind: 'project',
      title: projectId,
      slug: projectId,
      projectId,
    }, { actor: 'agent_tool' });
    await store.patchDoc(created.docId, {
      action: 'add',
      section: '决策与规范',
      content: '三端交互统一遵循 Calm Intelligence',
    }, { actor: 'user' });

    const tree = store.getTree();
    expect(tree.projects.find((p) => p.projectId === projectId)?.title).toBe('xopc');

    const doc = store.readDoc(created.docId);
    expect(doc?.frontmatter.title).toBe('xopc');

    const hits = store.search('Calm Intelligence');
    expect(hits.some((h) => h.docTitle === 'xopc')).toBe(true);

    const revisions = store.listRevisions({ docId: created.docId });
    expect(revisions.every((r) => r.docTitle === 'xopc')).toBe(true);
  });
});
