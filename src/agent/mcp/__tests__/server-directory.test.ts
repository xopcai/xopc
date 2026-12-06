import { describe, expect, it } from 'vitest';

import {
  McpServerSummaryCache,
  renderTwoTierMcpDirectory,
  synthesizeServerSummaryFromTools,
  type ServerDirectoryEntry,
} from '../server-directory.js';

describe('MCP two-tier server directory and auto-summary', () => {
  it('synthesizes high-signal summaries for servers without explicit descriptions', () => {
    const summary = synthesizeServerSummaryFromTools('github', [
      { name: 'mcp__github__create_issue', description: 'Create an issue in a repository' },
      { name: 'mcp__github__list_issues', description: 'List issues for a repository' },
      { name: 'mcp__github__get_pull_request', description: 'Get pull request details' },
    ]);
    expect(summary).toContain('issue');
    expect(summary).toContain('repository');
  });

  it('renders unified routing guidance and auto-synthesized summaries for bare servers', () => {
    const cache = new McpServerSummaryCache();
    const entries: ServerDirectoryEntry[] = [
      {
        name: 'linear',
        namespace: 'mcp__linear',
        exposure: 'codemode',
        tools: [
          { name: 'mcp__linear__create_ticket', description: 'Create a Linear issue ticket' },
          { name: 'mcp__linear__search_tickets', description: 'Search Linear tickets by project' },
        ],
      },
    ];
    const rendered = renderTwoTierMcpDirectory(entries, {
      codemodeActive: true,
      toolSearchActive: true,
      cache,
    });
    expect(rendered).toContain('tool_search(query, server?)');
    expect(rendered).toContain('codemode');
    expect(rendered).toContain('mcp__linear');
    expect(rendered).toContain('2 tools');
    expect(rendered).toContain('ticket');
    // Cached summary survives even when tools array is empty before lazy reconnect.
    const beforeReconnect = renderTwoTierMcpDirectory(
      [{ ...entries[0]!, tools: [] }],
      { codemodeActive: true, toolSearchActive: true, cache },
    );
    expect(beforeReconnect).toContain('ticket');
  });

  it('folds excess servers into Tier 2 without dropping tail server names', () => {
    const entries: ServerDirectoryEntry[] = Array.from({ length: 24 }, (_, idx) => ({
      name: `svc_${String(idx + 1).padStart(2, '0')}`,
      namespace: `mcp__svc_${String(idx + 1).padStart(2, '0')}`,
      exposure: 'deferred' as const,
      description: `Service ${idx + 1} integration for enterprise workflows`,
      tools: [{ name: `mcp__svc_${String(idx + 1).padStart(2, '0')}__run`, description: 'Run operation' }],
    }));

    const rendered = renderTwoTierMcpDirectory(entries, {
      maxChars: 2400,
      maxTier1: 10,
      toolSearchActive: true,
      codemodeActive: false,
    });
    expect(rendered).toBeDefined();
    expect(rendered!.length).toBeLessThanOrEqual(2400);
    expect(rendered).toContain('Additional MCP servers');
    expect(rendered).toContain('svc_24');
  });
});
