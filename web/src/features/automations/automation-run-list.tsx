import useSWRInfinite from 'swr/infinite';
import useSWR from 'swr';
import { useState } from 'react';
import { Link } from 'react-router-dom';

import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { useInfiniteScroll } from '@/lib/use-infinite-scroll';
import { messages } from '@/i18n/messages';
import { useAutomationRefresh } from './use-automation-refresh';
import { automationApi, type AutomationRun } from './automation-api';

export const isAutomationRunActive = (run: AutomationRun) => ['queued', 'running', 'cancelling'].includes(run.status);
type RunPage = Awaited<ReturnType<typeof automationApi.runs>>;

export function AutomationRunList({ automationId, projectId, language, selectedRunId, selectedRun, enabled = true, runHref, onSelectRun }: {
  automationId: string; projectId?: string; language: 'zh' | 'en'; selectedRunId?: string;
  selectedRun?: AutomationRun | null; enabled?: boolean;
  runHref?: (run: AutomationRun) => string;
  onSelectRun: (run: AutomationRun) => void;
}) {
  const [all, setAll] = useState(false);
  const zh = language === 'zh';
  const { data: selectedRunData } = useSWR(
    enabled && selectedRunId && !selectedRun ? ['automation-navigation-selected-run', selectedRunId] : null,
    () => automationApi.getRun(selectedRunId!),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const currentRun = selectedRun ?? selectedRunData?.run;

  const { data, error, size, setSize, isValidating, mutate } = useSWRInfinite<RunPage>(
    (index, previous: RunPage | null) => {
      if (!enabled || (index && !previous?.nextCursor)) return null;
      return ['automation-navigation-runs', automationId, projectId ?? '', index ? previous!.nextCursor : ''];
    },
    ([, id, scope, cursor]: string[]) => automationApi.runs(20, id, { projectId: scope || undefined, cursor: cursor || undefined }),
    { refreshInterval: pages => (pages?.length ?? 0) > 1 ? 0 : pages?.[0]?.runs.some(isAutomationRunActive) ? 3000 : 0, refreshWhenHidden: false,
      refreshWhenOffline: false, revalidateAll: true, persistSize: true },
  );
  useAutomationRefresh(enabled ? automationId : undefined, mutate, true);
  const runs = [...new Map((data ?? []).flatMap(page => page.runs).map(run => [run.id, run])).values()];
  const recent = all ? runs : runs.slice(0, 3);
  const visible = currentRun?.automationId === automationId && !recent.some(run => run.id === currentRun.id) ? [currentRun, ...recent] : recent;
  const loadingMore = isValidating && (!data || data.length < size);
  const hasMore = Boolean(all && data?.at(-1)?.hasMore);
  const { sentinelRef: loadMoreSentinelRef, supported: infiniteScrollSupported } = useInfiniteScroll({
    enabled: hasMore && !loadingMore && !error,
    onLoadMore: () => { void setSize(size + 1); },
    resetKey: `${size}:${data?.length ?? 0}`,
  });
  const buttonClass = 'w-full rounded-lg px-3 py-2 text-left text-xs text-fg-muted hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent';
  if (data && visible.length === 0 && !error) return null;
  return <div className="space-y-1 pb-3 pl-8 pr-2" aria-label={zh ? '执行记录' : 'Execution history'}>
    {!data && !error ? <div aria-busy="true" className="space-y-2 px-3 py-2"><Skeleton className="h-8" /><Skeleton className="h-8" /></div> : null}
    {visible.map(run => {
      const className = cn(buttonClass, selectedRunId === run.id && 'bg-surface-active text-fg');
      const current = selectedRunId === run.id ? 'true' as const : undefined;
      const content = <>
      <span className="flex items-center justify-between gap-2"><span>{new Date(run.createdAtMs).toLocaleString(zh ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
        {!isAutomationRunActive(run) && run.readAtMs == null ? <span className="size-1.5 shrink-0 rounded-full bg-accent"><span className="sr-only">{zh ? '未读' : 'Unread'}</span></span> : null}</span>
      {currentRun?.id === run.id && !recent.some(item => item.id === run.id) ? <span className="block text-accent-fg">{zh ? '当前查看' : 'Currently viewing'}</span> : null}
      <span className={cn('block', ['failed', 'timeout'].includes(run.status) && 'text-danger')}>{messages(language).automations.status[run.status]}</span>
      </>;
      return runHref ? <Link key={run.id} to={runHref(run)} className={cn('block', className)}
        aria-current={current} onClick={() => onSelectRun(run)}>{content}</Link>
        : <button key={run.id} type="button" className={className}
          aria-current={current} onClick={() => onSelectRun(run)}>{content}</button>;
    })}
    {error ? <div role="alert" className="px-3 py-2 text-xs text-danger"><p>{zh ? '执行记录加载失败' : 'Could not load history'}</p><button type="button" className={buttonClass} onClick={() => void mutate()}>{zh ? '重试' : 'Retry'}</button></div> : null}
    {!all && (runs.length > 3 || data?.[0]?.hasMore) ? <button type="button" className={buttonClass} onClick={() => setAll(true)}>{zh ? '查看全部执行' : 'View all executions'}</button> : null}
    {hasMore ? <>
      <div ref={loadMoreSentinelRef} className="h-px" aria-hidden />
      {loadingMore ? <div aria-busy="true" className="space-y-1.5 px-3 py-1.5"><Skeleton className="h-8" /></div>
        : !infiniteScrollSupported ? <button type="button" className={buttonClass} disabled={loadingMore} onClick={() => void setSize(size + 1)}>{zh ? '加载更多' : 'Load more'}</button> : null}
    </> : null}
    {all ? <button type="button" className={buttonClass} onClick={() => setAll(false)}>{zh ? '收起历史' : 'Show recent'}</button> : null}
  </div>;
}
