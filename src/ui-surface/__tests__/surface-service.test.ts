import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  A2UI_PROTOCOL_V09,
  A2UI_PROTOCOL_V1,
  A2UI_V09_BASIC_CATALOG_ID,
  A2UI_V1_BASIC_CATALOG_ID,
  type A2uiClientActionEnvelope,
  type A2uiV1ServerMessage,
  type ProjectRecordSchema,
} from '@xopcai/gateway-contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  CapabilityDispatcher,
  defineAtomicCapability,
  defineExternalCapability,
  defineReadCapability,
  type CapabilityContext,
} from '../../capabilities/runtime/dispatcher.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { listHiddenContextsForTranscript } from '../../storage/sqlite/hidden-context-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import {
  getUiSurface,
  supersedeOptInAgentTurnSurfacesForTranscript,
  supersedeUiSurface,
  updateUiSurfaceState,
} from '../../storage/sqlite/ui-surface-repository.js';
import {
  buildProjectComparisonSurface,
  executeUiSurfaceAction,
  persistA2uiSurface,
  registerUiSurfacePatchBuilder,
} from '../surface-service.js';

type ProjectRecord = z.infer<typeof ProjectRecordSchema>;

const tempDirs: string[] = [];

function setupDb(): void {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-ui-surface-service-'));
  tempDirs.push(dir);
  openXopcDatabase({ path: join(dir, 'xopc.db') });
  getSqliteDatabase().exec(`
    INSERT INTO sessions(conversation_id, agent_id, active_transcript_id, created_at, updated_at, last_accessed_at)
    VALUES ('conv-1', 'main', 'tr-1', 1000, 1000, 1000);
    INSERT INTO transcripts(transcript_id, conversation_id, created_at, cwd)
    VALUES ('tr-1', 'conv-1', 1000, '/workspace');
  `);
}

function makeCapabilityContext(scopes: CapabilityContext['scopes'] = ['workspace.read', 'workspace.write']): CapabilityContext {
  return {
    principalId: 'owner-1',
    surface: 'http',
    scopes,
    actor: { kind: 'user', id: 'owner-1' },
    authorize: () => true,
  };
}

function makeEnvelope(overrides: Partial<A2uiClientActionEnvelope['action']> & { version?: '1.0' | 'v0.9' } = {}): A2uiClientActionEnvelope {
  const { version = A2UI_PROTOCOL_V1, ...actionOverrides } = overrides;
  return {
    version,
    action: {
      name: 'inspect',
      surfaceId: 'surface_1',
      sourceComponentId: 'btn_1',
      timestamp: '2026-12-06T15:00:00.000Z',
      context: {},
      ...actionOverrides,
    },
  };
}

function sampleProject(id: string, name: string, description: string): ProjectRecord {
  return {
    id,
    name,
    slug: id,
    status: 'active',
    executionMode: 'local_checkout',
    successCriteria: [],
    scope: {},
    nonGoals: [],
    health: 'on_track',
    version: 1,
    description,
    createdAt: 1000,
    updatedAt: 2000,
  };
}

afterEach(() => {
  closeXopcDatabase();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('ui-surface service', () => {
  it('persists a v1.0 A2UI surface and auto-projects messagesV09', () => {
    setupDb();

    const messagesV1: A2uiV1ServerMessage[] = [
      {
        version: A2UI_PROTOCOL_V1,
        createSurface: {
          surfaceId: 'plan_picker_1',
          catalogId: A2UI_V1_BASIC_CATALOG_ID,
          components: [
            { id: 'root', component: 'Column', children: ['heading', 'status'] },
            { id: 'heading', component: 'Text', variant: 'body', text: '#### Pick a plan' },
            { id: 'status', component: 'Text', variant: 'caption', text: { '@path': '/selected' } },
          ],
          dataModel: { selected: 'None' },
        },
      },
    ];

    const { surface, presentation } = persistA2uiSurface({
      surfaceId: 'plan_picker_1',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Pick a plan',
      messagesV1,
      actionBindings: {
        choosePlan: {
          kind: 'agent_turn',
          intent: 'confirm_plan',
          lockOnSubmit: true,
        },
      },
      fallbackMarkdown: 'Choose Plan A or Plan B.',
      now: 1234,
    });

    expect(surface.surfaceId).toBe('plan_picker_1');
    expect(surface.revision).toBe(1);
    expect(surface.actionBindings.choosePlan?.kind).toBe('agent_turn');

    expect(presentation.kind).toBe('a2ui_surface');
    expect(presentation.messagesV1).toEqual(messagesV1);
    expect(presentation.messagesV09).toHaveLength(3);
    expect(presentation.messagesV09?.[0]).toEqual({
      version: A2UI_PROTOCOL_V09,
      createSurface: {
        surfaceId: 'plan_picker_1',
        catalogId: A2UI_V09_BASIC_CATALOG_ID,
      },
    });
  });

  it('rejects mismatched surfaceIds inside messagesV1 when persisting', () => {
    setupDb();

    expect(() => persistA2uiSurface({
      surfaceId: 'surface_a',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Mismatch',
      messagesV1: [
        {
          version: A2UI_PROTOCOL_V1,
          createSurface: { surfaceId: 'surface_b', catalogId: A2UI_V1_BASIC_CATALOG_ID },
        },
      ],
      fallbackMarkdown: 'Fallback',
    })).toThrow(/does not match/);
  });

  it('returns typed fail-closed errors for invalid input, missing surface, cross-conversation, locked surface, and unbound actions', async () => {
    setupDb();

    persistA2uiSurface({
      surfaceId: 'surface_1',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Action Guard',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surface_1', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      actionBindings: {
        openNote: {
          kind: 'host_effect',
          effect: { kind: 'open_product', locator: { kind: 'note', id: 'note-1' } },
        },
      },
      fallbackMarkdown: 'Guard test',
    });

    // INVALID_INPUT: malformed payload
    const badEnvelope = await executeUiSurfaceAction({ surfaceId: 'surface_1', envelope: { bad: true } });
    expect(badEnvelope).toMatchObject({ ok: false, code: 'INVALID_INPUT' });

    // INVALID_INPUT: route surfaceId != envelope surfaceId
    const mismatch = await executeUiSurfaceAction({
      surfaceId: 'surface_other',
      envelope: makeEnvelope({ name: 'openNote', surfaceId: 'surface_1' }),
    });
    expect(mismatch).toMatchObject({ ok: false, code: 'INVALID_INPUT' });

    // NOT_FOUND: unknown surface
    const missing = await executeUiSurfaceAction({
      envelope: makeEnvelope({ name: 'openNote', surfaceId: 'does_not_exist' }),
    });
    expect(missing).toMatchObject({ ok: false, code: 'NOT_FOUND' });

    // NOT_FOUND: wrong conversation ownership
    const wrongConv = await executeUiSurfaceAction({
      envelope: makeEnvelope({ name: 'openNote', surfaceId: 'surface_1' }),
      expectedConversationId: 'conv-other',
    });
    expect(wrongConv).toMatchObject({ ok: false, code: 'NOT_FOUND' });

    // ACTION_NOT_ALLOWED: unbound action name and prototype property names
    const unbound = await executeUiSurfaceAction({
      envelope: makeEnvelope({ name: 'deleteEverything', surfaceId: 'surface_1' }),
    });
    expect(unbound).toMatchObject({ ok: false, code: 'ACTION_NOT_ALLOWED' });

    const protoKey = await executeUiSurfaceAction({
      envelope: makeEnvelope({ name: 'toString', surfaceId: 'surface_1' }),
    });
    expect(protoKey).toMatchObject({ ok: false, code: 'ACTION_NOT_ALLOWED' });

    // SURFACE_LOCKED: closed surface rejects even bound actions
    updateUiSurfaceState({ surfaceId: 'surface_1', status: 'closed' });
    const locked = await executeUiSurfaceAction({
      envelope: makeEnvelope({ name: 'openNote', surfaceId: 'surface_1' }),
    });
    expect(locked).toMatchObject({ ok: false, code: 'SURFACE_LOCKED' });
  });

  it('executes host_effect bindings cleanly without mutating surface status', async () => {
    setupDb();

    persistA2uiSurface({
      surfaceId: 'surface_1',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Effects',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surface_1', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      actionBindings: {
        expand: {
          kind: 'host_effect',
          effect: {
            kind: 'set_display_mode',
            surfaceId: 'surface_1',
            mode: 'sidepane',
            title: 'Expanded View',
          },
        },
      },
      fallbackMarkdown: 'Effects fallback',
    });

    const result = await executeUiSurfaceAction({
      envelope: makeEnvelope({ name: 'expand', surfaceId: 'surface_1' }),
    });

    expect(result).toEqual({
      ok: true,
      surfaceId: 'surface_1',
      status: 'active',
      revision: 1,
      messages: [],
      effects: [
        {
          kind: 'set_display_mode',
          surfaceId: 'surface_1',
          mode: 'sidepane',
          title: 'Expanded View',
        },
      ],
    });
  });

  it('executes agent_turn bindings, writes hidden context, locks on submit, and returns triggeredRunId', async () => {
    setupDb();

    persistA2uiSurface({
      surfaceId: 'surface_1',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Deployment Options',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surface_1', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      actionBindings: {
        submitChoice: {
          kind: 'agent_turn',
          intent: 'confirm_deploy_env',
          lockOnSubmit: true,
          summaryTemplate: 'User selected environment {{env}} (canary={{canary}}).',
        },
      },
      fallbackMarkdown: 'Choose staging or production.',
    });

    const onTriggerAgentTurn: import('../surface-service.js').UiSurfaceAgentTurnTrigger = vi.fn(async ({ commitAcceptedAction }) => {
      commitAcceptedAction();
      return { accepted: true, runId: 'run-42' };
    });
    const result = await executeUiSurfaceAction({
      envelope: makeEnvelope({
        name: 'submitChoice',
        surfaceId: 'surface_1',
        context: { env: 'staging', canary: true },
      }),
      onTriggerAgentTurn,
      now: 5000,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');
    expect(result.status).toBe('submitted');
    expect(result.revision).toBe(2);
    expect(result.triggeredRunId).toBe('run-42');
    expect(result.hiddenContextId).toBeDefined();
    expect(onTriggerAgentTurn).toHaveBeenCalledTimes(1);

    const contexts = listHiddenContextsForTranscript('conv-1', 'tr-1');
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.sourceKind).toBe('a2ui_action');
    expect(contexts[0]?.sourceSurfaceId).toBe('surface_1');
    expect(contexts[0]?.summaryText).toBe('User selected environment staging (canary=true).');
    expect(contexts[0]?.payload).toMatchObject({
      intent: 'confirm_deploy_env',
      actionName: 'submitChoice',
      context: { env: 'staging', canary: true },
    });

    // Subsequent action is rejected with SURFACE_LOCKED
    const second = await executeUiSurfaceAction({
      envelope: makeEnvelope({ name: 'submitChoice', surfaceId: 'surface_1' }),
    });
    expect(second).toMatchObject({ ok: false, code: 'SURFACE_LOCKED' });
  });

  it('executes direct_capability with approval gating, scope enforcement, patch persistence, version alignment, and hidden context sync', async () => {
    setupDb();

    const dispatcher = new CapabilityDispatcher();
    const readSpy = vi.fn(({ id }: { id: string }) => ({ id, title: 'Alpha Note', pinned: true }));
    dispatcher.register(defineReadCapability({
      id: 'xopc.notes.demo',
      majorVersion: 1,
      description: 'Demo read capability',
      effect: 'read',
      surfaces: ['http'],
      scopes: ['workspace.read'],
      input: z.object({ id: z.string() }),
      output: z.object({ id: z.string(), title: z.string(), pinned: z.boolean() }),
      execute: readSpy,
    }));

    const writeSpy = vi.fn(({ id }: { id: string }) => ({ id, archived: true }));
    dispatcher.register(defineAtomicCapability({
      id: 'xopc.notes.archive_demo',
      majorVersion: 1,
      description: 'Demo atomic write capability',
      effect: 'local-write',
      surfaces: ['http'],
      scopes: ['workspace.write'],
      input: z.object({ id: z.string() }),
      output: z.object({ id: z.string(), archived: z.boolean() }),
      execute: writeSpy,
    }));

    persistA2uiSurface({
      surfaceId: 'surface_1',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Notes Panel',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surface_1', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      actionBindings: {
        refreshNote: {
          kind: 'direct_capability',
          capabilityId: 'xopc.notes.demo',
          scopes: ['workspace.read'],
          syncToModel: 'hidden_context',
          requiresApproval: false,
        },
        archiveNote: {
          kind: 'direct_capability',
          capabilityId: 'xopc.notes.archive_demo',
          scopes: ['workspace.write'],
          syncToModel: 'none',
          requiresApproval: true,
        },
      },
      fallbackMarkdown: 'Notes actions',
    });

    // Missing scope fails closed
    const denied = await executeUiSurfaceAction({
      envelope: makeEnvelope({ name: 'refreshNote', surfaceId: 'surface_1', context: { id: 'n-1' } }),
      capabilities: dispatcher,
      capabilityContext: makeCapabilityContext(['tasks.read']),
    });
    expect(denied).toMatchObject({ ok: false, code: 'ACTION_NOT_ALLOWED' });
    expect(readSpy).not.toHaveBeenCalled();

    // v0.9 client gets v0.9 updateDataModel patch while DB stores canonical v1.0 patch + hidden context
    const refreshed = await executeUiSurfaceAction({
      envelope: makeEnvelope({
        version: A2UI_PROTOCOL_V09,
        name: 'refreshNote',
        surfaceId: 'surface_1',
        context: { id: 'n-1' },
      }),
      capabilities: dispatcher,
      capabilityContext: makeCapabilityContext(['workspace.read']),
      now: 2000,
    });

    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) throw new Error('expected ok');
    expect(refreshed.revision).toBe(2);
    expect(refreshed.hiddenContextId).toBeDefined();
    expect(refreshed.messages).toEqual([
      {
        version: A2UI_PROTOCOL_V09,
        updateDataModel: {
          surfaceId: 'surface_1',
          path: '/lastAction',
          value: {
            name: 'refreshNote',
            sourceComponentId: 'btn_1',
            timestamp: '2026-12-06T15:00:00.000Z',
            ok: true,
            result: { id: 'n-1', title: 'Alpha Note', pinned: true },
          },
        },
      },
    ]);

    const stored = getUiSurface('surface_1');
    expect(stored?.dataPatches).toHaveLength(1);
    expect(stored?.dataPatches[0]).toMatchObject({ version: A2UI_PROTOCOL_V1 });

    // requiresApproval returns APPROVAL_REQUIRED with open_permission_review effect
    const needsApproval = await executeUiSurfaceAction({
      envelope: makeEnvelope({ name: 'archiveNote', surfaceId: 'surface_1', context: { id: 'n-1' } }),
      capabilities: dispatcher,
      capabilityContext: makeCapabilityContext(['workspace.write']),
      approvalRequestId: 'req-99',
    });
    expect(needsApproval).toEqual({
      ok: false,
      code: 'APPROVAL_REQUIRED',
      error: expect.stringContaining('requires user approval'),
      effects: [{ kind: 'open_permission_review', requestId: 'req-99' }],
    });
    expect(writeSpy).not.toHaveBeenCalled();

    // With explicit approval and registered patch builder, executes local-write capability
    const unregister = registerUiSurfacePatchBuilder('archiveNote', ({ surface }) => [
      {
        version: A2UI_PROTOCOL_V1,
        updateDataModel: { surfaceId: surface.surfaceId, path: '/archived', value: true },
      },
    ]);
    try {
      const archived = await executeUiSurfaceAction({
        envelope: makeEnvelope({ name: 'archiveNote', surfaceId: 'surface_1', context: { id: 'n-1' } }),
        capabilities: dispatcher,
        capabilityContext: makeCapabilityContext(['workspace.write']),
        approved: true,
        now: 3000,
      });
      expect(archived.ok).toBe(true);
      if (!archived.ok) throw new Error('expected ok');
      expect(archived.revision).toBe(3);
      expect(archived.messages).toEqual([
        {
          version: A2UI_PROTOCOL_V1,
          updateDataModel: { surfaceId: 'surface_1', path: '/archived', value: true },
        },
      ]);
      expect(writeSpy).toHaveBeenCalledTimes(1);
    } finally {
      unregister();
    }
  });

  it('fails closed on direct_capability when scopes are empty or invalid (never falls back to caller scopes)', async () => {
    setupDb();

    const dispatcher = new CapabilityDispatcher();
    const readSpy = vi.fn(({ id }: { id: string }) => ({ id }));
    dispatcher.register(defineReadCapability({
      id: 'xopc.notes.demo_empty_scope',
      majorVersion: 1,
      description: 'Demo read',
      effect: 'read',
      surfaces: ['http'],
      scopes: ['workspace.read'],
      input: z.object({ id: z.string() }),
      output: z.object({ id: z.string() }),
      execute: readSpy,
    }));

    persistA2uiSurface({
      surfaceId: 'surface_empty_scopes',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Scope Hardening',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surface_empty_scopes', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      actionBindings: {
        emptyScopesAction: {
          kind: 'direct_capability',
          capabilityId: 'xopc.notes.demo_empty_scope',
          scopes: [],
          syncToModel: 'none',
          requiresApproval: false,
        },
        invalidScopeAction: {
          kind: 'direct_capability',
          capabilityId: 'xopc.notes.demo_empty_scope',
          scopes: ['not.a.real.scope'],
          syncToModel: 'none',
          requiresApproval: false,
        },
      },
      fallbackMarkdown: 'Scope hardening test',
    });

    const emptyRes = await executeUiSurfaceAction({
      envelope: makeEnvelope({ name: 'emptyScopesAction', surfaceId: 'surface_empty_scopes', context: { id: 'n-1' } }),
      capabilities: dispatcher,
      capabilityContext: makeCapabilityContext(['gateway.admin']),
    });
    expect(emptyRes).toMatchObject({ ok: false, code: 'ACTION_NOT_ALLOWED' });

    const invalidRes = await executeUiSurfaceAction({
      envelope: makeEnvelope({ name: 'invalidScopeAction', surfaceId: 'surface_empty_scopes', context: { id: 'n-1' } }),
      capabilities: dispatcher,
      capabilityContext: makeCapabilityContext(['gateway.admin']),
    });
    expect(invalidRes).toMatchObject({ ok: false, code: 'ACTION_NOT_ALLOWED' });
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('requires approval for local-write and external-write capabilities even when binding.requiresApproval is false', async () => {
    setupDb();

    const dispatcher = new CapabilityDispatcher();
    const localWriteSpy = vi.fn(({ id }: { id: string }) => ({ id, done: true }));
    const externalWriteSpy = vi.fn(async ({ id }: { id: string }) => ({ id, sent: true }));

    dispatcher.register(defineAtomicCapability({
      id: 'xopc.notes.local_write_unchecked',
      majorVersion: 1,
      description: 'Local write',
      effect: 'local-write',
      surfaces: ['http'],
      scopes: ['workspace.write'],
      input: z.object({ id: z.string() }),
      output: z.object({ id: z.string(), done: z.boolean() }),
      execute: localWriteSpy,
    }));

    dispatcher.register(defineExternalCapability({
      id: 'xopc.notes.external_write_unchecked',
      majorVersion: 1,
      description: 'External write',
      effect: 'external-write',
      recovery: 'manual',
      surfaces: ['http'],
      scopes: ['workspace.write'],
      input: z.object({ id: z.string() }),
      output: z.object({ id: z.string(), sent: z.boolean() }),
      execute: externalWriteSpy,
    }));

    persistA2uiSurface({
      surfaceId: 'surface_write_gate',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Write Gate',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surface_write_gate', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      actionBindings: {
        localWrite: {
          kind: 'direct_capability',
          capabilityId: 'xopc.notes.local_write_unchecked',
          scopes: ['workspace.write'],
          syncToModel: 'none',
          requiresApproval: false,
        },
        externalWrite: {
          kind: 'direct_capability',
          capabilityId: 'xopc.notes.external_write_unchecked',
          scopes: ['workspace.write'],
          syncToModel: 'none',
          requiresApproval: false,
        },
      },
      fallbackMarkdown: 'Write gate test',
    });

    const localBlocked = await executeUiSurfaceAction({
      envelope: makeEnvelope({ name: 'localWrite', surfaceId: 'surface_write_gate', context: { id: 'n-1' } }),
      capabilities: dispatcher,
      capabilityContext: makeCapabilityContext(['workspace.write']),
    });
    expect(localBlocked).toMatchObject({
      ok: false,
      code: 'APPROVAL_REQUIRED',
      effects: [{ kind: 'open_permission_review' }],
    });
    expect(localWriteSpy).not.toHaveBeenCalled();

    const externalBlocked = await executeUiSurfaceAction({
      envelope: makeEnvelope({ name: 'externalWrite', surfaceId: 'surface_write_gate', context: { id: 'n-2' } }),
      capabilities: dispatcher,
      capabilityContext: makeCapabilityContext(['workspace.write']),
    });
    expect(externalBlocked).toMatchObject({
      ok: false,
      code: 'APPROVAL_REQUIRED',
      effects: [{ kind: 'open_permission_review' }],
    });
    expect(externalWriteSpy).not.toHaveBeenCalled();

    // Server-verified approval unlocks execution.
    const localApproved = await executeUiSurfaceAction({
      envelope: makeEnvelope({ name: 'localWrite', surfaceId: 'surface_write_gate', context: { id: 'n-1' } }),
      capabilities: dispatcher,
      capabilityContext: makeCapabilityContext(['workspace.write']),
      approved: true,
    });
    expect(localApproved.ok).toBe(true);
    expect(localWriteSpy).toHaveBeenCalledTimes(1);
  });

  it('prevents concurrent/double agent_turn submission atomically when lockOnSubmit is true', async () => {
    setupDb();

    persistA2uiSurface({
      surfaceId: 'surface_atomic_lock',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Confirm Deploy',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surface_atomic_lock', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      actionBindings: {
        confirm: {
          kind: 'agent_turn',
          intent: 'confirm_deploy',
          lockOnSubmit: true,
        },
      },
      fallbackMarkdown: 'Confirm deploy',
    });

    const onTriggerAgentTurn: import('../surface-service.js').UiSurfaceAgentTurnTrigger = vi.fn(async ({ commitAcceptedAction }) => {
      await new Promise(resolve => setTimeout(resolve, 10));
      commitAcceptedAction();
      return { accepted: true, runId: 'run-once' };
    });

    const [first, second] = await Promise.all([
      executeUiSurfaceAction({
        envelope: makeEnvelope({ name: 'confirm', surfaceId: 'surface_atomic_lock', context: { env: 'prod' } }),
        onTriggerAgentTurn,
        now: 6000,
      }),
      executeUiSurfaceAction({
        envelope: makeEnvelope({ name: 'confirm', surfaceId: 'surface_atomic_lock', context: { env: 'prod' } }),
        onTriggerAgentTurn,
        now: 6001,
      }),
    ]);

    const outcomes = [first, second];
    expect(outcomes.filter(r => r.ok)).toHaveLength(1);
    expect(outcomes.filter(r => !r.ok && r.code === 'SURFACE_LOCKED')).toHaveLength(1);
    expect(listHiddenContextsForTranscript('conv-1', 'tr-1')).toHaveLength(1);
  });

  it('maps PR #51 project comparison cleanly onto the generic A2UI surface service', async () => {
    setupDb();

    const alpha = sampleProject('proj-alpha', 'Alpha', 'Core platform rollout');
    const beta = sampleProject('proj-beta', 'Beta', 'Mobile redesign');

    const { surface, presentation, delivery } = buildProjectComparisonSurface(
      [alpha, beta],
      'conv-1',
      'tr-1',
      { surfaceId: 'comparison_test_1', now: 1000 },
    );

    expect(surface.surfaceId).toBe('comparison_test_1');
    expect(surface.actionBindings.inspectProject).toMatchObject({
      kind: 'direct_capability',
      capabilityId: 'xopc.projects.get',
      scopes: ['workspace.read'],
    });
    expect(presentation.messagesV09).toHaveLength(3);
    expect(delivery.presentation).toEqual(presentation);
    expect(delivery.related).toHaveLength(2);

    const dispatcher = new CapabilityDispatcher();
    dispatcher.register(defineReadCapability({
      id: 'xopc.projects.get',
      majorVersion: 1,
      description: 'Get project',
      effect: 'read',
      surfaces: ['http'],
      scopes: ['workspace.read'],
      input: z.object({ id: z.string() }),
      output: z.object({ ok: z.literal(true), project: z.any() }),
      execute: ({ id }) => ({ ok: true as const, project: id === 'proj-alpha' ? alpha : beta }),
    }));

    const actionResult = await executeUiSurfaceAction({
      surfaceId: 'comparison_test_1',
      envelope: makeEnvelope({
        version: A2UI_PROTOCOL_V09,
        name: 'inspectProject',
        surfaceId: 'comparison_test_1',
        sourceComponentId: 'inspect_0',
        context: { projectId: 'proj-alpha', status: 'active · on track' },
      }),
      capabilities: dispatcher,
      capabilityContext: makeCapabilityContext(['workspace.read']),
      now: 2000,
    });

    expect(actionResult.ok).toBe(true);
    if (!actionResult.ok) throw new Error('expected ok');
    expect(actionResult.revision).toBe(2);
    expect(actionResult.messages).toEqual([
      {
        version: A2UI_PROTOCOL_V09,
        updateDataModel: {
          surfaceId: 'comparison_test_1',
          path: '/project_0/status',
          value: 'active · on track',
        },
      },
      {
        version: A2UI_PROTOCOL_V09,
        updateDataModel: {
          surfaceId: 'comparison_test_1',
          path: '/selection',
          value: 'Selected Alpha · active · on track · Core platform rollout',
        },
      },
    ]);
  });

  it('persists submitted form @path values, replays clientActionId idempotently, and returns 409 snapshot on duplicate submit', async () => {
    setupDb();

    persistA2uiSurface({
      surfaceId: 'surface_idempotent_form',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Rollout Config',
      messagesV1: [
        {
          version: A2UI_PROTOCOL_V1,
          createSurface: {
            surfaceId: 'surface_idempotent_form',
            catalogId: A2UI_V1_BASIC_CATALOG_ID,
            components: [
              { id: 'root', component: 'Column', children: ['env', 'submit_btn', 'open_doc'] },
              { id: 'env', component: 'TextField', value: { '@path': '/form/env' } },
              {
                id: 'submit_btn',
                component: 'Button',
                label: 'Confirm',
                action: {
                  event: {
                    name: 'confirmRollout',
                    context: { env: { '@path': '/form/env' }, percent: { '@path': '/form/percent' } },
                  },
                },
              },
              {
                id: 'open_doc',
                component: 'Button',
                label: 'Open Doc',
                action: { event: { name: 'openDoc', context: {} } },
              },
            ],
            dataModel: { form: { env: 'staging', percent: 10 } },
          },
        },
      ],
      actionBindings: {
        confirmRollout: {
          kind: 'agent_turn',
          intent: 'confirm_rollout',
          lockOnSubmit: true,
          summaryTemplate: 'Rollout {{env}} at {{percent}}%',
        },
        openDoc: {
          kind: 'host_effect',
          effect: { kind: 'open_product', locator: { kind: 'note', id: 'note-doc' } },
        },
      },
      fallbackMarkdown: 'Rollout config',
    });

    const onTriggerAgentTurn = vi.fn(async ({ commitAcceptedAction }) => {
      commitAcceptedAction();
      return { accepted: true as const, runId: 'run-idem-1' };
    });

    const first = await executeUiSurfaceAction({
      surfaceId: 'surface_idempotent_form',
      envelope: {
        ...makeEnvelope({
          name: 'confirmRollout',
          surfaceId: 'surface_idempotent_form',
          sourceComponentId: 'submit_btn',
          context: { env: 'production', percent: 50, spoofedUnboundField: 'hacked' },
        }),
        clientActionId: '11111111-1111-4111-8111-111111111111',
      },
      onTriggerAgentTurn,
      now: 5000,
    });

    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('expected first ok');
    expect(first.status).toBe('submitted');
    expect(first.lastSubmission).toMatchObject({
      actionId: '11111111-1111-4111-8111-111111111111',
      actionName: 'confirmRollout',
      sourceComponentId: 'submit_btn',
      summaryText: 'Rollout production at 50%',
      triggeredRunId: 'run-idem-1',
    });
    expect(first.messages).toEqual([
      {
        version: A2UI_PROTOCOL_V1,
        updateDataModel: { surfaceId: 'surface_idempotent_form', path: '/form/env', value: 'production' },
      },
      {
        version: A2UI_PROTOCOL_V1,
        updateDataModel: { surfaceId: 'surface_idempotent_form', path: '/form/percent', value: 50 },
      },
    ]);

    // Persisted surface retains submitted form values & lastSubmission receipt for reload hydration.
    const persisted = getUiSurface('surface_idempotent_form');
    expect(persisted?.status).toBe('submitted');
    expect(persisted?.lastSubmission?.summaryText).toBe('Rollout production at 50%');
    expect(persisted?.dataPatches).toHaveLength(2);

    // Same clientActionId replays cached 200 without invoking onTriggerAgentTurn again.
    const replay = await executeUiSurfaceAction({
      surfaceId: 'surface_idempotent_form',
      envelope: {
        ...makeEnvelope({
          name: 'confirmRollout',
          surfaceId: 'surface_idempotent_form',
          sourceComponentId: 'submit_btn',
          context: { env: 'production', percent: 50, spoofedUnboundField: 'hacked' },
        }),
        clientActionId: '11111111-1111-4111-8111-111111111111',
      },
      onTriggerAgentTurn,
      now: 6000,
    });
    expect(replay.ok).toBe(true);
    if (!replay.ok) throw new Error('expected replay ok');
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.triggeredRunId).toBe('run-idem-1');
    expect(onTriggerAgentTurn).toHaveBeenCalledTimes(1);

    // Different clientActionId returns 409 SURFACE_LOCKED with full self-healing snapshot.
    const duplicate = await executeUiSurfaceAction({
      surfaceId: 'surface_idempotent_form',
      envelope: {
        ...makeEnvelope({
          name: 'confirmRollout',
          surfaceId: 'surface_idempotent_form',
          sourceComponentId: 'submit_btn',
          context: { env: 'staging', percent: 20 },
        }),
        clientActionId: '22222222-2222-4222-8222-222222222222',
      },
      onTriggerAgentTurn,
      now: 7000,
    });
    expect(duplicate).toMatchObject({
      ok: false,
      code: 'SURFACE_LOCKED',
      status: 'submitted',
      surfaceSnapshot: {
        surfaceId: 'surface_idempotent_form',
        status: 'submitted',
        closeReason: null,
        lastSubmission: {
          sourceComponentId: 'submit_btn',
          summaryText: 'Rollout production at 50%',
        },
      },
    });
    expect(onTriggerAgentTurn).toHaveBeenCalledTimes(1);

    // Side-effect-free host_effect stays usable on a submitted surface.
    const hostEffectAfterSubmit = await executeUiSurfaceAction({
      surfaceId: 'surface_idempotent_form',
      envelope: makeEnvelope({
        name: 'openDoc',
        surfaceId: 'surface_idempotent_form',
        sourceComponentId: 'open_doc',
        context: {},
      }),
    });
    expect(hostEffectAfterSubmit).toMatchObject({
      ok: true,
      status: 'submitted',
      effects: [{ kind: 'open_product', locator: { kind: 'note', id: 'note-doc' } }],
    });
  });

  it('supersedes only opt-in supersedeOnUserMessage surfaces or explicit replacements while keeping normal forms active', async () => {
    setupDb();

    persistA2uiSurface({
      surfaceId: 'surf_normal_form',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Release Form',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surf_normal_form', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      actionBindings: {
        submitForm: { kind: 'agent_turn', intent: 'submit_form', lockOnSubmit: true },
      },
      fallbackMarkdown: 'Release Form',
    });

    persistA2uiSurface({
      surfaceId: 'surf_ephemeral_confirm',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Quick Confirm',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surf_ephemeral_confirm', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      actionBindings: {
        confirmNow: {
          kind: 'agent_turn',
          intent: 'confirm_now',
          lockOnSubmit: true,
          supersedeOnUserMessage: true,
        },
        openDoc: { kind: 'host_effect', effect: { kind: 'open_product', locator: { kind: 'note', id: 'n-1' } } },
      },
      fallbackMarkdown: 'Quick Confirm',
    });

    const superseded = supersedeOptInAgentTurnSurfacesForTranscript('conv-1', 'tr-1', 9000);
    expect(superseded.map((s) => s.surfaceId)).toEqual(['surf_ephemeral_confirm']);
    expect(getUiSurface('surf_ephemeral_confirm')).toMatchObject({
      status: 'closed',
      closeReason: 'superseded',
    });
    // Ordinary form remains active so user can ask follow-up questions before submitting.
    expect(getUiSurface('surf_normal_form')).toMatchObject({
      status: 'active',
      closeReason: null,
    });

    // Side-effect-free host_effect stays usable on a superseded card.
    const hostOnSuperseded = await executeUiSurfaceAction({
      surfaceId: 'surf_ephemeral_confirm',
      envelope: makeEnvelope({
        name: 'openDoc',
        surfaceId: 'surf_ephemeral_confirm',
        sourceComponentId: 'btn_doc',
        context: {},
      }),
    });
    expect(hostOnSuperseded).toMatchObject({
      ok: true,
      status: 'closed',
      closeReason: 'superseded',
    });

    // Explicit replacement supersedes a normal form cleanly.
    const replaced = supersedeUiSurface('surf_normal_form', 'conv-1', 9500);
    expect(replaced).toMatchObject({
      surfaceId: 'surf_normal_form',
      status: 'closed',
      closeReason: 'superseded',
    });
  });
});
