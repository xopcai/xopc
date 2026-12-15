import { AlertTriangle, Check, ChevronDown, Loader2, Play, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';

import {
  useSessionRecoveryStore,
  type PendingSessionRecoverySummary,
} from '@/features/chat/session/session-recovery-store';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';

const COPY = {
  zh: {
    summary: (count: number) => `有 ${count} 个中断的会话待恢复`,
    sideEffectsHint: (count: number) => `（含 ${count} 个未确认操作）`,
    resumeAll: '全部继续',
    skipAndResumeAll: '全部跳过并继续',
    retryAll: '全部重试',
    discardAll: '全部放弃',
    showList: (count: number) => `查看 (${count})`,
    hideList: '收起',
    resumeOne: '继续',
    skipAndResumeOne: '已生效，继续',
    retryOne: '重试',
    discardOne: '放弃',
    interruptedBadge: '已中断',
    openSession: '打开会话',
  },
  en: {
    summary: (count: number) => `${count} interrupted session${count === 1 ? '' : 's'} waiting to resume`,
    sideEffectsHint: (count: number) => ` (${count} with unconfirmed actions)`,
    resumeAll: 'Resume all',
    skipAndResumeAll: 'Skip unconfirmed & resume all',
    retryAll: 'Retry all',
    discardAll: 'Discard all',
    showList: (count: number) => `View (${count})`,
    hideList: 'Hide',
    resumeOne: 'Resume',
    skipAndResumeOne: 'Skip & resume',
    retryOne: 'Retry',
    discardOne: 'Discard',
    interruptedBadge: 'Interrupted',
    openSession: 'Open session',
  },
} as const;

function toolLabelsForItem(item: PendingSessionRecoverySummary): string[] {
  const names = item.unresolvedTools.map((tool) => tool.toolName);
  if (names.length === 0 && item.unconfirmedEffect?.toolName) {
    names.push(item.unconfirmedEffect.toolName);
  }
  return [...new Set(names)];
}

/**
 * Global top banner surfacing all interrupted sessions that still require recovery,
 * enabling one-click batch resume or per-session inspection without hunting through the sidebar.
 */
export function GlobalSessionRecoveryBanner() {
  const language = useLocaleStore((s) => s.language);
  const t = language === 'zh' ? COPY.zh : COPY.en;
  const navigate = useNavigate();
  const recoveries = useSessionRecoveryStore((s) => s.recoveries);
  const resolvingAll = useSessionRecoveryStore((s) => s.resolvingAll);
  const resolvingIds = useSessionRecoveryStore((s) => s.resolvingIds);
  const resolveBatch = useSessionRecoveryStore((s) => s.resolveBatch);
  const resolveOne = useSessionRecoveryStore((s) => s.resolveOne);
  const [expanded, setExpanded] = useState(false);

  if (recoveries.length === 0) return null;

  const sideEffectCount = recoveries.filter((item) => item.hasUnconfirmedSideEffects).length;
  const hasAnySideEffects = sideEffectCount > 0;

  return (
    <div
      data-global-session-recovery-banner=""
      className="w-full border-b border-amber-500/25 bg-amber-500/10 text-xs text-fg"
    >
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 px-4 py-1.5">
        <div className="flex min-w-0 items-center gap-2 text-amber-950 dark:text-amber-100">
          <AlertTriangle className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
          <span className="font-medium">
            {t.summary(recoveries.length)}
            {hasAnySideEffects ? (
              <span className="font-normal opacity-85">{t.sideEffectsHint(sideEffectCount)}</span>
            ) : null}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {hasAnySideEffects ? (
            <>
              <button
                type="button"
                disabled={resolvingAll}
                onClick={() => void resolveBatch('mark_completed_and_resume')}
                className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-contrast transition-colors hover:bg-accent/90 disabled:opacity-50"
              >
                {resolvingAll ? (
                  <Loader2 className="size-3 animate-spin" aria-hidden />
                ) : (
                  <Check className="size-3" aria-hidden />
                )}
                {t.skipAndResumeAll}
              </button>
              <button
                type="button"
                disabled={resolvingAll}
                onClick={() => void resolveBatch('retry_and_resume')}
                className="inline-flex items-center gap-1 rounded-md border border-edge bg-surface px-2.5 py-1 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50"
              >
                <RotateCcw className="size-3" aria-hidden />
                {t.retryAll}
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={resolvingAll}
              onClick={() => void resolveBatch('retry_and_resume')}
              className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-contrast transition-colors hover:bg-accent/90 disabled:opacity-50"
            >
              {resolvingAll ? (
                <Loader2 className="size-3 animate-spin" aria-hidden />
              ) : (
                <Play className="size-3" aria-hidden />
              )}
              {t.resumeAll}
            </button>
          )}
          <button
            type="button"
            disabled={resolvingAll}
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1 rounded-md border border-edge bg-surface px-2 py-1 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50"
          >
            {expanded ? t.hideList : t.showList(recoveries.length)}
            <ChevronDown
              className={cn('size-3 transition-transform duration-150', expanded && 'rotate-180')}
              aria-hidden
            />
          </button>
          <button
            type="button"
            disabled={resolvingAll}
            onClick={() => void resolveBatch('abort')}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50"
          >
            <X className="size-3" aria-hidden />
            {t.discardAll}
          </button>
        </div>
      </div>

      {expanded ? (
        <div
          role="list"
          className="max-h-56 divide-y divide-edge-subtle overflow-y-auto border-t border-amber-500/20 bg-surface-panel/95"
        >
          {recoveries.map((item) => {
            const busy = resolvingAll || Boolean(resolvingIds[item.conversationId]);
            const tools = toolLabelsForItem(item);
            return (
              <div
                key={item.conversationId}
                role="listitem"
                className="flex items-center justify-between gap-3 px-4 py-2 hover:bg-surface-hover/50"
              >
                <button
                  type="button"
                  title={t.openSession}
                  onClick={() => {
                    navigate(`/chat/${encodeURIComponent(item.conversationId)}`);
                    setExpanded(false);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <span className="size-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden />
                  <span className="min-w-0 truncate font-medium text-fg hover:underline">
                    {item.title}
                  </span>
                  {tools.length > 0 ? (
                    <span className="flex shrink-0 items-center gap-1">
                      {tools.map((tool) => (
                        <span
                          key={tool}
                          className="rounded border border-edge bg-surface px-1.5 py-0.5 font-mono text-[0.65rem] text-fg-muted"
                        >
                          {tool}
                        </span>
                      ))}
                    </span>
                  ) : (
                    <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[0.65rem] text-amber-800 dark:text-amber-200">
                      {t.interruptedBadge}
                    </span>
                  )}
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  {item.hasUnconfirmedSideEffects ? (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void resolveOne(item.conversationId, 'mark_completed_and_resume')}
                        className="inline-flex items-center gap-1 rounded bg-accent px-2 py-0.5 text-[0.7rem] font-medium text-accent-contrast hover:bg-accent/90 disabled:opacity-50"
                      >
                        {busy ? <Loader2 className="size-2.5 animate-spin" aria-hidden /> : null}
                        {t.skipAndResumeOne}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void resolveOne(item.conversationId, 'retry_and_resume')}
                        className="inline-flex items-center gap-1 rounded border border-edge bg-surface px-2 py-0.5 text-[0.7rem] font-medium text-fg hover:bg-surface-hover disabled:opacity-50"
                      >
                        {t.retryOne}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void resolveOne(item.conversationId, 'retry_and_resume')}
                      className="inline-flex items-center gap-1 rounded bg-accent px-2 py-0.5 text-[0.7rem] font-medium text-accent-contrast hover:bg-accent/90 disabled:opacity-50"
                    >
                      {busy ? <Loader2 className="size-2.5 animate-spin" aria-hidden /> : null}
                      {t.resumeOne}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void resolveOne(item.conversationId, 'abort')}
                    className="rounded px-1.5 py-0.5 text-[0.7rem] text-fg-muted hover:bg-surface-hover hover:text-fg disabled:opacity-50"
                  >
                    {t.discardOne}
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
