import { ObjectLinkService } from '../activity/service.js';
import { getAutomation } from '../automations/storage/automation-repository.js';
import { getAutomationRun } from '../automations/storage/automation-run-repository.js';
import type { FileSpaceService } from '../files/file-service.js';
import { NotesStore } from '../notes/store.js';
import type { ProjectService } from '../projects/project-service.js';
import { getSessionMetadata } from '../storage/sqlite/session-read-repository.js';
import { TaskRepository } from '../tasks/task-repository.js';
import { TaskRunRepository } from '../tasks/task-run-repository.js';

export interface McpProjectScopeDeps {
  getProjects?: () => ProjectService | undefined;
  getFiles?: () => FileSpaceService | undefined;
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function stringField(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function noteMatchesProjects(
  noteId: string | undefined,
  inline: unknown,
  allowedProjects: ReadonlySet<string>,
  objectLinks: ObjectLinkService,
): boolean {
  if (inline && typeof inline === 'object') {
    const obj = inline as { projectId?: unknown; projects?: unknown };
    if (typeof obj.projectId === 'string' && allowedProjects.has(obj.projectId)) return true;
    if (Array.isArray(obj.projects) && obj.projects.some(
      project => project && typeof project === 'object' && typeof (project as { id?: unknown }).id === 'string'
        && allowedProjects.has((project as { id: string }).id),
    )) {
      return true;
    }
  }
  if (!noteId) return false;
  try {
    const links = objectLinks.listForObject({ kind: 'note', id: noteId });
    return links.some(link =>
      (link.to.kind === 'project' && allowedProjects.has(link.to.id))
      || (link.from.kind === 'project' && allowedProjects.has(link.from.id)),
    );
  } catch {
    return false;
  }
}

/**
 * Enforces project-scoped isolation (`grant.projectIds`) before executing a capability.
 * When `projectIds` is undefined or empty, full personal workspace access applies.
 */
export function createMcpProjectScopeAuthorizer(
  capabilityIds: readonly string[],
  projectIds: readonly string[] | undefined,
  deps: McpProjectScopeDeps = {},
): (capabilityId: string, input: unknown) => Promise<boolean> {
  const allowedTools = new Set(capabilityIds);
  const allowedProjects = projectIds?.length ? new Set(projectIds) : undefined;
  const tasks = new TaskRepository();
  const runs = new TaskRunRepository();
  const notes = new NotesStore();
  const objectLinks = new ObjectLinkService();

  return async (capabilityId: string, rawInput: unknown): Promise<boolean> => {
    if (!allowedTools.has(capabilityId)) return false;
    if (!allowedProjects) return true;

    const input = asObject(rawInput);

    // Project capabilities
    if (capabilityId === 'xopc.projects.list') return true;
    if (capabilityId === 'xopc.projects.create') return false;
    if (capabilityId.startsWith('xopc.projects.')) {
      const targetProjectId = stringField(input, 'projectId') ?? stringField(input, 'id');
      return Boolean(targetProjectId && allowedProjects.has(targetProjectId));
    }

    // Task capabilities
    if (capabilityId === 'xopc.tasks.list') {
      const targetProjectId = stringField(input, 'projectId');
      return !targetProjectId || allowedProjects.has(targetProjectId);
    }
    if (capabilityId === 'xopc.tasks.metrics' || capabilityId === 'xopc.tasks.create') {
      const targetProjectId = stringField(input, 'projectId');
      return Boolean(targetProjectId && allowedProjects.has(targetProjectId));
    }
    if (capabilityId.startsWith('xopc.tasks.')) {
      const taskId = stringField(input, 'taskId') ?? stringField(input, 'id');
      const task = taskId ? tasks.get(taskId) : undefined;
      if (!task?.projectId || !allowedProjects.has(task.projectId)) return false;
      const nextProjectId = stringField(input, 'projectId');
      if (nextProjectId && !allowedProjects.has(nextProjectId)) return false;
      return true;
    }

    // Task run capabilities
    if (capabilityId === 'xopc.task_runs.list') {
      const taskId = stringField(input, 'taskId');
      const task = taskId ? tasks.get(taskId) : undefined;
      return Boolean(task?.projectId && allowedProjects.has(task.projectId));
    }
    if (
      capabilityId === 'xopc.task_runs.get'
      || capabilityId === 'xopc.task_runs.feedback'
      || capabilityId === 'xopc.task_runs.cancel'
    ) {
      const runId = stringField(input, 'id') ?? stringField(input, 'runId');
      const run = runId ? runs.get(runId) : undefined;
      const task = run ? tasks.get(run.taskId) : undefined;
      return Boolean(task?.projectId && allowedProjects.has(task.projectId));
    }

    // Note capabilities
    if (capabilityId === 'xopc.notes.list' || capabilityId === 'xopc.notes.project_summaries') {
      const targetProjectId = stringField(input, 'projectId');
      return !targetProjectId || allowedProjects.has(targetProjectId);
    }
    if (capabilityId === 'xopc.notes.create' || capabilityId === 'xopc.notes.capture') {
      const targetProjectId = stringField(input, 'projectId');
      return Boolean(targetProjectId && allowedProjects.has(targetProjectId));
    }
    if (capabilityId.startsWith('xopc.notes.')) {
      const noteId = stringField(input, 'id') ?? stringField(input, 'noteId');
      const note = noteId ? notes.getNote(noteId) : undefined;
      return Boolean(note && noteMatchesProjects(note.id, note, allowedProjects, objectLinks));
    }

    // File capabilities
    if (capabilityId === 'xopc.files.spaces' || capabilityId === 'xopc.files.search') {
      const targetProjectId = stringField(input, 'projectId');
      if (targetProjectId && !allowedProjects.has(targetProjectId)) return false;
      const spaceId = stringField(input, 'spaceId');
      if (spaceId && deps.getFiles) {
        const space = await deps.getFiles()?.get(spaceId).catch(() => undefined);
        return Boolean(space?.bindings.some(binding => binding.kind === 'project' && allowedProjects.has(binding.id)));
      }
      return true;
    }
    if (capabilityId === 'xopc.files.list') {
      const spaceId = stringField(input, 'spaceId');
      if (!spaceId || !deps.getFiles) return false;
      const space = await deps.getFiles()?.get(spaceId).catch(() => undefined);
      return Boolean(space?.bindings.some(binding => binding.kind === 'project' && allowedProjects.has(binding.id)));
    }
    if (capabilityId === 'xopc.files.get') {
      const fileId = stringField(input, 'id');
      if (!fileId || !deps.getFiles) return false;
      const resolved = await deps.getFiles()?.resource(fileId).catch(() => undefined);
      return Boolean(resolved?.space.bindings.some(binding => binding.kind === 'project' && allowedProjects.has(binding.id)));
    }

    // Delegation capabilities
    if (capabilityId === 'xopc.agent_runs.start') {
      const targetProjectId = stringField(input, 'projectId');
      if (!targetProjectId || !allowedProjects.has(targetProjectId)) return false;
      const refs = Array.isArray(input.references) ? input.references : [];
      for (const item of refs) {
        const ref = asObject(item);
        const kind = stringField(ref, 'kind');
        const id = stringField(ref, 'id');
        if (!kind || !id) return false;
        if (kind === 'project' && !allowedProjects.has(id)) return false;
        if (kind === 'task') {
          const task = tasks.get(id);
          if (!task?.projectId || !allowedProjects.has(task.projectId)) return false;
        }
        if (kind === 'note') {
          const note = notes.getNote(id);
          if (!note || !noteMatchesProjects(note.id, note, allowedProjects, objectLinks)) return false;
        }
        if (kind === 'file' && deps.getFiles) {
          const resolved = await deps.getFiles()?.resource(id).catch(() => undefined);
          if (!resolved?.space.bindings.some(binding => binding.kind === 'project' && allowedProjects.has(binding.id))) {
            return false;
          }
        }
      }
      return true;
    }

    // Workspace search, user context & sessions
    if (capabilityId === 'xopc.workspace.search' || capabilityId === 'xopc.user_context.profile'
      || capabilityId === 'xopc.knowledge.list' || capabilityId === 'xopc.knowledge.search'
      || capabilityId === 'xopc.sessions.list' || capabilityId === 'xopc.sessions.search') {
      const targetProjectId = stringField(input, 'projectId');
      return !targetProjectId || allowedProjects.has(targetProjectId);
    }
    if (capabilityId === 'xopc.knowledge.write') {
      const scope = stringField(input, 'scope');
      const targetProjectId = stringField(input, 'projectId');
      return scope === 'project' && Boolean(targetProjectId && allowedProjects.has(targetProjectId));
    }
    if (capabilityId === 'xopc.sessions.create') {
      const targetProjectId = stringField(input, 'projectId');
      return Boolean(targetProjectId && allowedProjects.has(targetProjectId));
    }
    if (capabilityId === 'xopc.sessions.read' || capabilityId === 'xopc.sessions.update' || capabilityId === 'xopc.sessions.delete') {
      const conversationId = stringField(input, 'conversationId');
      const sessionMeta = conversationId ? getSessionMetadata(conversationId) : null;
      return Boolean(sessionMeta?.projectId && allowedProjects.has(sessionMeta.projectId));
    }

    // Automations
    const isAutomationAllowed = (automationId: string | undefined): boolean => {
      if (!automationId) return false;
      const automation = getAutomation(automationId);
      return Boolean(automation?.projectId && allowedProjects.has(automation.projectId));
    };
    const isAutomationRunAllowed = (runId: string | undefined): boolean => {
      if (!runId) return false;
      const run = getAutomationRun(runId);
      return isAutomationAllowed(run?.automationId);
    };
    if (capabilityId === 'xopc.automations.list') {
      const targetProjectId = stringField(input, 'projectId');
      return !targetProjectId || allowedProjects.has(targetProjectId);
    }
    if (capabilityId === 'xopc.automations.create' || capabilityId === 'xopc.automations.draft') {
      const targetProjectId = stringField(input, 'projectId');
      return Boolean(targetProjectId && allowedProjects.has(targetProjectId));
    }
    if (capabilityId === 'xopc.automations.history' || capabilityId === 'xopc.automations.read_all') {
      const automationId = stringField(input, 'automationId') ?? stringField(input, 'id');
      const targetProjectId = stringField(input, 'projectId');
      if (automationId) {
        if (!isAutomationAllowed(automationId)) return false;
        return !targetProjectId || allowedProjects.has(targetProjectId);
      }
      return Boolean(targetProjectId && allowedProjects.has(targetProjectId));
    }
    if (
      capabilityId === 'xopc.automations.get'
      || capabilityId === 'xopc.automations.update'
      || capabilityId === 'xopc.automations.set_enabled'
      || capabilityId === 'xopc.automations.delete'
      || capabilityId === 'xopc.automations.run'
      || capabilityId === 'xopc.automations.events'
      || capabilityId === 'xopc.automations.deliveries'
    ) {
      const automationId = stringField(input, 'automationId') ?? stringField(input, 'id');
      if (!isAutomationAllowed(automationId)) return false;
      if (capabilityId === 'xopc.automations.update') {
        const patch = asObject(input.patch);
        const nextProjectId = stringField(patch, 'projectId') ?? stringField(input, 'projectId');
        if (nextProjectId && !allowedProjects.has(nextProjectId)) return false;
      }
      return true;
    }
    if (
      capabilityId === 'xopc.automations.get_run'
      || capabilityId === 'xopc.automations.run_events'
      || capabilityId === 'xopc.automations.rerun'
      || capabilityId === 'xopc.automations.cancel'
      || capabilityId === 'xopc.automations.read'
      || capabilityId === 'xopc.automations.repair_draft'
    ) {
      const runId = stringField(input, 'runId') ?? stringField(input, 'id');
      return isAutomationRunAllowed(runId);
    }

    // Fail closed for workspace-wide domains (calendar, agents, local_apps, browser,
    // automation metrics/simulate/product_events) or any unmapped capability when projectIds is set.
    return false;
  };
}

/**
 * Post-filters list/search outputs so project-scoped grants never leak out-of-scope records.
 */
export function filterMcpOutputForProjects(
  capabilityId: string,
  result: unknown,
  projectIds: readonly string[] | undefined,
): unknown {
  if (!projectIds?.length || !result || typeof result !== 'object') return result;
  const allowed = new Set(projectIds);
  const record = result as Record<string, unknown>;

  if (capabilityId === 'xopc.projects.list' && Array.isArray(record.items)) {
    const items = record.items.filter(item => typeof (item as { id?: unknown })?.id === 'string' && allowed.has((item as { id: string }).id));
    const filteredOut = items.length < record.items.length;
    return {
      ...record,
      items,
      total: items.length,
      ...(typeof record.hasMore === 'boolean' && filteredOut ? { hasMore: Boolean(record.hasMore && items.length > 0), scopeFiltered: true } : {}),
    };
  }
  if (capabilityId === 'xopc.tasks.list' && Array.isArray(record.items)) {
    const items = record.items.filter(item => {
      const task = (item as { task?: { projectId?: string } })?.task;
      return Boolean(task?.projectId && allowed.has(task.projectId));
    });
    const filteredOut = items.length < record.items.length;
    return {
      ...record,
      items,
      total: items.length,
      ...(typeof record.hasMore === 'boolean' && filteredOut ? { hasMore: Boolean(record.hasMore && items.length > 0), scopeFiltered: true } : {}),
    };
  }
  if (capabilityId === 'xopc.notes.list' && Array.isArray(record.items)) {
    const objectLinks = new ObjectLinkService();
    const items = record.items.filter(item => {
      const candidate = item as { id?: string };
      return noteMatchesProjects(candidate.id, candidate, allowed, objectLinks);
    });
    const filteredOut = items.length < record.items.length;
    return {
      ...record,
      items,
      total: items.length,
      ...(typeof record.hasMore === 'boolean' && filteredOut ? { hasMore: Boolean(record.hasMore && items.length > 0), scopeFiltered: true } : {}),
    };
  }
  if (capabilityId === 'xopc.notes.project_summaries') {
    const filterSummary = (item: unknown) => {
      const summary = item as { id?: string; projectId?: string };
      const pid = summary.projectId ?? summary.id;
      return Boolean(pid && allowed.has(pid));
    };
    if (Array.isArray(record.items)) {
      const items = record.items.filter(filterSummary);
      return {
        ...record,
        items,
        ...(typeof record.total === 'number' ? { total: items.length } : {}),
      };
    }
    if (Array.isArray(record.summaries)) {
      return {
        ...record,
        summaries: record.summaries.filter(filterSummary),
      };
    }
  }
  if (capabilityId === 'xopc.files.spaces' && Array.isArray(record.spaces)) {
    return {
      ...record,
      spaces: record.spaces.filter(space => {
        const bindings = (space as { bindings?: Array<{ kind: string; id: string }> })?.bindings ?? [];
        return bindings.some(binding => binding.kind === 'project' && allowed.has(binding.id));
      }),
    };
  }
  if ((capabilityId === 'xopc.sessions.list' || capabilityId === 'xopc.sessions.search') && Array.isArray(record.items)) {
    const items = record.items.filter(item => {
      const pid = (item as { projectId?: unknown })?.projectId;
      return typeof pid === 'string' && allowed.has(pid);
    });
    return { ...record, items, ...(typeof record.total === 'number' ? { total: items.length } : {}) };
  }
  if ((capabilityId === 'xopc.knowledge.list' || capabilityId === 'xopc.knowledge.search') && Array.isArray(record.items)) {
    return {
      ...record,
      items: record.items.filter(item => {
        const scope = (item as { scope?: { type?: string; id?: string } })?.scope;
        return scope?.type === 'global' || scope?.type === 'workspace' || (scope?.type === 'project' && Boolean(scope.id && allowed.has(scope.id)));
      }),
    };
  }
  if (capabilityId === 'xopc.workspace.search' && Array.isArray(record.hits)) {
    const tasksRepo = new TaskRepository();
    const objectLinks = new ObjectLinkService();
    return {
      ...record,
      hits: record.hits.filter(hit => {
        const item = hit as { kind?: string; id?: string; spaceId?: string };
        if (item.kind === 'project') return Boolean(item.id && allowed.has(item.id));
        if (item.kind === 'task') {
          const task = item.id ? tasksRepo.get(item.id) : undefined;
          return Boolean(task?.projectId && allowed.has(task.projectId));
        }
        if (item.kind === 'note') {
          return noteMatchesProjects(item.id, undefined, allowed, objectLinks);
        }
        if (item.kind === 'session') {
          const meta = item.id ? getSessionMetadata(item.id) : null;
          return Boolean(meta?.projectId && allowed.has(meta.projectId));
        }
        if (item.kind === 'file') {
          // Files are already restricted to project-bound spaces inside xopc.files.search,
          // and host/non-project spaces are excluded there; reject missing spaceId defensively.
          return Boolean(item.spaceId && !item.spaceId.startsWith('host-'));
        }
        if (item.kind === 'knowledge') {
          // Knowledge items are filtered to global/workspace/allowed-project inside xopc.knowledge.search.
          return Boolean(item.id);
        }
        // Fail closed for non-project-scoped kinds such as calendar_event or unknown future kinds.
        return false;
      }),
    };
  }
  if (capabilityId === 'xopc.automations.list' && Array.isArray(record.items)) {
    const items = record.items.filter(item => {
      const pid = (item as { projectId?: unknown })?.projectId;
      return typeof pid === 'string' && allowed.has(pid);
    });
    const filteredOut = items.length < record.items.length;
    return {
      ...record,
      items,
      ...(typeof record.total === 'number' ? { total: items.length } : {}),
      ...(filteredOut ? { scopeFiltered: true } : {}),
    };
  }
  return result;
}
