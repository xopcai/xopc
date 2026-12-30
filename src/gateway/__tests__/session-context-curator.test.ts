import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../config/schema.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import { ensureSessionRecord } from '../../storage/sqlite/session-repository.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { SessionContextCuratorService } from '../session-context/session-context-curator.js';
import { dismissSessionContextTarget, upsertSessionContextItem } from '../session-context/session-context-items.js';
import { getSessionContextSummary } from '../session-context/session-context-summary.js';

describe('SessionContextCuratorService', () => {
  let directory: string;
  let config: ReturnType<typeof ConfigSchema.parse>;
  const conversationId = '758c72d6-227a-4e0f-8095-c47cfbe44d4f';
  const owner = ['gateway.admin'] as const;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'xopc-context-curator-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(directory, 'xopc.db') });
    seedTestAgentCatalog({ agents: [{ id: 'main', enabled: true, workspace: directory }] });
    config = ConfigSchema.parse({});
    ensureSessionRecord(conversationId, directory, { agentId: 'main' });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(directory, { recursive: true, force: true });
  });

  it('curates links with titles/summaries, files, and decisions while dropping noisy URLs and rejecting hallucinations', async () => {
    appendTranscriptEntry(conversationId, {
      role: 'user',
      content: '帮我看下 https://acme.feishu.cn/docx/doxcn123 和 https://docs.vendor.dev/changelog/old-noise，主要改 src/gateway/session-context-summary.ts',
      timestamp: 1000,
    } as Parameters<typeof appendTranscriptEntry>[1]);
    appendTranscriptEntry(conversationId, {
      role: 'assistant',
      content: '已分析 src/gateway/session-context-summary.ts，结论是改为后台轻量模型整理上下文并支持移除噪音链接。',
      timestamp: 2000,
    } as Parameters<typeof appendTranscriptEntry>[1]);

    // Pre-pin a user item to make sure curator does not overwrite it.
    upsertSessionContextItem(
      conversationId,
      { kind: 'file', target: 'src/projects/context-link-parser.ts', title: '用户手动固定', pinned: true },
      { kind: 'user' },
      500,
    );
    // Pre-dismiss a fact so curator respects user dismissal.
    dismissSessionContextTarget(conversationId, 'fact', 'decision:dismissed-one');

    const emit = vi.fn();
    const generate = vi.fn(async () => ({
      items: [
        {
          kind: 'link' as const,
          target: 'https://acme.feishu.cn/docx/doxcn123',
          title: '上线 Checklist 飞书文档',
          summary: '本次发布前需要核对的灰度步骤与回滚方案',
          category: 'doc' as const,
        },
        {
          // Hallucinated URL not present in transcript -> must be rejected
          kind: 'link' as const,
          target: 'https://github.com/hallucinated/repo/pull/999',
          title: 'Fake PR',
          summary: 'Should not be saved',
          category: 'pr' as const,
        },
        {
          kind: 'file' as const,
          target: 'src/gateway/session-context-summary.ts',
          title: '会话上下文汇总逻辑',
          summary: '负责聚合项目、会话与自动提取链接',
          category: 'code' as const,
        },
        {
          // Ungrounded file not mentioned in transcript -> must be rejected
          kind: 'file' as const,
          target: 'src/does/not/exist.ts',
          title: 'Unknown file',
          summary: 'Should not be saved',
        },
        {
          // Overwrite attempt on user-pinned file -> must be ignored
          kind: 'file' as const,
          target: 'src/projects/context-link-parser.ts',
          title: 'AI 覆盖标题',
          summary: 'Should not overwrite pinned',
        },
        {
          kind: 'fact' as const,
          target: 'decision:bg-context-curator',
          title: '改用后台 AI 整理上下文',
          summary: '每轮对话结束后用轻量模型提炼链接、文件与关键结论',
          category: 'decision' as const,
        },
        {
          kind: 'fact' as const,
          target: 'blocker:dev-api-unavailable',
          title: 'dev 真实接口暂不可联调',
          summary: '测试环境鉴权服务未恢复，需先用本地 mock',
          category: 'alert' as const,
        },
        {
          // Previously dismissed -> must be skipped
          kind: 'fact' as const,
          target: 'decision:dismissed-one',
          title: '已删除结论',
          summary: 'Should remain dismissed',
        },
      ],
      dropUrls: ['https://docs.vendor.dev/changelog/old-noise'],
    }));

    const curator = new SessionContextCuratorService({
      getConfig: () => config,
      emit,
      generate,
      resolveModel: () => 'test/fast-model',
    });

    const result = await curator.curateNow(conversationId);
    expect(result.curated).toBe(true);
    expect(emit).toHaveBeenCalledWith(conversationId);

    const summary = await getSessionContextSummary(config, conversationId, owner);
    const items = summary?.contextItems ?? [];

    // Dropped noise URL should not appear even from regex extraction.
    expect(items.some((i) => i.target === 'https://docs.vendor.dev/changelog/old-noise')).toBe(false);
    // Hallucinated link and ungrounded file should not appear.
    expect(items.some((i) => i.target.includes('hallucinated'))).toBe(false);
    expect(items.some((i) => i.target === 'src/does/not/exist.ts')).toBe(false);
    // Dismissed fact should not appear.
    expect(items.some((i) => i.target === 'decision:dismissed-one')).toBe(false);
    // User-pinned item must keep its original title.
    expect(items.find((i) => i.target === 'src/projects/context-link-parser.ts')?.title).toBe('用户手动固定');
    // Curated link, file, and decision should be present with rich title & summary.
    expect(items.find((i) => i.target === 'https://acme.feishu.cn/docx/doxcn123')).toMatchObject({
      origin: 'agent',
      title: '上线 Checklist 飞书文档',
      summary: '本次发布前需要核对的灰度步骤与回滚方案',
    });
    expect(items.find((i) => i.target === 'src/gateway/session-context-summary.ts')).toMatchObject({
      kind: 'file',
      origin: 'agent',
      title: '会话上下文汇总逻辑',
    });
    expect(items.find((i) => i.target === 'decision:bg-context-curator')).toMatchObject({
      kind: 'fact',
      category: 'decision',
      origin: 'agent',
      title: '改用后台 AI 整理上下文',
    });
    expect(items.find((i) => i.target === 'blocker:dev-api-unavailable')).toMatchObject({
      kind: 'fact',
      category: 'alert',
      origin: 'agent',
      title: 'dev 真实接口暂不可联调',
    });

    // Automatic trigger without new messages should be skipped (no extra LLM call).
    curator.completed(conversationId, 'run-1');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(generate).toHaveBeenCalledTimes(1);

    curator.dispose();
  });
});
