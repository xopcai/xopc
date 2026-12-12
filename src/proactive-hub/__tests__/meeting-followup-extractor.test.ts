import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { buildMeetingFollowUpProactiveItem } from '../meeting-followup-extractor.js';

const OWNER = 'local-owner';
const NOW = 1_797_120_000_000;

describe('Post-Meeting Follow-Up Extractor', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-meeting-followup-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('splits commitments vs waiting-on-others into one review-ready prepared_draft ProactiveItem', () => {
    const item = buildMeetingFollowUpProactiveItem({
      ownerId: OWNER,
      agentId: 'main',
      noteId: 'note-meeting-1',
      title: '移动端发布对齐会',
      summary: '确定了本周五发版，iOS 与鸿蒙需补充离线安装检查。',
      extractedTodos: [
        { text: '补充鸿蒙离线安装回归用例', deadline: '周四前' },
        { text: '等待法务回复开源协议审核结果', owner: 'other' },
        { text: '已完成的旧待办', done: true },
      ],
      projectId: 'proj-xopc',
      updatedAt: NOW - 10_000,
      locale: 'zh',
      now: NOW,
    });

    expect(item).not.toBeNull();
    expect(item).toMatchObject({
      tier: 'tier_a_inbox',
      category: 'prepared_draft',
      state: 'ready',
      provenance: {
        source: 'local:meeting_note',
        matchedProjectId: 'proj-xopc',
      },
      preparedPayload: {
        ctaLabel: '核实会后行动项',
      },
    });
    expect(item?.preparedPayload?.preparedDraft).toContain('我的待办承诺');
    expect(item?.preparedPayload?.preparedDraft).toContain('补充鸿蒙离线安装回归用例');
    expect(item?.preparedPayload?.preparedDraft).toContain('等待他人反馈');
    expect(item?.preparedPayload?.preparedDraft).toContain('等待法务回复开源协议审核结果');
    expect(item?.preparedPayload?.preparedDraft).not.toContain('已完成的旧待办');
  });

  it('returns null when no open action items exist', () => {
    const none = buildMeetingFollowUpProactiveItem({
      ownerId: OWNER,
      agentId: 'main',
      noteId: 'note-empty',
      title: '日常同步',
      summary: '无新增待办。',
      extractedTodos: [{ text: '已完成', done: true }],
      updatedAt: NOW,
      now: NOW,
    });
    expect(none).toBeNull();
  });
});
