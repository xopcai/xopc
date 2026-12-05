import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  buildJsonStructuralPreview,
  compactLargeMcpJsonResult,
  enhanceMcpToolError,
  formatCompactParameterHint,
} from '../tool-execution-enhancer.js';

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe('MCP tool execution enhancer', () => {
  const issueSchema = {
    type: 'object',
    properties: {
      owner: { type: 'string', description: 'Repository owner login' },
      repo: { type: 'string', description: 'Repository name' },
      state: { type: 'string', enum: ['open', 'closed', 'all'], description: 'Filter state' },
      limit: { type: 'integer', description: 'Max items to return' },
    },
    required: ['owner', 'repo'],
  };

  it('formats required fields first with types and enums', () => {
    const hint = formatCompactParameterHint(issueSchema);
    expect(hint).toContain('owner* (string:');
    expect(hint).toContain('repo* (string:');
    expect(hint).toContain('state (enum("open"|"closed"|"all"):');
  });

  it('appends parameter hints on validation/400 errors and auth hints on 401/403 errors', () => {
    const paramErr = enhanceMcpToolError({
      toolName: 'mcp__github__list_issues',
      errorText: 'MCP error -32602: Invalid params — missing required property "repo"',
      parameters: issueSchema,
    });
    expect(paramErr).toContain('[Parameter hint]');
    expect(paramErr).toContain('repo*');

    const authErr = enhanceMcpToolError({
      toolName: 'mcp__github__list_issues',
      errorText: '401 Unauthorized: token expired',
      parameters: issueSchema,
    });
    expect(authErr).toContain('[Recovery hint]');
    expect(authErr).toContain('github');
    expect(authErr).not.toContain('[Parameter hint]');
  });

  it('replaces oversized JSON arrays with valid structural summaries while preserving structuredContent', async () => {
    const records = Array.from({ length: 60 }, (_, i) => ({
      id: i + 1,
      title: `Issue #${i + 1}: long title padding `.repeat(6),
      state: i % 2 === 0 ? 'open' : 'closed',
    }));
    const dir = await mkdtemp(join(tmpdir(), 'xopc-mcp-json-'));
    tempDirs.push(dir);
    const fullPath = join(dir, 'full.json');
    await writeFile(fullPath, JSON.stringify(records));

    const compacted = await compactLargeMcpJsonResult({
      content: [{ type: 'text', text: 'truncated mangled head...tail' }],
      details: { server: 'github', tool: 'list_issues', fullOutputPath: fullPath },
      structuredContent: { content: [], structuredContent: records },
    });

    const text = compacted.content[0]!.text!;
    expect(text).toContain('JSON Array Summary: 60 items');
    expect(text).toContain('keys: id, title, state');
    expect(text).toContain(fullPath);
    // structuredContent remains completely untouched for codemode scripts.
    expect(compacted.structuredContent).toEqual({ content: [], structuredContent: records });
  });

  it('summarizes object envelopes containing a dominant array field', () => {
    const preview = buildJsonStructuralPreview({
      total: 42,
      nextCursor: 'abc123',
      items: Array.from({ length: 10 }, (_, i) => ({ id: i, name: `Item ${i}` })),
    });
    expect(preview).toContain('"items" has 10 items');
    expect(preview).toContain('total=42');
    expect(preview).toContain('nextCursor="abc123"');
  });
});
