import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  A2UI_PROTOCOL_V09,
  A2UI_PROTOCOL_V1,
  A2UI_V09_BASIC_CATALOG_ID,
  A2UI_V1_BASIC_CATALOG_ID,
  type GatewayScope,
  type ProjectRecordSchema,
} from '@xopcai/gateway-contract';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';

import { closeXopcDatabase, openXopcDatabase } from '../../../../storage/sqlite/connection.js';
import { getSqliteDatabase } from '../../../../storage/sqlite/transaction.js';
import { listPendingHiddenContexts } from '../../../../storage/sqlite/hidden-context-repository.js';
import { appendUiSurfaceDataPatches, getUiSurface } from '../../../../storage/sqlite/ui-surface-repository.js';
import {
  buildProjectComparisonSurface,
  persistA2uiSurface,
} from '../../../../ui-surface/surface-service.js';
import { setGatewayPrincipal } from '../../../security/gateway-principal.js';
import type { GatewayService } from '../../../service.js';
import type { AuthenticatedRouteDeps } from '../deps.js';
import { registerUiSurfaceRoutes, type RegisterUiSurfaceRoutesOptions } from '../ui-surfaces.js';

type ProjectRecord = z.infer<typeof ProjectRecordSchema>;

const tempDirs: string[] = [];

function setupDb(): void {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-ui-surface-routes-'));
  tempDirs.push(dir);
  openXopcDatabase({ path: join(dir, 'xopc.db') });
  getSqliteDatabase().exec(`
    INSERT INTO sessions(conversation_id, agent_id, active_transcript_id, created_at, updated_at, last_accessed_at)
    VALUES ('conv-1', 'main', 'tr-1', 1000, 1000, 1000);
    INSERT INTO transcripts(transcript_id, conversation_id, created_at, cwd)
    VALUES ('tr-1', 'conv-1', 1000, '/workspace'),
           ('tr-2', 'conv-1', 2000, '/workspace');
  `);
}

function createApp(params: {
  scopes?: GatewayScope[];
  service?: Partial<GatewayService>;
  options?: RegisterUiSurfaceRoutesOptions;
} = {}): Hono {
  const app = new Hono();
  const scopes = params.scopes ?? ['workspace.read', 'workspace.write'];
  app.use('*', async (c, next) => {
    setGatewayPrincipal(c, {
      kind: 'owner',
      principalId: 'owner-1',
      scopes,
    });
    await next();
  });
  registerUiSurfaceRoutes(
    app,
    { service: (params.service ?? {}) as GatewayService } as AuthenticatedRouteDeps,
    params.options,
  );
  return app;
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

describe('ui-surfaces HTTP routes', () => {
  it('returns persisted surface state on GET and 404 when missing', async () => {
    setupDb();

    persistA2uiSurface({
      surfaceId: 'surf_get_1',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Inspect Panel',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surf_get_1', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      actionBindings: {
        inspectProject: {
          kind: 'direct_capability',
          capabilityId: 'xopc.projects.get',
          scopes: ['workspace.read'],
          syncToModel: 'none',
          requiresApproval: false,
        },
      },
      fallbackMarkdown: 'Inspect panel',
      now: 1000,
    });

    const app = createApp();

    const found = await app.request('/api/ui-surfaces/surf_get_1');
    expect(found.status).toBe(200);
    const body = await found.json();
    expect(body).toMatchObject({
      ok: true,
      surface: {
        surfaceId: 'surf_get_1',
        status: 'active',
        revision: 1,
        dataPatches: [],
        allowedActions: ['inspectProject'],
      },
    });
    // Server-side capability binding metadata should not leak over GET.
    expect(body.surface).not.toHaveProperty('actionBindings');

    const missing = await app.request('/api/ui-surfaces/missing_surface');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ ok: false, code: 'NOT_FOUND' });

    const invalid = await app.request('/api/ui-surfaces/bad%20id');
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
  });

  it('projects the saved spec and subsequent data updates for a v0.9 client', async () => {
    setupDb();
    const surfaceId = 'surf_harmony';
    persistA2uiSurface({
      surfaceId, conversationId: 'conv-1', transcriptId: 'tr-1', title: 'Native card',
      messagesV1: [{
        version: A2UI_PROTOCOL_V1,
        createSurface: { surfaceId, catalogId: A2UI_V1_BASIC_CATALOG_ID,
          components: [{ id: 'root', component: 'Text', text: { '@path': '/label' } }],
          dataModel: { label: 'Before' },
        },
      }],
      actionBindings: {}, fallbackMarkdown: 'Native card',
    });
    const update = { surfaceId, path: '/label', value: 'After' };
    appendUiSurfaceDataPatches({ surfaceId, patches: [{ version: A2UI_PROTOCOL_V1, updateDataModel: update }] });

    const response = await createApp().request(`/api/ui-surfaces/${surfaceId}?version=v0.9`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, surface: {
      surfaceId, conversationId: 'conv-1', title: 'Native card', preferredDisplayMode: 'inline',
      status: 'active', closeReason: null, fallbackMarkdown: 'Native card', lastSubmission: null, revision: 2,
      messagesV09: [
        { version: A2UI_PROTOCOL_V09, createSurface: { surfaceId, catalogId: A2UI_V09_BASIC_CATALOG_ID } },
        { version: A2UI_PROTOCOL_V09, updateComponents: { surfaceId,
          components: [{ id: 'root', component: 'Text', text: { path: '/label' } }] } },
        { version: A2UI_PROTOCOL_V09, updateDataModel: { surfaceId, path: '/', value: { label: 'Before' } } },
        { version: A2UI_PROTOCOL_V09, updateDataModel: update },
      ],
    } });
  });

  it('lists persisted surfaces for a conversation and filters by transcriptId', async () => {
    setupDb();

    persistA2uiSurface({
      surfaceId: 'surf_tr1',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Transcript 1 Surface',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surf_tr1', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      fallbackMarkdown: 'TR 1',
      now: 1000,
    });
    persistA2uiSurface({
      surfaceId: 'surf_tr2',
      conversationId: 'conv-1',
      transcriptId: 'tr-2',
      title: 'Transcript 2 Surface',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surf_tr2', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      fallbackMarkdown: 'TR 2',
      now: 2000,
    });

    const app = createApp();

    const allResp = await app.request('/api/conversations/conv-1/ui-surfaces');
    expect(allResp.status).toBe(200);
    const allBody = await allResp.json();
    expect(allBody.ok).toBe(true);
    expect(allBody.surfaces.map((s: { surfaceId: string }) => s.surfaceId)).toEqual(['surf_tr2', 'surf_tr1']);

    const filteredResp = await app.request('/api/conversations/conv-1/ui-surfaces?transcriptId=tr-1');
    expect(filteredResp.status).toBe(200);
    const filteredBody = await filteredResp.json();
    expect(filteredBody.surfaces.map((s: { surfaceId: string }) => s.surfaceId)).toEqual(['surf_tr1']);
  });

  it('executes direct_capability actions through createProductDispatcher and updates persisted patches and revision', async () => {
    setupDb();

    const alpha = sampleProject('proj-alpha', 'Alpha', 'Core roadmap');
    const beta = sampleProject('proj-beta', 'Beta', 'SDK refresh');

    buildProjectComparisonSurface([alpha, beta], 'conv-1', 'tr-1', {
      surfaceId: 'comparison_http_1',
      now: 1000,
    });

    const getWithDetails = vi.fn((id: string) => (id === 'proj-alpha' ? alpha : id === 'proj-beta' ? beta : undefined));
    const app = createApp({
      scopes: ['workspace.read'],
      service: {
        projects: {
          get: getWithDetails,
          getWithDetails,
        } as unknown as GatewayService['projects'],
      },
    });

    const actionRes = await app.request('/api/ui-surfaces/comparison_http_1/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        version: A2UI_PROTOCOL_V09,
        action: {
          name: 'inspectProject',
          surfaceId: 'comparison_http_1',
          sourceComponentId: 'inspect_0',
          timestamp: '2026-12-06T15:10:00.000Z',
          context: { projectId: 'proj-alpha' },
        },
      }),
    });

    expect(actionRes.status).toBe(200);
    const actionBody = await actionRes.json();
    expect(actionBody).toEqual({
      ok: true,
      surfaceId: 'comparison_http_1',
      status: 'active',
      revision: 2,
      messages: [
        {
          version: A2UI_PROTOCOL_V09,
          updateDataModel: {
            surfaceId: 'comparison_http_1',
            path: '/project_0/status',
            value: 'active · on track',
          },
        },
        {
          version: A2UI_PROTOCOL_V09,
          updateDataModel: {
            surfaceId: 'comparison_http_1',
            path: '/selection',
            value: 'Selected Alpha · active · on track · Core roadmap',
          },
        },
      ],
      effects: [],
    });
    expect(getWithDetails).toHaveBeenCalledWith('proj-alpha');

    // Persisted surface now exposes accumulated patches and revision 2.
    const reloaded = await app.request('/api/ui-surfaces/comparison_http_1');
    const reloadedBody = await reloaded.json();
    expect(reloadedBody.surface.revision).toBe(2);
    expect(reloadedBody.surface.dataPatches).toHaveLength(2);
  });

  it('maps 400, 403, 404, 409, and 500 errors cleanly on POST /api/ui-surfaces/:surfaceId/actions', async () => {
    setupDb();

    persistA2uiSurface({
      surfaceId: 'surf_errors_1',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Error Matrix',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surf_errors_1', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      actionBindings: {
        needsApproval: {
          kind: 'direct_capability',
          capabilityId: 'xopc.projects.get',
          scopes: ['workspace.read'],
          syncToModel: 'none',
          requiresApproval: true,
        },
        submitAndLock: {
          kind: 'agent_turn',
          intent: 'finish_form',
          lockOnSubmit: true,
        },
        openSettings: {
          kind: 'host_effect',
          effect: { kind: 'open_product', locator: { kind: 'settings', id: 'general' } },
        },
        crashAction: {
          kind: 'direct_capability',
          capabilityId: 'xopc.projects.get',
          scopes: ['workspace.read'],
          syncToModel: 'none',
          requiresApproval: false,
        },
      },
      fallbackMarkdown: 'Error test',
    });

    const app = createApp({
      scopes: ['workspace.read'],
      service: {
        projects: {
          getWithDetails: () => {
            throw new Error('database boom');
          },
        } as unknown as GatewayService['projects'],
      },
      options: { onTriggerAgentTurn: async ({ commitAcceptedAction }) => {
        commitAcceptedAction();
        return { accepted: true, runId: 'run-77' };
      } },
    });

    const postAction = (surfaceId: string, body: unknown) =>
      app.request(`/api/ui-surfaces/${surfaceId}/actions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    // 400: invalid envelope
    expect((await postAction('surf_errors_1', { bad: true })).status).toBe(400);

    // 400: route surfaceId mismatch
    expect((await postAction('surf_errors_1', {
      version: A2UI_PROTOCOL_V1,
      action: {
        name: 'openSettings',
        surfaceId: 'other_surface',
        sourceComponentId: 'btn',
        timestamp: '2026-12-06T15:10:00.000Z',
        context: {},
      },
    })).status).toBe(400);

    // 404: unknown surface
    expect((await postAction('nonexistent_1', {
      version: A2UI_PROTOCOL_V1,
      action: {
        name: 'openSettings',
        surfaceId: 'nonexistent_1',
        sourceComponentId: 'btn',
        timestamp: '2026-12-06T15:10:00.000Z',
        context: {},
      },
    })).status).toBe(404);

    // 403: unbound action
    const unbound = await postAction('surf_errors_1', {
      version: A2UI_PROTOCOL_V1,
      action: {
        name: 'unboundAction',
        surfaceId: 'surf_errors_1',
        sourceComponentId: 'btn',
        timestamp: '2026-12-06T15:10:00.000Z',
        context: {},
      },
    });
    expect(unbound.status).toBe(403);
    expect(await unbound.json()).toMatchObject({ ok: false, code: 'ACTION_NOT_ALLOWED' });

    // 403: requiresApproval returns open_permission_review effect
    const approval = await postAction('surf_errors_1', {
      version: A2UI_PROTOCOL_V1,
      action: {
        name: 'needsApproval',
        surfaceId: 'surf_errors_1',
        sourceComponentId: 'btn',
        timestamp: '2026-12-06T15:10:00.000Z',
        context: { id: 'p-1' },
      },
    });
    expect(approval.status).toBe(403);
    expect(await approval.json()).toMatchObject({
      ok: false,
      code: 'APPROVAL_REQUIRED',
      effects: [{ kind: 'open_permission_review' }],
    });

    // 500: unexpected internal error inside capability
    const crash = await postAction('surf_errors_1', {
      version: A2UI_PROTOCOL_V1,
      action: {
        name: 'crashAction',
        surfaceId: 'surf_errors_1',
        sourceComponentId: 'btn',
        timestamp: '2026-12-06T15:10:00.000Z',
        context: { id: 'p-1' },
      },
    });
    expect(crash.status).toBe(500);
    expect(await crash.json()).toMatchObject({ ok: false, code: 'INTERNAL' });

    // 200: host_effect succeeds
    const hostEffect = await postAction('surf_errors_1', {
      version: A2UI_PROTOCOL_V1,
      action: {
        name: 'openSettings',
        surfaceId: 'surf_errors_1',
        sourceComponentId: 'btn',
        timestamp: '2026-12-06T15:10:00.000Z',
        context: {},
      },
    });
    expect(hostEffect.status).toBe(200);
    expect(await hostEffect.json()).toMatchObject({
      ok: true,
      effects: [{ kind: 'open_product', locator: { kind: 'settings', id: 'general' } }],
    });

    // 200: agent_turn submits and locks, then 409 on replay
    const submitted = await postAction('surf_errors_1', {
      version: A2UI_PROTOCOL_V1,
      action: {
        name: 'submitAndLock',
        surfaceId: 'surf_errors_1',
        sourceComponentId: 'btn',
        timestamp: '2026-12-06T15:10:00.000Z',
        context: { answer: 'yes' },
      },
    });
    expect(submitted.status).toBe(200);
    expect(await submitted.json()).toMatchObject({
      ok: true,
      status: 'submitted',
      triggeredRunId: 'run-77',
    });

    // 409: re-submitting submitAndLock after submission returns SURFACE_LOCKED with snapshot
    const locked = await postAction('surf_errors_1', {
      version: A2UI_PROTOCOL_V1,
      action: {
        name: 'submitAndLock',
        surfaceId: 'surf_errors_1',
        sourceComponentId: 'btn',
        timestamp: '2026-12-06T15:10:00.000Z',
        context: { answer: 'no' },
      },
    });
    expect(locked.status).toBe(409);
    expect(await locked.json()).toMatchObject({
      ok: false,
      code: 'SURFACE_LOCKED',
      status: 'submitted',
      surfaceSnapshot: {
        surfaceId: 'surf_errors_1',
        status: 'submitted',
        closeReason: null,
      },
    });

    // 200: side-effect-free host_effect stays usable on a submitted surface
    const hostEffectAfterSubmit = await postAction('surf_errors_1', {
      version: A2UI_PROTOCOL_V1,
      action: {
        name: 'openSettings',
        surfaceId: 'surf_errors_1',
        sourceComponentId: 'btn',
        timestamp: '2026-12-06T15:10:00.000Z',
        context: {},
      },
    });
    expect(hostEffectAfterSubmit.status).toBe(200);

    // GET exposes lastSubmission, closeReason, and safe actionDescriptors without leaking scopes/capabilityId
    const hydratedRes = await app.request('/api/ui-surfaces/surf_errors_1');
    expect(hydratedRes.status).toBe(200);
    const hydratedBody = (await hydratedRes.json()) as { ok: true; surface: Record<string, unknown> };
    expect(hydratedBody.surface.closeReason).toBeNull();
    expect(hydratedBody.surface.lastSubmission).toMatchObject({
      actionName: 'submitAndLock',
      sourceComponentId: 'btn',
      triggeredRunId: 'run-77',
    });
    expect(hydratedBody.surface.actionDescriptors).toEqual({
      needsApproval: { kind: 'direct_capability', submissionPolicy: 'repeatable' },
      crashAction: { kind: 'direct_capability', submissionPolicy: 'repeatable' },
      openSettings: { kind: 'host_effect', submissionPolicy: 'repeatable' },
      submitAndLock: { kind: 'agent_turn', submissionPolicy: 'once_per_surface' },
    });
  });

  it('automatically triggers a continuation turn via service.submitSessionInput for agent_turn bindings', async () => {
    setupDb();

    persistA2uiSurface({
      surfaceId: 'surf_auto_turn',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Deploy Confirmation',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surf_auto_turn', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      actionBindings: {
        confirmDeploy: {
          kind: 'agent_turn',
          intent: 'deploy_release',
          lockOnSubmit: true,
          summaryTemplate: 'Approved release {{version}}',
        },
      },
      fallbackMarkdown: 'Confirm deploy',
    });

    const submitSessionInput = vi.fn(async (input: { clientMessageId: string }, options: { commitWithInput: () => void }) => {
      options.commitWithInput();
      return {
      ok: true as const,
      effectiveDelivery: 'next' as const,
      state: {
        conversationId: 'conv-1',
        activeRunId: 'run-auto-1',
        control: { paused: false, phase: 'idle' as const, version: 1 },
        inputs: [
          {
            id: 'input-1',
            conversationId: 'conv-1',
            clientMessageId: input.clientMessageId,
            status: 'running' as const,
            runId: 'run-auto-1',
          },
        ],
      },
      };
    });

    const app = createApp({
      service: {
        submitSessionInput: submitSessionInput as unknown as GatewayService['submitSessionInput'],
      },
    });

    const res = await app.request('/api/ui-surfaces/surf_auto_turn/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        version: A2UI_PROTOCOL_V1,
        action: {
          name: 'confirmDeploy',
          surfaceId: 'surf_auto_turn',
          sourceComponentId: 'btn_confirm',
          timestamp: '2026-12-06T15:15:00.000Z',
          context: { version: 'v2.1.0' },
        },
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: true;
      status: string;
      hiddenContextId?: string;
      triggeredRunId?: string;
    };
    expect(body.ok).toBe(true);
    expect(body.status).toBe('submitted');
    expect(body.hiddenContextId).toBeTruthy();
    expect(body.triggeredRunId).toBe('run-auto-1');

    expect(submitSessionInput).toHaveBeenCalledTimes(1);
    expect(submitSessionInput).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-1',
        expectedTranscriptId: 'tr-1',
        delivery: 'next',
        origin: { type: 'system', source: 'ui_surface' },
        clientMessageId: `ui-surface:${body.hiddenContextId}`,
        content: expect.stringContaining('Approved release v2.1.0'),
      }),
      expect.objectContaining({ commitWithInput: expect.any(Function) }),
    );
  });

  it('does not leak an unrelated activeRunId when a continuation turn is queued behind another run', async () => {
    setupDb();

    persistA2uiSurface({
      surfaceId: 'surf_queued_turn',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Follow-up Form',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surf_queued_turn', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      actionBindings: {
        submit: { kind: 'agent_turn', intent: 'followup', lockOnSubmit: false },
      },
      fallbackMarkdown: 'Follow-up',
    });

    const submitSessionInput = vi.fn(async (input: { clientMessageId: string }, options: { commitWithInput: () => void }) => {
      options.commitWithInput();
      return {
      ok: true as const,
      effectiveDelivery: 'next' as const,
      state: {
        conversationId: 'conv-1',
        activeRunId: 'run-unrelated-99',
        control: { paused: false, phase: 'idle' as const, version: 1 },
        inputs: [
          {
            id: 'input-queued',
            conversationId: 'conv-1',
            clientMessageId: input.clientMessageId,
            status: 'queued' as const,
          },
        ],
      },
      };
    });

    const app = createApp({
      service: {
        submitSessionInput: submitSessionInput as unknown as GatewayService['submitSessionInput'],
      },
    });

    const res = await app.request('/api/ui-surfaces/surf_queued_turn/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        version: A2UI_PROTOCOL_V1,
        action: {
          name: 'submit',
          surfaceId: 'surf_queued_turn',
          sourceComponentId: 'btn',
          timestamp: '2026-12-06T15:16:00.000Z',
          context: { note: 'later' },
        },
      }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.hiddenContextId).toBeTruthy();
    expect(body.triggeredRunId).toBeUndefined();
    expect(body.continuation).toBe('queued');
  });

  it('leaves the form active and accepts a retry after the continuation queue rejects the first submission', async () => {
    setupDb();

    persistA2uiSurface({
      surfaceId: 'surf_rejected_turn',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      title: 'Preference Form',
      messagesV1: [
        { version: A2UI_PROTOCOL_V1, createSurface: { surfaceId: 'surf_rejected_turn', catalogId: A2UI_V1_BASIC_CATALOG_ID } },
      ],
      actionBindings: {
        save: { kind: 'agent_turn', intent: 'save_pref', lockOnSubmit: true },
      },
      fallbackMarkdown: 'Preference',
    });

    const submitSessionInput = vi.fn<GatewayService['submitSessionInput']>()
      .mockResolvedValueOnce({ ok: false, code: 'QUEUE_FULL' })
      .mockImplementationOnce(async (_input, options) => {
        options?.commitWithInput?.();
        return { ok: true, effectiveDelivery: 'next', state: {
          conversationId: 'conv-1', control: { paused: false, phase: 'idle', version: 1 }, inputs: [],
        } };
      });

    const app = createApp({
      service: {
        submitSessionInput,
      },
    });

    const submit = () => app.request('/api/ui-surfaces/surf_rejected_turn/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        version: A2UI_PROTOCOL_V1,
        action: {
          name: 'save',
          surfaceId: 'surf_rejected_turn',
          sourceComponentId: 'btn',
          timestamp: '2026-12-06T15:17:00.000Z',
          context: { mode: 'dark' },
        },
      }),
    });

    const rejected = await submit();
    expect(rejected.status).toBe(503);
    expect(await rejected.json()).toMatchObject({ ok: false, code: 'TURN_NOT_ACCEPTED' });
    expect(getUiSurface('surf_rejected_turn')).toMatchObject({ status: 'active', revision: 1 });
    expect(listPendingHiddenContexts('conv-1', 'tr-1')).toEqual([]);

    const retried = await submit();
    expect(retried.status).toBe(200);
    expect(await retried.json()).toMatchObject({ ok: true, status: 'submitted', continuation: 'queued' });
    expect(listPendingHiddenContexts('conv-1', 'tr-1')).toMatchObject([{ payload: { context: { mode: 'dark' } } }]);
  });
});
