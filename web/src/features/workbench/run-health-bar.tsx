import { AlertTriangle, Clock, Coins, Cpu, Layers, Sparkles, Wrench, Zap } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import { formatDuration, formatTokens, type RunHealthSummary } from './workbench-projection';

function statusDotClass(status: string): string {
  switch (status) {
    case 'success':
      return 'bg-emerald-500';
    case 'error':
      return 'bg-rose-500';
    case 'running':
      return 'bg-accent animate-pulse';
    default:
      return 'bg-amber-500';
  }
}

export function RunHealthBar({
  health,
  onSelectStep,
  onOpenChat,
}: {
  health: RunHealthSummary;
  onSelectStep?: (stepId: string) => void;
  onOpenChat?: (conversationId: string) => void;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const t = (en: string, cn: string) => (zh ? cn : en);

  const budget = health.peakContextBudget;
  const hardLimit = budget?.hardLimitTokens || 1;
  const sysPct = budget ? Math.min(100, (budget.systemPromptTokens / hardLimit) * 100) : 0;
  const toolPct = budget ? Math.min(100 - sysPct, (budget.toolSchemaTokens / hardLimit) * 100) : 0;
  const histPct = budget
    ? Math.min(100 - sysPct - toolPct, ((budget.transcriptTokens + budget.currentUserTokens + budget.imageTokens) / hardLimit) * 100)
    : 0;

  return (
    <div className="shrink-0 space-y-2.5 border-b border-edge-subtle bg-surface-panel px-5 py-3">
      {/* Row 1: Quiet metadata strip */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-fg">
            <span className={cn('size-2 rounded-full', statusDotClass(health.status))} aria-hidden />
            <span className="capitalize">{health.status}</span>
          </span>

          {health.modelRef && (
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-surface-grouped px-2.5 py-1 font-mono text-xs text-fg">
              <Cpu className="size-3.5 text-fg-subtle" aria-hidden />
              {health.modelRef}
            </span>
          )}

          {health.reasoning && (
            <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
              <Sparkles className="size-3.5 text-accent-fg" aria-hidden />
              {t('Thinking', '思考')}: {health.reasoning}
            </span>
          )}

          {health.agentId && (
            <span className="text-xs text-fg-muted">
              Agent <span className="font-medium text-fg">{health.agentId}</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3.5 text-xs text-fg-muted">
          <span className="inline-flex items-center gap-1 font-mono" title={t('Total / Prep / TTFT', '总耗时 / 准备耗时 / 首字延迟')}>
            <Clock className="size-3.5 text-fg-subtle" aria-hidden />
            <span className="font-medium text-fg">{formatDuration(health.totalDurationMs)}</span>
            {health.prepMs !== undefined && <span className="text-fg-subtle">· {t('Prep', '准备')} {formatDuration(health.prepMs)}</span>}
            {health.ttftMs !== undefined && <span className="text-fg-subtle">· TTFT {formatDuration(health.ttftMs)}</span>}
          </span>

          <span className="inline-flex items-center gap-1 font-mono">
            <Layers className="size-3.5 text-fg-subtle" aria-hidden />
            {health.stepCount} {t('steps', '步')}
          </span>

          <span className="inline-flex items-center gap-1 font-mono">
            <Wrench className="size-3.5 text-fg-subtle" aria-hidden />
            {health.toolCount}
            {health.toolErrorCount > 0 && <span className="text-rose-600 dark:text-rose-400">({health.toolErrorCount} err)</span>}
          </span>

          <span className="inline-flex items-center gap-1.5 rounded-lg bg-surface-grouped px-2.5 py-1 font-mono text-fg">
            <span>{formatTokens(health.tokens.totalInput)} in</span>
            <span className="text-fg-subtle">/</span>
            <span>{formatTokens(health.tokens.output)} out</span>
            {health.tokens.cacheRead > 0 && (
              <span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400">
                <Zap className="size-3" aria-hidden />
                {health.tokens.cacheHitRate}%
              </span>
            )}
          </span>

          {health.knownCostUsd > 0 && (
            <span className="inline-flex items-center gap-1 font-mono text-fg">
              <Coins className="size-3.5 text-fg-subtle" aria-hidden />
              ${health.knownCostUsd.toFixed(4)}
            </span>
          )}

          {health.conversationId && onOpenChat && (
            <Button
              variant="ghost"
              className="h-7 rounded-lg px-2.5 py-0 text-xs font-medium text-accent-fg"
              onClick={() => onOpenChat(health.conversationId!)}
            >
              {t('Open chat', '打开对话')}
            </Button>
          )}
        </div>
      </div>

      {/* Row 2: Slim context utilization bar + optional intervention chips */}
      {(budget || health.interventions.length > 0) && (
        <div className="flex flex-wrap items-center gap-3">
          {budget && (
            <div className="flex min-w-[16rem] flex-1 items-center gap-2.5">
              <span className="shrink-0 text-[11px] font-medium text-fg-subtle">{t('Peak Context', '峰值上下文')}</span>
              <div className="flex h-1.5 flex-1 overflow-hidden rounded-full bg-surface-inset">
                <div style={{ width: `${sysPct}%` }} className="bg-accent/80" title={`System Prompt: ${formatTokens(budget.systemPromptTokens)}`} />
                <div style={{ width: `${toolPct}%` }} className="bg-violet-500/75" title={`Tool Schemas: ${formatTokens(budget.toolSchemaTokens)}`} />
                <div style={{ width: `${histPct}%` }} className="bg-amber-500/75" title={`Messages: ${formatTokens(budget.transcriptTokens + budget.currentUserTokens)}`} />
              </div>
              <span className="shrink-0 font-mono text-[11px] text-fg-muted">
                {formatTokens(budget.estimatedTokens)} / {formatTokens(budget.hardLimitTokens)} ({Math.round(budget.usagePercent)}%)
              </span>
            </div>
          )}

          {health.interventions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {health.interventions.slice(0, 4).map((item, idx) => (
                <button
                  key={`${item.label}-${idx}`}
                  type="button"
                  disabled={!item.stepId || !onSelectStep}
                  onClick={() => item.stepId && onSelectStep?.(item.stepId)}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                    item.severity === 'error'
                      ? 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
                      : 'bg-amber-500/12 text-amber-700 dark:text-amber-300',
                    item.stepId && onSelectStep && 'cursor-pointer hover:opacity-80',
                  )}
                >
                  <AlertTriangle className="size-3 shrink-0" aria-hidden />
                  <span className="max-w-[14rem] truncate">{item.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
