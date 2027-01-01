import { AlertTriangle, CheckCircle2, GitBranch, GitMerge, History, LoaderCircle, Terminal } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useInfiniteScroll } from '@/lib/use-infinite-scroll';

interface TaskLiveRecentAction {
  tool: string;
  summary: string;
  status: 'running' | 'completed';
  at: number;
}

interface TaskLiveActivityPayload {
  ok: true;
  taskId: string;
  status: string;
  runId: string | null;
  runStatus: string | null;
  worktreeBranchRef: string | null;
  activity: {
    taskId: string;
    runId: string;
    executorKind?: string;
    stage: 'starting' | 'tool_running' | 'tool_completed' | 'responding' | 'waiting_hitl' | 'parked';
    toolName?: string;
    stepCount: number;
    summary: string;
    planCompleted?: number;
    planTotal?: number;
    modifiedFilesCount?: number;
    recentActions?: TaskLiveRecentAction[];
    possiblyStalled?: boolean;
    elapsedMs: number;
    idleMs: number;
    progressIdleMs: number;
    updatedAt: number;
  } | null;
}

interface WorkerHistoryItem {
  index: number;
  role: 'user' | 'assistant';
  text: string;
  toolsUsed?: string[];
  timestamp?: number;
}

interface WorkerHistoryPayload {
  ok: true;
  taskId: string;
  workerConversationId?: string;
  items: WorkerHistoryItem[];
  nextCursor?: string;
  total: number;
}

function formatExecutorLabel(executorKind: string | undefined, zh: boolean): string | null {
  if (!executorKind || executorKind === 'internal') return null;
  if (executorKind === 'external:claude_code') return 'Claude Code';
  if (executorKind === 'external:codex') return 'Codex';
  if (executorKind === 'external:antigravity') return 'Antigravity';
  return zh ? `外部执行器 (${executorKind})` : executorKind;
}

function formatStageLabel(
  stage: NonNullable<TaskLiveActivityPayload['activity']>['stage'],
  zh: boolean,
): string {
  switch (stage) {
    case 'starting':
      return zh ? '正在启动' : 'Starting';
    case 'tool_running':
      return zh ? '执行中' : 'Running tool';
    case 'tool_completed':
      return zh ? '分析中' : 'Analyzing';
    case 'responding':
      return zh ? '生成结论' : 'Composing';
    case 'waiting_hitl':
      return zh ? '等待确认' : 'Waiting for approval';
    case 'parked':
      return zh ? '已挂起等待回复' : 'Parked awaiting reply';
  }
}

function formatElapsed(ms: number, zh: boolean): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return zh ? `${sec} 秒` : `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return zh ? `${min} 分钟` : `${min}m`;
  const hrs = Math.floor(min / 60);
  const remMin = min % 60;
  return zh ? `${hrs} 小时 ${remMin} 分` : `${hrs}h ${remMin}m`;
}

export function TaskLiveActivityPanel({
  taskId,
  active,
  language,
}: {
  taskId: string;
  active: boolean;
  language: 'en' | 'zh';
}) {
  const zh = language === 'zh';
  const { data, isLoading, mutate } = useSWR<TaskLiveActivityPayload>(
    taskId ? ['task-live-activity', taskId] : null,
    () => fetchJson<TaskLiveActivityPayload>(apiUrl(`/api/tasks/${encodeURIComponent(taskId)}/live-activity`)),
    {
      refreshInterval: active ? 5_000 : 0,
      revalidateOnFocus: active,
      shouldRetryOnError: false,
    },
  );

  const [merging, setMerging] = useState(false);
  const [mergeFeedback, setMergeFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyItems, setHistoryItems] = useState<WorkerHistoryItem[]>([]);
  const [historyNextCursor, setHistoryNextCursor] = useState<string | null>(null);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyError, setHistoryError] = useState(false);

  useEffect(() => {
    const refresh = () => {
      void mutate();
    };
    window.addEventListener('task-changed-v2', refresh);
    window.addEventListener('session-task-hitl-requested', refresh);
    window.addEventListener('session-task-hitl-resolved', refresh);
    return () => {
      window.removeEventListener('task-changed-v2', refresh);
      window.removeEventListener('session-task-hitl-requested', refresh);
      window.removeEventListener('session-task-hitl-resolved', refresh);
    };
  }, [mutate]);

  const loadHistory = useCallback(async (cursor?: string | null) => {
    setHistoryLoading(true);
    setHistoryError(false);
    try {
      const qs = new URLSearchParams({ limit: '10' });
      if (cursor) qs.set('cursor', cursor);
      const res = await fetchJson<WorkerHistoryPayload>(
        apiUrl(`/api/tasks/${encodeURIComponent(taskId)}/worker-history?${qs.toString()}`),
      );
      setHistoryItems((prev) => (cursor ? [...res.items, ...prev] : res.items));
      setHistoryNextCursor(res.nextCursor ?? null);
      setHistoryLoaded(true);
    } catch {
      setHistoryLoaded(true);
      setHistoryError(true);
    } finally {
      setHistoryLoading(false);
    }
  }, [taskId]);

  const { sentinelRef: historySentinelRef, supported: infiniteScrollSupported } = useInfiniteScroll({
    enabled: historyOpen && Boolean(historyNextCursor) && !historyLoading && !historyError,
    onLoadMore: () => {
      if (historyNextCursor) void loadHistory(historyNextCursor);
    },
    resetKey: `${historyNextCursor ?? ''}:${historyItems.length}`,
  });

  const handleToggleHistory = useCallback((open: boolean) => {
    setHistoryOpen(open);
    if (open && !historyLoaded && !historyLoading) {
      void loadHistory(null);
    }
  }, [historyLoaded, historyLoading, loadHistory]);

  const handleMergeWorktree = useCallback(async () => {
    setMerging(true);
    setMergeFeedback(null);
    try {
      const res = await fetchJson<{ ok: boolean; merged?: boolean; branchRef?: string; error?: string }>(
        apiUrl(`/api/tasks/${encodeURIComponent(taskId)}/worktree/merge`),
        { method: 'POST' },
      );
      if (res.ok) {
        setMergeFeedback({
          ok: true,
          message: zh
            ? `已合并分支 ${res.branchRef ?? ''}`.trim()
            : `Merged branch ${res.branchRef ?? ''}`.trim(),
        });
        void mutate();
      } else {
        setMergeFeedback({
          ok: false,
          message: res.error ?? (zh ? '合并分支失败' : 'Branch merge failed'),
        });
      }
    } catch (err) {
      setMergeFeedback({
        ok: false,
        message: err instanceof Error ? err.message : (zh ? '合并分支失败' : 'Branch merge failed'),
      });
    } finally {
      setMerging(false);
    }
  }, [mutate, taskId, zh]);

  if (isLoading && active) {
    return (
      <section className="rounded-xl border border-edge-subtle bg-surface-panel p-4 space-y-2.5" aria-label={zh ? '实时执行进度' : 'Live worker progress'}>
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-3.5 w-3/4" />
      </section>
    );
  }

  const activity = data?.activity ?? null;
  const worktreeBranch = data?.worktreeBranchRef ?? null;
  if (!activity && !worktreeBranch) return null;

  const executorLabel = formatExecutorLabel(activity?.executorKind, zh);
  const hasPlan = Boolean(activity?.planTotal && activity.planTotal > 0);

  return (
    <section
      className="rounded-xl border border-edge-subtle bg-surface-panel p-4 space-y-3"
      aria-label={zh ? '实时执行进度' : 'Live worker progress'}
    >
      {activity ? (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold text-fg">
                <span
                  className={cn(
                    'size-2 rounded-full',
                    activity.possiblyStalled
                      ? 'bg-warning'
                      : activity.stage === 'waiting_hitl' || activity.stage === 'parked'
                        ? 'bg-warning'
                        : 'bg-accent',
                  )}
                  aria-hidden
                />
                {formatStageLabel(activity.stage, zh)}
              </span>
              {executorLabel ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-surface-inset px-2 py-0.5 text-[11px] font-medium text-fg-muted">
                  <Terminal className="size-3" aria-hidden />
                  {executorLabel}
                </span>
              ) : null}
              {hasPlan ? (
                <span className="rounded-full bg-surface-inset px-2 py-0.5 text-[11px] text-fg-muted">
                  {zh
                    ? `计划 ${activity.planCompleted ?? 0}/${activity.planTotal}`
                    : `Plan ${activity.planCompleted ?? 0}/${activity.planTotal}`}
                </span>
              ) : null}
              {activity.modifiedFilesCount ? (
                <span className="rounded-full bg-surface-inset px-2 py-0.5 text-[11px] text-fg-muted">
                  {zh ? `改动 ${activity.modifiedFilesCount} 处` : `${activity.modifiedFilesCount} edits`}
                </span>
              ) : null}
            </div>
            <span className="text-[11px] text-fg-subtle">
              {zh
                ? `已运行 ${formatElapsed(activity.elapsedMs, true)}`
                : `Elapsed ${formatElapsed(activity.elapsedMs, false)}`}
            </span>
          </div>

          <p className="text-sm text-fg">{activity.summary}</p>

          {activity.possiblyStalled ? (
            <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning" role="status">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                {zh
                  ? `该任务已超过 ${formatElapsed(activity.progressIdleMs, true)} 没有新进展，建议检查执行会话或发送跟进指令。`
                  : `No new progress for ${formatElapsed(activity.progressIdleMs, false)}. Consider inspecting the worker session or sending a follow-up.`}
              </span>
            </div>
          ) : null}

          {activity.recentActions && activity.recentActions.length > 0 ? (
            <ul className="space-y-1 border-t border-edge-subtle pt-2 text-xs text-fg-muted">
              {activity.recentActions.map((act, idx) => (
                <li key={`${act.tool}-${act.at}-${idx}`} className="flex items-center gap-2">
                  <span
                    className={cn(
                      'size-1.5 shrink-0 rounded-full',
                      act.status === 'running' ? 'bg-accent' : 'bg-fg-subtle',
                    )}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate">{act.summary}</span>
                  <span className="shrink-0 font-mono text-[11px] text-fg-subtle">{act.tool}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {worktreeBranch ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-edge-subtle pt-2.5 text-xs">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-fg-muted">
            <GitBranch className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
            <span className="truncate font-mono text-[11px] text-fg" title={worktreeBranch}>
              {worktreeBranch}
            </span>
          </span>
          <div className="flex items-center gap-2">
            {mergeFeedback ? (
              <span className={cn('inline-flex items-center gap-1 text-[11px]', mergeFeedback.ok ? 'text-fg-muted' : 'text-warning')}>
                {mergeFeedback.ok ? <CheckCircle2 className="size-3.5" aria-hidden /> : null}
                {mergeFeedback.message}
              </span>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              disabled={merging || active}
              onClick={() => void handleMergeWorktree()}
              className="h-7 px-2.5 text-xs"
            >
              {merging ? (
                <LoaderCircle className="mr-1.5 size-3.5 animate-spin" aria-hidden />
              ) : (
                <GitMerge className="mr-1.5 size-3.5" aria-hidden />
              )}
              {zh ? '合并隔离分支' : 'Merge branch'}
            </Button>
          </div>
        </div>
      ) : null}

      <details
        open={historyOpen}
        onToggle={(event) => handleToggleHistory(event.currentTarget.open)}
        className="border-t border-edge-subtle pt-2.5"
      >
        <summary className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-fg-muted hover:text-fg">
          <History className="size-3.5" aria-hidden />
          {zh ? '查看执行轨迹摘要' : 'View worker run history'}
        </summary>
        <div className="mt-2.5 space-y-2">
          {historyLoading && !historyLoaded ? (
            <div className="space-y-2">
              <Skeleton className="h-3.5 w-full" />
              <Skeleton className="h-3.5 w-5/6" />
              <Skeleton className="h-3.5 w-2/3" />
            </div>
          ) : historyItems.length === 0 ? (
            <p className="text-xs text-fg-subtle">{zh ? '暂无执行轨迹记录。' : 'No worker history recorded yet.'}</p>
          ) : (
            <>
              <ul className="space-y-1.5 text-xs">
                {historyItems.map((item) => (
                  <li key={`${item.index}-${item.timestamp ?? 0}`} className="rounded-lg bg-surface-hover/70 px-2.5 py-2">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-fg-subtle">
                      <span className="font-medium uppercase">{item.role}</span>
                      <span>#{item.index + 1}</span>
                    </div>
                    {item.text ? <p className="mt-0.5 break-words text-fg">{item.text}</p> : null}
                    {item.toolsUsed && item.toolsUsed.length > 0 ? (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {item.toolsUsed.map((tool) => (
                          <span key={tool} className="rounded bg-surface-inset px-1.5 py-0.5 font-mono text-[10px] text-fg-muted">
                            {tool}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
              {historyNextCursor ? (
                <>
                  <div ref={historySentinelRef} className="h-px" aria-hidden />
                  {historyLoading ? (
                    <div className="space-y-1.5" aria-busy="true">
                      <Skeleton className="h-8 w-full rounded-lg" />
                    </div>
                  ) : historyError || !infiniteScrollSupported ? (
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={historyLoading}
                      onClick={() => void loadHistory(historyNextCursor)}
                      className="h-7 px-2 text-xs"
                    >
                      {zh ? '加载更多' : 'Load more'}
                    </Button>
                  ) : null}
                </>
              ) : null}
            </>
          )}
        </div>
      </details>
    </section>
  );
}
