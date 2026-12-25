import type {
  CalendarEventCategory,
  CalendarEventCreateInput,
  CalendarEventUpdateInput,
  CalendarOccurrence,
} from '@xopcai/gateway-contract';
import {
  ChevronLeft,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { subscribeAppEvent } from '@/lib/app-events';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';
import { AgendaView } from './agenda-view';
import {
  createCalendarEvent,
  deleteCalendarEvent,
  fetchCalendarEvent,
  fetchCalendarOccurrences,
  getBrowserTimezone,
  updateCalendarEvent,
} from './calendar-api';
import { calendarCopy } from './calendar-copy';
import {
  formatHeaderTitle,
  getVisibleRange,
  isSameLocalDay,
  shiftAnchorDate,
  startOfLocalDay,
  toLocalDateKey,
  type CalendarViewMode,
} from './calendar-utils';
import { CreateEventModal, type CreateEventDraft } from './create-event-modal';
import { EventInspector, type InspectorDraft } from './event-inspector';
import { MiniMonthCalendar } from './mini-month-calendar';
import { MonthView } from './month-view';
import { TimeGridView } from './time-grid-view';

const VIEW_MODES: readonly CalendarViewMode[] = ['day', 'week', 'month', 'agenda'];

function CalendarCanvasSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 bg-surface-panel p-4" aria-busy>
      <div className="grid grid-cols-7 gap-2">
        {Array.from({ length: 7 }).map((_, i) => (
          <Skeleton key={i} className="h-8 rounded-md" />
        ))}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-7 gap-2">
        {Array.from({ length: 7 }).map((_, i) => (
          <div key={i} className="flex flex-col gap-3">
            <Skeleton className="h-16 rounded-lg" />
            <Skeleton className="h-24 rounded-lg" />
            <Skeleton className="h-14 rounded-lg" />
          </div>
        ))}
      </div>
    </div>
  );
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

export function CalendarWorkspace({ headerMain }: { headerMain?: ReactNode } = {}) {
  const language = useLocaleStore((s) => s.language);
  const copy = useMemo(() => calendarCopy(language), [language]);
  const setPageHeader = usePageHeaderStore((s) => s.setPageHeader);
  const clearPageHeader = usePageHeaderStore((s) => s.clearPageHeader);
  const [searchParams, setSearchParams] = useSearchParams();

  const [view, setView] = useState<CalendarViewMode>('week');
  const [anchorDate, setAnchorDate] = useState<Date>(() => startOfLocalDay(new Date()));
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [searchText, setSearchText] = useState('');
  const [selectedSources, setSelectedSources] = useState<string[]>([]);
  const [selectedCategories, setSelectedCategories] = useState<CalendarEventCategory[]>([]);
  const [createDraft, setCreateDraft] = useState<CreateEventDraft | null>(null);
  const [inspector, setInspector] = useState<InspectorDraft | null>(null);
  const [lastConflicts, setLastConflicts] = useState<CalendarOccurrence[]>([]);

  const visibleRange = useMemo(() => getVisibleRange(anchorDate, view), [anchorDate, view]);
  const timezone = useMemo(() => getBrowserTimezone(), []);

  const swrKey = useMemo(
    () => [
      'calendar-occurrences',
      visibleRange.start.toISOString(),
      visibleRange.end.toISOString(),
      timezone,
      selectedSources.join(','),
      selectedCategories.join(','),
      searchText.trim(),
    ] as const,
    [visibleRange.start, visibleRange.end, timezone, selectedSources, selectedCategories, searchText],
  );

  const { data, isLoading, mutate } = useSWR(
    swrKey,
    () =>
      fetchCalendarOccurrences({
        start: visibleRange.start.toISOString(),
        end: visibleRange.end.toISOString(),
        timezone,
        sources: selectedSources.length ? selectedSources : undefined,
        categories: selectedCategories.length ? selectedCategories : undefined,
        search: searchText.trim() || undefined,
      }),
    { keepPreviousData: true },
  );

  const occurrences = data?.occurrences ?? [];
  const sources = data?.sources ?? [];

  // Live refresh whenever an Agent or another tab modifies the calendar
  useEffect(() => {
    return subscribeAppEvent('calendar-updated', () => {
      void mutate();
    });
  }, [mutate]);

  // Keep open edit inspector in sync with refreshed occurrence data
  useEffect(() => {
    if (inspector?.mode !== 'edit') return;
    const match =
      occurrences.find((occ) => occ.occurrenceId === inspector.occurrence.occurrenceId) ??
      occurrences.find((occ) => occ.eventId === inspector.occurrence.eventId);
    if (match && match.revision !== inspector.occurrence.revision) {
      setInspector({ mode: 'edit', occurrence: match });
    }
  }, [occurrences, inspector]);

  // Deep-link `/calendar?event=<eventId>` from chat delivery cards or Home card
  const eventIdParam = searchParams.get('event')?.trim() ?? '';
  useEffect(() => {
    if (!eventIdParam) return;
    let cancelled = false;
    void fetchCalendarEvent(eventIdParam)
      .then((event) => {
        if (cancelled) return;
        const startDate = new Date(event.startAtMs);
        setAnchorDate(startOfLocalDay(startDate));
        const occ: CalendarOccurrence = {
          ...event,
          occurrenceId: event.id,
          eventId: event.id,
          occurrenceDate: toLocalDateKey(startDate),
          isRecurringInstance: Boolean(event.recurrence),
        };
        setInspector({ mode: 'edit', occurrence: occ });
        setLastConflicts([]);
      })
      .catch(() => {
        // Ignore deleted/missing event deep-links
      });
    return () => {
      cancelled = true;
    };
  }, [eventIdParam]);

  const clearEventParam = useCallback(() => {
    if (!searchParams.has('event')) return;
    const next = new URLSearchParams(searchParams);
    next.delete('event');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const openNewEvent = useCallback((startAtMs?: number, endAtMs?: number, allDay = false) => {
    clearEventParam();
    const now = new Date();
    const defaultHour = isSameLocalDay(anchorDate, now)
      ? Math.min(22, Math.max(9, now.getHours() + 1))
      : 9;
    const defaultStart = new Date(
      anchorDate.getFullYear(),
      anchorDate.getMonth(),
      anchorDate.getDate(),
      defaultHour,
      0,
      0,
      0,
    ).getTime();
    const s = startAtMs ?? defaultStart;
    const e = endAtMs ?? s + 60 * 60_000;
    setCreateDraft({ startAtMs: s, endAtMs: e, allDay });
  }, [anchorDate, clearEventParam]);

  const openCreateOnDay = useCallback((day: Date) => {
    clearEventParam();
    const now = new Date();
    const defaultHour = isSameLocalDay(day, now)
      ? Math.min(22, Math.max(9, now.getHours() + 1))
      : 9;
    const startMs = new Date(
      day.getFullYear(),
      day.getMonth(),
      day.getDate(),
      defaultHour,
      0,
      0,
      0,
    ).getTime();
    setCreateDraft({
      startAtMs: startMs,
      endAtMs: startMs + 60 * 60_000,
      allDay: false,
    });
  }, [clearEventParam]);

  const handleSelectOccurrence = useCallback(
    (occ: CalendarOccurrence) => {
      clearEventParam();
      setLastConflicts([]);
      setInspector({ mode: 'edit', occurrence: occ });
    },
    [clearEventParam],
  );

  const handleCloseInspector = useCallback(() => {
    clearEventParam();
    setInspector(null);
    setLastConflicts([]);
  }, [clearEventParam]);

  // Global keyboard shortcuts (Notion Calendar style)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (createDraft) return;
      if (isTypingTarget(e.target)) {
        if (e.key === 'Escape') {
          (e.target as HTMLElement).blur();
        }
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 't') {
        e.preventDefault();
        setAnchorDate(startOfLocalDay(new Date()));
      } else if (key === 'd') {
        e.preventDefault();
        setView('day');
      } else if (key === 'w') {
        e.preventDefault();
        setView('week');
      } else if (key === 'm') {
        e.preventDefault();
        setView('month');
      } else if (key === 'a') {
        e.preventDefault();
        setView('agenda');
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setAnchorDate((prev) => shiftAnchorDate(prev, view, -1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setAnchorDate((prev) => shiftAnchorDate(prev, view, 1));
      } else if (key === 'n' || key === 'c') {
        e.preventDefault();
        openNewEvent();
      } else if (e.key === 'Escape' && inspector) {
        e.preventDefault();
        handleCloseInspector();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [view, inspector, createDraft, openNewEvent, handleCloseInspector]);

  const handleCreate = useCallback(
    async (input: CalendarEventCreateInput) => {
      const res = await createCalendarEvent(input);
      setLastConflicts(res.conflicts);
      await mutate();
      if (res.conflicts.length > 0) {
        const occ: CalendarOccurrence = {
          ...res.event,
          occurrenceId: res.event.id,
          eventId: res.event.id,
          occurrenceDate: toLocalDateKey(new Date(res.event.startAtMs)),
          isRecurringInstance: Boolean(res.event.recurrence),
        };
        setInspector({ mode: 'edit', occurrence: occ });
      }
    },
    [mutate],
  );

  const handleUpdate = useCallback(
    async (eventId: string, patch: CalendarEventUpdateInput) => {
      const res = await updateCalendarEvent(eventId, patch);
      setLastConflicts(res.conflicts);
      await mutate();
      setInspector((prev) => {
        if (prev?.mode !== 'edit') return prev;
        return {
          mode: 'edit',
          occurrence: {
            ...res.event,
            occurrenceId:
              prev.occurrence.isRecurringInstance && patch.scope !== 'occurrence'
                ? `${res.event.id}::${prev.occurrence.occurrenceDate}`
                : res.event.id,
            eventId: res.event.id,
            occurrenceDate: toLocalDateKey(new Date(res.event.startAtMs)),
            isRecurringInstance: Boolean(res.event.recurrence),
          },
        };
      });
    },
    [mutate],
  );

  const handleMoveOccurrence = useCallback(
    async (occ: CalendarOccurrence, nextStartAtMs: number, nextEndAtMs: number) => {
      const res = await updateCalendarEvent(occ.eventId, {
        startAt: new Date(nextStartAtMs).toISOString(),
        endAt: new Date(nextEndAtMs).toISOString(),
        expectedRevision: occ.revision,
        ...(occ.isRecurringInstance
          ? { scope: 'occurrence', occurrenceDate: occ.occurrenceDate }
          : {}),
      });
      setLastConflicts(res.conflicts);
      await mutate();
    },
    [mutate],
  );

  const handleDelete = useCallback(
    async (
      eventId: string,
      options: { expectedRevision?: number; scope?: 'series' | 'occurrence'; occurrenceDate?: string },
    ) => {
      await deleteCalendarEvent(eventId, options);
      handleCloseInspector();
      await mutate();
    },
    [mutate, handleCloseInspector],
  );

  const headerTitle = useMemo(
    () => formatHeaderTitle(anchorDate, view, language),
    [anchorDate, view, language],
  );

  const selectedOccurrenceId = inspector?.mode === 'edit' ? inspector.occurrence.occurrenceId : null;

  const calendarControlsLeft = (
    <div className="flex items-center gap-1.5 sm:gap-2">
      <button
        type="button"
        onClick={() => setSidebarOpen((open) => !open)}
        title={copy.toggleSidebar}
        aria-label={copy.toggleSidebar}
        className="hidden rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg md:inline-flex"
      >
        {sidebarOpen ? (
          <PanelLeftClose className="size-4" aria-hidden />
        ) : (
          <PanelLeftOpen className="size-4" aria-hidden />
        )}
      </button>

      <Button
        type="button"
        variant="secondary"
        className="h-8 px-2.5 text-xs"
        onClick={() => setAnchorDate(startOfLocalDay(new Date()))}
      >
        {copy.today}
      </Button>

      <div className="flex items-center">
        <button
          type="button"
          onClick={() => setAnchorDate((prev) => shiftAnchorDate(prev, view, -1))}
          aria-label="Previous"
          className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          <ChevronLeft className="size-4" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => setAnchorDate((prev) => shiftAnchorDate(prev, view, 1))}
          aria-label="Next"
          className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          <ChevronRight className="size-4" aria-hidden />
        </button>
      </div>
    </div>
  );

  const calendarControlsRight = (
    <div className="flex items-center gap-2">
      {/* Lightweight Search */}
      <div className="relative hidden lg:block">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
        <input
          type="text"
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          placeholder={copy.searchPlaceholder}
          aria-label={copy.searchPlaceholder}
          className="h-8 w-44 rounded-lg border border-edge bg-surface-grouped pl-8 pr-7 text-xs text-fg placeholder:text-fg-subtle focus:border-accent focus:bg-surface-panel focus:outline-none xl:w-56"
        />
        {searchText ? (
          <button
            type="button"
            onClick={() => setSearchText('')}
            aria-label="Clear search"
            className="absolute top-1/2 right-2 -translate-y-1/2 text-fg-subtle hover:text-fg"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        ) : null}
      </div>

      {/* Segmented View Switcher */}
      <div
        role="tablist"
        aria-label="Calendar view"
        className="flex items-center rounded-lg bg-surface-grouped p-0.5"
      >
        {VIEW_MODES.map((mode) => (
          <button
            key={mode}
            type="button"
            role="tab"
            aria-selected={view === mode}
            onClick={() => setView(mode)}
            className={cn(
              'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
              view === mode
                ? 'bg-surface-panel text-fg shadow-xs'
                : 'text-fg-muted hover:text-fg',
            )}
          >
            {copy.views[mode]}
          </button>
        ))}
      </div>
    </div>
  );

  const newEventButton = useMemo(
    () => (
      <Button
        type="button"
        variant="primary"
        className="h-8 px-3 text-xs"
        aria-label={copy.newEvent}
        onClick={() => openNewEvent()}
      >
        <Plus className="size-3.5" aria-hidden />
        <span className="hidden sm:inline">{copy.newEvent}</span>
      </Button>
    ),
    [copy.newEvent, openNewEvent],
  );

  useLayoutEffect(() => {
    if (!headerMain) return;
    setPageHeader({
      startExtra: null,
      main: headerMain,
      end: newEventButton,
    });
  }, [headerMain, newEventButton, setPageHeader]);

  useLayoutEffect(() => {
    if (headerMain) return;
    setPageHeader({
      startExtra: calendarControlsLeft,
      main: (
        <h1 className="min-w-0 truncate text-sm font-semibold tracking-tight text-fg sm:text-base">
          {headerTitle}
        </h1>
      ),
      end: (
        <div className="flex items-center gap-2">
          {calendarControlsRight}
          {newEventButton}
        </div>
      ),
      className: 'border-b border-edge-subtle',
    });
  }, [copy, headerMain, headerTitle, newEventButton, openNewEvent, searchText, setPageHeader, sidebarOpen, view]);

  useLayoutEffect(() => () => clearPageHeader(), [clearPageHeader]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-base">
      {headerMain ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-edge-subtle bg-surface-base px-3 py-2 sm:px-4">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            {calendarControlsLeft}
            <h1 className="min-w-0 truncate text-sm font-semibold tracking-tight text-fg sm:text-base">
              {headerTitle}
            </h1>
          </div>
          {calendarControlsRight}
        </div>
      ) : null}
      {/* Main 3-Pane Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Collapsible Mini Month + Source/Category Rail */}
        {sidebarOpen ? (
          <div className="hidden h-full md:block">
            <MiniMonthCalendar
              anchorDate={anchorDate}
              onSelectDate={(date) => setAnchorDate(startOfLocalDay(date))}
              sources={sources}
              selectedSources={selectedSources}
              onToggleSource={(src) =>
                setSelectedSources((prev) =>
                  prev.includes(src) ? prev.filter((item) => item !== src) : [...prev, src],
                )
              }
              selectedCategories={selectedCategories}
              onToggleCategory={(cat) =>
                setSelectedCategories((prev) =>
                  prev.includes(cat) ? prev.filter((item) => item !== cat) : [...prev, cat],
                )
              }
              onClearFilters={() => {
                setSelectedSources([]);
                setSelectedCategories([]);
              }}
              language={language}
              copy={copy}
            />
          </div>
        ) : null}

        {/* Center Canvas */}
        {isLoading && !data ? (
          <CalendarCanvasSkeleton />
        ) : view === 'week' || view === 'day' ? (
          <TimeGridView
            days={visibleRange.days}
            occurrences={occurrences}
            selectedOccurrenceId={selectedOccurrenceId}
            onSelectOccurrence={handleSelectOccurrence}
            onCreateSlot={(startMs, endMs, allDay = false) => openNewEvent(startMs, endMs, allDay)}
            onCreateOnDay={openCreateOnDay}
            onMoveOccurrence={handleMoveOccurrence}
            language={language}
            copy={copy}
          />
        ) : view === 'month' ? (
          <MonthView
            anchorDate={anchorDate}
            days={visibleRange.days}
            occurrences={occurrences}
            selectedOccurrenceId={selectedOccurrenceId}
            onSelectOccurrence={handleSelectOccurrence}
            onSelectDay={(day) => {
              setAnchorDate(startOfLocalDay(day));
              setView('day');
            }}
            onCreateOnDay={openCreateOnDay}
            copy={copy}
          />
        ) : (
          <AgendaView
            days={visibleRange.days}
            occurrences={occurrences}
            selectedOccurrenceId={selectedOccurrenceId}
            onSelectOccurrence={handleSelectOccurrence}
            onCreateOnDay={openCreateOnDay}
            language={language}
            copy={copy}
          />
        )}

        {/* Right Non-Blocking Inspector (existing events) */}
        {inspector ? (
          <EventInspector
            draft={inspector}
            conflicts={lastConflicts}
            onClose={handleCloseInspector}
            onCreate={handleCreate}
            onUpdate={handleUpdate}
            onDelete={handleDelete}
            copy={copy}
          />
        ) : null}
      </div>

      {/* Create Event Modal */}
      <CreateEventModal
        draft={createDraft}
        onClose={() => setCreateDraft(null)}
        onCreate={handleCreate}
        copy={copy}
      />
    </div>
  );
}
