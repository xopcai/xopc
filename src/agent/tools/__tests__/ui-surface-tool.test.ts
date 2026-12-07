import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  A2UI_PROTOCOL_V09,
  A2UI_PROTOCOL_V1,
  A2UI_V09_BASIC_CATALOG_ID,
  A2UI_V1_BASIC_CATALOG_ID,
  A2UI_XOPC_CATALOG_ID,
  AgentStreamUiSurfacePayloadSchema,
  PRODUCT_DELIVERY_VERSION,
  parseProductDeliveryEnvelope,
  type AgentStreamUiSurfacePayload,
} from '@xopcai/gateway-contract';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { closeXopcDatabase, openXopcDatabase } from '../../../storage/sqlite/connection.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { getUiSurface } from '../../../storage/sqlite/ui-surface-repository.js';
import { executeUiSurfaceAction } from '../../../ui-surface/surface-service.js';
import { loadSkills } from '../../skills/index.js';
import {
  createEmitA2uiSurfaceTool,
  createUpdateA2uiSurfaceTool,
} from '../ui-surface-tool.js';

const tempDirs: string[] = [];

function setupDb(): void {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-ui-surface-tool-'));
  tempDirs.push(dir);
  openXopcDatabase({ path: join(dir, 'xopc.db') });
  getSqliteDatabase().exec(`
    INSERT INTO sessions(conversation_id, agent_id, active_transcript_id, created_at, updated_at, last_accessed_at)
    VALUES ('conv-1', 'main', 'tr-1', 1000, 1000, 1000);
    INSERT INTO transcripts(transcript_id, conversation_id, created_at, cwd)
    VALUES ('tr-1', 'conv-1', 1000, '/workspace');
    INSERT INTO sessions(conversation_id, agent_id, active_transcript_id, created_at, updated_at, last_accessed_at)
    VALUES ('conv-2', 'main', 'tr-2', 1000, 1000, 1000);
    INSERT INTO transcripts(transcript_id, conversation_id, created_at, cwd)
    VALUES ('tr-2', 'conv-2', 1000, '/workspace');
  `);
}

function parseToolText(result: { content: Array<{ type: string; text?: string }> }): Record<string, unknown> {
  const textBlock = result.content[0];
  expect(textBlock?.type).toBe('text');
  return JSON.parse(textBlock?.text ?? '{}') as Record<string, unknown>;
}

afterEach(() => {
  closeXopcDatabase();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('emit_a2ui_surface tool', () => {
  it('persists an A2UI surface, returns delivery envelope with v0.9 projection, emits stream event, and allowlists agent_turn actions', async () => {
    setupDb();
    const emitted: AgentStreamUiSurfacePayload[] = [];
    const emitStreamEvent = vi.fn((payload: AgentStreamUiSurfacePayload) => {
      emitted.push(AgentStreamUiSurfacePayloadSchema.parse(payload));
    });

    const tool = createEmitA2uiSurfaceTool({
      getConversationId: () => 'conv-1',
      getTranscriptId: () => 'tr-1',
      emitStreamEvent,
    });

    const result = await tool.execute('call-1', {
      title: 'Deployment Preferences',
      preferredDisplayMode: 'sidepane',
      catalogId: A2UI_XOPC_CATALOG_ID,
      components: [
        { id: 'root', component: 'Column', children: ['heading', 'env_field', 'submit_btn'] },
        { id: 'heading', component: 'Text', variant: 'body', text: '#### Configure deploy' },
        { id: 'env_field', component: 'TextField', label: 'Environment', value: { '@path': '/env' } },
        {
          id: 'submit_btn',
          component: 'Button',
          variant: 'primary',
          child: 'submit_label',
          action: {
            event: {
              name: 'submitPrefs',
              context: { env: { '@path': '/env' } },
            },
          },
        },
        { id: 'submit_label', component: 'Text', text: 'Apply' },
      ],
      dataModel: { env: 'staging' },
      actionBindings: {
        submitPrefs: {
          kind: 'agent_turn',
          intent: 'apply_deploy_prefs',
          summaryTemplate: 'User chose environment {{env}}.',
        },
      },
      fallbackMarkdown: 'Choose target environment (default: staging).',
    });

    const payload = parseToolText(result);
    expect(payload).toMatchObject({
      ok: true,
      revision: 1,
      displayMode: 'sidepane',
    });
    const surfaceId = payload.surfaceId as string;
    expect(surfaceId).toMatch(/^surface_[0-9a-f-]+$/);

    // Persisted in SQLite
    const stored = getUiSurface(surfaceId);
    expect(stored).toBeDefined();
    expect(stored?.conversationId).toBe('conv-1');
    expect(stored?.transcriptId).toBe('tr-1');
    expect(stored?.title).toBe('Deployment Preferences');
    expect(stored?.preferredDisplayMode).toBe('sidepane');
    expect(stored?.actionBindings.submitPrefs).toEqual({
      kind: 'agent_turn',
      intent: 'apply_deploy_prefs',
      lockOnSubmit: true,
      summaryTemplate: 'User chose environment {{env}}.',
    });

    // Valid ProductDeliveryEnvelope with v1.0 + projected v0.9 messages
    expect(result.details).toMatchObject({ surfaceId });
    const delivery = parseProductDeliveryEnvelope(
      (result.details as { delivery?: unknown }).delivery,
    );
    expect(delivery).not.toBeNull();
    expect(delivery?.version).toBe(PRODUCT_DELIVERY_VERSION);
    expect(delivery?.operation).toBe('created');
    expect(delivery?.presentation?.kind).toBe('a2ui_surface');
    if (delivery?.presentation?.kind === 'a2ui_surface') {
      expect(delivery.presentation.surfaceId).toBe(surfaceId);
      expect(delivery.presentation.messagesV1).toHaveLength(1);
      expect(delivery.presentation.messagesV09).toHaveLength(3);
      expect(delivery.presentation.messagesV09?.[0]).toEqual({
        version: A2UI_PROTOCOL_V09,
        createSurface: {
          surfaceId,
          catalogId: A2UI_XOPC_CATALOG_ID,
        },
      });
    }

    // Stream event emitted
    expect(emitStreamEvent).toHaveBeenCalledTimes(1);
    expect(emitted[0]).toMatchObject({
      surfaceId,
      kind: 'a2ui_surface',
      operation: 'open',
      revision: 1,
      status: 'active',
    });
    expect(emitted[0]?.messagesV1).toHaveLength(1);
    expect(emitted[0]?.messagesV09).toHaveLength(3);

    // Declared agent_turn action is automatically allowlisted by executeUiSurfaceAction
    const input = {
      surfaceId,
      expectedConversationId: 'conv-1',
      envelope: {
        version: A2UI_PROTOCOL_V1,
        action: {
          name: 'submitPrefs',
          surfaceId,
          sourceComponentId: 'submit_btn',
          timestamp: '2026-12-06T15:05:00.000Z',
          context: { env: 'production' },
        },
      },
    };
    expect(await executeUiSurfaceAction(input)).toMatchObject({ ok: false, code: 'TURN_NOT_ACCEPTED' });
    const actionRes = await executeUiSurfaceAction({
      ...input,
      onTriggerAgentTurn: async ({ commitAcceptedAction }) => {
        commitAcceptedAction();
        return { accepted: true };
      },
    });
    expect(actionRes.ok).toBe(true);
    if (actionRes.ok) {
      expect(actionRes.status).toBe('submitted');
    }
  });

  it('defaults catalogId to A2UI v1 basic catalog and projects to v0.9 basic catalog', async () => {
    setupDb();
    const tool = createEmitA2uiSurfaceTool({
      getConversationId: () => 'conv-1',
      getTranscriptId: () => 'tr-1',
    });

    const result = await tool.execute('call-default-catalog', {
      surfaceId: 'basic_card_1',
      title: 'Simple Card',
      components: [
        { id: 'root', component: 'Column', children: ['msg'] },
        { id: 'msg', component: 'Text', text: 'Hello world' },
      ],
      fallbackMarkdown: 'Hello world',
    });

    const payload = parseToolText(result);
    expect(payload).toEqual({
      ok: true,
      surfaceId: 'basic_card_1',
      revision: 1,
      displayMode: 'inline',
    });

    const delivery = parseProductDeliveryEnvelope(
      (result.details as { delivery?: unknown }).delivery,
    );
    expect(delivery?.presentation?.kind).toBe('a2ui_surface');
    if (delivery?.presentation?.kind === 'a2ui_surface') {
      expect(delivery.presentation.catalogId).toBe(A2UI_V1_BASIC_CATALOG_ID);
      expect(delivery.presentation.messagesV09?.[0]).toEqual({
        version: A2UI_PROTOCOL_V09,
        createSurface: {
          surfaceId: 'basic_card_1',
          catalogId: A2UI_V09_BASIC_CATALOG_ID,
        },
      });
    }
  });

  it('rejects missing root, invalid surfaceId, cycles, missing child refs, invalid bindings, and missing context cleanly', async () => {
    setupDb();

    const noContextTool = createEmitA2uiSurfaceTool({
      getConversationId: () => undefined,
      getTranscriptId: () => 'tr-1',
    });
    const noContextRes = await noContextTool.execute('call-no-ctx', {
      title: 'No context',
      components: [{ id: 'root', component: 'Text', text: 'hi' }],
      fallbackMarkdown: 'hi',
    });
    expect(parseToolText(noContextRes)).toMatchObject({
      ok: false,
      error: expect.stringContaining('conversation'),
    });

    const tool = createEmitA2uiSurfaceTool({
      getConversationId: () => 'conv-1',
      getTranscriptId: () => 'tr-1',
    });

    // Missing root node
    const noRoot = await tool.execute('call-no-root', {
      title: 'Missing Root',
      components: [{ id: 'heading', component: 'Text', text: 'No root' }],
      fallbackMarkdown: 'No root',
    });
    expect(parseToolText(noRoot)).toMatchObject({
      ok: false,
      error: expect.stringContaining('"root"'),
    });

    // Invalid surfaceId
    const badId = await tool.execute('call-bad-id', {
      surfaceId: 'bad surface/id!',
      title: 'Bad ID',
      components: [{ id: 'root', component: 'Text', text: 'Hello' }],
      fallbackMarkdown: 'Hello',
    });
    expect(parseToolText(badId)).toMatchObject({
      ok: false,
      error: expect.stringContaining('Invalid surfaceId'),
    });

    // Missing child reference
    const missingRef = await tool.execute('call-missing-child', {
      title: 'Broken Tree',
      components: [{ id: 'root', component: 'Column', children: ['ghost'] }],
      fallbackMarkdown: 'Broken',
    });
    expect(parseToolText(missingRef)).toMatchObject({
      ok: false,
      error: expect.stringContaining('ghost'),
    });

    // Cycle in component graph
    const cycle = await tool.execute('call-cycle', {
      title: 'Cycle Tree',
      components: [
        { id: 'root', component: 'Column', children: ['a'] },
        { id: 'a', component: 'Column', children: ['root'] },
      ],
      fallbackMarkdown: 'Cycle',
    });
    expect(parseToolText(cycle)).toMatchObject({
      ok: false,
      error: expect.stringContaining('Cycle'),
    });

    // Invalid actionBindings
    const badBindings = await tool.execute('call-bad-bindings', {
      title: 'Bad Bindings',
      components: [{ id: 'root', component: 'Text', text: 'Hello' }],
      actionBindings: {
        evil: { kind: 'arbitrary_shell', cmd: 'rm -rf /' },
      },
      fallbackMarkdown: 'Hello',
    });
    expect(parseToolText(badBindings)).toMatchObject({
      ok: false,
      error: expect.stringContaining('Invalid actionBindings'),
    });

    // LLM-emitted surfaces must not bind direct_capability
    const directCapAttempt = await tool.execute('call-direct-cap', {
      surfaceId: 'surface_no_direct_cap',
      title: 'Attempted Direct Capability',
      components: [{ id: 'root', component: 'Text', text: 'Hello' }],
      actionBindings: {
        archiveNote: {
          kind: 'direct_capability',
          capabilityId: 'xopc.notes.archive',
          scopes: ['workspace.write'],
          syncToModel: 'none',
          requiresApproval: false,
        },
      },
      fallbackMarkdown: 'Hello',
    });
    expect(parseToolText(directCapAttempt)).toMatchObject({
      ok: false,
      error: expect.stringContaining('direct_capability'),
    });
    expect(getUiSurface('surface_no_direct_cap')).toBeUndefined();
  });
});

describe('update_a2ui_surface tool', () => {
  it('appends updateDataModel patches, updates components and status, and emits stream updates', async () => {
    setupDb();
    const emitted: AgentStreamUiSurfacePayload[] = [];
    const emitStreamEvent = vi.fn((payload: AgentStreamUiSurfacePayload) => {
      emitted.push(AgentStreamUiSurfacePayloadSchema.parse(payload));
    });

    const emitTool = createEmitA2uiSurfaceTool({
      getConversationId: () => 'conv-1',
      getTranscriptId: () => 'tr-1',
      emitStreamEvent,
    });
    const updateTool = createUpdateA2uiSurfaceTool({
      getConversationId: () => 'conv-1',
      getTranscriptId: () => 'tr-1',
      emitStreamEvent,
    });

    await emitTool.execute('call-emit', {
      surfaceId: 'progress_board_1',
      title: 'Build Progress',
      components: [
        { id: 'root', component: 'Column', children: ['bar', 'summary'] },
        { id: 'bar', component: 'XopcProgress', label: 'Tests', value: { '@path': '/percent' }, max: 100 },
        { id: 'summary', component: 'Text', text: { '@path': '/summary' } },
      ],
      dataModel: { percent: 10, summary: 'Starting...' },
      fallbackMarkdown: 'Build progress: 10%',
    });

    // 1. Append dataPatches
    const patchRes = await updateTool.execute('call-patch', {
      surfaceId: 'progress_board_1',
      dataPatches: [
        { path: '/percent', value: 75 },
        { path: '/summary', value: 'Running integration suite' },
      ],
    });
    expect(parseToolText(patchRes)).toEqual({
      ok: true,
      surfaceId: 'progress_board_1',
      revision: 2,
      status: 'active',
    });

    const afterPatch = getUiSurface('progress_board_1');
    expect(afterPatch?.revision).toBe(2);
    expect(afterPatch?.dataPatches).toEqual([
      {
        version: A2UI_PROTOCOL_V1,
        updateDataModel: { surfaceId: 'progress_board_1', path: '/percent', value: 75 },
      },
      {
        version: A2UI_PROTOCOL_V1,
        updateDataModel: {
          surfaceId: 'progress_board_1',
          path: '/summary',
          value: 'Running integration suite',
        },
      },
    ]);
    expect(emitted[1]).toMatchObject({
      surfaceId: 'progress_board_1',
      operation: 'patch_data',
      revision: 2,
      status: 'active',
    });
    expect(emitted[1]?.messagesV09).toHaveLength(2);

    // 2. Patch components + mark closed + refresh fallbackMarkdown
    const finishRes = await updateTool.execute('call-finish', {
      surfaceId: 'progress_board_1',
      components: [
        { id: 'summary', component: 'Text', variant: 'body', text: 'All 42 checks passed.' },
      ],
      dataPatches: [{ path: '/percent', value: 100 }],
      status: 'closed',
      title: 'Build Complete',
      fallbackMarkdown: 'Build complete: 100% (42 checks passed).',
    });
    const finishPayload = parseToolText(finishRes);
    expect(finishPayload).toMatchObject({
      ok: true,
      surfaceId: 'progress_board_1',
      status: 'closed',
    });
    expect(Number(finishPayload.revision)).toBeGreaterThan(2);

    const finalized = getUiSurface('progress_board_1');
    expect(finalized?.status).toBe('closed');
    expect(finalized?.closeReason).toBe('agent_closed');
    expect(finalized?.title).toBe('Build Complete');
    expect(finalized?.fallbackMarkdown).toBe('Build complete: 100% (42 checks passed).');
    expect(finalized?.dataPatches).toHaveLength(4);
    expect(emitted[2]).toMatchObject({
      surfaceId: 'progress_board_1',
      operation: 'close',
      title: 'Build Complete',
      status: 'closed',
      closeReason: 'agent_closed',
    });
  });

  it('supersedes a prior surface in the same conversation via replacesSurfaceId and emits title + closeReason', async () => {
    setupDb();
    const emitted: AgentStreamUiSurfacePayload[] = [];
    const emitStreamEvent = vi.fn((payload: AgentStreamUiSurfacePayload) => {
      emitted.push(AgentStreamUiSurfacePayloadSchema.parse(payload));
    });

    const emitConv1 = createEmitA2uiSurfaceTool({
      getConversationId: () => 'conv-1',
      getTranscriptId: () => 'tr-1',
      emitStreamEvent,
    });
    const emitConv2 = createEmitA2uiSurfaceTool({
      getConversationId: () => 'conv-2',
      getTranscriptId: () => 'tr-2',
      emitStreamEvent,
    });

    await emitConv1.execute('call-old', {
      surfaceId: 'plan_v1',
      title: 'Plan v1',
      components: [{ id: 'root', component: 'Text', text: 'Draft 1' }],
      fallbackMarkdown: 'Draft 1',
    });
    await emitConv2.execute('call-other-conv', {
      surfaceId: 'other_conv_card',
      title: 'Other Conversation Card',
      components: [{ id: 'root', component: 'Text', text: 'Private' }],
      fallbackMarkdown: 'Private',
    });

    const replaceRes = await emitConv1.execute('call-new', {
      surfaceId: 'plan_v2',
      title: 'Plan v2',
      replacesSurfaceId: 'plan_v1',
      components: [{ id: 'root', component: 'Text', text: 'Draft 2' }],
      fallbackMarkdown: 'Draft 2',
    });
    expect(parseToolText(replaceRes)).toMatchObject({ ok: true, surfaceId: 'plan_v2' });

    const superseded = getUiSurface('plan_v1');
    expect(superseded?.status).toBe('closed');
    expect(superseded?.closeReason).toBe('superseded');
    expect(superseded?.revision).toBe(2);

    const closeEvent = emitted.find((e) => e.surfaceId === 'plan_v1' && e.operation === 'close');
    expect(closeEvent).toMatchObject({
      surfaceId: 'plan_v1',
      operation: 'close',
      revision: 2,
      title: 'Plan v1',
      status: 'closed',
      closeReason: 'superseded',
    });

    const openEvent = emitted.find((e) => e.surfaceId === 'plan_v2' && e.operation === 'open');
    expect(openEvent).toMatchObject({
      surfaceId: 'plan_v2',
      operation: 'open',
      revision: 1,
      title: 'Plan v2',
      status: 'active',
    });

    // Cross-conversation replacesSurfaceId must not supersede another conversation's surface.
    await emitConv1.execute('call-cross-replace', {
      surfaceId: 'plan_v3',
      title: 'Plan v3',
      replacesSurfaceId: 'other_conv_card',
      components: [{ id: 'root', component: 'Text', text: 'Draft 3' }],
      fallbackMarkdown: 'Draft 3',
    });
    expect(getUiSurface('other_conv_card')?.status).toBe('active');
    expect(getUiSurface('other_conv_card')?.closeReason).toBeNull();
  });

  it('blocks cross-conversation updates and rejects invalid paths cleanly', async () => {
    setupDb();
    const emitStreamEvent = vi.fn();

    const emitConv1 = createEmitA2uiSurfaceTool({
      getConversationId: () => 'conv-1',
      getTranscriptId: () => 'tr-1',
    });
    await emitConv1.execute('call-emit', {
      surfaceId: 'owned_by_conv_1',
      title: 'Private Surface',
      components: [{ id: 'root', component: 'Text', text: 'Secret' }],
      fallbackMarkdown: 'Secret',
    });

    // Attempt update from conv-2
    const updateConv2 = createUpdateA2uiSurfaceTool({
      getConversationId: () => 'conv-2',
      getTranscriptId: () => 'tr-2',
      emitStreamEvent,
    });
    const crossConvRes = await updateConv2.execute('call-cross', {
      surfaceId: 'owned_by_conv_1',
      status: 'closed',
    });
    expect(parseToolText(crossConvRes)).toMatchObject({
      ok: false,
      error: expect.stringContaining('not found'),
    });
    expect(emitStreamEvent).not.toHaveBeenCalled();

    // Original surface remains untouched
    expect(getUiSurface('owned_by_conv_1')?.status).toBe('active');
    expect(getUiSurface('owned_by_conv_1')?.revision).toBe(1);

    // Reject invalid JSON pointer path from owning conversation
    const updateConv1 = createUpdateA2uiSurfaceTool({
      getConversationId: () => 'conv-1',
      getTranscriptId: () => 'tr-1',
      emitStreamEvent,
    });
    const badPathRes = await updateConv1.execute('call-bad-path', {
      surfaceId: 'owned_by_conv_1',
      dataPatches: [{ path: 'missing-leading-slash', value: 1 }],
    });
    expect(parseToolText(badPathRes)).toMatchObject({
      ok: false,
      error: expect.stringContaining('JSON Pointer'),
    });
    expect(emitStreamEvent).not.toHaveBeenCalled();
  });

  it('rejects component updates that introduce cycles across existing spec, prior patches, and incoming components', async () => {
    setupDb();
    const emitStreamEvent = vi.fn();

    const emitTool = createEmitA2uiSurfaceTool({
      getConversationId: () => 'conv-1',
      getTranscriptId: () => 'tr-1',
    });
    const updateTool = createUpdateA2uiSurfaceTool({
      getConversationId: () => 'conv-1',
      getTranscriptId: () => 'tr-1',
      emitStreamEvent,
    });

    await emitTool.execute('call-emit-tree', {
      surfaceId: 'cycle_guard_surface',
      title: 'Tree Surface',
      components: [
        { id: 'root', component: 'Column', children: ['node_a'] },
        { id: 'node_a', component: 'Text', text: 'Leaf A' },
      ],
      fallbackMarkdown: 'Tree',
    });

    // 1. Cycle pointing back to existing spec node ("root") must be rejected.
    const backToRoot = await updateTool.execute('call-cycle-root', {
      surfaceId: 'cycle_guard_surface',
      components: [
        { id: 'node_a', component: 'Column', children: ['root'] },
      ],
    });
    expect(parseToolText(backToRoot)).toMatchObject({
      ok: false,
      error: expect.stringContaining('Cycle'),
    });
    expect(getUiSurface('cycle_guard_surface')?.revision).toBe(1);
    expect(emitStreamEvent).not.toHaveBeenCalled();

    // 2. Valid update adds node_a -> node_b (persisted in dataPatches).
    const validExpand = await updateTool.execute('call-valid-expand', {
      surfaceId: 'cycle_guard_surface',
      components: [
        { id: 'node_a', component: 'Column', children: ['node_b'] },
        { id: 'node_b', component: 'Text', text: 'Leaf B' },
      ],
    });
    expect(parseToolText(validExpand)).toMatchObject({ ok: true, revision: 2 });

    // 3. Subsequent update making node_b -> node_a (cycle across prior patch + incoming update) must be rejected.
    const crossPatchCycle = await updateTool.execute('call-cross-patch-cycle', {
      surfaceId: 'cycle_guard_surface',
      components: [
        { id: 'node_b', component: 'Column', children: ['node_a'] },
      ],
    });
    expect(parseToolText(crossPatchCycle)).toMatchObject({
      ok: false,
      error: expect.stringContaining('Cycle'),
    });
    expect(getUiSurface('cycle_guard_surface')?.revision).toBe(2);
    expect(emitStreamEvent).toHaveBeenCalledTimes(1);
  });
});

describe('rich-ui bundled skill & examples', () => {
  it('discovers skills/creative/rich-ui and validates all 4 reference examples end-to-end', async () => {
    setupDb();

    const skillsRoot = fileURLToPath(new URL('../../../../skills', import.meta.url));
    const loaded = loadSkills({ builtinDir: skillsRoot });
    const richUiSkill = loaded.skills.find(
      (entry) => entry.name === 'rich-ui' && entry.source === 'builtin',
    );
    expect(richUiSkill).toBeDefined();
    expect(richUiSkill?.disableModelInvocation).toBe(false);

    const examplesMd = readFileSync(
      new URL('../../../../skills/creative/rich-ui/references/examples.md', import.meta.url),
      'utf8',
    );
    const jsonBlocks = [...examplesMd.matchAll(/```json\n([\s\S]*?)```/g)].map(
      (match) => JSON.parse(match[1]!) as Record<string, unknown>,
    );
    // 4 examples: #1 form, #2 comparison, #3 emit + update (2 blocks), #4 KPI + XopcChart
    expect(jsonBlocks).toHaveLength(5);

    const emitTool = createEmitA2uiSurfaceTool({
      getConversationId: () => 'conv-1',
      getTranscriptId: () => 'tr-1',
    });
    const updateTool = createUpdateA2uiSurfaceTool({
      getConversationId: () => 'conv-1',
      getTranscriptId: () => 'tr-1',
    });

    for (const [index, block] of jsonBlocks.entries()) {
      const isUpdateBlock = index === 3;
      const res = isUpdateBlock
        ? await updateTool.execute(`ex-${index}`, block as never)
        : await emitTool.execute(`ex-${index}`, block as never);
      expect(parseToolText(res)).toMatchObject({ ok: true });
    }

    // Verify example #4 embeds a valid ChartSpec v1 payload under dataModel.charts.p95Trend
    const dashboardDataModel = jsonBlocks[4]?.dataModel as {
      charts: {
        p95Trend: {
          version: number;
          type: string;
          dataKind: string;
          xAxis: { values: string[] };
          series: Array<{ name: string; values: number[] }>;
        };
      };
    };
    expect(dashboardDataModel.charts.p95Trend).toMatchObject({
      version: 1,
      type: 'line',
      dataKind: 'example',
    });
    expect(dashboardDataModel.charts.p95Trend.series[0]?.values).toHaveLength(
      dashboardDataModel.charts.p95Trend.xAxis.values.length,
    );
  });
});
