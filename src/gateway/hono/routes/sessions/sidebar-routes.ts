import type { Hono } from 'hono';
import { ProjectContextSaveInputSchema, SidebarSessionFilterSchema, type SessionContextItemKind, type SidebarSessionFilter } from '@xopcai/gateway-contract';

import type { AuthenticatedRouteDeps } from '../deps.js';
import {
  dismissSessionContextTarget,
  removeSessionContextItem,
  upsertSessionContextItem,
} from '../../../session-context/session-context-items.js';
import { getSessionContextSummary } from '../../../session-context/session-context-summary.js';
import { getGatewayPrincipal } from '../../../security/gateway-principal.js';
import { SessionStatus } from '../../../../session/types.js';
import {
  getSidebarLayout,
  replaceSidebarLayout,
  SidebarLayoutConflictError,
  sortBySidebarLayout,
} from '../../../../storage/sqlite/sidebar-layout-repository.js';
import { listActiveChatSchedulesByConversation } from '../../../../chat-schedules/repository.js';
import { listSidebarTaskGroups } from '../../../../tasks/task-sidebar-hierarchy.js';
import {
  DEFAULT_SIDEBAR_STALE_DAYS,
  ensureGatewayReadyForSessions,
  listAllSidebarProjects,
  parseOffset,
  parsePositiveInt,
} from './shared.js';

export function registerSessionSidebarRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;

  authenticated.get('/api/sessions/:key/context-summary', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) return blocked;
    c.header('Cache-Control', 'no-store');
    const summary = await getSessionContextSummary(service.currentConfig, c.req.param('key'), getGatewayPrincipal(c).scopes);
    return summary ? c.json({ summary }) : c.json({ error: 'Session not found' }, 404);
  });

  authenticated.post('/api/sessions/:key/context-items', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) return blocked;
    const raw = await c.req.json().catch(() => null);
    const parsed = ProjectContextSaveInputSchema.omit({ projectId: true, conversationId: true }).safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid context item' }, 400);
    }
    try {
      const item = upsertSessionContextItem(c.req.param('key'), parsed.data, { kind: 'user' });
      if (!item) return c.json({ ok: false, error: 'Session not found' }, 404);
      return c.json({ ok: true, item }, 201);
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400);
    }
  });

  authenticated.post('/api/sessions/:key/context-items/dismiss', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) return blocked;
    const raw = await c.req.json().catch(() => null) as { kind?: unknown; target?: unknown; itemId?: unknown } | null;
    const kind = raw?.kind as SessionContextItemKind | undefined;
    const target = typeof raw?.target === 'string' ? raw.target.trim() : '';
    const itemId = typeof raw?.itemId === 'string' && raw.itemId.trim() ? raw.itemId.trim() : undefined;
    if (!kind || !['link', 'file', 'note', 'fact'].includes(kind) || !target) {
      return c.json({ ok: false, error: 'kind and target are required' }, 400);
    }
    const dismissed = dismissSessionContextTarget(c.req.param('key'), kind, target, itemId);
    return c.json({ ok: true, dismissed });
  });

  authenticated.post('/api/sessions/:key/context-items/curate', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) return blocked;
    const curator = service.agentRunner?.sessionContextCurator;
    if (!curator) {
      return c.json({ ok: false, error: 'Context curator unavailable' }, 503);
    }
    const result = await curator.curateNow(c.req.param('key'));
    return c.json({ ok: true, ...result });
  });

  authenticated.delete('/api/sessions/:key/context-items/:itemId', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) return blocked;
    const deleted = removeSessionContextItem(c.req.param('key'), c.req.param('itemId'));
    return c.json({ ok: true, deleted });
  });

  authenticated.get('/api/session-runs', (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) return blocked;
    return c.json({ ok: true, payload: { runs: service.sessions.listActiveRuns() } });
  });

  authenticated.get('/api/runtime/quit-impact', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) return blocked;
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true, payload: await service.sessions.getQuitImpact() });
  });

  authenticated.get('/api/sidebar/chat-list', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) {
      return blocked;
    }

    const projectLimit = parsePositiveInt(c.req.query('projectLimit'), 12, 50);
    const projectOffset = parseOffset(c.req.query('projectOffset'));
    const sessionPreviewLimit = parsePositiveInt(c.req.query('sessionPreviewLimit'), 5, 20);
    const inboxLimit = parsePositiveInt(c.req.query('inboxLimit'), 20, 100);
    const inboxOffset = parseOffset(c.req.query('inboxOffset'));
    const staleDays = parsePositiveInt(c.req.query('staleDays'), DEFAULT_SIDEBAR_STALE_DAYS, 3650);
    const updatedAfter = Date.now() - staleDays * 24 * 60 * 60 * 1000;
    const includeConversationId = c.req.query('includeConversationId')?.trim() || undefined;
    const rawSidebarFilter = c.req.query('sidebarFilter')?.trim();
    let sidebarFilter: SidebarSessionFilter = 'all';
    if (rawSidebarFilter) {
      const parsedFilter = SidebarSessionFilterSchema.safeParse(rawSidebarFilter);
      if (!parsedFilter.success) return c.json({ error: 'Invalid sidebarFilter' }, 400);
      sidebarFilter = parsedFilter.data;
    }
    const excludeAutomationRuns = c.req.query('excludeAutomationRuns') === 'true' ? true : undefined;

    const projectLayout = getSidebarLayout('projects');
    const projectFilters = { updatedAfter, includePinned: true, includeConversationId, sidebarFilter };
    const orderedProjects = projectLayout.itemIds.length
      ? sortBySidebarLayout(listAllSidebarProjects(service, projectFilters), projectLayout, (project) => project.id)
      : undefined;
    const projects = orderedProjects ? {
      items: orderedProjects.slice(projectOffset, projectOffset + projectLimit),
      total: orderedProjects.length,
      limit: projectLimit,
      offset: projectOffset,
      hasMore: projectOffset + projectLimit < orderedProjects.length,
    } : service.projects.listWithSidebarSessions({
      ...projectFilters, status: 'active', limit: projectLimit, offset: projectOffset,
    });
    const projectsWithLayouts = projects.items.map((project) => ({
      project, layout: getSidebarLayout(`project:${project.id}`),
    }));
    const rawProjectItems = await Promise.all(
      projectsWithLayouts.map(async ({ project, layout }) => {
        const sessions = await service.sessions.listSessions({
          projectId: project.id,
          limit: sessionPreviewLimit,
          offset: 0,
          sidebarContainerId: layout.itemIds.length ? layout.containerId : undefined,
          updatedAfter,
          excludePinned: true,
          excludeArchived: sidebarFilter === 'channel' || undefined,
          includeConversationId,
          rootConversationsOnly: true,
          sidebarFilter,
          excludeAutomationRuns,
          sortBy: 'updatedAt',
          sortOrder: 'desc',
        });
        return {
          project,
          sessions: sessions.items,
          sessionTotal: sessions.total,
          sessionHasMore: sessions.hasMore,
        };
      }),
    );
    const projectItems = sidebarFilter === 'automation' || sidebarFilter === 'channel'
      ? rawProjectItems.filter((entry) => entry.sessionTotal > 0)
      : rawProjectItems;
    const inboxLayout = getSidebarLayout('inbox');
    const hasInboxLayout = inboxLayout.itemIds.length > 0;
    const inboxPageSize = hasInboxLayout ? Math.min(inboxLimit, Math.max(0, 5000 - inboxOffset)) : inboxLimit;
    const inboxPage = await service.sessions.listSessions({
      unassigned: true,
      excludeArchived: sidebarFilter === 'channel' || undefined,
      limit: inboxPageSize,
      offset: hasInboxLayout ? Math.min(inboxOffset, 5000) : inboxOffset,
      sidebarContainerId: hasInboxLayout ? inboxLayout.containerId : undefined,
      updatedAfter,
      includePinned: true,
      includeConversationId,
      rootConversationsOnly: true,
      sidebarFilter,
      excludeAutomationRuns,
      sortBy: 'updatedAt',
      sortOrder: 'desc',
    });
    const inboxEffectiveTotal = hasInboxLayout ? Math.min(inboxPage.total, 5000) : inboxPage.total;
    const inbox = {
      ...inboxPage,
      limit: inboxLimit,
      offset: inboxOffset,
      hasMore: inboxOffset + inboxLimit < inboxEffectiveTotal,
    };
    const pinnedLayout = getSidebarLayout('pinned');
    const pinnedResult = await service.sessions.listSessions({
      status: SessionStatus.PINNED,
      limit: 5000,
      offset: 0,
      updatedAfter,
      includePinned: true,
      includeConversationId,
      rootConversationsOnly: true,
      sidebarFilter,
      excludeAutomationRuns,
      sortBy: 'updatedAt',
      sortOrder: 'desc',
    });
    const pinned = sortBySidebarLayout(pinnedResult.items, pinnedLayout, (session) => session.key);
    const layouts = Object.fromEntries([
      projectLayout,
      inboxLayout,
      pinnedLayout,
      ...projectsWithLayouts.map(({ layout }) => layout),
    ].map((layout) => [layout.containerId, { itemIds: layout.itemIds, revision: layout.revision }]));

    const parentIds = [
      ...projectItems.flatMap((entry) => entry.sessions.map((session) => session.key)),
      ...inbox.items.map((session) => session.key),
      ...pinned.map((session) => session.key),
    ];
    const activeSchedules = listActiveChatSchedulesByConversation(parentIds);
    const attachActiveSchedule = <T extends { key: string }>(session: T): T => {
      const activeSchedule = activeSchedules.get(session.key);
      return activeSchedule ? { ...session, activeSchedule } : session;
    };
    return c.json({
      ok: true,
      projects: {
        items: projectItems.map((entry) => ({
          ...entry,
          sessions: entry.sessions.map(attachActiveSchedule),
        })),
        total: projects.total,
        limit: projects.limit,
        offset: projects.offset,
        hasMore: projects.hasMore,
      },
      inbox: {
        ...inbox,
        items: inbox.items.map(attachActiveSchedule),
      },
      pinned: pinned.map(attachActiveSchedule),
      layouts,
      childrenByConversationId: listSidebarTaskGroups(parentIds),
    });
  });

  authenticated.put('/api/sidebar/layouts/:containerId', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) return blocked;
    const containerId = decodeURIComponent(c.req.param('containerId'));
    if (containerId !== 'projects' && containerId !== 'pinned' && containerId !== 'inbox' && !containerId.startsWith('project:')) {
      return c.json({ ok: false, error: 'Invalid sidebar container' }, 400);
    }
    const body = await c.req.json().catch(() => ({})) as { itemIds?: unknown; expectedRevision?: unknown };
    if (!Array.isArray(body.itemIds) || body.itemIds.length > 5000 || body.itemIds.some((id) => typeof id !== 'string' || !id.trim())) {
      return c.json({ ok: false, error: 'itemIds must be an array of non-empty strings' }, 400);
    }
    if (!Number.isInteger(body.expectedRevision) || (body.expectedRevision as number) < 0) {
      return c.json({ ok: false, error: 'expectedRevision must be a non-negative integer' }, 400);
    }
    const itemIds = body.itemIds as string[];
    const requested = new Set(itemIds);
    if (requested.size !== itemIds.length) {
      return c.json({ ok: false, error: 'itemIds must be unique' }, 400);
    }

    let eligibleIds: string[];
    if (containerId === 'projects') {
      if (itemIds.some((id) => !service.projects.get(id))) {
        return c.json({ ok: false, error: 'Project not found' }, 404);
      }
      eligibleIds = listAllSidebarProjects(service).map((project) => project.id);
    } else {
      const projectId = containerId.startsWith('project:') ? containerId.slice('project:'.length) : undefined;
      if (projectId && !service.projects.get(projectId)) {
        return c.json({ ok: false, error: 'Project not found' }, 404);
      }
      const sessions = await Promise.all(itemIds.map((id) => service.sessions.getSession(id)));
      const invalid = sessions.some((session) => {
        if (!session || session.status === 'archived') return true;
        if (containerId === 'pinned') return session.status !== 'pinned';
        if (session.status === 'pinned') return true;
        if (containerId === 'inbox') return Boolean(session.projectId);
        return session.projectId !== projectId;
      });
      if (invalid) return c.json({ ok: false, error: 'Sidebar item does not belong to the container' }, 409);
      const all = await service.sessions.listSessions({
        ...(containerId === 'pinned'
          ? { status: SessionStatus.PINNED }
          : containerId === 'inbox'
            ? { unassigned: true, excludeArchived: true }
            : { projectId, excludeArchived: true }),
        limit: 5000,
        offset: 0,
        sortBy: 'updatedAt',
        sortOrder: 'desc',
      });
      eligibleIds = all.items
        .filter((session) => containerId === 'pinned' || session.status !== SessionStatus.PINNED)
        .map((session) => session.key);
    }

    // A paginated client can only reorder the loaded prefix. Keep the rest in
    // the same order the next page would have returned before this edit.
    const remaining = eligibleIds.filter(id => !requested.has(id));
    const completeItemIds = remaining.length
      ? [...itemIds, ...sortBySidebarLayout(remaining, getSidebarLayout(containerId), id => id)]
      : itemIds;
    try {
      const layout = replaceSidebarLayout(containerId, completeItemIds, body.expectedRevision as number);
      return c.json({ ok: true, layout });
    } catch (error) {
      if (error instanceof SidebarLayoutConflictError) {
        return c.json({ ok: false, error: error.message, layout: error.current }, 409);
      }
      throw error;
    }
  });
}
