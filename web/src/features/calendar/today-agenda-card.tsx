import { Calendar, ChevronRight, ExternalLink, Video } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import useSWR from 'swr';

import { Skeleton } from '@/components/ui/skeleton';
import { subscribeAppEvent } from '@/lib/app-events';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import { useWorkspaceDisclosureStore } from '@/stores/workspace-disclosure-store';
import { fetchCalendarAgenda, getBrowserTimezone } from './calendar-api';
import { calendarCopy } from './calendar-copy';
import { CATEGORY_STYLE, formatSourceLabel, formatTimeRange } from './calendar-utils';

const MAX_ITEMS = 4;

export function TodayAgendaCard() {
  const language = useLocaleStore((s) => s.language);
  const disclosure = useWorkspaceDisclosureStore((s) => s.disclosure);
  const unlockModule = useWorkspaceDisclosureStore((s) => s.unlockModule);
  const copy = useMemo(() => calendarCopy(language), [language]);
  const timezone = useMemo(() => getBrowserTimezone(), []);

  const { data, isLoading, mutate } = useSWR(
    ['calendar-home-today', timezone],
    () => fetchCalendarAgenda({ range: 'today', timezone }),
    { revalidateOnFocus: true },
  );

  useEffect(() => {
    return subscribeAppEvent('calendar-updated', () => {
      void mutate();
    });
  }, [mutate]);

  const occurrences = useMemo(
    () => (data?.days ?? []).flatMap((day) => day.occurrences),
    [data],
  );
  const conflictIds = useMemo(() => {
    const ids = new Set<string>();
    for (const pair of data?.conflicts ?? []) {
      ids.add(pair.a);
      ids.add(pair.b);
    }
    return ids;
  }, [data]);

  const nowMs = Date.now();
  const visible = occurrences.slice(0, MAX_ITEMS);
  const overflow = Math.max(0, occurrences.length - visible.length);

  useEffect(() => {
    if (occurrences.length > 0 && !disclosure.modules.calendar.unlocked) {
      void unlockModule('calendar', { source: 'auto', showSpotlight: false });
    }
  }, [disclosure.modules.calendar.unlocked, occurrences.length, unlockModule]);

  const calendarHiddenInFocused =
    disclosure.preset === 'focused'
    && !disclosure.modules.calendar.unlocked
    && occurrences.length === 0;
  if (calendarHiddenInFocused) {
    return null;
  }

  return (
    <section className="rounded-xl bg-surface-panel p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Calendar className="size-4 text-fg-muted" strokeWidth={1.75} />
          <h2 className="text-sm font-semibold tracking-tight text-fg">{copy.homeCard.title}</h2>
          {occurrences.length > 0 ? (
            <span className="rounded-full bg-surface-grouped px-2 py-0.5 text-[11px] font-medium tabular-nums text-fg-muted">
              {occurrences.length}
            </span>
          ) : null}
        </div>
        <Link
          to="/calendar"
          className="inline-flex items-center gap-1 text-xs font-medium text-accent-fg hover:underline"
        >
          <span>{copy.homeCard.openCalendar}</span>
          <ChevronRight className="size-3.5" />
        </Link>
      </div>

      {isLoading && !data ? (
        <div className="space-y-2" aria-busy>
          <Skeleton className="h-10 rounded-lg" />
          <Skeleton className="h-10 rounded-lg" />
        </div>
      ) : visible.length === 0 ? (
        <p className="py-2 text-xs text-fg-subtle">{copy.homeCard.empty}</p>
      ) : (
        <div className="space-y-1.5">
          {visible.map((occ) => {
            const style = CATEGORY_STYLE[occ.category];
            const isPast = !occ.allDay && occ.endAtMs < nowMs;
            const isConflict = conflictIds.has(occ.occurrenceId);
            return (
              <Link
                key={occ.occurrenceId}
                to={`/calendar?event=${encodeURIComponent(occ.eventId)}`}
                className={cn(
                  'group flex items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors hover:bg-surface-hover',
                  isPast && 'opacity-60',
                )}
              >
                <span className={cn('h-6 w-0.5 shrink-0 rounded-full', style.bar)} />
                <span className="w-24 shrink-0 text-xs tabular-nums text-fg-muted">
                  {formatTimeRange(occ.startAtMs, occ.endAtMs, occ.allDay, copy.homeCard.allDay)}
                </span>
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-fg">
                  {occ.title}
                </span>
                {occ.source && occ.source !== 'manual' ? (
                  <span className="hidden rounded bg-surface-grouped px-1.5 py-0.5 text-[10px] text-fg-subtle sm:inline">
                    {formatSourceLabel(occ.source, copy.manualSource)}
                  </span>
                ) : null}
                {isConflict ? (
                  <span className="shrink-0 rounded bg-warning-soft px-1.5 py-0.5 text-[10px] font-medium text-warning-fg">
                    {copy.homeCard.conflictBadge}
                  </span>
                ) : null}
                {occ.meetingUrl ? (
                  <Video className="size-3.5 shrink-0 text-accent-fg opacity-80" />
                ) : occ.sourceUrl ? (
                  <ExternalLink className="size-3 shrink-0 text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100" />
                ) : null}
              </Link>
            );
          })}

          {overflow > 0 ? (
            <Link
              to="/calendar"
              className="block px-2.5 pt-1 text-xs font-medium text-fg-subtle hover:text-fg"
            >
              {copy.homeCard.moreCount(overflow)}
            </Link>
          ) : null}
        </div>
      )}
    </section>
  );
}
