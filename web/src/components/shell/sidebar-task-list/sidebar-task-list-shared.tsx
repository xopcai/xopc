import type { SidebarTaskGroup } from '@xopcai/gateway-contract';
import { isAutomationConfigurationSession, resolveSessionIdentity } from '@xopcai/gateway-contract';
import { createContext, useContext, useState, type ReactNode } from 'react';

import { sidebarSectionLabelClass } from '@/components/shell/sidebar-create-section-header';
import { Skeleton } from '@/components/ui/skeleton';
import type { ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import type { Project } from '@/features/projects/api';
import type { listSessions } from '@/features/sessions/session-api';
import type { SessionMetadata } from '@/features/sessions/session.types';
import { cn } from '@/lib/cn';

export const TaskGroupsContext = createContext<Record<string, SidebarTaskGroup>>({});

export const SidebarAgentsContext = createContext<{
  defaultAgentId: string;
  byId: ReadonlyMap<string, ChatAgentOption>;
}>({
  defaultAgentId: 'main',
  byId: new Map(),
});

export function isSidebarConversation(session: SessionMetadata): boolean {
  return resolveSessionIdentity(session).source !== 'automation';
}

export function canMoveSessionToProject(session: SessionMetadata): boolean {
  if (session.projectId) return false;
  if (session.status === 'archived') return false;
  if (isAutomationConfigurationSession(session)) return false;
  const identity = resolveSessionIdentity(session);
  if (identity.source === 'system' || identity.source === 'automation') return false;
  if (identity.purpose !== 'chat') return false;
  return true;
}

export type SidebarDragPayload = {
  containerId: string;
  itemId: string;
  canMoveToProject?: boolean;
  sessionPinned?: boolean;
};

export const SidebarDragContext = createContext<{
  activeDrag: SidebarDragPayload | null;
  setActiveDrag: (payload: SidebarDragPayload | null) => void;
}>({
  activeDrag: null,
  setActiveDrag: () => undefined,
});

export function readSidebarDragPayload(
  dataTransfer: DataTransfer | null | undefined,
  fallback: SidebarDragPayload | null,
): SidebarDragPayload | null {
  try {
    const raw = dataTransfer?.getData(SIDEBAR_DRAG_MIME);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SidebarDragPayload>;
      if (typeof parsed.containerId === 'string' && typeof parsed.itemId === 'string') {
        return {
          containerId: parsed.containerId,
          itemId: parsed.itemId,
          canMoveToProject: parsed.canMoveToProject === true,
          sessionPinned: parsed.sessionPinned === true,
        };
      }
    }
  } catch {
    // Ignore malformed or external drag payloads.
  }
  return fallback;
}

export const PAGE_SIZE = 20;
export const OLDER_SESSION_PREVIEW_LIMIT = 4;
export const PROJECT_LIMIT = 12;
export const PROJECT_PREVIEW_LIMIT = 5;
export const SIDEBAR_STALE_DAYS = 60;
export const SIDEBAR_LOAD_MORE_THRESHOLD_PX = 100;
export const SIDEBAR_DRAG_MIME = 'application/x-xopc-sidebar-item';

export const SESSION_VIEWS = ['recent', 'projects'] as const;
export type SessionView = (typeof SESSION_VIEWS)[number];

export const SESSION_VIEW_STORAGE_KEY = 'xopc-web-sidebar-session-view';
export const SESSION_VIEW_ORDER_STORAGE_KEY = 'xopc-web-sidebar-session-view-order';

export function readSessionViewOrder(): SessionView[] {
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(SESSION_VIEW_ORDER_STORAGE_KEY) ?? 'null');
    if (Array.isArray(saved)) {
      const known = [...new Set(saved)].filter((value): value is SessionView => SESSION_VIEWS.some((view) => view === value));
      return [...known, ...SESSION_VIEWS.filter((view) => !known.includes(view))];
    }
  } catch {
    // An invalid or unavailable preference falls back to the default order.
  }
  return [...SESSION_VIEWS];
}

export function readSessionView(): SessionView {
  try {
    const saved = globalThis.localStorage?.getItem(SESSION_VIEW_STORAGE_KEY);
    return saved === 'projects' ? 'projects' : 'recent';
  } catch {
    return 'recent';
  }
}

export type RecentPeriod = 'today' | 'yesterday' | 'older';

export type MoveSessionPlacement = {
  targetSessionKey: string;
  after: boolean;
};

export type MoveSessionToProjectHandler = (
  sessionKey: string,
  projectId: string,
  placement?: MoveSessionPlacement,
  sourcePinned?: boolean,
) => void;

export type SidebarSortSpec = {
  containerId: string;
  itemId: string;
  itemIds: string[];
  onReorder: (containerId: string, itemIds: string[]) => void;
  canMoveToProject?: boolean;
  sessionPinned?: boolean;
  onMoveSessionToProject?: MoveSessionToProjectHandler;
};

export function moveSidebarItem(itemIds: string[], itemId: string, targetId: string, after: boolean): string[] {
  const next = itemIds.filter((id) => id !== itemId);
  const targetIndex = next.indexOf(targetId);
  if (targetIndex < 0) return itemIds;
  next.splice(targetIndex + (after ? 1 : 0), 0, itemId);
  return next;
}

export function orderSidebarItems<T>(items: T[], order: string[] | undefined, idOf: (item: T) => string): T[] {
  if (!order?.length) return items;
  const ranks = new Map(order.map((id, index) => [id, index]));
  return items
    .map((item, index) => ({ item, index, rank: ranks.get(idOf(item)) }))
    .sort((a, b) => {
      if (a.rank !== undefined && b.rank !== undefined) return a.rank - b.rank;
      if (a.rank !== undefined) return 1;
      if (b.rank !== undefined) return -1;
      return a.index - b.index;
    })
    .map(({ item }) => item);
}

export function SidebarSortableItem({ spec, children }: { spec?: SidebarSortSpec; children: ReactNode }) {
  const { activeDrag, setActiveDrag } = useContext(SidebarDragContext);
  const [dragging, setDragging] = useState(false);
  const [dropEdge, setDropEdge] = useState<'before' | 'after' | null>(null);
  if (!spec) return children;

  const isSameContainerDrag = activeDrag?.containerId === spec.containerId;
  const isCrossContainerProjectInsert = Boolean(
    activeDrag?.canMoveToProject
    && !activeDrag.sessionPinned
    && spec.containerId.startsWith('project:')
    && spec.onMoveSessionToProject,
  );
  // Allow same-container reorder even when a synthetic drop event omits dragStart context,
  // but never show project-sort bars while dragging an unbound session over a project container.
  const acceptsEdgeDrop = isCrossContainerProjectInsert
    || (activeDrag ? isSameContainerDrag && activeDrag.itemId !== spec.itemId : true);

  return (
    <div
      draggable
      className={cn(
        'relative cursor-grab transition-[opacity,transform] duration-200 ease-out active:cursor-grabbing',
        dragging && 'opacity-50',
      )}
      onDragStart={(event) => {
        event.stopPropagation();
        const payload: SidebarDragPayload = {
          containerId: spec.containerId,
          itemId: spec.itemId,
          ...(spec.canMoveToProject ? { canMoveToProject: true } : {}),
          ...(spec.sessionPinned ? { sessionPinned: true } : {}),
        };
        setDragging(true);
        setActiveDrag(payload);
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData(SIDEBAR_DRAG_MIME, JSON.stringify(payload));
      }}
      onDragEnd={(event) => {
        event.stopPropagation();
        setDragging(false);
        setDropEdge(null);
        setActiveDrag(null);
      }}
      onDragOver={(event) => {
        if (!acceptsEdgeDrop) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        const rect = event.currentTarget.getBoundingClientRect();
        setDropEdge(event.clientY >= rect.top + rect.height / 2 ? 'after' : 'before');
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropEdge(null);
      }}
      onDrop={(event) => {
        const source = readSidebarDragPayload(event.dataTransfer, activeDrag);
        if (!source) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const after = event.clientY >= rect.top + rect.height / 2;
        setDropEdge(null);
        if (source.containerId === spec.containerId) {
          event.preventDefault();
          event.stopPropagation();
          setActiveDrag(null);
          if (source.itemId === spec.itemId) return;
          spec.onReorder(
            spec.containerId,
            moveSidebarItem(spec.itemIds, source.itemId, spec.itemId, after),
          );
          return;
        }
        if (
          source.canMoveToProject
          && !source.sessionPinned
          && spec.containerId.startsWith('project:')
          && spec.onMoveSessionToProject
        ) {
          event.preventDefault();
          event.stopPropagation();
          setActiveDrag(null);
          spec.onMoveSessionToProject(
            source.itemId,
            spec.containerId.slice('project:'.length),
            { targetSessionKey: spec.itemId, after },
            source.sessionPinned,
          );
        }
      }}
    >
      {dropEdge === 'before' ? <span className="pointer-events-none absolute inset-x-1 top-0 z-30 h-0.5 rounded-full bg-accent" /> : null}
      {children}
      {dropEdge === 'after' ? <span className="pointer-events-none absolute inset-x-1 bottom-0 z-30 h-0.5 rounded-full bg-accent" /> : null}
    </div>
  );
}

export type ProjectSidebarGroup = {
  project: Project;
  sessions: SessionMetadata[];
  sessionHasMore: boolean;
  sessionLoading?: boolean;
};

export type SidebarSessionPage = Awaited<ReturnType<typeof listSessions>>;

export function sessionTitle(s: SessionMetadata, unnamedLabel: string): string {
  return s.name?.trim() || unnamedLabel;
}

/** Active chat session key from `/chat/:key` (excludes `/chat/new`). */
export function chatConversationIdFromPath(pathname: string): string | undefined {
  const m = /^\/chat\/([^/]+)$/.exec(pathname);
  if (!m) return undefined;
  const seg = decodeURIComponent(m[1]);
  if (seg === 'new') return undefined;
  return seg;
}

export function interpolate(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => String(params[key] ?? ''));
}

export function sessionUpdatedAtMs(session: SessionMetadata): number {
  const timestamp = new Date(session.updatedAt).getTime();
  return Number.isFinite(timestamp) ? timestamp : 0;
}

export function groupRecentSessions(sessions: SessionMetadata[]): Record<RecentPeriod, SessionMetadata[]> {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const groups: Record<RecentPeriod, SessionMetadata[]> = { today: [], yesterday: [], older: [] };
  for (const session of sessions) {
    const updatedAt = sessionUpdatedAtMs(session);
    const period = updatedAt >= today.getTime() ? 'today' : updatedAt >= yesterday.getTime() ? 'yesterday' : 'older';
    groups[period].push(session);
  }
  return groups;
}

export function rowShellClass(isActive: boolean): string {
  return cn(
    'sidebar-hover-row group relative flex min-h-[2.125rem] w-full min-w-0 items-center rounded-lg pr-1 text-left text-[0.9375rem] leading-[1.375rem] transition-colors duration-200 ease-out',
    'pl-6',
    'focus-within:outline-none',
    isActive
      ? 'bg-accent-soft font-medium text-fg before:pointer-events-none before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-accent'
      : 'font-normal text-fg-muted hover:bg-surface-hover hover:text-fg',
  );
}

export const sidebarSectionButtonClass = cn(
  sidebarSectionLabelClass,
  'transition-colors hover:text-fg-muted',
);

export function SidebarSessionSkeletonRow({ indented = false }: { indented?: boolean }) {
  return (
    <div className={cn('flex items-center gap-2 p-1.5', indented && 'pl-6')}>
      <div className="min-w-0 flex-1">
        <Skeleton className="h-3 w-4/5 animate-none" />
        <Skeleton className="mt-1.5 h-2.5 w-2/5 animate-none" />
      </div>
    </div>
  );
}

/** Mirrors the sidebar's section hierarchy so first load has a stable footprint. */
export function SidebarTaskListSkeleton() {
  return (
    <div className="flex flex-col gap-3 px-2 py-4" aria-busy="true">
      <div>
        <Skeleton className="mb-1.5 h-2.5 w-14 animate-none" />
        <SidebarSessionSkeletonRow />
      </div>
      <div>
        <Skeleton className="mb-1.5 h-2.5 w-16 animate-none" />
        <div className="flex flex-col gap-0.5">
          <SidebarSessionSkeletonRow />
          <SidebarSessionSkeletonRow indented />
          <SidebarSessionSkeletonRow indented />
        </div>
      </div>
      <div>
        <Skeleton className="mb-1.5 h-2.5 w-12 animate-none" />
        <SidebarSessionSkeletonRow />
        <SidebarSessionSkeletonRow />
      </div>
    </div>
  );
}
