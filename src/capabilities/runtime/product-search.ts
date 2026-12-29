import { ProductReadContracts, type ProductReference } from '@xopcai/gateway-contract';

import type { CalendarService } from '../../calendar/index.js';
import type { NotesService } from '../../notes/service.js';
import type { ProjectService } from '../../projects/project-service.js';
import { registerNoteReadCapabilities } from '../../notes/capabilities/read.js';
import { registerProjectReadCapabilities } from '../../projects/capabilities/read.js';
import { registerTaskReadCapabilities } from '../../tasks/capabilities/read.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { TaskReadModelProjector } from '../../tasks/task-read-model-projector.js';
import {
  searchAgentsFast,
  searchAutomationsFast,
  searchCalendarEventsFast,
  searchLocalAppsFast,
  searchNotesFast,
  searchProjectsFast,
  searchSessionsFast,
  searchTasksFast,
} from '../../storage/sqlite/global-search-repository.js';
import { formatEventTimeSummary } from '../../agent/tools/calendar-tool-handler.js';
import { CapabilityDispatcher, CapabilityError, type CapabilityContext } from './dispatcher.js';

export const PRODUCT_SEARCH_KINDS = [
  'session',
  'project',
  'task',
  'note',
  'calendar_event',
  'automation',
  'local_app',
  'agent',
] as const;
export type ProductSearchKind = typeof PRODUCT_SEARCH_KINDS[number];
type SearchReference = ProductReference & { kind: ProductSearchKind };

export type ProductSearchHit = {
  reference: SearchReference;
  payload?: object;
  /** Lower is better (unified relevance score combining title tier, BM25, and recency). */
  score: number;
  /** Epoch ms timestamp for UI recency display. */
  updatedAt?: number;
};

export function createProductSearch(
  getNotes?: () => NotesService | undefined,
  projects?: ProjectService,
  getCalendar?: () => CalendarService | undefined,
) {
  const dispatcher = new CapabilityDispatcher();
  registerTaskReadCapabilities(dispatcher);
  if (projects) registerProjectReadCapabilities(dispatcher, projects);
  if (getNotes) registerNoteReadCapabilities(dispatcher, () => {
    const notes = getNotes();
    if (!notes) throw new CapabilityError('UNAVAILABLE', 'Notes service is unavailable');
    return notes;
  });
  return (
    context: CapabilityContext,
    input: { query: string; kinds: readonly ProductSearchKind[]; limit: number; projectId?: string; lite?: boolean },
    sessions?: {
      canRead: (id: string) => boolean;
      filterReadable?: (ids: readonly string[]) => Set<string>;
      canReadEntry?: (id: string, entryId: string, text: string) => boolean;
    },
  ) => searchProducts(dispatcher, context, input, sessions, projects, getNotes, getCalendar);
}

function excerpt(value: unknown, query: string): string | undefined {
  if (typeof value !== 'string') return;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return;
  const match = text.toLowerCase().indexOf(query.toLowerCase());
  const start = Math.max(0, match - 70);
  const end = start + 240;
  return `${start ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

function fallbackTitleRank(title: string, normalized: string): number {
  const value = title.toLowerCase();
  return value === normalized ? 0 : value.startsWith(normalized) ? 1 : value.includes(normalized) ? 2 : 3;
}

async function searchProducts(
  dispatcher: CapabilityDispatcher,
  context: CapabilityContext,
  input: { query: string; kinds: readonly ProductSearchKind[]; limit: number; projectId?: string; lite?: boolean },
  sessions: {
    canRead: (id: string) => boolean;
    filterReadable?: (ids: readonly string[]) => Set<string>;
    canReadEntry?: (id: string, entryId: string, text: string) => boolean;
  } | undefined,
  projects?: ProjectService,
  getNotes?: () => NotesService | undefined,
  getCalendar?: () => CalendarService | undefined,
): Promise<{ hits: ProductSearchHit[]; truncated: boolean }> {
  const { query, limit, projectId, lite = false } = input;
  const visible = new Set(dispatcher.list(context).map(capability => capability.id));
  const useFastSqlitePath = !context.localApp;
  const normalized = query.toLowerCase();

  const pages = await Promise.all(input.kinds.map(async kind => {
    const hits: ProductSearchHit[] = [];
    let truncated = false;
    const add = (
      id: string,
      title: string,
      summary?: unknown,
      status?: string,
      parent?: string,
      payload?: object,
      score?: number,
      updatedAt?: number,
    ) => {
      const cleanTitle = title.trim() || id;
      hits.push({
        reference: {
          kind, id, title: cleanTitle, summary: excerpt(summary, query), status,
          projectId: parent, capabilities: kind === 'task' ? ['open', 'continue_in_chat'] : ['open'],
        },
        payload,
        score: score ?? fallbackTitleRank(cleanTitle, normalized),
        ...(updatedAt ? { updatedAt } : {}),
      });
    };

    if (kind === 'project' && visible.has('xopc.projects.list')) {
      if (useFastSqlitePath && projects) {
        const fast = searchProjectsFast(query, { limit, projectId });
        for (const project of fast.items) {
          const payload = lite ? undefined : (() => {
            const full = projects.get(project.id);
            return full ? { project: full } : undefined;
          })();
          add(project.id, project.name, project.description ?? project.brief, project.status, undefined, payload, project.score, project.updatedAt);
        }
        truncated = fast.truncated;
      } else {
        const result = ProductReadContracts['xopc.projects.list'].output.parse(
          await dispatcher.call('xopc.projects.list', { search: query, limit }, context),
        );
        for (const project of result.items) {
          if (projectId && project.id !== projectId) continue;
          add(project.id, project.name, project.description ?? project.brief, project.status, undefined, { project });
        }
        truncated = result.total > result.items.length;
      }
    } else if (kind === 'task' && visible.has('xopc.tasks.list')) {
      if (useFastSqlitePath) {
        const fast = searchTasksFast(query, { limit, projectId });
        if (lite) {
          for (const task of fast.items) {
            const status = task.phase === 'closed' && task.resolution ? task.resolution : task.phase;
            add(task.id, task.title, task.summary, status, task.projectId, undefined, task.score, task.updatedAt);
          }
        } else {
          const taskRepo = new TaskRepository();
          const projector = new TaskReadModelProjector();
          for (const hit of fast.items) {
            const fullTask = taskRepo.get(hit.id);
            if (!fullTask) continue;
            const { task, operationalState, presentation } = projector.project(fullTask);
            add(
              task.id,
              task.title,
              task.contract?.objective || task.body || presentation.reason,
              presentation.status,
              task.projectId,
              { task, operationalState, presentation },
              hit.score,
              hit.updatedAt,
            );
          }
        }
        truncated = fast.truncated;
      } else {
        const result = ProductReadContracts['xopc.tasks.list'].output.parse(
          await dispatcher.call('xopc.tasks.list', { search: query, limit, projectId }, context),
        );
        for (const model of result.items) {
          const { task, operationalState, presentation } = model;
          add(task.id, task.title, task.contract?.objective || task.body || presentation.reason,
            presentation.status, task.projectId, { task, operationalState, presentation });
        }
        truncated = result.total > result.items.length;
      }
    } else if (kind === 'note' && visible.has('xopc.notes.list')) {
      if (useFastSqlitePath && getNotes?.()) {
        const fast = searchNotesFast(query, { limit, projectId });
        for (const note of fast.items) {
          add(note.id, note.title, note.snippet, undefined, note.projectId, undefined, note.score, note.updatedAt);
        }
        truncated = fast.truncated;
      } else if (getNotes?.()) {
        const result = ProductReadContracts['xopc.notes.list'].output.parse(
          await dispatcher.call('xopc.notes.list', { search: query, limit, projectId }, context),
        );
        for (const note of result.items) {
          const parent = Array.isArray(note.projects)
            ? note.projects.find(project => typeof project?.id === 'string' && (!projectId || project.id === projectId))
            : undefined;
          add(note.id, typeof note.title === 'string' && note.title.trim() ? note.title : 'Untitled note',
            note.snippet, undefined, parent?.id);
        }
        truncated = result.total > result.items.length;
      }
    } else if (kind === 'calendar_event' && !projectId) {
      const calendar = getCalendar?.();
      if (calendar) {
        const fast = searchCalendarEventsFast(query, { limit });
        for (const event of fast.items) {
          const timeSummary = formatEventTimeSummary({
            startAt: new Date(event.startAtMs).toISOString(),
            endAt: new Date(event.endAtMs).toISOString(),
            allDay: event.allDay,
            timezone: event.timezone,
            source: event.source,
            location: event.location ?? null,
          });
          const payload = lite ? undefined : (() => {
            const full = calendar.getEvent(event.id);
            return full ? { event: full } : undefined;
          })();
          add(event.id, event.title, timeSummary, event.status, undefined, payload, event.score, event.startAtMs);
        }
        truncated = fast.truncated;
      }
    } else if (kind === 'automation' && useFastSqlitePath && visible.has('xopc.tasks.list')) {
      const fast = searchAutomationsFast(query, { limit, projectId });
      for (const automation of fast.items) {
        add(
          automation.id,
          automation.name,
          automation.description,
          automation.enabled ? 'enabled' : 'paused',
          automation.projectId,
          undefined,
          automation.score,
          automation.updatedAt,
        );
      }
      truncated = fast.truncated;
    } else if (kind === 'local_app' && useFastSqlitePath && visible.has('xopc.projects.list')) {
      const fast = searchLocalAppsFast(query, { limit, projectId });
      for (const app of fast.items) {
        add(
          app.id,
          app.name,
          app.description,
          app.enabled ? 'enabled' : app.status,
          app.projectId,
          undefined,
          app.score,
          app.updatedAt,
        );
      }
      truncated = fast.truncated;
    } else if (kind === 'agent' && useFastSqlitePath && !projectId && visible.has('xopc.projects.list')) {
      const fast = searchAgentsFast(query, { limit });
      for (const agent of fast.items) {
        add(agent.id, agent.name, agent.description ?? agent.id, undefined, undefined, undefined, agent.score, agent.updatedAt);
      }
      truncated = fast.truncated;
    } else if (kind === 'session' && sessions) {
      context.signal?.throwIfAborted();
      const fast = searchSessionsFast(query, {
        limit,
        projectId,
        canRead: sessions.canRead,
        filterReadable: sessions.filterReadable,
        canReadEntry: sessions.canReadEntry,
      });
      for (const session of fast.items) {
        add(session.conversationId, session.title, session.summary, undefined, session.projectId, undefined, session.score, session.updatedAt);
      }
      truncated = fast.truncated;
    }
    return { hits: hits.slice(0, limit), truncated };
  }));

  const kindBias: Record<ProductSearchKind, number> = {
    project: -0.08,
    task: -0.06,
    session: -0.04,
    agent: -0.04,
    local_app: -0.03,
    automation: -0.02,
    note: 0,
    calendar_event: 0,
  };
  const hits = pages
    .flatMap(page => page.hits)
    .sort((a, b) => (a.score + kindBias[a.reference.kind]) - (b.score + kindBias[b.reference.kind]));
  if (projects && visible.has('xopc.projects.get')) {
    const projectIds = new Set(hits.flatMap(({ reference }) => reference.projectId ? [reference.projectId] : []));
    if (projectIds.size > 0) {
      const names = new Map(await Promise.all([...projectIds].map(async id => {
        const allowed = await context.authorize('xopc.projects.get', { id });
        return [id, allowed ? projects.get(id)?.name : undefined] as const;
      })));
      for (const { reference } of hits) {
        if (reference.projectId) reference.projectTitle = names.get(reference.projectId);
      }
    }
  }
  return { hits, truncated: pages.some(page => page.truncated) };
}
