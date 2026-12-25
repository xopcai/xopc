import { AlertTriangle, Clock, Coins, Cpu, Layers, Sparkles, Wrench, Zap } from 'lucide-react';
import { useMemo } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import {
  formatDuration,
  formatTokens,
  type ProjectedModelStep,
  type RunHealthSummary,
} from './workbench-projection';

function statusDotClass(status: string): string {
  switch (status) {
    case 'success':
      return 'bg-success-solid';
    case 'error':
      return 'bg-danger-solid';
    case 'running':
      return 'bg-accent animate-pulse';
    default:
      return 'bg-warning-solid';
  }
}

interface GroupedIntervention {
  key: string;
  label: string;
  count: number;
  severity: 'warn' | 'error' | 'info';
  firstStepId?: string;
}

/** Merge repeated per-step intervention chips (e.g. "Step #1..#4: Transcript repaired") into compact badges. */
function groupInterventions(items: RunHealthSummary['interventions']): GroupedIntervention[] {
  const map = new Map<string, GroupedIntervention>();
  for (const item of items) {
    const normalized = item.label.replace(/^Step\s+#\d+:\s*/i, '').trim() || item.label;
    const existing = map.get(normalized);
    if (existing) {
      existing.count += 1;
      if (item.severity === 'error') existing.severity = 'error';
    } else {
      map.set(normalized, {
        key: normalized,
        label: normalized,
        count: 1,
        severity: item.severity,
        firstStepId: item.stepId,
      });
    }
  }
  return [...map.values()];
}

export function RunHealthBar({
  health,
  steps = [],
  activeStepId,
  onSelectStep,
  onOpenChat,
}: {
  health: RunHealthSummary;
  steps?: ProjectedModelStep[];
  activeStepId?: string;
  onSelectStep?: (stepId: string, preferredTab?: 'decision' | 'context' | 'diff') => void;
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

  const groupedInterventions = useMemo(
    () => groupInterventions(health.interventions),
    [health.interventions],
  );

  const hasKvCacheData = steps.some((s) => s.tokens.cacheRead > 0 || s.tokens.cacheWrite > 0 || (s.promptCache?.changes.length ?? 0) > 0);

  return (
    <div className="shrink-0 space-y-2 border-b border-edge-subtle bg-surface-panel px-4 py-2.5">
      {/* Row 1: Quiet metadata strip */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-fg">
            <span className={cn('size-2 rounded-full', statusDotClass(health.status))} aria-hidden />
            <span className="capitalize">{health.status}</span>
          </span>

          {health.modelRef && (
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-surface-grouped px-2 py-0.5 font-mono text-xs text-fg">
              <Cpu className="size-3 text-fg-subtle" aria-hidden />
              {health.modelRef}
            </span>
          )}

          {health.reasoning && (
            <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
              <Sparkles className="size-3 text-accent-fg" aria-hidden />
              {t('Thinking', '思考')}: {health.reasoning}
            </span>
          )}

          {health.agentId && (
            <span className="text-xs text-fg-muted">
              Agent <span className="font-medium text-fg">{health.agentId}</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-fg-muted">
          <span className="inline-flex items-center gap-1 font-mono" title={t('Total / Prep / TTFT', '总耗时 / 准备耗时 / 首字延迟')}>
            <Clock className="size-3 text-fg-subtle" aria-hidden />
            <span className="font-medium text-fg">{formatDuration(health.totalDurationMs)}</span>
            {health.prepMs !== undefined && <span className="text-fg-subtle">· {t('Prep', '准备')} {formatDuration(health.prepMs)}</span>}
            {health.ttftMs !== undefined && <span className="text-fg-subtle">· TTFT {formatDuration(health.ttftMs)}</span>}
          </span>

          <span className="inline-flex items-center gap-1 font-mono">
            <Layers className="size-3 text-fg-subtle" aria-hidden />
            {health.stepCount} {t('steps', '步')}
          </span>

          <span className="inline-flex items-center gap-1 font-mono">
            <Wrench className="size-3 text-fg-subtle" aria-hidden />
            {health.toolCount}
            {health.toolErrorCount > 0 && <span className="text-danger-fg">({health.toolErrorCount} err)</span>}
          </span>

          <span
            className="inline-flex items-center gap-1.5 rounded-lg bg-surface-grouped px-2 py-0.5 font-mono text-fg"
            title={`Input ${formatTokens(health.tokens.input)} · CacheRead ${formatTokens(health.tokens.cacheRead)} · CacheWrite ${formatTokens(health.tokens.cacheWrite)} · Output ${formatTokens(health.tokens.output)}`}
          >
            <span>{formatTokens(health.tokens.totalInput)} in</span>
            <span className="text-fg-subtle">/</span>
            <span>{formatTokens(health.tokens.output)} out</span>
            {health.tokens.cacheRead > 0 && (
              <span className="inline-flex items-center gap-0.5 text-success-fg">
                <Zap className="size-3" aria-hidden />
                {health.tokens.cacheHitRate}%
              </span>
            )}
          </span>

          {health.knownCostUsd > 0 && (
            <span className="inline-flex items-center gap-1 font-mono text-fg">
              <Coins className="size-3 text-fg-subtle" aria-hidden />
              ${health.knownCostUsd.toFixed(4)}
            </span>
          )}

          {health.conversationId && onOpenChat && (
            <Button
              variant="ghost"
              className="h-6 rounded-lg px-2 py-0 text-xs font-medium text-accent-fg"
              onClick={() => onOpenChat(health.conversationId!)}
            >
              {t('Open chat', '打开对话')}
            </Button>
          )}
        </div>
      </div>

      {/* Row 2: Slim context bar + KV Cache per-step sparkline + grouped intervention chips */}
      {(budget || hasKvCacheData || groupedInterventions.length > 0) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {budget && (
            <div className="flex min-w-[14rem] flex-1 items-center gap-2">
              <span className="shrink-0 text-[11px] font-medium text-fg-subtle">{t('Peak Context', '峰值上下文')}</span>
              <div className="flex h-1.5 flex-1 overflow-hidden rounded-full bg-surface-inset">
                <div style={{ width: `${sysPct}%` }} className="bg-accent/80" title={`System Prompt: ${formatTokens(budget.systemPromptTokens)}`} />
                <div style={{ width: `${toolPct}%` }} className="bg-fg-subtle/75" title={`Tool Schemas: ${formatTokens(budget.toolSchemaTokens)}`} />
                <div style={{ width: `${histPct}%` }} className="bg-warning-solid/75" title={`Messages: ${formatTokens(budget.transcriptTokens + budget.currentUserTokens)}`} />
              </div>
              <span className="shrink-0 font-mono text-[11px] text-fg-muted">
                {formatTokens(budget.estimatedTokens)} / {formatTokens(budget.hardLimitTokens)} ({Math.round(budget.usagePercent)}%)
              </span>
            </div>
          )}

          {hasKvCacheData && steps.length > 0 && (
            <div className="flex shrink-0 items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-fg-subtle">
                <Zap className="size-3 text-success-fg" aria-hidden />
                KV Cache
              </span>
              <div className="flex h-4 items-end gap-[2px] rounded-md bg-surface-grouped px-1.5 py-0.5">
                {steps.map((step) => {
                  const hit = step.tokens.cacheHitRate;
                  const invalidated = Boolean(step.promptCache?.changes.length);
                  const isActive = step.id === activeStepId;
                  const barHeight = Math.max(20, Math.min(100, hit || 12));
                  return (
                    <button
                      key={step.id}
                      type="button"
                      onClick={() => onSelectStep?.(step.id, invalidated ? 'diff' : 'decision')}
                      title={`#${step.stepIndex} · KV ${hit}% (Read ${formatTokens(step.tokens.cacheRead)} / Write ${formatTokens(step.tokens.cacheWrite)})${invalidated ? ` · ${t('Invalidated', '缓存失效')}: ${step.promptCache?.changes.join(', ')}` : ''}`}
                      className={cn(
                        'w-1.5 cursor-pointer rounded-[1px] transition-opacity hover:opacity-100',
                        invalidated
                          ? 'bg-warning-solid'
                          : hit >= 70
                            ? 'bg-success-solid/85'
                            : hit > 0
                              ? 'bg-accent/80'
                              : 'bg-fg-subtle/35',
                        isActive ? 'opacity-100 ring-1 ring-fg' : 'opacity-75',
                      )}
                      style={{ height: `${barHeight}%` }}
                      aria-label={`Step #${step.stepIndex} KV Cache ${hit}%`}
                    />
                  );
                })}
              </div>
            </div>
          )}

          {groupedInterventions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {groupedInterventions.slice(0, 4).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  disabled={!item.firstStepId || !onSelectStep}
                  onClick={() => item.firstStepId && onSelectStep?.(item.firstStepId, 'context')}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors',
                    item.severity === 'error'
                      ? 'bg-danger-soft text-danger-fg'
                      : 'bg-warning-soft text-warning-fg',
                    item.firstStepId && onSelectStep && 'cursor-pointer hover:opacity-80',
                  )}
                >
                  <AlertTriangle className="size-3 shrink-0" aria-hidden />
                  <span className="max-w-[12rem] truncate">{item.label}</span>
                  {item.count > 1 && <span className="font-mono text-[10px] opacity-80">×{item.count}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
