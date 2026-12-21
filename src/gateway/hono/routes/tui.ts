import { stream } from 'hono/streaming';
import type { Hono } from 'hono';
import { z } from 'zod';

import { resumeChildRun } from '../../../agent/orchestration/child-run-resume.js';
import { manageTuiCapability, tuiManagementSchema } from '../../../tui/tui-management.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import { getExternalConversationAgent, hasActiveExternalTurn } from '../../../agent/external/index.js';
import { activeExternalTurnReplacements } from '../../../storage/sqlite/session-turn-replace-repository.js';
import { getSessionConfig } from '../../../storage/sqlite/config-repository.js';
import { listTuiCapabilities } from '../../../tui/tui-capabilities.js';
import { getChildRunMessages, steerChildRun, listChildRuns, getChildRun, stopChildRun } from '../../../agent/orchestration/child-run-monitor.js';
import { getSessionInteractionPolicy, setSessionInteractionPolicy, sessionInteractionPolicySchema } from '../../../agent/session/interaction-policy.js';
import type { Config } from '../../../config/schema.js';
import { resolveEffectiveAgentProfile } from '../../../config/agent-profile.js';
import { getDefaultAgentId } from '../../../routing/resolve-route.js';
import { getProjectForSession } from '../../../projects/workspace.js';
import { ProjectService } from '../../../projects/index.js';
import { effectiveWorkspacePathForSession, projectWorkspacePath } from '../../../session/session-workspace.js';
import { searchTuiHistory, resizeTuiJob, getTuiWorkspaceDiff, getTuiJob, listTuiJobs, stopTuiJob, writeTuiJob } from '../../../tui/backend-services.js';
import {
  appendTuiSideChatExchange,
  buildTuiSidePromptWithHistory,
  clearTuiSideChatHistory,
  getTuiSideChatHistory,
} from '../../../tui/side-chat-store.js';
import { getTuiCheckpointDiff, listTuiCheckpoints, rewindTuiSession } from '../../../tui/rewind-service.js';
import { collectTuiStartupResources } from '../../../tui/tui-startup-resources.js';
import type { AuthenticatedRouteDeps } from './deps.js';

export function registerTuiRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  authenticated.use('/api/tui/sessions/:id/*', async (c, next) => {
    if (!z.uuid().safeParse(c.req.param('id')).success) return c.json({ ok: false, error: 'Invalid conversation UUID' }, 400);
    await next();
  });
  authenticated.post('/api/tui/sessions/:id/search', async c => {
    const input = z.strictObject({ query: z.string().trim().min(1).max(1000) }).safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ ok: false, error: 'Invalid search query' }, 400);
    return c.json({ ok: true, payload: searchTuiHistory(c.req.param('id'), input.data.query) });
  });
  authenticated.get('/api/tui/sessions/:id/policy', (c) => c.json({ ok: true, payload: getSessionInteractionPolicy(c.req.param('id')) }));
  authenticated.post('/api/tui/sessions/:id/policy', deps.chatRateLimitMiddleware, async (c) => {
    const input = sessionInteractionPolicySchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ ok: false, error: 'Invalid session interaction policy' }, 400);
    try {
      return c.json({ ok: true, payload: setSessionInteractionPolicy(c.req.param('id'), input.data) });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 409);
    }
  });
  authenticated.get('/api/tui/sessions/:id/subagents', (c) => c.json({ ok: true, payload: listChildRuns(c.req.param('id')) }));
  authenticated.get('/api/tui/sessions/:id/subagents/:child', (c) => {
    try { return c.json({ ok: true, payload: getChildRun(c.req.param('id'), c.req.param('child')) }); }
    catch { return c.json({ ok: false, error: 'Subagent not found in this conversation' }, 404); }
  });
  authenticated.post('/api/tui/sessions/:id/subagents/:child/stop', deps.chatRateLimitMiddleware, (c) => {
    try {
      stopChildRun(c.req.param('id'), c.req.param('child'));
      return c.json({ ok: true, payload: null });
    } catch { return c.json({ ok: false, error: 'Subagent not found in this conversation' }, 404); }
  });
  authenticated.get('/api/tui/sessions/:id/subagents/:child/transcript', c => {
    try { return c.json({ ok: true, payload: JSON.stringify(getChildRunMessages(c.req.param('id'), c.req.param('child')), null, 2) }); }
    catch { return c.json({ ok: false, error: 'Child not found in this conversation' }, 404); }
  });
  for (const action of ['steer', 'resume'] as const) authenticated.post(`/api/tui/sessions/:id/subagents/:child/${action}`, deps.chatRateLimitMiddleware, async c => {
    const input = z.strictObject({ text: z.string().trim().min(1).max(32000) }).safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ ok: false, error: 'Invalid child input' }, 400);
    try {
      if (action === 'steer') await steerChildRun(c.req.param('id'), c.req.param('child'), input.data.text);
      else await resumeChildRun(c.req.param('id'), c.req.param('child'), input.data.text, deps.service.getConfig());
      return c.json({ ok: true, payload: null });
    } catch (error) { return c.json({ ok: false, error: String(error) }, 409); }
  });
  authenticated.get('/api/tui/sessions/:id/jobs', (c) => c.json({ ok: true, payload: listTuiJobs(c.req.param('id')) }));
  authenticated.get('/api/tui/sessions/:id/jobs/:job', (c) => {
    try { return c.json({ ok: true, payload: getTuiJob(c.req.param('id'), c.req.param('job')) }); }
    catch { return c.json({ ok: false, error: 'Background job not found in this conversation' }, 404); }
  });
  authenticated.post('/api/tui/sessions/:id/jobs/:job/stop', deps.chatRateLimitMiddleware, async (c) => {
    try {
      await stopTuiJob(c.req.param('id'), c.req.param('job'));
      return c.json({ ok: true, payload: null });
    } catch (error) { return c.json({ ok: false, error: String(error) }, 409); }
  });
  authenticated.post('/api/tui/sessions/:id/jobs/:job/resize', deps.chatRateLimitMiddleware, async c => {
    const input = z.strictObject({ cols: z.number().int().min(2).max(1000), rows: z.number().int().min(2).max(1000) }).safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ ok: false, error: 'Invalid terminal size' }, 400);
    try { resizeTuiJob(c.req.param('id'), c.req.param('job'), input.data.cols, input.data.rows); return c.json({ ok: true, payload: null }); }
    catch (error) { return c.json({ ok: false, error: String(error) }, 409); }
  });
  authenticated.post('/api/tui/sessions/:id/jobs/:job/stdin', deps.chatRateLimitMiddleware, async (c) => {
    const input = z.object({ text: z.string().max(65536) }).strict().safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ ok: false, error: 'Invalid background input' }, 400);
    try {
      writeTuiJob(c.req.param('id'), c.req.param('job'), input.data.text);
      return c.json({ ok: true, payload: null });
    } catch (error) { return c.json({ ok: false, error: String(error) }, 409); }
  });
  authenticated.post('/api/tui/sessions/:id/jobs/:job/terminal-ticket', deps.chatRateLimitMiddleware, (c) => {
    const principal = getGatewayPrincipal(c);
    if (!hasGatewayScope(principal.scopes, 'agents.run') && !hasGatewayScope(principal.scopes, 'workspace.write')) {
      return c.json({ ok: false, error: 'Terminal streaming requires agent or workspace execution access.' }, 403);
    }
    if (!deps.service.tuiTerminalWs) {
      return c.json({ ok: false, error: 'Terminal streaming WebSocket is unavailable' }, 501);
    }
    try {
      const payload = deps.service.tuiTerminalWs.issueTicket({
        conversationId: c.req.param('id'),
        jobId: c.req.param('job'),
        principalId: principal.principalId,
      });
      return c.json({ ok: true, payload });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = /not found/i.test(message) ? 404 : 409;
      return c.json({ ok: false, error: message }, status);
    }
  });
  authenticated.get('/api/tui/sessions/:id/side', (c) => {
    return c.json({ ok: true, payload: { messages: getTuiSideChatHistory(c.req.param('id')) } });
  });
  authenticated.delete('/api/tui/sessions/:id/side', deps.chatRateLimitMiddleware, (c) => {
    clearTuiSideChatHistory(c.req.param('id'));
    return c.json({ ok: true, payload: null });
  });
  authenticated.get('/api/tui/sessions/:id/checkpoints', async (c) => {
    const conversationId = c.req.param('id');
    const principal = getGatewayPrincipal(c);
    const canReadWorkspace = hasGatewayScope(principal.scopes, 'workspace.read');
    try {
      const workspace = canReadWorkspace
        ? effectiveWorkspacePathForSession(
            deps.service.getConfig(),
            conversationId,
            getSessionConfig(conversationId),
            getProjectForSession(conversationId),
          )
        : undefined;
      const payload = await listTuiCheckpoints(conversationId, workspace);
      return c.json({ ok: true, payload });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400);
    }
  });
  authenticated.get('/api/tui/sessions/:id/checkpoints/:turnId/diff', async (c) => {
    const conversationId = c.req.param('id');
    const turnId = c.req.param('turnId');
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'workspace.read')) {
      return c.json({ ok: false, error: 'Reading workspace checkpoints requires workspace access' }, 403);
    }
    try {
      const workspace = effectiveWorkspacePathForSession(
        deps.service.getConfig(),
        conversationId,
        getSessionConfig(conversationId),
        getProjectForSession(conversationId),
      );
      const payload = await getTuiCheckpointDiff(conversationId, workspace, turnId);
      return c.json({ ok: true, payload });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400);
    }
  });
  authenticated.post('/api/tui/sessions/:id/rewind', deps.chatRateLimitMiddleware, async (c) => {
    const conversationId = c.req.param('id');
    const parsed = z.strictObject({
      userRoundIndex: z.number().int().min(0),
      turnId: z.string().min(1).max(200).optional(),
      mode: z.enum(['both', 'conversation', 'workspace']),
    }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid rewind request' }, 400);
    const principal = getGatewayPrincipal(c);
    if (parsed.data.mode !== 'conversation' && !hasGatewayScope(principal.scopes, 'workspace.write')) {
      return c.json({ ok: false, error: 'Restoring workspace checkpoints requires workspace write access' }, 403);
    }
    if (parsed.data.mode !== 'workspace' && !hasGatewayScope(principal.scopes, 'sessions.write')) {
      return c.json({ ok: false, error: 'Rewinding conversation history requires session write access' }, 403);
    }
    if (
      activeExternalTurnReplacements.has(conversationId)
      || hasActiveExternalTurn(conversationId)
      || deps.service.getActiveWebchatRunId?.(conversationId)
      || deps.service.voiceRealtime?.hasConversation(conversationId)
    ) {
      return c.json({ ok: false, error: 'Stop the active run or voice call before rewinding this session.' }, 409);
    }
    if (parsed.data.mode !== 'workspace' && getExternalConversationAgent(conversationId)) {
      return c.json({ ok: false, error: 'Conversation rewind is unavailable for external agent sessions; restore workspace files only or start a new session.' }, 409);
    }
    try {
      const workspace = effectiveWorkspacePathForSession(
        deps.service.getConfig(),
        conversationId,
        getSessionConfig(conversationId),
        getProjectForSession(conversationId),
      );
      const payload = await rewindTuiSession({
        conversationId,
        workspace,
        sessionIndex: deps.service.sessionIndexInstance,
        evictSession: (id) => deps.service.agentService?.evictSessionAgent?.(id),
        userRoundIndex: parsed.data.userRoundIndex,
        turnId: parsed.data.turnId,
        mode: parsed.data.mode,
      });
      return c.json({ ok: true, payload });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = /conflict|active run/i.test(message) ? 409 : 400;
      return c.json({ ok: false, error: message }, status);
    }
  });
  authenticated.post('/api/tui/side', deps.chatRateLimitMiddleware, async c => {
    const body = z.strictObject({
      conversationId: z.string().uuid(),
      question: z.string().trim().min(1).max(64000),
      agentId: z.string().optional(),
      persist: z.boolean().optional(),
    }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ ok: false, error: 'Invalid side question' }, 400);
    const profile = body.data.agentId ? resolveEffectiveAgentProfile(body.data.agentId) : undefined;
    const shouldPersist = body.data.persist === true;
    const promptQuestion = shouldPersist
      ? buildTuiSidePromptWithHistory(getTuiSideChatHistory(body.data.conversationId), body.data.question)
      : body.data.question;
    c.header('Content-Type', 'application/x-ndjson'); c.header('Cache-Control', 'no-store');
    return stream(c, async output => {
      const controller = new AbortController(); output.onAbort(() => controller.abort());
      const result = await deps.service.sessions.btwQuery(body.data.conversationId, promptQuestion, {
        signal: controller.signal, onTextDelta: async delta => { await output.write(JSON.stringify({ delta }) + '\n'); },
        ...(profile ? { agentId: profile.agentId, modelRef: profile.primaryModelRef, includeSessionContext: false } : {}) });
      if (!controller.signal.aborted) {
        if (shouldPersist && !result.error && result.text) {
          appendTuiSideChatExchange(body.data.conversationId, body.data.question, result.text);
        }
        await output.write(JSON.stringify({ result }) + '\n');
      }
    });
  });
  authenticated.post('/api/tui/manage', deps.strictRateLimitMiddleware, async c => {
    const principal = getGatewayPrincipal(c);
    if (principal.kind !== 'owner' || !principal.scopes.includes('gateway.admin')) return c.json({ ok: false, error: 'Owner administration is required.' }, 403);
    const command = tuiManagementSchema.safeParse(await c.req.json().catch(() => null));
    if (!command.success) return c.json({ ok: false, error: 'Invalid capability action' }, 400);
    const conversationId = c.req.query('conversationId');
    const agentId = c.req.query('agentId');
    const projectId = c.req.query('projectId');
    try {
      const project = !conversationId && projectId ? new ProjectService().get(projectId) : null;
      if (projectId && !project) throw new Error('Project not found');
      const workspace = conversationId
        ? effectiveWorkspacePathForSession(deps.service.getConfig(), conversationId, getSessionConfig(conversationId), getProjectForSession(conversationId))
        : projectWorkspacePath(project) ?? resolveEffectiveAgentProfile(agentId || getDefaultAgentId()).resolvedWorkspacePath;
      return c.json({ ok: true, payload: await manageTuiCapability({ command: command.data, conversationId, config: deps.service.getConfig(), workspace, owner: principal.principalId }) });
    } catch (error) { return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400); }
  });
  authenticated.get('/api/tui/capabilities/:kind', (c) => {
    const kind = z.enum(['skills', 'mcp', 'plugins']).safeParse(c.req.param('kind'));
    if (!kind.success) return c.json({ ok: false, error: 'Unknown capability kind' }, 400);
    try {
      const conversationId = c.req.query('conversationId')?.trim();
      const agentId = c.req.query('agentId')?.trim();
      const projectId = c.req.query('projectId')?.trim();
      const project = !conversationId && projectId ? new ProjectService().get(projectId) : null;
      if (projectId && !project) throw new Error('Project not found');
      const workspace = conversationId
        ? effectiveWorkspacePathForSession(deps.service.getConfig(), conversationId, getSessionConfig(conversationId), getProjectForSession(conversationId))
        : projectWorkspacePath(project) ?? resolveEffectiveAgentProfile(agentId || getDefaultAgentId()).resolvedWorkspacePath;
      return c.json({ ok: true, payload: listTuiCapabilities({ config: deps.service.getConfig(), workspace,
        agentId, kind: kind.data }) });
    } catch (error) { return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400); }
  });
  authenticated.get('/api/tui/diff', async (c) => {
    try {
      const conversationId = c.req.query('conversationId')?.trim();
      const agentId = c.req.query('agentId')?.trim();
      const projectId = c.req.query('projectId')?.trim();
      const project = !conversationId && projectId ? new ProjectService().get(projectId) : null;
      if (projectId && !project) throw new Error('Project not found');
      const workspace = conversationId
        ? effectiveWorkspacePathForSession(deps.service.getConfig(), conversationId, getSessionConfig(conversationId), getProjectForSession(conversationId))
        : projectWorkspacePath(project) ?? resolveEffectiveAgentProfile(agentId || getDefaultAgentId()).resolvedWorkspacePath;
      return c.json({ ok: true, payload: await getTuiWorkspaceDiff(workspace) });
    } catch (error) { return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400); }
  });
  authenticated.get('/api/tui/startup-resources', (c) => {
    const conversationId = c.req.query('conversationId')?.trim() || undefined;
    const agentId = conversationId ? undefined : c.req.query('agentId')?.trim();
    const payload = collectTuiStartupResources(deps.service.currentConfig as Config, conversationId, { agentId });
    return c.json({ ok: true, payload });
  });
}
