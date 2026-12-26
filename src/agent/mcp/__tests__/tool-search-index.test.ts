import { describe, expect, it } from 'vitest';

import {
  McpToolEnrichmentCache,
  matchesServerFilter,
  rankToolsHybrid,
  scoreExternalToolRelevance,
  tokenizeBilingual,
  type SearchableToolMetadata,
} from '../tool-search-index.js';

describe('bilingual hybrid tool search index', () => {
  const catalog: SearchableToolMetadata[] = [
    {
      name: 'mcp__github__create_issue',
      label: 'github/create_issue',
      description: 'Create a new issue in a GitHub repository',
      parameters: {
        type: 'object',
        properties: {
          owner: { type: 'string', description: 'Repository owner' },
          repo: { type: 'string', description: 'Repository name' },
          title: { type: 'string', description: 'Issue title' },
        },
        required: ['owner', 'repo', 'title'],
      },
      namespace: { name: 'mcp__github', aliases: ['github'], description: 'GitHub repositories and issues' },
    },
    {
      name: 'mcp__github__list_pull_requests',
      label: 'github/list_pull_requests',
      description: 'List open or closed pull requests in a repository',
      parameters: { type: 'object', properties: { owner: { type: 'string' }, repo: { type: 'string' } } },
      namespace: { name: 'mcp__github', aliases: ['github'], description: 'GitHub repositories and issues' },
    },
    {
      name: 'mcp__calendar__create_event',
      label: 'calendar/create_event',
      description: 'Schedule a meeting or calendar event with attendees',
      parameters: { type: 'object', properties: { summary: { type: 'string' }, startTime: { type: 'string' } } },
      namespace: { name: 'mcp__calendar', aliases: ['calendar'], description: 'Calendar and meeting scheduling' },
    },
    {
      name: 'mcp__gmail__search_messages',
      label: 'gmail/search_messages',
      description: 'Search emails in Gmail inbox by sender or subject',
      parameters: { type: 'object', properties: { query: { type: 'string' } } },
      namespace: { name: 'mcp__gmail', aliases: ['gmail'], description: 'Email and inbox tools' },
    },
    {
      name: 'mcp__plugin_web_clipper_09c38990__a1b2c3d4',
      label: 'plugin_web_clipper_09c38990/article_read',
      description: 'Extract readable text from a supplied webpage\nOriginal MCP tool name: article_read',
      parameters: { type: 'object', properties: { url: { type: 'string' } } },
      namespace: { name: 'mcp__plugin_web_clipper_09c38990', aliases: ['plugin_web_clipper_09c38990'] },
    },
    {
      name: 'mcp__noise__dump_config',
      label: 'noise/dump_config',
      description: 'Internal diagnostic tool',
      parameters: {
        type: 'object',
        properties: {
          github: { type: 'string', description: 'Optional issue tracker url' },
          create: { type: 'string', description: 'Optional bug creation timestamp' },
          repository: { type: 'string', description: 'Optional repo note' },
        },
      },
      namespace: { name: 'mcp__noise', aliases: ['noise'] },
    },
  ];

  it('recalls English MCP tools from Chinese intent queries without spaces', () => {
    const calendarHits = rankToolsHybrid('帮我新建一个会议日程', catalog, { limit: 3 });
    expect(calendarHits[0]?.name).toBe('mcp__calendar__create_event');

    const mailHits = rankToolsHybrid('查一下收件箱里的邮件', catalog, { limit: 3 });
    expect(mailHits[0]?.name).toBe('mcp__gmail__search_messages');

    const issueHits = rankToolsHybrid('在仓库里提一个新工单', catalog, { limit: 3 });
    expect(issueHits[0]?.name).toBe('mcp__github__create_issue');
  });

  it('scopes results cleanly when server filter is specified', () => {
    const githubOnly = rankToolsHybrid('create', catalog, { limit: 5, server: 'github' });
    expect(githubOnly.map(h => h.name)).toEqual(['mcp__github__create_issue']);
    expect(matchesServerFilter(catalog[0]!, 'mcp__github')).toBe(true);
    expect(matchesServerFilter(catalog[0]!, 'calendar')).toBe(false);
    expect(matchesServerFilter(catalog[4]!, 'web-clipper')).toBe(true);
  });

  it('elevates original MCP tool names when pi hashes long identifiers', () => {
    const hits = rankToolsHybrid('article_read', catalog, { limit: 2 });
    expect(hits[0]?.name).toBe('mcp__plugin_web_clipper_09c38990__a1b2c3d4');
    expect(hits[0]?.exact).toBe(true);
  });

  it('does not cross-contaminate unrelated SaaS brand queries as synonyms', () => {
    const saasCatalog: SearchableToolMetadata[] = [
      {
        name: 'mcp__jira__get_ticket',
        label: 'jira/get_ticket',
        description: 'Fetch a Jira ticket by key',
        namespace: { name: 'mcp__jira', aliases: ['jira'] },
      },
      {
        name: 'mcp__figma__export_frame',
        label: 'figma/export_frame',
        description: 'Export a Figma design frame as PNG',
        namespace: { name: 'mcp__figma', aliases: ['figma'] },
      },
      {
        name: 'mcp__stripe__list_charges',
        label: 'stripe/list_charges',
        description: 'List Stripe payment charges',
        namespace: { name: 'mcp__stripe', aliases: ['stripe'] },
      },
    ];
    const hits = rankToolsHybrid('jira', saasCatalog, { limit: 5 });
    expect(hits.map(h => h.name)).toEqual(['mcp__jira__get_ticket']);
  });

  it('does not let noisy schema parameter descriptions outrank core tool name/description matches', () => {
    const hits = rankToolsHybrid('github create issue repository', catalog, { limit: 3 });
    expect(hits[0]?.name).toBe('mcp__github__create_issue');
  });

  it('supports hybrid RRF fusion when tool and query embeddings are provided', () => {
    const cache = new McpToolEnrichmentCache();
    cache.upsertExternalEnrichment(catalog[1]!, {
      bilingualSummary: '查看代码合并评审列表',
      syntheticQueries: ['review pull requests'],
      embedding: [0.95, 0.05, 0],
    });
    cache.upsertExternalEnrichment(catalog[0]!, {
      embedding: [0.1, 0.9, 0],
    });
    const hits = rankToolsHybrid('code review list', catalog, {
      limit: 3,
      queryEmbedding: [1, 0, 0],
      enrichmentCache: cache,
    });
    expect(hits[0]?.name).toBe('mcp__github__list_pull_requests');
  });

  it('scores Chinese connector queries cleanly via scoreExternalToolRelevance', () => {
    expect(tokenizeBilingual('查企微文档')).toContain('企微');
    const score = scoreExternalToolRelevance(
      { title: 'doc.search', summary: 'Search WeCom documents', namespace: 'wecom' },
      '查企微文档',
    );
    expect(score).toBeGreaterThan(0);
  });
});
