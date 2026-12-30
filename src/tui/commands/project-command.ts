import { loadConfig, resolveConfigPath } from '../../config/index.js';
import {
  inferSuggestedProjectDefaultAgentId,
  isValidProjectAgentId,
  normalizeProjectAgentId,
  ProjectService,
  type ProjectStatus,
} from '../../projects/index.js';
import {
  closeXopcDatabase,
  getSessionMetadata,
  isXopcDatabaseOpen,
  openXopcDatabase,
} from '../../storage/sqlite/index.js';
import { TaskRepository } from '../../tasks/index.js';
import type { TuiBackend, TuiProjectSummary } from '../tui-backend.js';
import type { TuiState } from '../tui-types.js';

function withLocalProjects<T>(fn: (projects: ProjectService) => T): T {
  const wasOpen = isXopcDatabaseOpen();
  if (!wasOpen) openXopcDatabase();
  try {
    return fn(new ProjectService());
  } finally {
    if (!wasOpen) closeXopcDatabase();
  }
}

function parseTuiProjectStatus(raw: string | undefined): ProjectStatus | undefined {
  return raw === 'active' || raw === 'paused' || raw === 'archived' ? raw : undefined;
}

export function parseProjectNewArgs(parts: string[]): {
  name: string;
  workspaceRoot?: string;
  projectKind?: string;
  agentId?: string;
  error?: string;
} {
  const nameParts: string[] = [];
  let workspaceRoot: string | undefined;
  let projectKind: string | undefined;
  let agentId: string | undefined;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (part === '--path' || part === '-p') {
      workspaceRoot = parts[index + 1]?.trim();
      index += 1;
      if (!workspaceRoot) return { name: '', error: 'Missing value for --path' };
      continue;
    }
    if (part.startsWith('--path=') || part.startsWith('-p=')) {
      workspaceRoot = part.slice(part.indexOf('=') + 1).trim();
      if (!workspaceRoot) return { name: '', error: 'Missing value for --path' };
      continue;
    }
    if (part === '--type' || part === '-t') {
      projectKind = parts[index + 1]?.trim();
      index += 1;
      if (!['auto', 'coding', 'general'].includes(projectKind ?? '')) {
        return { name: '', error: 'Project type must be auto, coding, or general' };
      }
      continue;
    }
    if (part.startsWith('--type=') || part.startsWith('-t=')) {
      projectKind = part.slice(part.indexOf('=') + 1).trim();
      if (!['auto', 'coding', 'general'].includes(projectKind)) {
        return { name: '', error: 'Project type must be auto, coding, or general' };
      }
      continue;
    }
    if (part === '--agent' || part === '-a') {
      agentId = parts[index + 1]?.trim();
      index += 1;
      if (!agentId) return { name: '', error: 'Missing value for --agent' };
      continue;
    }
    if (part.startsWith('--agent=') || part.startsWith('-a=')) {
      agentId = part.slice(part.indexOf('=') + 1).trim();
      if (!agentId) return { name: '', error: 'Missing value for --agent' };
      continue;
    }
    nameParts.push(part);
  }
  return { name: nameParts.join(' ').trim(), workspaceRoot, projectKind, agentId };
}

function formatTuiProject(project: TuiProjectSummary): string {
  const lines = [
    `${project.name} [${project.status}]`,
    `ID: ${project.id}`,
    `Slug: ${project.slug}`,
    `Default agent: ${project.defaultAgentId ?? 'global default'}`,
    project.workspaceRoot ? `Workspace: ${project.workspaceRoot}` : undefined,
    project.sessionCount != null ? `Sessions: ${project.sessionCount}` : undefined,
    project.taskCount != null ? `Tasks: ${project.taskCount} (${project.activeTaskCount ?? 0} active)` : undefined,
    (project.description || project.brief) ? `Brief: ${project.description || project.brief}` : undefined,
  ];
  return lines.filter(Boolean).join('\n');
}

function createLocalProjectClient(): Pick<
  TuiBackend,
  | 'listProjects'
  | 'getProject'
  | 'createProject'
  | 'updateProject'
  | 'attachSessionProject'
  | 'detachSessionProject'
  | 'listProjectSessions'
  | 'listProjectTasks'
> {
  return {
    async listProjects(options) {
      return withLocalProjects((projects) =>
        projects.list({ ...(options?.status ? { status: options.status } : {}), limit: options?.limit ?? 20 }).items,
      );
    },
    async getProject(ref) {
      return withLocalProjects((projects) => {
        const found = projects.get(ref) ?? projects.getBySlug(ref);
        return found ? projects.getWithDetails(found.id) ?? found : null;
      });
    },
    async createProject(input) {
      return withLocalProjects((projects) => {
        const cfg = loadConfig(resolveConfigPath());
        const explicitAgentId = normalizeProjectAgentId(input.defaultAgentId);
        if (input.defaultAgentId && !isValidProjectAgentId(cfg, explicitAgentId)) {
          throw new Error(`Agent not found: ${input.defaultAgentId}`);
        }
        const defaultAgentId = explicitAgentId ?? inferSuggestedProjectDefaultAgentId({
          config: cfg,
          name: input.name,
          workspaceRoot: input.workspaceRoot,
          projectKind: input.projectKind,
        });
        return projects.create({
          ...(input.name ? { name: input.name } : {}),
          ...(input.workspaceRoot ? { workspaceRoot: input.workspaceRoot } : {}),
          ...(defaultAgentId ? { defaultAgentId } : {}),
          ...(input.projectKind ? { projectKind: input.projectKind } : {}),
        });
      });
    },
    async updateProject(projectId, patch) {
      return withLocalProjects((projects) => {
        if (patch.defaultAgentId) {
          const cfg = loadConfig(resolveConfigPath());
          const normalized = normalizeProjectAgentId(patch.defaultAgentId);
          if (!normalized || !isValidProjectAgentId(cfg, normalized)) {
            throw new Error(`Agent not found: ${patch.defaultAgentId}`);
          }
          return projects.update(projectId, { ...patch, defaultAgentId: normalized });
        }
        return projects.update(projectId, patch);
      });
    },
    async attachSessionProject(conversationId, projectId) {
      withLocalProjects((projects) => {
        projects.attachSession(conversationId, projectId);
      });
    },
    async detachSessionProject(conversationId) {
      withLocalProjects((projects) => {
        projects.detachSession(conversationId);
      });
    },
    async listProjectSessions(projectId, limit = 20) {
      return withLocalProjects((projects) => projects.listConversationIds(projectId, limit));
    },
    async listProjectTasks(projectId, limit = 20) {
      return withLocalProjects(() =>
        new TaskRepository().listByProject(projectId, limit).map((task) => ({
          id: task.id,
          status: task.status,
          title: task.title,
        })),
      );
    },
  };
}

async function resolveCurrentProjectId(state: TuiState, client?: TuiBackend): Promise<string | undefined> {
  if (state.sessionInfo.projectId) return state.sessionInfo.projectId;
  if (client) {
    try {
      const info = await client.getSessionInfo(state.currentConversationId);
      if (info.projectId) {
        state.sessionInfo.projectId = info.projectId;
        return info.projectId;
      }
    } catch {
      // Fall through to local metadata lookup when available.
    }
  }
  return isXopcDatabaseOpen() ? getSessionMetadata(state.currentConversationId)?.projectId : undefined;
}

/**
 * Execute `/project` subcommands transparently against either the connected
 * Gateway backend or the local embedded ProjectService.
 */
export async function runTuiProjectCommand(
  state: TuiState,
  args: string,
  client?: TuiBackend,
): Promise<{ output: string; mutated?: boolean }> {
  const parts = args.trim().split(/\s+/).filter(Boolean);
  const subcommand = parts[0]?.toLowerCase();
  const projects = client && typeof client.listProjects === 'function' ? client : createLocalProjectClient();

  if (!subcommand || subcommand === 'status') {
    const projectId = await resolveCurrentProjectId(state, client);
    if (!projectId) return { output: `No project selected.\nSession: ${state.currentConversationId}` };
    const project = await projects.getProject!(projectId);
    return { output: project ? formatTuiProject(project) : `Current project not found: ${projectId}` };
  }

  if (subcommand === 'list') {
    const status = parseTuiProjectStatus(parts[1]);
    const items = await projects.listProjects!({ ...(status ? { status } : {}), limit: 20 });
    if (!items.length) return { output: 'No projects.' };
    return {
      output: ['Projects:', ...items.map((project) => `- ${project.slug} [${project.status}] ${project.name}`)].join('\n'),
    };
  }

  if (subcommand === 'new') {
    const parsed = parseProjectNewArgs(parts.slice(1));
    if (parsed.error) return { output: parsed.error };
    if (!parsed.name && !parsed.workspaceRoot) {
      return {
        output: 'Usage: /project new <name> [--path <workspace>] [--type auto|coding|general] [--agent <agent-id>]',
      };
    }
    const project = await projects.createProject!({
      ...(parsed.name ? { name: parsed.name } : {}),
      ...(parsed.workspaceRoot ? { workspaceRoot: parsed.workspaceRoot } : {}),
      ...(parsed.projectKind ? { projectKind: parsed.projectKind } : {}),
      ...(parsed.agentId ? { defaultAgentId: parsed.agentId } : {}),
    });
    await projects.attachSessionProject!(state.currentConversationId, project.id);
    state.sessionInfo.projectId = project.id;
    return { output: `Created and attached project:\n${formatTuiProject(project)}`, mutated: true };
  }

  if (subcommand === 'switch' || subcommand === 'attach') {
    const ref = parts[1];
    if (!ref) return { output: `Usage: /project ${subcommand} <id-or-slug>` };
    const project = await projects.getProject!(ref);
    if (!project) return { output: `Project not found: ${ref}` };
    await projects.attachSessionProject!(state.currentConversationId, project.id);
    state.sessionInfo.projectId = project.id;
    return { output: `Attached current session to project: ${project.name}`, mutated: true };
  }

  if (subcommand === 'detach') {
    const currentProjectId = await resolveCurrentProjectId(state, client);
    if (!currentProjectId) return { output: 'Current session is not attached to a project.' };
    await projects.detachSessionProject!(state.currentConversationId, currentProjectId);
    state.sessionInfo.projectId = undefined;
    return { output: 'Detached current session from project.', mutated: true };
  }

  if (subcommand === 'archive') {
    const ref = parts[1];
    if (!ref) return { output: 'Usage: /project archive <id-or-slug>' };
    const project = await projects.getProject!(ref);
    if (!project) return { output: `Project not found: ${ref}` };
    await projects.updateProject!(project.id, { status: 'archived' });
    return { output: `Archived project: ${project.name}`, mutated: true };
  }

  if (subcommand === 'set-agent') {
    const agentId = normalizeProjectAgentId(parts[1]);
    if (!agentId) return { output: 'Usage: /project set-agent <agent-id>' };
    const currentProjectId = await resolveCurrentProjectId(state, client);
    if (!currentProjectId) return { output: 'No current project.' };
    const project = await projects.updateProject!(currentProjectId, { defaultAgentId: agentId });
    return { output: `Project default agent set to ${project.defaultAgentId}.`, mutated: true };
  }

  if (subcommand === 'clear-agent') {
    const currentProjectId = await resolveCurrentProjectId(state, client);
    if (!currentProjectId) return { output: 'No current project.' };
    await projects.updateProject!(currentProjectId, { defaultAgentId: null });
    return { output: 'Project default agent cleared.', mutated: true };
  }

  if (subcommand === 'sessions') {
    const ref = parts[1];
    const currentProjectId = await resolveCurrentProjectId(state, client);
    const project = ref
      ? await projects.getProject!(ref)
      : currentProjectId
        ? await projects.getProject!(currentProjectId)
        : null;
    if (!project) return { output: ref ? `Project not found: ${ref}` : 'No current project.' };
    const keys = await projects.listProjectSessions!(project.id, 20);
    if (!keys.length) return { output: `No sessions in ${project.name}.` };
    return { output: [`Sessions in ${project.name}:`, ...keys.map((key) => `- ${key}`)].join('\n') };
  }

  if (subcommand === 'tasks') {
    const ref = parts[1];
    const currentProjectId = await resolveCurrentProjectId(state, client);
    const project = ref
      ? await projects.getProject!(ref)
      : currentProjectId
        ? await projects.getProject!(currentProjectId)
        : null;
    if (!project) return { output: ref ? `Project not found: ${ref}` : 'No current project.' };
    const tasks = await projects.listProjectTasks!(project.id, 20);
    if (!tasks.length) return { output: `No tasks in ${project.name}.` };
    return {
      output: [`Tasks in ${project.name}:`, ...tasks.map((task) => `- ${task.id} [${task.status}] ${task.title}`)].join('\n'),
    };
  }

  return {
    output: [
      'Usage:',
      '  /project',
      '  /project list [active|paused|archived]',
      '  /project new <name> [--path <workspace>] [--type auto|coding|general] [--agent <agent-id>]',
      '  /project switch <id-or-slug>',
      '  /project attach <id-or-slug>',
      '  /project detach',
      '  /project set-agent <agent-id>',
      '  /project clear-agent',
      '  /project sessions [id-or-slug]',
      '  /project tasks [id-or-slug]',
      '  /project archive <id-or-slug>',
    ].join('\n'),
  };
}
