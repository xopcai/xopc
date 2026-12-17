import * as Dialog from '@radix-ui/react-dialog';
import { ChevronDown, Loader2, Search, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { Skeleton } from '@/components/ui/skeleton';
import type { Project } from '@/features/projects/api';
import { listSessions } from '@/features/sessions/session-api';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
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

type QueryState = {
  search: string;
  offset: number;
  retryToken: number;
  page?: SidebarSessionPage;
  failed: boolean;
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
  const [open, setOpen] = useState(false);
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
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Trigger className={`${actionClass} ml-auto`}>{sb.projectViewAll}</Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
          <GroupBrowser project={project} sb={sb} onNavigate={onNavigate} onClose={() => setOpen(false)} />
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

// Each search owns its pages. Changing the query or dismissing the dialog
// releases the list without touching the sidebar's expansion or scroll position.
function GroupBrowser({ project, sb, onNavigate, onClose }: Scope & { onClose: () => void }) {
  const navigate = useNavigate();
  const language = useLocaleStore(state => state.language);
  const unnamed = messages(language).chat.newSession;
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollportRef = useRef<HTMLDivElement>(null);
  const keyboardNavRef = useRef(false);
  const pendingScrollRef = useRef(false);
  const [search, setSearch] = useState('');
  const trimmedSearch = search.trim();
  const [queryState, setQueryState] = useState<QueryState>({
    search: '',
    offset: 0,
    retryToken: 0,
    failed: false,
  });
  const [selection, setSelection] = useState({ search: '', index: 0 });
  const projectId = project?.id;

  const isCurrentQuery = queryState.search === trimmedSearch;
  const activeOffset = isCurrentQuery ? queryState.offset : 0;
  const activeRetryToken = isCurrentQuery ? queryState.retryToken : 0;
  const page = isCurrentQuery ? queryState.page : undefined;
  const failed = isCurrentQuery ? queryState.failed : false;
  const loading = page?.offset !== activeOffset;
  const items = page?.items ?? [];

  const rawSelectedIndex = selection.search === trimmedSearch ? selection.index : 0;
  const activeIndex = items.length > 0 ? Math.min(Math.max(0, rawSelectedIndex), items.length - 1) : -1;
  const activeSession = activeIndex >= 0 ? items[activeIndex] : undefined;

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const result = await listSessions({
          ...(projectId ? { projectId } : { unassigned: true }),
          search: trimmedSearch || undefined,
          sidebarOrder: 'recent',
          rootConversationsOnly: true,
          excludeAutomationRuns: true,
          excludeArchived: true,
          includePinned: true,
          offset: activeOffset,
          limit: MORE_ROWS,
        });
        if (cancelled) return;
        setQueryState(previous => {
          const previousItems = previous.search === trimmedSearch && previous.page && activeOffset > 0
            ? previous.page.items
            : [];
          return {
            search: trimmedSearch,
            offset: activeOffset,
            retryToken: activeRetryToken,
            failed: false,
            page: previousItems.length
              ? {
                ...result,
                items: [...new Map([...previousItems, ...result.items].map(row => [row.key, row])).values()],
              }
              : result,
          };
        });
      } catch {
        if (!cancelled) {
          setQueryState(previous => ({
            search: trimmedSearch,
            offset: activeOffset,
            retryToken: activeRetryToken,
            page: previous.search === trimmedSearch ? previous.page : undefined,
            failed: true,
          }));
        }
      }
    };
    const timer = window.setTimeout(() => void load(), trimmedSearch && !activeOffset ? 180 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [projectId, trimmedSearch, activeOffset, activeRetryToken]);

  const scrollRowIntoView = (index: number) => {
    const row = scrollportRef.current?.querySelector<HTMLElement>(`[data-group-session-index="${index}"]`);
    row?.scrollIntoView?.({ block: 'nearest' });
  };

  useLayoutEffect(() => {
    if (!pendingScrollRef.current || activeIndex < 0) return;
    pendingScrollRef.current = false;
    scrollRowIntoView(activeIndex);
  }, [activeIndex, items.length]);

  const loadNext = () => {
    if (page?.hasMore && !loading) {
      setQueryState(previous => ({
        search: trimmedSearch,
        offset: page.offset + page.limit,
        retryToken: activeRetryToken,
        page: previous.search === trimmedSearch ? previous.page : page,
        failed: false,
      }));
    }
  };

  const handleSearchChange = (nextValue: string) => {
    setSearch(nextValue);
    const nextTrimmed = nextValue.trim();
    if (nextTrimmed !== trimmedSearch) {
      setQueryState({ search: nextTrimmed, offset: 0, retryToken: 0, failed: false });
      setSelection({ search: nextTrimmed, index: 0 });
      keyboardNavRef.current = false;
      pendingScrollRef.current = false;
      if (scrollportRef.current) scrollportRef.current.scrollTop = 0;
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!items.length) return;
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const base = activeIndex < 0 ? 0 : activeIndex;
      const nextIndex = Math.min(Math.max(0, base + delta), items.length - 1);
      keyboardNavRef.current = true;
      if (nextIndex === activeIndex) {
        scrollRowIntoView(nextIndex);
      } else {
        pendingScrollRef.current = true;
        setSelection({ search: trimmedSearch, index: nextIndex });
      }
      if (delta > 0 && nextIndex >= items.length - 5) {
        loadNext();
      }
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('[data-group-session-index]')) {
        inputRef.current?.focus();
      }
      return;
    }

    if (event.key === 'Enter') {
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('button, a')) return;
      if (!activeSession) return;
      event.preventDefault();
      navigate(`/chat/${encodeURIComponent(activeSession.key)}`);
      onClose();
      onNavigate?.();
    }
  };

  const heading = `${project?.name ?? sb.inboxHeading} · ${sb.viewAllSessions}`;

  return (
    <Dialog.Content
      aria-describedby={undefined}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        inputRef.current?.focus();
      }}
      onKeyDown={handleKeyDown}
      className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(38rem,calc(100dvh-2rem))] w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-float focus:outline-none"
    >
      <div className="shrink-0 space-y-3 border-b border-edge p-4">
        <div className="flex items-center gap-2">
          <Dialog.Title className="min-w-0 flex-1 truncate text-base font-semibold text-fg">
            {heading}
          </Dialog.Title>
          <Dialog.Close className={actionClass} aria-label={sb.projectCloseList}><X className="size-4" /></Dialog.Close>
        </div>
        <label className="flex items-center gap-2 rounded-lg border border-edge bg-surface-base px-3 focus-within:border-accent">
          <Search className="size-4 text-fg-muted" aria-hidden />
          <input
            ref={inputRef}
            autoFocus
            type="search"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeSession ? `${listId}-option-${activeIndex}` : undefined}
            value={search}
            onChange={event => handleSearchChange(event.target.value)}
            aria-label={sb.sessionFilters.search}
            placeholder={sb.sessionFilters.search}
            className="h-9 min-w-0 flex-1 bg-transparent text-sm text-fg outline-none"
          />
        </label>
      </div>
      <div
        ref={scrollportRef}
        data-sidebar-scrollport=""
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3"
        onScroll={event => {
          const el = event.currentTarget;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 400) loadNext();
        }}
      >
        <div id={listId} role="listbox" aria-label={heading} className="flex flex-col gap-0.5">
          <SidebarSessionRows sessions={items} activeIndex={activeIndex >= 0 ? activeIndex : undefined}>{(session, index) => {
            const isSelected = index === activeIndex;
            return (
              <Dialog.Close asChild key={session.key}>
                <Link
                  id={`${listId}-option-${index}`}
                  role="option"
                  aria-selected={isSelected}
                  data-group-session-index={index}
                  data-active={isSelected ? 'true' : undefined}
                  to={`/chat/${encodeURIComponent(session.key)}`}
                  onClick={onNavigate}
                  onFocus={() => setSelection({ search: trimmedSearch, index })}
                  onMouseEnter={() => {
                    if (keyboardNavRef.current) return;
                    setSelection({ search: trimmedSearch, index });
                  }}
                  onMouseMove={() => {
                    if (!keyboardNavRef.current) return;
                    keyboardNavRef.current = false;
                    setSelection({ search: trimmedSearch, index });
                  }}
                  className={cn(
                    'sidebar-hover-row flex h-[1.875rem] items-center gap-3 rounded-md px-2 text-sm text-fg focus-visible:ring-2 focus-visible:ring-accent',
                    isSelected ? 'bg-surface-hover' : 'hover:bg-surface-inset',
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{sessionTitle(session, unnamed)}</span>
                  <time className="shrink-0 text-xs text-fg-subtle">{formatCompactSessionTime(session.updatedAt,
                    { justNow: sb.relativeTimeJustNow, yesterday: sb.relativeTimeYesterday }, language)}</time>
                </Link>
              </Dialog.Close>
            );
          }}</SidebarSessionRows>
        </div>
        {failed ? (
          <div role="alert" className="p-3 text-sm text-fg-muted">
            {sb.sessionFilters.error}
            <button type="button" className={actionClass} onClick={() => {
              setQueryState(previous => ({
                ...previous,
                failed: false,
                retryToken: previous.retryToken + 1,
              }));
            }}>{sb.sessionFilters.retry}</button>
          </div>
        ) : loading ? (
          <div className="space-y-2 p-2">{Array.from({ length: page ? 1 : 6 }, (_, i) => <Skeleton key={i} className="h-6" />)}</div>
        ) : page?.hasMore ? (
          <button type="button" className={actionClass} onClick={loadNext}>{sb.sessionFilters.more}</button>
        ) : !items.length ? (
          <p className="p-3 text-center text-sm text-fg-muted">{sb.sessionFilters.empty}</p>
        ) : null}
      </div>
    </Dialog.Content>
  );
}
