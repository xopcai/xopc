import { useState } from 'react';
import { AlertTriangle, Bot, ChevronDown, ChevronUp, Loader2, Play, Square, Terminal, X } from 'lucide-react';

import { useLocaleStore } from '@/stores/locale-store';
import { useAsyncHandles, type AsyncHandleView } from './use-async-handles';

const copy = {
  zh: {
    runningSummary: (count: number) => `${count} 个后台任务运行中`,
    interruptedSummary: (count: number) => `${count} 个后台任务在重启时中断`,
    runningBadge: '运行中',
    interruptedBadge: '已中断',
    commandKind: '命令',
    subagentKind: '子代理',
    cancel: '停止',
    resume: '继续',
    dismiss: '关闭',
    expand: '展开后台任务',
    collapse: '收起后台任务',
    resumePrompt: (handle: AsyncHandleView) =>
      `请使用 delegate_subagent 继续之前中断的研究任务（mode="research", resumeId="${handle.resumeId}"${handle.goal ? `, goal=${JSON.stringify(handle.goal)}` : ''}）。`,
  },
  en: {
    runningSummary: (count: number) =>
      count === 1 ? '1 background task running' : `${count} background tasks running`,
    interruptedSummary: (count: number) =>
      count === 1 ? '1 background task interrupted after restart' : `${count} background tasks interrupted after restart`,
    runningBadge: 'Running',
    interruptedBadge: 'Interrupted',
    commandKind: 'Command',
    subagentKind: 'Sub-agent',
    cancel: 'Stop',
    resume: 'Resume',
    dismiss: 'Dismiss',
    expand: 'Expand background tasks',
    collapse: 'Collapse background tasks',
    resumePrompt: (handle: AsyncHandleView) =>
      `Resume the interrupted research sub-agent with delegate_subagent(mode="research", resumeId="${handle.resumeId}"${handle.goal ? `, goal=${JSON.stringify(handle.goal)}` : ''}).`,
  },
} as const;

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1_000));
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}m ${String(sec).padStart(2, '0')}s`;
}

export interface AsyncHandlesBarProps {
  conversationId: string;
  onResumePrompt?: (prompt: string) => void;
}

export function AsyncHandlesBar({ conversationId, onResumePrompt }: AsyncHandlesBarProps) {
  const language = useLocaleStore((s) => s.language);
  const t = language === 'zh' ? copy.zh : copy.en;
  const { running, interrupted, nowMs, busyIds, error, dismissError, cancelHandle, dismissHandle } =
    useAsyncHandles(conversationId);
  const [expanded, setExpanded] = useState(true);

  if (running.length === 0 && interrupted.length === 0) return null;

  const primaryRunning = running[0];
  const headerText = running.length > 0
    ? t.runningSummary(running.length)
    : t.interruptedSummary(interrupted.length);

  return (
    <div
      className="mb-2 rounded-xl border border-edge bg-surface-overlay text-xs text-fg shadow-surface"
      data-testid="async-handles-bar"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          aria-label={expanded ? t.collapse : t.expand}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {running.length > 0 ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
          ) : (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
          )}
          <span className="shrink-0 font-medium text-fg">{headerText}</span>
          {!expanded && primaryRunning ? (
            <span className="min-w-0 truncate text-fg-muted">
              · {primaryRunning.label} ({formatElapsed(Math.max(primaryRunning.durationMs, nowMs - primaryRunning.createdAtMs))})
            </span>
          ) : null}
        </button>
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          aria-label={expanded ? t.collapse : t.expand}
          className="rounded-md p-1 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      {error ? (
        <div className="flex items-center justify-between gap-2 border-t border-edge/70 px-3 py-1.5 text-red-500">
          <span className="min-w-0 truncate">{error}</span>
          <button
            type="button"
            onClick={dismissError}
            aria-label={t.dismiss}
            className="shrink-0 rounded p-0.5 hover:bg-surface-hover"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ) : null}

      {expanded ? (
        <div className="divide-y divide-edge/60 border-t border-edge/70">
          {running.map((handle) => {
            const busy = busyIds.has(handle.id);
            const elapsed = formatElapsed(Math.max(handle.durationMs, nowMs - handle.createdAtMs));
            return (
              <div key={handle.id} className="flex items-center justify-between gap-2 px-3 py-2">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {handle.kind === 'command' ? (
                    <Terminal className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
                  ) : (
                    <Bot className="h-3.5 w-3.5 shrink-0 text-accent" />
                  )}
                  <span className="shrink-0 rounded border border-edge bg-surface-grouped px-1.5 py-0.5 text-[10px] text-fg-muted">
                    {handle.kind === 'command' ? t.commandKind : t.subagentKind}
                  </span>
                  <span className="min-w-0 truncate text-fg" title={handle.label}>
                    {handle.label}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="tabular-nums text-fg-muted">{elapsed}</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void cancelHandle(handle.id)}
                    className="inline-flex items-center gap-1 rounded-md border border-edge bg-surface-panel px-2 py-0.5 text-[11px] font-medium text-fg-muted transition-colors hover:border-red-500/40 hover:bg-surface-hover hover:text-red-500 disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Square className="h-2.5 w-2.5 fill-current" />}
                    <span>{t.cancel}</span>
                  </button>
                </div>
              </div>
            );
          })}

          {interrupted.map((handle) => {
            const busy = busyIds.has(handle.id);
            const canResume = Boolean(handle.resumable && handle.resumeId && onResumePrompt);
            return (
              <div key={handle.id} className="flex items-start justify-between gap-2 px-3 py-2">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    {handle.kind === 'command' ? (
                      <Terminal className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                    ) : (
                      <Bot className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                    )}
                    <span className="shrink-0 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                      {t.interruptedBadge}
                    </span>
                    <span className="min-w-0 truncate font-medium text-fg" title={handle.label}>
                      {handle.label}
                    </span>
                  </div>
                  {handle.summary ? (
                    <p className="line-clamp-2 pl-5.5 text-[11px] text-fg-muted">{handle.summary}</p>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {canResume ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        await dismissHandle(handle.id);
                        onResumePrompt?.(t.resumePrompt(handle));
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-accent/30 bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent transition-colors hover:bg-accent/15 disabled:opacity-50"
                    >
                      <Play className="h-2.5 w-2.5 fill-current" />
                      <span>{t.resume}</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void dismissHandle(handle.id)}
                    aria-label={t.dismiss}
                    className="rounded-md p-1 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3" />}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
