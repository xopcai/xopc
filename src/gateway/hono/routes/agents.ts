import {
  agentAvatarPutBodySchema,
  agentDeleteQuerySchema,
  agentProfileFilePutBodySchema,
  agentRuntimeModelsQuerySchema,
  externalRuntimeAuthRespondBodySchema,
  externalRuntimeAuthStartEnvelopeSchema,
  externalRuntimeExecutionEnvelopeSchema,
  externalRuntimesListQuerySchema,
  quickSetupExternalRuntimesBodySchema,
} from '@xopcai/gateway-contract';
import type { Hono } from 'hono';
import { z } from 'zod';
import { isCloudCellMode } from '../../security/cloud-edge-assertion.js';
import { cloudCellUnavailableResponse, rejectInCloudCell } from '../../security/cloud-cell-guard.js';

import {
  AgentEntrySchema,
  AgentModelsOverrideSchema,
  AgentProfileSchema,
  ExternalAgentExecutionSchema,
  RuntimePolicySchema,
  SkillOverrideSchema,
  ToolPoliciesSchema,
  type AgentEntry,
} from '../../../agent-config/index.js';
import {
  cancelExternalRuntimeAuthFlow,
  detectAllExternalAgentRuntimesFast,
  getExternalAgent,
  getExternalRuntimeAuthFlow,
  logoutExternalAgentRuntime,
  probeAllExternalAgentRuntimesCached,
  probeExternalAgentRuntime,
  resolveExternalRuntimeModelsPayload,
  respondExternalRuntimeAuthFlow,
  startExternalRuntimeAuth,
} from '../../../agent/external/index.js';
import { normalizeAgentId } from '../../../agent/agent-scope.js';
import {
  createGatewayAgent,
  deleteAgentAvatarFile,
  deleteGatewayAgent,
  getGatewayAgentEffectiveConfig,
  listAgentProfileFiles,
  listGatewayAgents,
  quickSetupExternalGatewayAgents,
  readAgentAvatarFile,
  readAgentProfileFile,
  resolveAgentAvatarImage,
  updateGatewayAgent,
  writeAgentAvatarFromBase64,
  writeAgentProfileFile,
  type CreateAgentBody,
} from '../../agents-admin.js';
import { defineGatewayRoute } from './define-route.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const BUNDLE_ID = 'agents';

const RawJsonRecordSchema = z
  .unknown()
  .refine(
    (raw): raw is Record<string, unknown> =>
      raw !== null && typeof raw === 'object' && !Array.isArray(raw),
    'each agent must be an object',
  );

function isParseError(value: unknown): value is { error: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'error' in value &&
    typeof (value as { error: string }).error === 'string'
  );
}

function parseCreateAgentBody(body: Record<string, unknown>): CreateAgentBody | { error: string } {
  const allowedKeys = new Set(['id', 'workspace', 'profile', 'specialistProfile', 'execution']);
  const unknownKey = Object.keys(body).find((key) => !allowedKeys.has(key));
  if (unknownKey) return { error: `unknown create-agent field "${unknownKey}"` };
  const workspace = typeof body.workspace === 'string' ? body.workspace : undefined;
  const profile = AgentProfileSchema.safeParse(body.profile);
  if (!profile.success) return { error: `profile ${profile.error.issues[0]?.message ?? 'is required'}` };
  const specialist = AgentEntrySchema.shape.specialistProfile.safeParse(body.specialistProfile);
  if (!specialist.success) return { error: `specialistProfile ${specialist.error.issues[0]?.message ?? 'is invalid'}` };
  const execution = AgentEntrySchema.shape.execution.safeParse(body.execution);
  if (!execution.success) return { error: 'Invalid Agent execution type' };
  const id = typeof body.id === 'string' ? body.id : undefined;
  return {
    workspace,
    profile: profile.data,
    ...(specialist.data ? { specialistProfile: specialist.data } : {}),
    ...(execution.data ? { execution: execution.data } : {}),
    ...(id !== undefined ? { id } : {}),
  };
}

type PatchModels = import('../../../agent-config/index.js').AgentModelsOverride;

function parsePatchModels(raw: unknown): PatchModels | null | undefined | { error: string } {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === null) {
    return null;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'models must be an object or null' };
  }
  const parsed = AgentModelsOverrideSchema.safeParse(raw);
  return parsed.success ? parsed.data : { error: `models ${parsed.error.issues[0]?.message ?? 'is invalid'}` };
}

export function registerAgentsRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service, strictRateLimitMiddleware } = deps;

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/agents',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const locale = c.req.query('locale') || c.req.header('Accept-Language')?.split(',')[0]?.trim();
      const payload = await listGatewayAgents({ locale });
      return c.json({ ok: true, payload });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/agents',
    bundleId: BUNDLE_ID,
    middleware: strictRateLimitMiddleware,
    bodySchema: RawJsonRecordSchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const parsed = parseCreateAgentBody(body);
      if ('error' in parsed) {
        return c.json({ ok: false, error: { message: parsed.error } }, 400);
      }
      if (isCloudCellMode() && parsed.execution) {
        return cloudCellUnavailableResponse(c, 'External coding agent runtimes');
      }
      const prep = await createGatewayAgent(parsed);
      if (prep.ok === false) {
        return c.json({ ok: false, error: { message: prep.error } }, prep.status ?? 400);
      }
      const { agentId } = prep.data;
      service.refreshAgentCatalog();
      const locale = c.req.query('locale') || c.req.header('Accept-Language')?.split(',')[0]?.trim();
      const agentsPayload = await listGatewayAgents({ locale });
      return c.json({
        ok: true,
        payload: {
          agentId,
          agents: agentsPayload,
        },
      });
    },
  });

  authenticated.use('/api/agents/external-runtimes', rejectInCloudCell('External coding agent runtimes'));
  authenticated.use('/api/agents/external-runtimes/*', rejectInCloudCell('External coding agent runtimes'));

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/agents/external-runtimes',
    bundleId: BUNDLE_ID,
    querySchema: externalRuntimesListQuerySchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, query }) => {
      if (query.mode === 'fast') {
        const runtimes = detectAllExternalAgentRuntimesFast();
        return c.json({ ok: true, payload: { mode: 'fast', runtimes } });
      }
      const runtimes = await probeAllExternalAgentRuntimesCached({
        forceRefresh: query.refresh,
        timeoutMs: query.timeoutMs,
      });
      return c.json({ ok: true, payload: { mode: 'full', runtimes } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/agents/external-runtimes/quick-setup',
    bundleId: BUNDLE_ID,
    middleware: strictRateLimitMiddleware,
    bodySchema: quickSetupExternalRuntimesBodySchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const results = await quickSetupExternalGatewayAgents(body.items);
      service.refreshAgentCatalog();
      const locale = c.req.query('locale') || c.req.header('Accept-Language')?.split(',')[0]?.trim();
      const agents = await listGatewayAgents({ locale });
      return c.json({ ok: true, payload: { results, agents } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/agents/external-runtimes/probe',
    bundleId: BUNDLE_ID,
    middleware: strictRateLimitMiddleware,
    bodySchema: externalRuntimeExecutionEnvelopeSchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const parsed = ExternalAgentExecutionSchema.safeParse(body.execution);
      if (!parsed.success) {
        return c.json({ ok: false, error: { message: 'Invalid external runtime configuration' } }, 400);
      }
      const result = await probeExternalAgentRuntime(parsed.data);
      return c.json({ ok: true, payload: { runtime: result } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/agents/external-runtimes/auth/start',
    bundleId: BUNDLE_ID,
    middleware: strictRateLimitMiddleware,
    bodySchema: externalRuntimeAuthStartEnvelopeSchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const parsed = ExternalAgentExecutionSchema.safeParse(body.execution);
      if (!parsed.success) {
        return c.json({ ok: false, error: { message: 'Invalid external runtime configuration' } }, 400);
      }
      const flow = await startExternalRuntimeAuth({
        execution: parsed.data,
        mode: body.mode,
        apiKey: body.apiKey,
      });
      return c.json({ ok: true, payload: { flow } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/agents/external-runtimes/auth/:flowId',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const flowId = c.req.param('flowId')?.trim() ?? '';
      const flow = getExternalRuntimeAuthFlow(flowId);
      if (!flow) {
        return c.json({ ok: false, error: { message: 'Sign-in session not found or expired' } }, 404);
      }
      return c.json({ ok: true, payload: { flow } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/agents/external-runtimes/auth/:flowId/respond',
    bundleId: BUNDLE_ID,
    middleware: strictRateLimitMiddleware,
    bodySchema: externalRuntimeAuthRespondBodySchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const flowId = c.req.param('flowId')?.trim() ?? '';
      try {
        const flow = await respondExternalRuntimeAuthFlow(flowId, body.value);
        return c.json({ ok: true, payload: { flow } });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return c.json({ ok: false, error: { message } }, 400);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/agents/external-runtimes/auth/:flowId/cancel',
    bundleId: BUNDLE_ID,
    middleware: strictRateLimitMiddleware,
    handler: async ({ c }) => {
      const flowId = c.req.param('flowId')?.trim() ?? '';
      const flow = await cancelExternalRuntimeAuthFlow(flowId);
      if (!flow) {
        return c.json({ ok: false, error: { message: 'Sign-in session not found or expired' } }, 404);
      }
      return c.json({ ok: true, payload: { flow } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/agents/external-runtimes/auth/logout',
    bundleId: BUNDLE_ID,
    middleware: strictRateLimitMiddleware,
    bodySchema: externalRuntimeExecutionEnvelopeSchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const parsed = ExternalAgentExecutionSchema.safeParse(body.execution);
      if (!parsed.success) {
        return c.json({ ok: false, error: { message: 'Invalid external runtime configuration' } }, 400);
      }
      const runtime = await logoutExternalAgentRuntime(parsed.data);
      return c.json({ ok: true, payload: { runtime } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/agents/:id/runtime-models',
    bundleId: BUNDLE_ID,
    querySchema: agentRuntimeModelsQuerySchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, query }) => {
      if (isCloudCellMode()) {
        return cloudCellUnavailableResponse(c, 'External coding agent runtimes');
      }
      const id = normalizeAgentId(c.req.param('id') ?? '');
      const externalAgent = getExternalAgent(id);
      if (!externalAgent) {
        return c.json({ ok: false, error: { message: `External runtime agent "${id}" not found` } }, 404);
      }
      const payload = await resolveExternalRuntimeModelsPayload(externalAgent.execution, query.refresh);
      return c.json({ ok: true, payload });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/agents/:id/effective-config',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const id = normalizeAgentId(c.req.param('id') ?? '');
      const res = getGatewayAgentEffectiveConfig(id);
      if (res.ok === false) {
        return c.json({ ok: false, error: { message: res.error } }, res.status ?? 400);
      }
      return c.json({ ok: true, payload: res.data });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'patch',
    path: '/api/agents/:id',
    bundleId: BUNDLE_ID,
    middleware: strictRateLimitMiddleware,
    bodySchema: RawJsonRecordSchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const id = normalizeAgentId(c.req.param('id') ?? '');
      const allowedPatchKeys = new Set([
        'workspace',
        'specialistProfile',
        'expectedRevision',
        'profile',
        'execution',
        'models',
        'skills',
        'tools',
        'toolAllowlist',
        'runtime',
        'setDefault',
      ]);
      const unknownPatchKey = Object.keys(body).find((key) => !allowedPatchKeys.has(key));
      if (unknownPatchKey) {
        return c.json({ ok: false, error: { message: `unknown agent field "${unknownPatchKey}"` } }, 400);
      }
      if (body.expectedRevision !== undefined && (!Number.isInteger(body.expectedRevision) || Number(body.expectedRevision) < 1)) {
        return c.json({ ok: false, error: { message: 'expectedRevision must be a positive integer' } }, 400);
      }
      const specialistPatch = body.specialistProfile === null ? null
        : Object.hasOwn(body, 'specialistProfile') ? AgentEntrySchema.shape.specialistProfile.safeParse(body.specialistProfile) : undefined;
      if (specialistPatch && !specialistPatch.success) {
        return c.json({ ok: false, error: { message: `specialistProfile ${specialistPatch.error.issues[0]?.message ?? 'is invalid'}` } }, 400);
      }
      const skillsPatch = body.skills === null ? null : Object.hasOwn(body, 'skills') ? SkillOverrideSchema.safeParse(body.skills) : undefined;
      if (skillsPatch && skillsPatch !== null && !skillsPatch.success) {
        return c.json({ ok: false, error: { message: `skills ${skillsPatch.error.issues[0]?.message ?? 'is invalid'}` } }, 400);
      }
      let toolsPatch: AgentEntry['tools'] | null | undefined;
      if (Object.hasOwn(body, 'tools')) {
        if (body.tools === null) {
          toolsPatch = null;
        } else if (typeof body.tools === 'object' && !Array.isArray(body.tools)) {
          const parsedTools = ToolPoliciesSchema.safeParse(body.tools);
          if (!parsedTools.success) {
            return c.json({ ok: false, error: { message: `tools ${parsedTools.error.issues[0]?.message ?? 'is invalid'}` } }, 400);
          }
          toolsPatch = parsedTools.data;
        } else {
          return c.json({ ok: false, error: { message: 'tools must be an object or null' } }, 400);
        }
      }
      const toolAllowlistPatch = body.toolAllowlist === null
        ? null
        : Object.hasOwn(body, 'toolAllowlist')
          ? AgentEntrySchema.shape.toolAllowlist.safeParse(body.toolAllowlist)
          : undefined;
      if (toolAllowlistPatch && toolAllowlistPatch !== null && !toolAllowlistPatch.success) {
        return c.json({ ok: false, error: { message: `toolAllowlist ${toolAllowlistPatch.error.issues[0]?.message ?? 'is invalid'}` } }, 400);
      }
      const modelsPatch = Object.hasOwn(body, 'models') ? parsePatchModels(body.models) : undefined;
      if (isParseError(modelsPatch)) {
        return c.json({ ok: false, error: { message: modelsPatch.error } }, 400);
      }
      const profilePatch = body.profile === null
        ? null
        : Object.hasOwn(body, 'profile')
          ? AgentProfileSchema.safeParse(body.profile)
          : undefined;
      if (profilePatch && profilePatch !== null && !profilePatch.success) {
        return c.json({ ok: false, error: { message: `profile ${profilePatch.error.issues[0]?.message ?? 'is invalid'}` } }, 400);
      }
      if (isCloudCellMode() && Object.hasOwn(body, 'execution')) {
        return cloudCellUnavailableResponse(c, 'External coding agent runtimes');
      }
      const executionPatch = Object.hasOwn(body, 'execution')
        ? ExternalAgentExecutionSchema.safeParse(body.execution)
        : undefined;
      if (executionPatch && !executionPatch.success) {
        return c.json({ ok: false, error: { message: `execution ${executionPatch.error.issues[0]?.message ?? 'is invalid'}` } }, 400);
      }

      const runtimePatch = body.runtime === null
        ? null
        : Object.hasOwn(body, 'runtime')
          ? RuntimePolicySchema.safeParse(body.runtime)
          : undefined;
      if (runtimePatch && runtimePatch !== null && !runtimePatch.success) {
        return c.json({ ok: false, error: { message: `runtime ${runtimePatch.error.issues[0]?.message ?? 'is invalid'}` } }, 400);
      }
      let workspacePatch: string | null | undefined;
      if (Object.hasOwn(body, 'workspace')) {
        if (body.workspace === null) {
          workspacePatch = null;
        } else if (typeof body.workspace === 'string') {
          workspacePatch = body.workspace;
        } else {
          return c.json({ ok: false, error: { message: 'workspace must be a string or null' } }, 400);
        }
      }

      const prep = await updateGatewayAgent(id, {
        expectedRevision: body.expectedRevision as number | undefined,
        ...(specialistPatch !== undefined ? { specialistProfile: specialistPatch === null ? null : specialistPatch.data } : {}),
        ...(workspacePatch !== undefined ? { workspace: workspacePatch } : {}),
        ...(profilePatch !== undefined ? { profile: profilePatch === null ? null : profilePatch.data } : {}),
        ...(executionPatch !== undefined ? { execution: executionPatch.data } : {}),
        ...(modelsPatch !== undefined ? { models: modelsPatch } : {}),
        setDefault: body.setDefault === true,
        ...(skillsPatch !== undefined ? { skills: skillsPatch === null ? null : skillsPatch.data } : {}),
        ...(toolsPatch !== undefined ? { tools: toolsPatch } : {}),
        ...(toolAllowlistPatch !== undefined ? { toolAllowlist: toolAllowlistPatch === null ? null : toolAllowlistPatch.data } : {}),
        ...(runtimePatch !== undefined ? { runtime: runtimePatch === null ? null : runtimePatch.data } : {}),
      });
      if (prep.ok === false) {
        return c.json({ ok: false, error: { message: prep.error } }, prep.status ?? 400);
      }
      service.refreshAgentCatalog();
      const locale = c.req.query('locale') || c.req.header('Accept-Language')?.split(',')[0]?.trim();
      const agentsPayload = await listGatewayAgents({ locale });
      return c.json({ ok: true, payload: agentsPayload });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/agents/:id',
    bundleId: BUNDLE_ID,
    middleware: strictRateLimitMiddleware,
    querySchema: agentDeleteQuerySchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, query }) => {
      const id = normalizeAgentId(c.req.param('id') ?? '');
      const prep = await deleteGatewayAgent(id, { purge: query.purge });
      if (prep.ok === false) {
        return c.json({ ok: false, error: { message: prep.error } }, prep.status ?? 400);
      }
      const { agentId } = prep.data;
      service.refreshAgentCatalog();
      const locale = query.locale || c.req.header('Accept-Language')?.split(',')[0]?.trim();
      const agentsPayload = await listGatewayAgents({ locale });
      return c.json({
        ok: true,
        payload: { agentId, purged: query.purge, agents: agentsPayload },
      });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/agents/:id/avatar',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const id = normalizeAgentId(c.req.param('id') ?? '');
      const res = c.req.query('resolve') === '1' ? await resolveAgentAvatarImage(id) : await readAgentAvatarFile(id);
      if (res.ok === false) {
        return c.json({ ok: false, error: { message: res.error } }, res.status ?? 400);
      }
      return new Response(res.data.buffer, {
        status: 200,
        headers: {
          'Content-Type': res.data.contentType,
          'Cache-Control': c.req.query('resolve') === '1' ? 'private, no-store' : 'private, max-age=3600',
        },
      });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'put',
    path: '/api/agents/:id/avatar',
    bundleId: BUNDLE_ID,
    middleware: strictRateLimitMiddleware,
    bodySchema: agentAvatarPutBodySchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const id = normalizeAgentId(c.req.param('id') ?? '');
      const res = await writeAgentAvatarFromBase64(id, body.base64, body.mimeType);
      if (res.ok === false) {
        return c.json({ ok: false, error: { message: res.error } }, res.status ?? 400);
      }
      service.emit('agent.avatar.updated', { agentId: res.data.agentId });
      return c.json({ ok: true, payload: { agentId: res.data.agentId } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/agents/:id/avatar',
    bundleId: BUNDLE_ID,
    middleware: strictRateLimitMiddleware,
    handler: async ({ c }) => {
      const id = normalizeAgentId(c.req.param('id') ?? '');
      const res = await deleteAgentAvatarFile(id);
      if (res.ok === false) {
        return c.json({ ok: false, error: { message: res.error } }, res.status ?? 400);
      }
      service.emit('agent.avatar.updated', { agentId: res.data.agentId });
      return c.json({ ok: true, payload: { agentId: res.data.agentId } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/agents/:id/files',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const id = normalizeAgentId(c.req.param('id') ?? '');
      const res = await listAgentProfileFiles(id);
      if (res.ok === false) {
        return c.json({ ok: false, error: { message: res.error } }, res.status ?? 400);
      }
      return c.json({ ok: true, payload: res.data });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/agents/:id/files/:name',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const id = normalizeAgentId(c.req.param('id') ?? '');
      const name = decodeURIComponent(c.req.param('name') ?? '');
      const res = await readAgentProfileFile(id, name);
      if (res.ok === false) {
        return c.json({ ok: false, error: { message: res.error } }, res.status ?? 400);
      }
      return c.json({ ok: true, payload: { agentId: res.data.agentId, name, content: res.data.content } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'put',
    path: '/api/agents/:id/files/:name',
    bundleId: BUNDLE_ID,
    middleware: strictRateLimitMiddleware,
    bodySchema: agentProfileFilePutBodySchema,
    errorFormat: 'legacy-error-object',
    handler: async ({ c, body }) => {
      const id = normalizeAgentId(c.req.param('id') ?? '');
      const name = decodeURIComponent(c.req.param('name') ?? '');
      const res = await writeAgentProfileFile(id, name, body.content);
      if (res.ok === false) {
        return c.json({ ok: false, error: { message: res.error } }, res.status ?? 400);
      }
      return c.json({ ok: true, payload: { agentId: res.data.agentId, name } });
    },
  });
}
