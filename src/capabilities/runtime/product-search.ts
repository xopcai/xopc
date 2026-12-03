import { ProductReadContracts, type ProductReference } from '@xopcai/gateway-contract';

import type { CalendarService } from '../../calendar/index.js';
import type { NotesService } from '../../notes/service.js';
import type { ProjectService } from '../../projects/project-service.js';
import { registerNoteReadCapabilities } from '../../notes/capabilities/read.js';
import { registerProjectReadCapabilities } from '../../projects/capabilities/read.js';
import { registerTaskReadCapabilities } from '../../tasks/capabilities/read.js';
import { listSessionMetadata } from '../../storage/sqlite/session-repository.js';
import { readSessionSearchSnippet } from '../../session/search-snippet.js';
import { formatEventTimeSummary } from '../../agent/tools/calendar-tool-handler.js';
import { CapabilityDispatcher, CapabilityError, type CapabilityContext } from './dispatcher.js';

export const PRODUCT_SEARCH_KINDS = ['session', 'project', 'task', 'note', 'calendar_event'] as const;
export type ProductSearchKind = typeof PRODUCT_SEARCH_KINDS[number];
type SearchReference = ProductReference & { kind: ProductSearchKind };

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
    input: { query: string; kinds: readonly ProductSearchKind[]; limit: number; projectId?: string },
    sessions?: {
      canRead: (id: string) => boolean;
      canReadEntry?: (id: string, entryId: string, text: string) => boolean;
    },
  ) => searchProducts(dispatcher, context, input, sessions, projects, getCalendar);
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

async function searchProducts(
  dispatcher: CapabilityDispatcher,
  context: CapabilityContext,
  input: { query: string; kinds: readonly ProductSearchKind[]; limit: number; projectId?: string },
  sessions: {
    canRead: (id: string) => boolean;
    canReadEntry?: (id: string, entryId: string, text: string) => boolean;
  } | undefined,
  projects?: ProjectService,
  getCalendar?: () => CalendarService | undefined,
) {
  const { query, limit, projectId } = input;
  const visible = new Set(dispatcher.list(context).map(capability => capability.id));
  const pages = await Promise.all(input.kinds.map(async kind => {
    const hits: Array<{ reference: SearchReference; payload?: object }> = [];
    let truncated = false;
    const add = (id: string, title: string, summary?: unknown, status?: string, parent?: string, payload?: object) => {
      hits.push({ reference: {
        kind, id, title: title.trim() || id, summary: excerpt(summary, query), status,
        projectId: parent, capabilities: kind === 'task' ? ['open', 'continue_in_chat'] : ['open'],
      }, payload });
    };

    if (kind === 'project' && visible.has('xopc.projects.list')) {
      const result = ProductReadContracts['xopc.projects.list'].output.parse(
        await dispatcher.call('xopc.projects.list', { search: query, limit }, context),
      );
      for (const project of result.items) {
        if (projectId && project.id !== projectId) continue;
        add(project.id, project.name, project.description ?? project.brief, project.status, undefined, { project });
      }
      truncated = result.total > result.items.length;
    } else if (kind === 'task' && visible.has('xopc.tasks.list')) {
      const result = ProductReadContracts['xopc.tasks.list'].output.parse(
        await dispatcher.call('xopc.tasks.list', { search: query, limit, projectId }, context),
      );
      for (const model of result.items) {
        const { task, operationalState, presentation } = model;
        add(task.id, task.title, task.contract?.objective || task.body || presentation.reason,
          presentation.status, task.projectId, { task, operationalState, presentation });
      }
      truncated = result.total > result.items.length;
    } else if (kind === 'note' && visible.has('xopc.notes.list')) {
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
    } else if (kind === 'calendar_event' && !projectId) {
      const calendar = getCalendar?.();
      if (calendar) {
        const events = calendar.searchEvents({ query, limit: limit + 1 });
        for (const event of events.slice(0, limit)) {
          add(event.id, event.title, formatEventTimeSummary(event), event.status, undefined, { event });
        }
        truncated = events.length > limit;
      }
    } else if (kind === 'session' && sessions) {
      for (let offset = 0; hits.length <= limit; offset += 100) {
        const page = listSessionMetadata({
          search: query, projectId, excludeArchived: true, sortBy: 'updatedAt', sortOrder: 'desc', limit: 100, offset,
        });
        for (const session of page.items) {
          if (session.hiddenFromSessionList || !sessions.canRead(session.key)) continue;
          const summary = readSessionSearchSnippet(session.key, query, sessions.canReadEntry);
          const title = session.name?.trim() || 'Untitled conversation';
          if (!summary && !title.toLowerCase().includes(query.toLowerCase()) && session.key !== query) continue;
          add(session.key, title, summary, undefined, session.projectId);
          if (hits.length > limit) break;
        }
        if (!page.hasMore) break;
        context.signal?.throwIfAborted();
      }
      truncated = hits.length > limit;
    }
    return { hits: hits.slice(0, limit), truncated };
  }));

  const normalized = query.toLowerCase();
  const rank = (title: string) => {
    const value = title.toLowerCase();
    return value === normalized ? 0 : value.startsWith(normalized) ? 1 : value.includes(normalized) ? 2 : 3;
  };
  const hits = pages.flatMap(page => page.hits).sort((a, b) => rank(a.reference.title) - rank(b.reference.title));
  if (projects && visible.has('xopc.projects.get')) {
    const projectIds = new Set(hits.flatMap(({ reference }) => reference.projectId ? [reference.projectId] : []));
    const names = new Map(await Promise.all([...projectIds].map(async id => {
      const allowed = await context.authorize('xopc.projects.get', { id });
      return [id, allowed ? projects.get(id)?.name : undefined] as const;
    })));
    for (const { reference } of hits) {
      if (reference.projectId) reference.projectTitle = names.get(reference.projectId);
    }
  }
  return { hits, truncated: pages.some(page => page.truncated) };
}
