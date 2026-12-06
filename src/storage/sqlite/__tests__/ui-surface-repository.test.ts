import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  A2UI_PROTOCOL_V1,
  A2UI_V1_BASIC_CATALOG_ID,
  MCP_APPS_PROTOCOL_V1,
} from '@xopcai/gateway-contract';

import { closeXopcDatabase, openXopcDatabase } from '../connection.js';
import {
  formatHiddenContextsForPrompt,
  insertHiddenContext,
  listHiddenContextsForTranscript,
  listPendingHiddenContexts,
  markHiddenContextsConsumed,
} from '../hidden-context-repository.js';
import { getSqliteDatabase } from '../transaction.js';
import {
  appendUiSurfaceDataPatches,
  createUiSurface,
  deleteUiSurface,
  getUiSurface,
  listUiSurfacesForConversation,
  listUiSurfacesForTranscript,
  updateUiSurfaceState,
} from '../ui-surface-repository.js';

const tempDirs: string[] = [];

function setupSessionDb(): void {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-ui-surface-repo-'));
  tempDirs.push(dir);
  openXopcDatabase({ path: join(dir, 'xopc.db') });
  getSqliteDatabase().exec(`
    INSERT INTO sessions(conversation_id, agent_id, active_transcript_id, created_at, updated_at, last_accessed_at)
    VALUES ('conv-1', 'main', 'tr-1', 1000, 1000, 1000);
    INSERT INTO transcripts(transcript_id, conversation_id, created_at, cwd)
    VALUES ('tr-1', 'conv-1', 1000, '/workspace');
  `);
}

afterEach(() => {
  closeXopcDatabase();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('ui-surface and hidden-context SQLite repositories', () => {
  it('persists A2UI surfaces, appends incremental patches, updates status, and lists by transcript', () => {
    setupSessionDb();

    const created = createUiSurface({
      surfaceId: 'surface_1',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      messageId: 'msg-1',
      kind: 'a2ui_surface',
      protocolVersion: A2UI_PROTOCOL_V1,
      catalogOrServer: A2UI_V1_BASIC_CATALOG_ID,
      title: 'Project comparison',
      preferredDisplayMode: 'inline',
      spec: [{ version: '1.0', createSurface: { surfaceId: 'surface_1', catalogId: A2UI_V1_BASIC_CATALOG_ID } }],
      actionBindings: {
        inspectProject: {
          kind: 'direct_capability',
          capabilityId: 'xopc.projects.get',
          scopes: ['workspace.read'],
          syncToModel: 'hidden_context',
          requiresApproval: false,
        },
      },
      fallbackMarkdown: 'Compare Alpha and Beta.',
      now: 1000,
    });

    expect(created.revision).toBe(1);
    expect(created.status).toBe('active');
    expect(created.actionBindings.inspectProject?.kind).toBe('direct_capability');

    const patched = appendUiSurfaceDataPatches({
      surfaceId: 'surface_1',
      patches: [
        { version: '1.0', updateDataModel: { surfaceId: 'surface_1', path: '/selection', value: 'Alpha' } },
      ],
      now: 2000,
    });
    expect(patched?.revision).toBe(2);
    expect(patched?.dataPatches).toHaveLength(1);

    const updated = updateUiSurfaceState({
      surfaceId: 'surface_1',
      status: 'submitted',
      preferredDisplayMode: 'sidepane',
      now: 3000,
    });
    expect(updated?.revision).toBe(3);
    expect(updated?.status).toBe('submitted');
    expect(updated?.preferredDisplayMode).toBe('sidepane');

    expect(listUiSurfacesForTranscript('conv-1', 'tr-1')).toHaveLength(1);
    expect(listUiSurfacesForConversation('conv-1')[0]?.surfaceId).toBe('surface_1');
  });

  it('persists MCP App surfaces with UI-only metadata and cascades on surface/session delete', () => {
    setupSessionDb();

    createUiSurface({
      surfaceId: 'mcp_board_1',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      kind: 'mcp_app',
      protocolVersion: MCP_APPS_PROTOCOL_V1,
      catalogOrServer: 'linear',
      title: 'Sprint Board',
      spec: { resourceUri: 'ui://linear/board.html', toolName: 'mcp__linear__list_issues' },
      uiMeta: { structuredContent: { issues: [{ id: 'ISS-1' }] } },
      fallbackMarkdown: '1 sprint issue.',
      now: 1000,
    });

    const hidden = insertHiddenContext({
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      sourceSurfaceId: 'mcp_board_1',
      sourceKind: 'mcp_app_context',
      summaryText: 'User moved ISS-1 to In Progress.',
      payload: { issueId: 'ISS-1', column: 'in_progress' },
      now: 1500,
    });
    expect(hidden.sourceSurfaceId).toBe('mcp_board_1');

    // Deleting the surface sets source_surface_id to NULL rather than deleting transcript context.
    expect(deleteUiSurface('mcp_board_1')).toBe(true);
    expect(getUiSurface('mcp_board_1')).toBeUndefined();

    const remaining = listHiddenContextsForTranscript('conv-1', 'tr-1');
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.sourceSurfaceId).toBeNull();
  });

  it('tracks pending hidden contexts and marks them consumed idempotently per run', () => {
    setupSessionDb();

    const first = insertHiddenContext({
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      sourceKind: 'a2ui_action',
      summaryText: 'User chose Plan B (budget: 5000).',
      payload: { plan: 'B', budget: 5000 },
      now: 1000,
    });
    const second = insertHiddenContext({
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      sourceKind: 'clarification',
      summaryText: 'User confirmed deadline 2026-12-20.',
      now: 2000,
    });

    const pending = listPendingHiddenContexts('conv-1', 'tr-1');
    expect(pending.map(item => item.id)).toEqual([first.id, second.id]);

    const block = formatHiddenContextsForPrompt(pending);
    expect(block).toContain('User chose Plan B (budget: 5000).');
    expect(block).toContain('User confirmed deadline 2026-12-20.');

    expect(markHiddenContextsConsumed([first.id, second.id], 'run-1')).toBe(2);
    expect(markHiddenContextsConsumed([first.id], 'run-2')).toBe(0);
    expect(listPendingHiddenContexts('conv-1', 'tr-1')).toEqual([]);

    const history = listHiddenContextsForTranscript('conv-1', 'tr-1');
    expect(history.every(item => item.consumedByRunId === 'run-1')).toBe(true);
  });
});
