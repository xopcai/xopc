import { memo } from 'react';
import { ChevronDown, FileText, RefreshCw } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { useInfiniteScroll } from '@/lib/use-infinite-scroll';
import type { LogEntry } from '@/features/logs/log.types';
import {
  interpolate,
  levelLabel,
  logEntryKey,
  messagePreview,
  moduleLabel,
  phaseLabel,
  requestIdPreview,
  formatTimeCompact,
} from '@/features/logs/logs-page-lib';
import type { LogsMessages } from '@/i18n/messages';

type Props = {
  L: LogsMessages;
  logs: LogEntry[];
  loading: boolean;
  loadingMore?: boolean;
  hasMore: boolean;
  error?: string | null;
  onSelectLog: (log: LogEntry) => void;
  onLoadMore: () => void;
  onRefreshAll: () => void;
  onFilterByRequestId?: (requestId: string) => void;
};

type LogRowProps = {
  log: LogEntry;
  requestIdLabel: string;
  onSelectLog: (log: LogEntry) => void;
  onFilterByRequestId?: (requestId: string) => void;
};

const LogRow = memo(function LogRow({
  log,
  requestIdLabel,
  onSelectLog,
  onFilterByRequestId,
}: LogRowProps) {
  const lv = log.level ?? 'info';
  const rid = typeof log.requestId === 'string' ? log.requestId.trim() : '';
  const phase = phaseLabel(log);
  const isError = lv === 'error' || lv === 'fatal';

  return (
    <li className="rounded-lg bg-surface-base/45">
      <button
        type="button"
        onClick={() => onSelectLog(log)}
        className={cn(
          'flex w-full min-w-0 items-center gap-3 px-3 py-2.5 text-left transition-colors duration-150 ease-out',
          'hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-panel',
          isError && 'bg-red-500/5',
        )}
      >
        <span className="w-[4.75rem] shrink-0 font-mono text-xs tabular-nums text-fg-subtle sm:w-[5.25rem] sm:text-sm">
          {formatTimeCompact(log.timestamp)}
        </span>
        <span
          className={cn(
            'w-[4.5rem] shrink-0 truncate',
            isError ? 'font-medium text-red-600 dark:text-red-400' : 'text-fg-muted',
          )}
          title={lv}
        >
          {levelLabel(lv)}
        </span>
        <span className="hidden w-[4.5rem] shrink-0 truncate font-mono sm:block sm:w-[5.25rem]">
          {rid ? (
            onFilterByRequestId ? (
              <span
                role="link"
                tabIndex={0}
                className="cursor-pointer text-accent hover:underline"
                title={`${requestIdLabel}: ${rid}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onFilterByRequestId(rid);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    onFilterByRequestId(rid);
                  }
                }}
              >
                {requestIdPreview(rid)}
              </span>
            ) : (
              <span className="text-fg-subtle" title={`${requestIdLabel}: ${rid}`}>
                {requestIdPreview(rid)}
              </span>
            )
          ) : (
            <span className="text-fg-subtle">—</span>
          )}
        </span>
        <span
          className="hidden max-w-[6rem] shrink-0 truncate text-fg-subtle xl:inline"
          title={phase !== '—' ? phase : undefined}
        >
          {phase !== '—' ? phase : '—'}
        </span>
        <span
          className="hidden max-w-[7rem] shrink-0 truncate text-fg-muted lg:inline"
          title={moduleLabel(log)}
        >
          {moduleLabel(log)}
        </span>
        <span className="min-w-0 flex-1 truncate text-fg">
          {messagePreview(log)}
        </span>
      </button>
    </li>
  );
});

export const LogsListSection = memo(function LogsListSection({
  L,
  logs,
  loading,
  loadingMore = false,
  hasMore,
  error = null,
  onSelectLog,
  onLoadMore,
  onRefreshAll,
  onFilterByRequestId,
}: Props) {
  const seenKeyCounts = new Map<string, number>();
  const { sentinelRef: loadMoreSentinelRef, supported: infiniteScrollSupported } = useInfiniteScroll({
    enabled: hasMore && !loading && !loadingMore && !error,
    onLoadMore,
    resetKey: logs.length,
  });

  return (
    <>
      {loading && logs.length === 0 ? (
        <div
          className="overflow-hidden rounded-xl bg-surface-hover/20"
          aria-busy="true"
        >
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="flex gap-3 px-3 py-2.5">
              <div className="h-4 w-16 shrink-0 bg-surface-hover motion-reduce:animate-none animate-pulse" />
              <div className="h-4 w-12 shrink-0 bg-surface-hover motion-reduce:animate-none animate-pulse" />
              <div className="h-4 w-20 shrink-0 bg-surface-hover motion-reduce:animate-none animate-pulse" />
              <div className="h-4 min-w-0 flex-1 bg-surface-hover motion-reduce:animate-none animate-pulse" />
            </div>
          ))}
        </div>
      ) : null}

      {!loading && logs.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl bg-surface-hover/20 py-16 text-center">
          <FileText className="size-12 text-fg-subtle" strokeWidth={1.5} aria-hidden />
          <h2 className="text-base font-semibold tracking-tight text-fg">{L.noLogs}</h2>
          <p className="max-w-sm text-sm leading-relaxed text-fg-muted">{L.noLogsDescription}</p>
          <Button type="button" variant="secondary" className="mt-4 gap-2" onClick={onRefreshAll}>
            <RefreshCw className="size-4" strokeWidth={1.75} />
            {L.refresh}
          </Button>
        </div>
      ) : null}

      {logs.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs leading-5 text-fg-muted">
            {interpolate(L.showingCount, { count: String(logs.length) })}
            {hasMore ? <span className="text-fg-subtle"> · {L.moreAvailable}</span> : null}
          </p>
          <div className="overflow-hidden rounded-xl bg-surface-hover/20 p-1 text-sm leading-6">
            <div className="hidden items-center gap-3 px-3 py-2 text-xs font-medium text-fg-subtle md:flex" aria-hidden>
              <span className="w-[5.25rem] shrink-0">{L.time}</span>
              <span className="w-[4.5rem] shrink-0">{L.level}</span>
              <span className="w-[4.5rem] shrink-0 sm:w-[5.25rem]">{L.requestId}</span>
              <span className="hidden max-w-[6rem] shrink-0 xl:block">{L.phase}</span>
              <span className="hidden max-w-[7rem] shrink-0 lg:block">{L.module}</span>
              <span className="min-w-0 flex-1">{L.message}</span>
            </div>
            <ul className="flex flex-col gap-0.5">
              {logs.map((log) => {
                const baseKey = logEntryKey(log);
                const occurrence = seenKeyCounts.get(baseKey) ?? 0;
                seenKeyCounts.set(baseKey, occurrence + 1);
                const rowKey = occurrence === 0 ? baseKey : `${baseKey}#${occurrence}`;
                return (
                  <LogRow
                    key={rowKey}
                    log={log}
                    requestIdLabel={L.requestId}
                    onSelectLog={onSelectLog}
                    onFilterByRequestId={onFilterByRequestId}
                  />
                );
              })}
            </ul>
          </div>
          {hasMore ? (
            <>
              <div ref={loadMoreSentinelRef} className="h-1" aria-hidden />
              {loadingMore ? (
                <div className="overflow-hidden rounded-xl bg-surface-hover/20" aria-busy="true" aria-label={L.loadMore}>
                  {Array.from({ length: 3 }).map((_, i) => (
                    <div key={i} className="flex gap-3 px-3 py-2.5">
                      <div className="h-4 w-16 shrink-0 bg-surface-hover motion-reduce:animate-none animate-pulse" />
                      <div className="h-4 w-12 shrink-0 bg-surface-hover motion-reduce:animate-none animate-pulse" />
                      <div className="h-4 w-20 shrink-0 bg-surface-hover motion-reduce:animate-none animate-pulse" />
                      <div className="h-4 min-w-0 flex-1 bg-surface-hover motion-reduce:animate-none animate-pulse" />
                    </div>
                  ))}
                </div>
              ) : error || !infiniteScrollSupported ? (
                <div className="flex justify-center pt-1">
                  <Button
                    type="button"
                    variant="secondary"
                    className="gap-2"
                    disabled={loading || loadingMore}
                    onClick={onLoadMore}
                  >
                    <ChevronDown className="size-4" strokeWidth={1.75} />
                    {L.loadMore}
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </>
  );
});
