import type { CalendarOccurrence } from '@xopcai/gateway-contract';
import { CalendarDays, ExternalLink, MapPin, Plus, Repeat, Video } from 'lucide-react';
import { useMemo } from 'react';

import { cn } from '@/lib/cn';
import type { CalendarCopy } from './calendar-copy';
import {
  CATEGORY_STYLE,
  formatSourceLabel,
  formatTimeRange,
  isSameLocalDay,
  occurrenceOverlapsDay,
  toLocalDateKey,
} from './calendar-utils';

export interface AgendaViewProps {
  days: Date[];
  occurrences: CalendarOccurrence[];
  selectedOccurrenceId: string | null;
  onSelectOccurrence: (occurrence: CalendarOccurrence) => void;
  onCreateOnDay: (day: Date) => void;
  language: 'en' | 'zh';
  copy: CalendarCopy;
}

export function AgendaView({
  days,
  occurrences,
  selectedOccurrenceId,
  onSelectOccurrence,
  onCreateOnDay,
  language,
  copy,
}: AgendaViewProps) {
  const today = useMemo(() => new Date(), []);
  const locale = language === 'zh' ? 'zh-CN' : 'en-US';

  const groups = useMemo(
    () =>
      days
        .map((day) => ({
          day,
          key: toLocalDateKey(day),
          items: occurrences.filter((occ) => occurrenceOverlapsDay(occ, day)),
        }))
        .filter((group) => group.items.length > 0),
    [days, occurrences],
  );

  if (groups.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 bg-surface-panel p-8 text-center">
        <CalendarDays className="size-9 text-fg-disabled" strokeWidth={1.5} />
        <p className="text-sm font-medium text-fg">{copy.noEvents}</p>
        <p className="max-w-sm text-xs text-fg-subtle">{copy.noEventsHint}</p>
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-surface-panel px-4 py-4 sm:px-6">
      <div className="mx-auto flex max-w-3xl flex-col gap-5">
        {groups.map((group) => {
          const isToday = isSameLocalDay(group.day, today);
          const dayLabel = new Intl.DateTimeFormat(locale, {
            month: 'short',
            day: 'numeric',
            weekday: 'short',
          }).format(group.day);

          return (
            <section key={group.key} className="space-y-2">
              <div className="flex items-center justify-between gap-2 border-b border-edge-subtle pb-1.5">
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      'text-xs font-semibold tracking-tight',
                      isToday ? 'text-accent-fg' : 'text-fg-muted',
                    )}
                  >
                    {dayLabel}
                  </span>
                  {isToday ? (
                    <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-medium text-accent-fg">
                      {copy.today}
                    </span>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => onCreateOnDay(group.day)}
                  title={copy.newEvent}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
                >
                  <Plus className="size-3" />
                  <span>{copy.newEvent}</span>
                </button>
              </div>

              <div className="flex flex-col gap-1.5">
                {group.items.map((occ) => {
                  const style = CATEGORY_STYLE[occ.category];
                  const selected = selectedOccurrenceId === occ.occurrenceId;
                  return (
                    <div
                      key={occ.occurrenceId}
                      role="button"
                      tabIndex={0}
                      onClick={() => onSelectOccurrence(occ)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectOccurrence(occ);
                        }
                      }}
                      className={cn(
                        'group relative flex cursor-pointer items-center gap-3 overflow-hidden rounded-lg border border-edge-subtle bg-surface-panel px-3.5 py-2.5 transition-colors hover:bg-surface-hover/70',
                        occ.status === 'tentative' && 'border-dashed',
                        selected && 'border-accent bg-accent-soft/25',
                      )}
                    >
                      <span className={cn('h-8 w-1 shrink-0 rounded-full', style.bar)} />

                      <div className="w-28 shrink-0 text-xs tabular-nums text-fg-muted">
                        {formatTimeRange(occ.startAtMs, occ.endAtMs, occ.allDay, copy.allDay)}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-fg">{occ.title}</span>
                          {occ.recurrence ? (
                            <Repeat className="size-3.5 shrink-0 text-fg-subtle" />
                          ) : null}
                          {occ.status === 'tentative' ? (
                            <span className="shrink-0 rounded bg-warning-soft px-1.5 py-0.5 text-[10px] font-medium text-warning-fg">
                              {copy.statuses.tentative}
                            </span>
                          ) : null}
                        </div>

                        <div className="mt-0.5 flex flex-wrap items-center gap-2.5 text-xs text-fg-subtle">
                          {occ.location ? (
                            <span className="inline-flex items-center gap-1 truncate">
                              <MapPin className="size-3 shrink-0" />
                              <span className="truncate">{occ.location}</span>
                            </span>
                          ) : null}
                          {occ.source && occ.source !== 'manual' ? (
                            <span className="rounded bg-surface-grouped px-1.5 py-0.5 text-[11px] text-fg-muted">
                              {formatSourceLabel(occ.source, copy.manualSource)}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {occ.meetingUrl ? (
                          <a
                            href={occ.meetingUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 rounded-md border border-edge px-2 py-1 text-xs font-medium text-accent-fg transition-colors hover:bg-accent-soft"
                          >
                            <Video className="size-3.5" />
                            <span>{copy.inspector.joinMeeting}</span>
                          </a>
                        ) : null}
                        {occ.sourceUrl ? (
                          <a
                            href={occ.sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            title={copy.inspector.openSource}
                            className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                          >
                            <ExternalLink className="size-3.5" />
                          </a>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
