import { z } from 'zod';

import { CapabilityError, defineReadCapability, type CapabilityDispatcher } from '../capabilities/runtime/dispatcher.js';
import {
  LocalAppNoteListSchema, LocalAppProjectListSchema, LocalAppTaskListSchema,
} from '../local-apps/capabilities/projections.js';
import { McpSessionListOutput } from './session-tools.js';
import { McpKnowledgeSearchOutput } from './user-context-tools.js';
import { McpFileSearchOutput } from './workspace-files.js';

const SearchKindSchema = z.enum([
  'project', 'task', 'note', 'file', 'knowledge', 'session', 'calendar_event',
]);
type SearchKind = z.infer<typeof SearchKindSchema>;

const ALL_SEARCH_KINDS: readonly SearchKind[] = [
  'project', 'task', 'note', 'file', 'knowledge', 'session', 'calendar_event',
];

export const WorkspaceSearchOutput = z.object({
  query: z.string(),
  hits: z.array(z.object({
    kind: SearchKindSchema,
    id: z.string(),
    title: z.string().optional(),
    snippet: z.string().max(320).optional(),
    spaceId: z.string().optional(),
    relativePath: z.string().optional(),
  })),
  hasMore: z.boolean().optional(),
  truncatedKinds: z.array(SearchKindSchema).optional(),
  skippedKinds: z.array(z.object({
    kind: SearchKindSchema,
    reason: z.enum(['not_granted', 'not_project_scoped', 'error']),
  })).optional(),
});

export const ProjectOverviewOutput = z.object({
  project: z.record(z.string(), z.unknown()),
  milestones: z.array(z.record(z.string(), z.unknown())),
  updates: z.array(z.record(z.string(), z.unknown())),
  tasks: z.array(z.record(z.string(), z.unknown())),
  notes: z.array(z.record(z.string(), z.unknown())),
  counts: z.object({
    milestones: z.number(),
    updates: z.number(),
    tasks: z.number(),
    notes: z.number(),
  }),
  truncatedSections: z.array(z.string()).optional(),
  skippedSections: z.array(z.string()).optional(),
});

export function registerWorkspaceSearch(dispatcher: CapabilityDispatcher): void {
  dispatcher.register(defineReadCapability({
    id: 'xopc.workspace.search', majorVersion: 1, effect: 'read', surfaces: ['mcp'], scopes: ['workspace.read'],
    description: 'Search across projects, tasks, notes, workspace files, curated knowledge memory, sessions, and calendar events that this connection is authorized to read. Returns truncatedKinds/skippedKinds when results are incomplete.',
    input: z.strictObject({
      query: z.string().trim().min(1).max(4096),
      kinds: z.array(SearchKindSchema).min(1).max(7).optional(),
      projectId: z.string().trim().min(1).max(200).optional(),
      limitPerKind: z.number().int().min(1).max(20).default(5),
    }),
    output: WorkspaceSearchOutput,
    async execute({ query, kinds, projectId, limitPerKind }, context) {
      const visible = new Set(dispatcher.list(context).map(tool => tool.id));
      const wanted = new Set<SearchKind>(kinds ?? ALL_SEARCH_KINDS);
      const listInput = { search: query, limit: limitPerKind, ...(projectId ? { projectId } : {}) };
      const skippedKinds: Array<{ kind: SearchKind; reason: 'not_granted' | 'not_project_scoped' | 'error' }> = [];
      const truncatedKinds: SearchKind[] = [];
      const isProjectScoped = Boolean(projectId || context.mcpProjectIds?.length);

      const runKind = async <T>(
        kind: SearchKind,
        requiredCapability: string,
        fn: () => Promise<{ items: T[]; hasMore?: boolean }>,
      ): Promise<T[]> => {
        if (!wanted.has(kind)) return [];
        if (kind === 'calendar_event' && isProjectScoped) {
          if (kinds?.includes(kind)) skippedKinds.push({ kind, reason: 'not_project_scoped' });
          return [];
        }
        if (!visible.has(requiredCapability)) {
          if (kinds?.includes(kind)) skippedKinds.push({ kind, reason: 'not_granted' });
          return [];
        }
        try {
          const res = await fn();
          const truncated = res.hasMore !== undefined ? res.hasMore : res.items.length > limitPerKind;
          if (truncated) {
            truncatedKinds.push(kind);
          }
          return res.items.slice(0, limitPerKind);
        } catch {
          skippedKinds.push({ kind, reason: 'error' });
          return [];
        }
      };

      const [projects, tasks, notes, files, knowledge, sessions, calendarEvents] = await Promise.all([
        runKind('project', 'xopc.projects.list', async () => {
          const parsed = LocalAppProjectListSchema.parse(
            await dispatcher.call('xopc.projects.list', { search: query, limit: limitPerKind }, context),
          );
          const items = parsed.items.filter(item => !projectId || item.id === projectId);
          return { items, hasMore: parsed.hasMore };
        }),
        runKind('task', 'xopc.tasks.list', async () => {
          const parsed = LocalAppTaskListSchema.parse(
            await dispatcher.call('xopc.tasks.list', listInput, context),
          );
          return { items: parsed.items, hasMore: parsed.total > parsed.items.length };
        }),
        runKind('note', 'xopc.notes.list', async () => {
          const parsed = LocalAppNoteListSchema.parse(
            await dispatcher.call('xopc.notes.list', listInput, context),
          );
          return { items: parsed.items, hasMore: parsed.hasMore };
        }),
        runKind('file', 'xopc.files.search', async () => {
          const parsed = McpFileSearchOutput.parse(
            await dispatcher.call('xopc.files.search', { query, limit: limitPerKind, ...(projectId ? { projectId } : {}) }, context),
          );
          return { items: parsed.hits, hasMore: parsed.hasMore };
        }),
        runKind('knowledge', 'xopc.knowledge.search', async () => {
          const parsed = McpKnowledgeSearchOutput.parse(
            await dispatcher.call('xopc.knowledge.search', { query, limit: limitPerKind, ...(projectId ? { projectId } : {}) }, context),
          );
          return { items: parsed.items, hasMore: parsed.hasMore };
        }),
        runKind('session', 'xopc.sessions.search', async () => {
          const raw = await dispatcher.call(
            'xopc.sessions.search',
            { query, limit: Math.min(20, limitPerKind + 1), ...(projectId ? { projectId } : {}) },
            context,
          );
          const parsed = McpSessionListOutput.pick({ items: true }).parse(raw);
          const hasMore = parsed.items.length > limitPerKind;
          return { items: parsed.items.slice(0, limitPerKind), hasMore };
        }),
        runKind('calendar_event', 'xopc.calendar.search', async () => {
          const raw = await dispatcher.call('xopc.calendar.search', { query, limit: Math.min(30, limitPerKind + 1) }, context) as {
            events?: Array<{ id?: string; title?: string; notes?: string; startAt?: number }>;
            items?: Array<{ id?: string; title?: string; notes?: string; startAt?: number }>;
          };
          const items = Array.isArray(raw?.events) ? raw.events : Array.isArray(raw?.items) ? raw.items : [];
          return { items: items.slice(0, limitPerKind), hasMore: items.length > limitPerKind };
        }),
      ]);

      return {
        query,
        hits: [
          ...projects.map(item => ({ kind: 'project' as const, id: item.id, title: item.name, snippet: item.description?.slice(0, 320) })),
          ...tasks.map(({ task }) => ({ kind: 'task' as const, id: task.id, title: task.title })),
          ...notes.map(item => ({ kind: 'note' as const, id: item.id, title: item.title, snippet: item.snippet?.slice(0, 320) })),
          ...files.map(item => ({
            kind: 'file' as const,
            id: item.id,
            title: item.name,
            snippet: `${item.spaceTitle}: ${item.relativePath}`.slice(0, 320),
            spaceId: item.spaceId,
            relativePath: item.relativePath,
          })),
          ...knowledge.map(item => ({
            kind: 'knowledge' as const,
            id: item.id,
            title: item.kind,
            snippet: (item.snippet ?? item.content).slice(0, 320),
          })),
          ...sessions.map(item => ({
            kind: 'session' as const,
            id: item.conversationId,
            title: item.name ?? item.conversationId,
            snippet: item.snippet?.slice(0, 320),
          })),
          ...calendarEvents
            .filter((ev): ev is { id: string; title?: string; notes?: string } => typeof ev?.id === 'string')
            .map(ev => ({
              kind: 'calendar_event' as const,
              id: ev.id,
              title: ev.title,
              snippet: ev.notes?.slice(0, 320),
            })),
        ],
        hasMore: truncatedKinds.length > 0,
        ...(truncatedKinds.length > 0 ? { truncatedKinds } : {}),
        ...(skippedKinds.length > 0 ? { skippedKinds } : {}),
      };
    },
  }));

  dispatcher.register(defineReadCapability({
    id: 'xopc.projects.overview',
    majorVersion: 1,
    effect: 'read',
    surfaces: ['mcp'],
    scopes: ['workspace.read'],
    description: 'Single-call project status snapshot combining project details, milestones, recent updates, active tasks, and linked notes. Prefer this over separate get/list calls when summarizing project status.',
    input: z.strictObject({
      projectId: z.string().trim().min(1).max(200).optional(),
      id: z.string().trim().min(1).max(200).optional(),
      limit: z.number().int().min(1).max(30).default(10),
    }).refine((value) => Boolean(value.projectId || value.id), {
      message: 'projectId is required. Call xopc_projects_list to discover project IDs.',
    }),
    output: ProjectOverviewOutput,
    async execute({ projectId, id, limit }, context) {
      const targetId = projectId ?? id;
      if (!targetId) {
        throw new CapabilityError('INVALID_INPUT', 'projectId is required. Call xopc_projects_list to discover project IDs.');
      }
      const visible = new Set(dispatcher.list(context).map(tool => tool.id));
      if (!visible.has('xopc.projects.get')) {
        throw new CapabilityError('FORBIDDEN', 'xopc_projects_get is required to read project overview.');
      }

      const skippedSections: string[] = [];
      const truncatedSections: string[] = [];

      const projectRaw = await dispatcher.call('xopc.projects.get', { id: targetId }, context) as Record<string, unknown>;
      const project = (projectRaw.project && typeof projectRaw.project === 'object'
        ? projectRaw.project
        : projectRaw) as Record<string, unknown>;

      const fetchSection = async (
        name: string,
        capabilityId: string,
        input: Record<string, unknown>,
      ): Promise<{ items: Array<Record<string, unknown>>; total: number }> => {
        if (!visible.has(capabilityId)) {
          skippedSections.push(name);
          return { items: [], total: 0 };
        }
        try {
          const res = await dispatcher.call(capabilityId, input, context) as {
            items?: Array<Record<string, unknown>>;
            hasMore?: boolean;
            total?: number;
          };
          const allItems = Array.isArray(res?.items) ? res.items : [];
          const items = allItems.slice(0, limit);
          const total = typeof res?.total === 'number' ? res.total : allItems.length;
          if (res?.hasMore || allItems.length > limit || total > items.length) {
            truncatedSections.push(name);
          }
          return { items, total };
        } catch {
          skippedSections.push(name);
          return { items: [], total: 0 };
        }
      };

      const [milestonesRes, updatesRes, tasksRes, notesRes] = await Promise.all([
        fetchSection('milestones', 'xopc.projects.list_milestones', { id: targetId }),
        fetchSection('updates', 'xopc.projects.list_updates', { id: targetId, limit }),
        fetchSection('tasks', 'xopc.tasks.list', { projectId: targetId, limit }),
        fetchSection('notes', 'xopc.notes.list', { projectId: targetId, limit }),
      ]);

      return {
        project,
        milestones: milestonesRes.items,
        updates: updatesRes.items,
        tasks: tasksRes.items,
        notes: notesRes.items,
        counts: {
          milestones: milestonesRes.total,
          updates: updatesRes.total,
          tasks: tasksRes.total,
          notes: notesRes.total,
        },
        ...(truncatedSections.length > 0 ? { truncatedSections } : {}),
        ...(skippedSections.length > 0 ? { skippedSections } : {}),
      };
    },
  }));
}
