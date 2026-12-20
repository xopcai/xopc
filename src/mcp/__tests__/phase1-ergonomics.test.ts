import { describe, expect, it } from 'vitest';

import { filterMcpOutputForProjects } from '../scope-guard.js';
import { describeTool } from '../tool-contract.js';
import { recoveryHintForXopcError, type XopcUseDetails } from '../../agent/tools/xopc-use-shared.js';

describe('MCP & xopc_use Phase 1 ergonomic & security contracts', () => {
  it('filters xopc.notes.project_summaries items under project-scoped grants', () => {
    const raw = {
      ok: true,
      items: [
        { projectId: 'proj-allowed', noteCount: 3 },
        { projectId: 'proj-secret', noteCount: 9 },
      ],
      total: 2,
    };
    const filtered = filterMcpOutputForProjects('xopc.notes.project_summaries', raw, ['proj-allowed']) as {
      items: Array<{ projectId: string }>;
      total: number;
    };
    expect(filtered.items).toEqual([{ projectId: 'proj-allowed', noteCount: 3 }]);
    expect(filtered.total).toBe(1);
  });

  it('marks scopeFiltered and corrects hasMore when project filtering empties a list page', () => {
    const raw = {
      items: [{ id: 'proj-other' }],
      total: 10,
      hasMore: true,
    };
    const filtered = filterMcpOutputForProjects('xopc.projects.list', raw, ['proj-allowed']) as {
      items: unknown[];
      total: number;
      hasMore: boolean;
      scopeFiltered: boolean;
    };
    expect(filtered.items).toEqual([]);
    expect(filtered.total).toBe(0);
    expect(filtered.hasMore).toBe(false);
    expect(filtered.scopeFiltered).toBe(true);
  });

  it('sets idempotentHint accurately based on capability effect', () => {
    const base = {
      id: 'xopc.browser.act',
      majorVersion: 1,
      description: 'Act in browser',
      inputSchema: { type: 'object', properties: {} },
      outputSchema: { type: 'object', properties: {} },
      descriptorDigest: 'a'.repeat(64),
      surfaces: ['mcp' as const],
      scopes: ['browser.act'],
    };
    const externalTool = describeTool({ ...base, effect: 'external-write' });
    expect(externalTool.annotations?.idempotentHint).toBe(false);

    const localTool = describeTool({ ...base, id: 'xopc.notes.create', effect: 'local-write' });
    expect(localTool.annotations?.idempotentHint).toBe(true);
  });

  it('produces Did-you-mean and recovery hints for unknown xopc_use commands & modes', () => {
    const cmdDetails: XopcUseDetails = { mode: 'project', command: 'lst', dryRun: false };
    const cmdHint = recoveryHintForXopcError('Unsupported project command: lst', cmdDetails);
    expect(cmdHint).toContain('Did you mean: list');
    expect(cmdHint).toContain('Valid commands for mode "project"');

    const modeDetails: XopcUseDetails = { mode: 'projct' as XopcUseDetails['mode'], command: 'list', dryRun: false };
    const modeHint = recoveryHintForXopcError('Unsupported mode: projct', modeDetails);
    expect(modeHint).toContain('Did you mean: project');

    const notFoundDetails: XopcUseDetails = { mode: 'project', command: 'get', dryRun: false };
    const notFoundHint = recoveryHintForXopcError('Project not found: missing-id', notFoundDetails);
    expect(notFoundHint).toContain('command="list"');
  });
});
