import * as Dialog from '@radix-ui/react-dialog';
import { ChevronDown, Loader2, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { Skeleton } from '@/components/ui/skeleton';
import type { Project } from '@/features/projects/api';
import { listSessions } from '@/features/sessions/session-api';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

import { SidebarSessionRows } from './sidebar-session-rows';
import {
  formatCompactSessionTime,
  interpolate,
  MORE_ROWS,
  PROJECT_EXPAND_STEP,
  sessionTitle,
  type SidebarSessionPage,
} from './sidebar-task-list-shared';

type Scope = {
  project?: Project;
  sb: ReturnType<typeof messages>['sidebar'];
  onNavigate?: () => void;
};

const actionClass = 'flex h-7 items-center gap-0.5 rounded-md px-0.5 text-xs font-medium text-fg-subtle hover:bg-surface-hover hover:text-fg-muted focus-visible:ring-2 focus-visible:ring-accent';

export function SidebarGroupActions({
  project, sb, onNavigate, hasMore, remaining, expanded, loading, onLoadMore, onCollapse,
}: Scope & {
  hasMore: boolean;
  remaining?: number;
  expanded: boolean;
  loading?: boolean;
  onLoadMore: () => void;
  onCollapse: () => void;
}) {
  if (!hasMore && !expanded) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-1 pl-0.5">
      {hasMore && (
        <button type="button" className={actionClass} onClick={onLoadMore} disabled={loading} aria-busy={loading || undefined}>
          {loading ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <ChevronDown className="size-3" aria-hidden />}
          {remaining && remaining > 0
            ? interpolate(sb.projectShowNext, { count: Math.min(remaining, PROJECT_EXPAND_STEP) })
            : sb.projectShowMore}
        </button>
      )}
      {expanded && (
        <button type="button" className={actionClass} onClick={(event) => {
          const section = event.currentTarget.closest('section');
          onCollapse();
          requestAnimationFrame(() => section?.scrollIntoView?.({ block: 'nearest' }));
        }}>
          {!hasMore && <ChevronDown className="size-3 rotate-180" aria-hidden />}
          {sb.projectShowLess}
        </button>
      )}
      <Dialog.Root>
        <Dialog.Trigger className={`${actionClass} ml-auto`}>{sb.projectViewAll}</Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
          <Dialog.Content aria-describedby={undefined} className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(38rem,calc(100dvh-2rem))] w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-float focus:outline-none">
            <GroupBrowser project={project} sb={sb} onNavigate={onNavigate} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

function GroupBrowser({ project, sb, onNavigate }: Scope) {
  const [search, setSearch] = useState('');
  return (
    <>
      <div className="shrink-0 space-y-3 border-b border-edge p-4">
        <div className="flex items-center gap-2">
          <Dialog.Title className="min-w-0 flex-1 truncate text-base font-semibold text-fg">
            {project?.name ?? sb.inboxHeading} · {sb.viewAllSessions}
          </Dialog.Title>
          <Dialog.Close className={actionClass} aria-label={sb.projectCloseList}><X className="size-4" /></Dialog.Close>
        </div>
        <label className="flex items-center gap-2 rounded-lg border border-edge bg-surface-base px-3 focus-within:border-accent">
          <Search className="size-4 text-fg-muted" aria-hidden />
          <input autoFocus type="search" value={search} onChange={event => setSearch(event.target.value)}
            aria-label={sb.sessionFilters.search} placeholder={sb.sessionFilters.search}
            className="h-9 min-w-0 flex-1 bg-transparent text-sm text-fg outline-none" />
        </label>
      </div>
      <GroupResults key={search.trim()} search={search.trim()} project={project} sb={sb} onNavigate={onNavigate} />
    </>
  );
}

// Each search owns its pages. Changing the query or dismissing the dialog
// releases the list without touching the sidebar's expansion or scroll position.
function GroupResults({ project, sb, onNavigate, search }: Scope & { search: string }) {
  const language = useLocaleStore(state => state.language);
  const unnamed = messages(language).chat.newSession;
  const [page, setPage] = useState<SidebarSessionPage>();
  const [request, setRequest] = useState({ offset: 0 });
  const [failed, setFailed] = useState(false);
  const loading = page?.offset !== request.offset;
  const projectId = project?.id;

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const result = await listSessions({
          ...(projectId ? { projectId } : { unassigned: true }),
          search: search || undefined,
          sidebarOrder: 'recent',
          rootConversationsOnly: true,
          excludeAutomationRuns: true,
          excludeArchived: true,
          includePinned: true,
          offset: request.offset,
          limit: MORE_ROWS,
        });
        if (cancelled) return;
        setPage(previous => previous ? {
          ...result,
          items: [...new Map([...previous.items, ...result.items].map(row => [row.key, row])).values()],
        } : result);
      } catch {
        if (!cancelled) setFailed(true);
      }
    };
    const timer = window.setTimeout(() => void load(), search && !request.offset ? 180 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [projectId, request, search]);

  const loadNext = () => {
    if (page?.hasMore && !loading) setRequest({ offset: page.offset + page.limit });
  };
  return (
    <div data-sidebar-scrollport="" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3" onScroll={event => {
      const el = event.currentTarget;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 400) loadNext();
    }}>
      <div className="flex flex-col gap-0.5">
        <SidebarSessionRows sessions={page?.items ?? []}>{session => (
          <Dialog.Close asChild key={session.key}>
            <Link to={`/chat/${encodeURIComponent(session.key)}`} onClick={onNavigate}
              className="sidebar-hover-row flex h-[1.875rem] items-center gap-3 rounded-md px-2 text-sm text-fg hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent">
              <span className="min-w-0 flex-1 truncate">{sessionTitle(session, unnamed)}</span>
              <time className="shrink-0 text-xs text-fg-subtle">{formatCompactSessionTime(session.updatedAt,
                { justNow: sb.relativeTimeJustNow, yesterday: sb.relativeTimeYesterday }, language)}</time>
            </Link>
          </Dialog.Close>
        )}</SidebarSessionRows>
      </div>
      {failed ? (
        <div role="alert" className="p-3 text-sm text-fg-muted">
          {sb.sessionFilters.error}
          <button type="button" className={actionClass} onClick={() => {
            setFailed(false);
            setRequest({ ...request });
          }}>{sb.sessionFilters.retry}</button>
        </div>
      ) : loading ? (
        <div className="space-y-2 p-2">{Array.from({ length: page ? 1 : 6 }, (_, i) => <Skeleton key={i} className="h-6" />)}</div>
      ) : page?.hasMore ? (
        <button type="button" className={actionClass} onClick={loadNext}>{sb.sessionFilters.more}</button>
      ) : !page?.items.length ? (
        <p className="p-3 text-center text-sm text-fg-muted">{sb.sessionFilters.empty}</p>
      ) : null}
    </div>
  );
}
