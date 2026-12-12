import { describe, expect, it } from 'vitest';

import { HomeSnapshotBuilder } from '../snapshot.js';

const NOW = 1_797_100_000_000;

describe('HomeSnapshotBuilder enriched context sources', () => {
  it('includes session excerpts, recent active notes, and multi-day interest candidates in snapshot & evidence', () => {
    const builder = new HomeSnapshotBuilder({
      projects: () => [{
        id: 'proj-xopc',
        name: 'XOPC',
        slug: 'xopc',
        status: 'active',
        health: 'on_track',
        executionMode: 'local_checkout',
        successCriteria: [],
        scope: {},
        nonGoals: [],
        version: 1,
        createdAt: NOW - 86_400_000,
        updatedAt: NOW - 60_000,
      }],
      tasks: () => [],
      knowledge: () => [],
      sessions: () => [{
        key: 'conv-1',
        name: '移动端推荐设计',
        projectId: 'proj-xopc',
        messageCount: 6,
        updatedAt: new Date(NOW - 30_000).toISOString(),
        lastInteractionAt: new Date(NOW - 30_000).toISOString(),
      } as never],
      sessionExcerpt: (id) => (id === 'conv-1' ? '决定三端按 Calm Intelligence 实现折叠卡片堆' : undefined),
      notes: () => [
        {
          id: 'note-recent',
          title: 'XOPC 离线安装核查清单',
          snippet: '取消默认内置应用打包后需验证断网安装路径',
          projectId: 'proj-xopc',
          updatedAt: NOW - 120_000,
        },
        {
          id: 'note-stale',
          title: '两个月前的草稿',
          snippet: '过期内容',
          updatedAt: NOW - 30 * 86_400_000,
        },
      ],
      interests: () => [
        {
          id: 'interest-1',
          subject: '远程 Agent 沙箱',
          summary: '持续关注低成本持久会话云端沙箱方案',
          updatedAt: NOW - 3_600_000,
          expiresAt: NOW + 7 * 86_400_000,
        },
        {
          id: 'interest-expired',
          subject: '过期主题',
          summary: '已失效',
          updatedAt: NOW - 9 * 86_400_000,
          expiresAt: NOW - 1_000,
        },
      ],
    });

    const snapshot = builder.build({ now: NOW, locale: 'zh' });

    expect(snapshot.recentSessions[0]?.excerpt).toBe('决定三端按 Calm Intelligence 实现折叠卡片堆');
    expect(snapshot.notes).toHaveLength(1);
    expect(snapshot.notes?.[0]?.id).toBe('note-recent');
    expect(snapshot.interests).toHaveLength(1);
    expect(snapshot.interests?.[0]?.id).toBe('interest-1');

    const convEvidence = snapshot.evidence.find((item) => item.id.startsWith('conversation:conv-1:'));
    expect(convEvidence?.observation).toContain('决定三端按 Calm Intelligence 实现折叠卡片堆');

    const noteEvidence = snapshot.evidence.find((item) => item.id.startsWith('note:note-recent:'));
    expect(noteEvidence).toMatchObject({
      sourceType: 'file',
      href: '/notes?item=note-recent',
    });
    expect(noteEvidence?.observation).toContain('取消默认内置应用打包后需验证断网安装路径');

    const interestEvidence = snapshot.evidence.find((item) => item.id.startsWith('interest:interest-1:'));
    expect(interestEvidence).toMatchObject({
      sourceType: 'user_model',
    });
    expect(interestEvidence?.observation).toContain('远程 Agent 沙箱');
  });
});
