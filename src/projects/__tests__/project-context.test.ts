import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  extractExternalLinksFromMessages,
  parseExternalLink,
  parseGitRemoteToHttpsUrl,
} from '../context-link-parser.js';
import { ProjectContextRepository } from '../project-context-repository.js';
import { ProjectStore } from '../project-store.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';

describe('context link parser', () => {
  it('classifies GitHub PR, PR review, Slack, Linear, Figma, and Feishu links cleanly', () => {
    expect(parseExternalLink('https://github.com/acme/today-cloud/pull/418#discussion_r998877')).toMatchObject({
      provider: 'github',
      category: 'pr_review',
      title: 'PR #418 Review',
      subtitle: 'acme/today-cloud',
    });

    expect(parseExternalLink('https://github.com/acme/today-cloud/pull/418?utm_source=slack')).toMatchObject({
      normalizedUrl: 'https://github.com/acme/today-cloud/pull/418',
      provider: 'github',
      category: 'pr',
      title: 'PR #418',
      subtitle: 'acme/today-cloud',
    });

    expect(parseExternalLink('https://acme.slack.com/archives/C012345/p1730000000123456')).toMatchObject({
      provider: 'slack',
      category: 'discussion',
      title: 'Slack thread',
      subtitle: 'acme.slack.com',
    });

    expect(parseExternalLink('https://linear.app/acme/issue/ENG-204/fix-token-race')).toMatchObject({
      provider: 'linear',
      category: 'issue',
      title: 'ENG-204 · fix token race',
      subtitle: 'linear.app/acme',
    });

    expect(parseExternalLink('https://www.figma.com/design/abc123/Checkout-Redesign')).toMatchObject({
      provider: 'figma',
      category: 'design',
      title: 'Checkout Redesign',
      subtitle: 'figma.com',
    });

    expect(parseExternalLink('https://acme.feishu.cn/docx/doxcn12345')).toMatchObject({
      provider: 'feishu',
      category: 'doc',
      title: '飞书文档',
      subtitle: 'acme.feishu.cn',
    });

    expect(parseExternalLink('javascript:alert(1)')).toBeNull();
  });

  it('extracts deduplicated links from messages, preferring markdown labels and skipping fenced code', () => {
    const links = extractExternalLinksFromMessages([
      {
        id: 'm1',
        role: 'user',
        createdAt: 100,
        text: '看下这个 [登录态 PR](https://github.com/acme/app/pull/12) 和 https://acme.slack.com/archives/C1/p1700000000',
      },
      {
        id: 'm2',
        role: 'assistant',
        createdAt: 200,
        text: '已检查 https://github.com/acme/app/pull/12。\n```bash\ncurl http://localhost:3000/api/health\ncurl https://example.com/ignored-in-code\n```',
      },
    ]);

    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({
      target: 'https://github.com/acme/app/pull/12',
      title: '登录态 PR',
      provider: 'github',
      category: 'pr',
      origin: 'extracted',
    });
    expect(links[1]).toMatchObject({
      target: 'https://acme.slack.com/archives/C1/p1700000000',
      provider: 'slack',
      category: 'discussion',
    });
  });

  it('filters inline code, error/curl lines, bare homepages, placeholder/noise hosts, and excluded URLs', () => {
    const links = extractExternalLinksFromMessages(
      [
        {
          id: 'm1',
          role: 'assistant',
          createdAt: 300,
          text: [
            'Inline code `https://docs.real-site.dev/guide/auth` should be skipped.',
            'curl https://api.real-site.dev/v1/health',
            'at fetchUser (https://cdn.real-site.dev/app/bundle.ts:12:4)',
            'Error: failed fetching https://api.real-site.dev/v1/fail',
            'See https://example.com/docs/intro and https://docs.real-site.dev/ (bare homepage)',
            'Template https://api.real-site.dev/users/{id} and private http://192.168.1.10/status',
            'Badge https://img.shields.io/badge/build-passing-green and schema https://json-schema.org/draft/2020-12/schema',
            'Keep https://github.com/acme/app/pull/99 and https://docs.real-site.dev/guide/oauth and https://acme.feishu.cn/docx/doxcn999',
          ].join('\n'),
        },
      ],
      20,
      new Set(['https://acme.feishu.cn/docx/doxcn999']),
    );

    expect(links.map((item) => item.target)).toEqual([
      'https://github.com/acme/app/pull/99',
      'https://docs.real-site.dev/guide/oauth',
    ]);
  });

  it('parses SSH and HTTPS git remotes into safe repository URLs', () => {
    expect(parseGitRemoteToHttpsUrl('git@github.com:acme/today-cloud.git')).toBe('https://github.com/acme/today-cloud');
    expect(parseGitRemoteToHttpsUrl('https://gitlab.com/acme/today-cloud.git')).toBe('https://gitlab.com/acme/today-cloud');
    expect(parseGitRemoteToHttpsUrl('http://localhost:3000/acme/repo.git')).toBeUndefined();
  });
});

describe('ProjectContextRepository', () => {
  let directory: string;
  let projectId: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'xopc-project-context-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(directory, 'xopc.db') });
    projectId = new ProjectStore().create({ name: 'Today Cloud', workspaceRoot: directory }).id;
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(directory, { recursive: true, force: true });
  });

  it('upserts context items idempotently by kind + target and keeps pinned items first', () => {
    const repo = new ProjectContextRepository();
    const agentItem = repo.upsert(
      projectId,
      {
        kind: 'link',
        target: 'https://github.com/acme/today-cloud/pull/418#discussion_r1',
        title: 'PR #418 登录竞态修复',
        summary: '含 @alice 的 2 条 review 建议',
      },
      { kind: 'agent', id: 'main' },
      1000,
    );

    const updated = repo.upsert(
      projectId,
      {
        kind: 'link',
        target: 'https://github.com/acme/today-cloud/pull/418#discussion_r1',
        title: 'PR #418 登录竞态修复',
        summary: '已补单测，待合入',
      },
      { kind: 'agent', id: 'main' },
      2000,
    );

    expect(updated.id).toBe(agentItem.id);
    expect(updated.summary).toBe('已补单测，待合入');
    expect(updated.origin).toBe('agent');
    expect(updated.pinned).toBe(false);

    const pinnedSlack = repo.upsert(
      projectId,
      {
        kind: 'link',
        target: 'https://acme.slack.com/archives/C99/p1730000',
        summary: '发布群讨论',
        pinned: true,
      },
      { kind: 'user' },
      1500,
    );

    const list = repo.list(projectId);
    expect(list.map((item) => item.id)).toEqual([pinnedSlack.id, agentItem.id]);
    expect(repo.remove(projectId, agentItem.id)).toBe(true);
    expect(repo.list(projectId).map((item) => item.id)).toEqual([pinnedSlack.id]);
  });
});
