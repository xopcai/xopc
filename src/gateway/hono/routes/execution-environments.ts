import { stat } from 'node:fs/promises';

import type { ProjectEnvironmentOptions } from '@xopcai/gateway-contract';
import type { Context, Hono } from 'hono';

import { evictEmbeddedSessionRunner } from '../../../agent/embedded/session-runner.js';
import {
  clearStaleExternalSessionBinding,
  disposePooledExternalSession,
} from '../../../agent/external/index.js';
import { resolveEffectiveAgentProfile } from '../../../config/agent-profile.js';
import { inspectGitRepository } from '../../../execution-environments/git.js';
import { LocalWorktreeManager } from '../../../execution-environments/local-worktree-manager.js';
import {
  ActiveEnvironmentRunsError,
  ManagedWorktreesExistError,
  SessionEnvironmentService,
} from '../../../execution-environments/session-environment-service.js';
import { ExecutionEnvironmentStore } from '../../../execution-environments/store.js';
import { ProjectWorkspaceInvalidError } from '../../../projects/project-service.js';
import { resolveProjectAgentId } from '../../../projects/project-agent.js';
import type { Project, ProjectExecutionMode } from '../../../projects/types.js';
import {
  ProjectWorkspaceConflictError,
  ProjectWorkspaceMissingError,
} from '../../../projects/workspace-project.js';
import type { AuthenticatedRouteDeps } from './deps.js';

function executionMode(value: unknown): ProjectExecutionMode | undefined {
  return value === 'local_checkout' || value === 'managed_worktree' ? value : undefined;
}

function errorResponse(error: unknown): { ok: false; error: string } {
  return { ok: false, error: error instanceof Error ? error.message : String(error) };
}

function relocateErrorResponse(c: Context, error: unknown): Response {
  if (error instanceof ProjectWorkspaceConflictError) {
    return c.json({ ok: false, code: 'workspace_already_bound', error: error.message, project: error.project }, 409);
  }
  if (error instanceof ProjectWorkspaceMissingError) {
    return c.json({ ok: false, code: 'workspace_root_missing', error: error.message, workspaceRoot: error.workspaceRoot }, 409);
  }
  if (error instanceof ManagedWorktreesExistError) {
    return c.json({ ok: false, code: 'managed_worktrees_exist', error: error.message }, 409);
  }
  if (error instanceof ActiveEnvironmentRunsError) {
    return c.json({ ok: false, code: 'active_session_runs', error: error.message }, 409);
  }
  if (error instanceof ProjectWorkspaceInvalidError) {
    return c.json({ ok: false, code: 'workspace_invalid', error: error.message }, 400);
  }
  return c.json(errorResponse(error), 409);
}

function enrichRelocatedProject(service: AuthenticatedRouteDeps['service'], project: Project): Project {
  const fixedRoot = project.workspaceRoot?.trim();
  const effectiveWorkspaceRoot = fixedRoot || (() => {
    try {
      const agentId = resolveProjectAgentId({
        config: service.currentConfig,
        projects: service.projects,
        projectId: project.id,
      });
      return resolveEffectiveAgentProfile(agentId).resolvedWorkspacePath;
    } catch {
      return undefined;
    }
  })();
  return {
    ...project,
    workspaceMode: fixedRoot ? 'fixed' : 'followAgent',
    effectiveWorkspaceRoot,
  };
}

async function invalidateSessionRuntimeCaches(
  service: AuthenticatedRouteDeps['service'],
  conversationIds: readonly string[],
  reason: string,
): Promise<void> {
  await Promise.all(conversationIds.map(async (conversationId) => {
    evictEmbeddedSessionRunner(conversationId, reason);
    await disposePooledExternalSession(conversationId, true).catch(() => {});
    service.emit?.('session.updated', { key: conversationId });
  }));
}

export function registerExecutionEnvironmentRoutes(
  authenticated: Hono,
  deps: AuthenticatedRouteDeps,
): void {
  const store = new ExecutionEnvironmentStore();
  const worktrees = new LocalWorktreeManager({ store });
  const sessions = new SessionEnvironmentService({ store, worktrees });

  authenticated.get('/api/projects/:projectId/environment-options', async (c) => {
    c.header('Cache-Control', 'no-store');
    const project = deps.service.projects.get(c.req.param('projectId'));
    if (!project) return c.json({ ok: false, error: 'Project not found' }, 404);
    const root = project.workspaceRoot?.trim();
    const options: ProjectEnvironmentOptions = {
      localAvailable: Boolean(root && await stat(root).then((entry) => entry.isDirectory()).catch(() => false)),
    };
    if (c.req.query('mode') === 'local_checkout') return c.json({ ok: true, options });
    if (!options.localAvailable) {
      options.worktreeUnavailableReason = 'workspace_unavailable';
    } else {
      try {
        const repository = await inspectGitRepository(root!);
        if (repository.dirty) options.worktreeUnavailableReason = 'uncommitted_changes';
      } catch {
        options.worktreeUnavailableReason = 'git_commit_required';
      }
    }
    return c.json({ ok: true, options });
  });

  authenticated.get('/api/projects/:projectId/environments', (c) => {
    const projectId = c.req.param('projectId');
    if (!deps.service.projects.get(projectId)) {
      return c.json({ ok: false, error: 'Project not found' }, 404);
    }
    return c.json({ ok: true, environments: store.list({ projectId, includeDeleted: c.req.query('includeDeleted') === 'true' }) });
  });

  authenticated.post('/api/projects/:projectId/workspace/relocate', async (c) => {
    const projectId = c.req.param('projectId');
    if (!deps.service.projects.get(projectId)) {
      return c.json({ ok: false, error: 'Project not found' }, 404);
    }
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    if (body.workspaceRoot !== null && body.workspaceRoot !== undefined && typeof body.workspaceRoot !== 'string') {
      return c.json({ ok: false, code: 'workspace_invalid', error: 'Invalid workspace root' }, 400);
    }
    if (body.expectedVersion !== undefined && (typeof body.expectedVersion !== 'number' || !Number.isInteger(body.expectedVersion))) {
      return c.json({ ok: false, error: 'Invalid expectedVersion' }, 400);
    }
    try {
      const result = await sessions.relocateProjectLocalCheckout({
        projectId,
        projects: deps.service.projects,
        workspaceRoot: typeof body.workspaceRoot === 'string' ? body.workspaceRoot : null,
        createWorkspaceRoot: body.createWorkspaceRoot === true,
        expectedVersion: typeof body.expectedVersion === 'number' ? body.expectedVersion : undefined,
        isConversationActive: (conversationId) => Boolean(deps.service.getActiveWebchatRunId?.(conversationId)),
      });
      await invalidateSessionRuntimeCaches(
        deps.service,
        [...result.reboundConversationIds, ...result.releasedConversationIds],
        'workspace_relocated',
      );
      return c.json({
        ok: true,
        project: enrichRelocatedProject(deps.service, result.project),
        ...(result.environment ? { environment: result.environment } : {}),
        reboundConversationIds: result.reboundConversationIds,
        releasedConversationIds: result.releasedConversationIds,
      });
    } catch (error) {
      return relocateErrorResponse(c, error);
    }
  });

  authenticated.get('/api/sessions/:conversationId/environment', (c) => {
    const environment = sessions.get(c.req.param('conversationId'));
    return environment
      ? c.json({ ok: true, environment })
      : c.json({ ok: false, error: 'Execution environment not found' }, 404);
  });

  authenticated.post('/api/sessions/:conversationId/environment', async (c) => {
    const conversationId = c.req.param('conversationId');
    if (deps.service.getActiveWebchatRunId(conversationId)) {
      return c.json({ ok: false, error: 'Stop the active session run before changing its environment' }, 409);
    }
    const session = await deps.service.sessions.getSession(conversationId);
    if (!session) return c.json({ ok: false, error: 'Session not found' }, 404);
    const projectId = session.projectId?.trim();
    const project = projectId ? deps.service.projects.get(projectId) : null;
    if (!project) return c.json({ ok: false, error: 'Session is not attached to a project' }, 409);
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const mode = body.mode === undefined ? undefined : executionMode(body.mode);
    if (body.mode !== undefined && !mode) return c.json({ ok: false, error: 'Invalid execution mode' }, 400);
    try {
      const environment = await sessions.attach({
        conversationId,
        project,
        mode,
        baseRef: typeof body.baseRef === 'string' ? body.baseRef : undefined,
      });
      return c.json({ ok: true, environment }, 201);
    } catch (error) {
      return c.json(errorResponse(error), 409);
    }
  });

  authenticated.delete('/api/sessions/:conversationId/environment', async (c) => {
    const conversationId = c.req.param('conversationId');
    if (deps.service.getActiveWebchatRunId(conversationId)) {
      return c.json({ ok: false, error: 'Stop the active session run before releasing its environment' }, 409);
    }
    try {
      const environment = await sessions.release(
        conversationId,
        c.req.query('keepManaged') !== 'true',
      );
      return c.json({ ok: true, environment });
    } catch (error) {
      return c.json(errorResponse(error), 409);
    }
  });

  authenticated.post('/api/sessions/:conversationId/environment/recover', async (c) => {
    const conversationId = c.req.param('conversationId');
    if (deps.service.getActiveWebchatRunId(conversationId)) {
      return c.json({ ok: false, code: 'active_session_runs', error: 'Stop the active session run before recovering its environment' }, 409);
    }
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const action = body.action;
    if (action !== 'relocate' && action !== 'release' && action !== 'reconcile') {
      return c.json({ ok: false, error: 'Invalid recovery action' }, 400);
    }

    if (action === 'release') {
      try {
        const environment = await sessions.release(conversationId, false);
        clearStaleExternalSessionBinding(conversationId);
        await invalidateSessionRuntimeCaches(deps.service, [conversationId], 'environment_released');
        return c.json({ ok: true, action, ...(environment ? { environment } : {}) });
      } catch (error) {
        return c.json(errorResponse(error), 409);
      }
    }

    const currentEnvironment = sessions.get(conversationId);
    if (action === 'reconcile') {
      if (!currentEnvironment || currentEnvironment.kind !== 'managed_worktree') {
        return c.json({ ok: false, error: 'Session is not bound to a managed worktree' }, 409);
      }
      try {
        const environment = await worktrees.reconcile(currentEnvironment.id);
        return c.json({ ok: true, action, environment });
      } catch (error) {
        return c.json(errorResponse(error), 409);
      }
    }

    if (body.workspaceRoot !== null && body.workspaceRoot !== undefined && typeof body.workspaceRoot !== 'string') {
      return c.json({ ok: false, code: 'workspace_invalid', error: 'Invalid workspace root' }, 400);
    }
    const session = deps.service.sessions?.getSession
      ? await deps.service.sessions.getSession(conversationId).catch(() => null)
      : null;
    const projectId = currentEnvironment?.projectId ?? session?.projectId?.trim();
    if (projectId && deps.service.projects?.get(projectId)) {
      try {
        const result = await sessions.relocateProjectLocalCheckout({
          projectId,
          projects: deps.service.projects,
          workspaceRoot: typeof body.workspaceRoot === 'string' ? body.workspaceRoot : null,
          createWorkspaceRoot: body.createWorkspaceRoot === true,
          isConversationActive: (id) => Boolean(deps.service.getActiveWebchatRunId?.(id)),
        });
        const affected = Array.from(new Set([conversationId, ...result.reboundConversationIds, ...result.releasedConversationIds]));
        await invalidateSessionRuntimeCaches(deps.service, affected, 'workspace_relocated');
        return c.json({
          ok: true,
          action,
          project: enrichRelocatedProject(deps.service, result.project),
          ...(result.environment ? { environment: result.environment } : {}),
          reboundConversationIds: result.reboundConversationIds,
          releasedConversationIds: result.releasedConversationIds,
        });
      } catch (error) {
        return relocateErrorResponse(c, error);
      }
    }

    const standaloneRoot = typeof body.workspaceRoot === 'string' ? body.workspaceRoot.trim() : '';
    if (!standaloneRoot) {
      return c.json({ ok: false, code: 'workspace_invalid', error: 'Workspace path is required' }, 400);
    }
    try {
      const environment = await sessions.relocateStandaloneLocalCheckout({
        conversationId,
        workspaceRoot: standaloneRoot,
        createWorkspaceRoot: body.createWorkspaceRoot === true,
      });
      await invalidateSessionRuntimeCaches(deps.service, [conversationId], 'workspace_relocated');
      return c.json({ ok: true, action, environment });
    } catch (error) {
      return relocateErrorResponse(c, error);
    }
  });

  authenticated.get('/api/execution-environments/:environmentId', async (c) => {
    const environment = store.get(c.req.param('environmentId'));
    if (!environment) return c.json({ ok: false, error: 'Execution environment not found' }, 404);
    const inspection = environment.kind === 'managed_worktree'
      ? await worktrees.inspect(environment.id).catch(() => undefined)
      : undefined;
    return c.json({ ok: true, environment, ...(inspection ? { inspection } : {}) });
  });

  authenticated.post('/api/execution-environments/:environmentId/reconcile', async (c) => {
    try {
      const environment = await worktrees.reconcile(c.req.param('environmentId'));
      return c.json({ ok: true, environment });
    } catch (error) {
      return c.json(errorResponse(error), 409);
    }
  });

  authenticated.delete('/api/execution-environments/:environmentId', async (c) => {
    try {
      const environment = await worktrees.remove(c.req.param('environmentId'));
      return c.json({ ok: true, environment });
    } catch (error) {
      return c.json(errorResponse(error), 409);
    }
  });
}
