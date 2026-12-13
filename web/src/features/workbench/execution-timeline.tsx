import { AlertTriangle, Brain, CheckCircle2, Cpu, GitBranch, Layers, ListTree, RefreshCw, Wrench, XCircle, Zap } from 'lucide-react';

import { SlidingSegmented } from '@/components/ui/sliding-segmented';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import type { WorkbenchSpanRecord } from './workbench-api';
import { formatDuration, formatTokens, type StorylineNode, type WaterfallRow } from './workbench-projection';

export type TimelineViewMode = 'storyline' | 'waterfall';

function waterfallBarColor(span: WorkbenchSpanRecord): string {
  if (span.status === 'error') return 'bg-rose-500/80';
  if (span.name === 'context.compaction' || span.name === 'model.fallback') return 'bg-amber-500/80';
  if (span.type === 'generation') return 'bg-accent/85';
  if (span.type === 'tool') return 'bg-emerald-500/80';
  return 'bg-fg-subtle/40';
}

export function ExecutionTimeline({
  mode,
  onModeChange,
  storyline,
  waterfall,
  selectedNodeId,
  onSelectNode,
  relatedTraces,
  onSelectRelatedTrace,
}: {
  mode: TimelineViewMode;
  onModeChange: (mode: TimelineViewMode) => void;
  storyline: StorylineNode[];
  waterfall: WaterfallRow[];
  selectedNodeId?: string;
  onSelectNode: (nodeId: string, stepId?: string) => void;
  relatedTraces: WorkbenchSpanRecord[];
  onSelectRelatedTrace: (traceId: string) => void;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const t = (en: string, cn: string) => (zh ? cn : en);

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface-grouped">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-edge-subtle bg-surface-panel px-3.5 py-2.5">
        <span className="whitespace-nowrap text-xs font-medium text-fg-muted">
          {t('Execution Flow', '执行脉络')}
        </span>
        <SlidingSegmented<TimelineViewMode>
          aria-label={t('Timeline view mode', '时间线视图切换')}
          value={mode}
          onChange={onModeChange}
          options={[
            { value: 'storyline', label: t('Story', '叙事线'), icon: Layers },
            { value: 'waterfall', label: t('Waterfall', '瀑布流'), icon: ListTree },
          ]}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {mode === 'storyline' ? (
          <div className="space-y-2">
            {storyline.length === 0 && (
              <p className="px-2 py-10 text-center text-xs text-fg-subtle">
                {t('No execution steps captured yet.', '暂无已采集的执行步骤。')}
              </p>
            )}
            {storyline.map((node) => {
              const selected = selectedNodeId === node.id;
              if (node.kind === 'compaction' || node.kind === 'fallback') {
                return (
                  <button
                    key={node.id}
                    type="button"
                    onClick={() => onSelectNode(node.id)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-xl bg-amber-500/10 px-3 py-2.5 text-left text-xs transition-colors hover:bg-amber-500/15',
                      selected && 'ring-1 ring-accent',
                    )}
                  >
                    <RefreshCw className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-amber-700 dark:text-amber-300">{node.title}</div>
                      {node.subtitle && <div className="truncate text-fg-muted">{node.subtitle}</div>}
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-fg-muted">{formatDuration(node.durationMs)}</span>
                  </button>
                );
              }

              if (node.kind === 'prep') {
                return (
                  <button
                    key={node.id}
                    type="button"
                    onClick={() => onSelectNode(node.id)}
                    className={cn(
                      'w-full rounded-xl p-3 text-left transition-all',
                      selected
                        ? 'bg-surface-panel shadow-surface ring-1 ring-accent/40'
                        : 'bg-surface-panel/70 hover:bg-surface-panel',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-fg">
                        <Brain className="size-3.5 text-fg-muted" aria-hidden />
                        {t('Prep & Context Recall', '准备与记忆召回')}
                      </span>
                      <span className="font-mono text-[11px] text-fg-subtle">{formatDuration(node.durationMs)}</span>
                    </div>
                    {node.subtitle && <p className="mt-1 truncate text-xs text-fg-muted">{node.subtitle}</p>}
                  </button>
                );
              }

              if (node.kind === 'model_step' && node.step) {
                const step = node.step;
                const isSubagent = step.actor.kind === 'subagent';
                return (
                  <div
                    key={node.id}
                    className={cn(
                      'overflow-hidden rounded-xl transition-all',
                      isSubagent && 'ml-3 border-l-2 border-accent/40',
                      selected
                        ? 'bg-surface-panel shadow-surface ring-1 ring-accent/45'
                        : 'bg-surface-panel/75 hover:bg-surface-panel',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectNode(node.id, step.id)}
                      className="w-full p-3 text-left"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-fg">
                          <Cpu className={cn('size-3.5 shrink-0', selected ? 'text-accent-fg' : 'text-fg-subtle')} aria-hidden />
                          <span className="truncate">
                            {isSubagent
                              ? `${step.actor.label} #${step.actorStepIndex}`
                              : t(`Main Step #${step.actorStepIndex}`, `主 Agent #${step.actorStepIndex}`)}
                          </span>
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-fg-subtle">{formatDuration(step.durationMs)}</span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-fg-muted">
                        <span>{formatTokens(step.tokens.totalInput)} → {formatTokens(step.tokens.output)}</span>
                        {step.tokens.cacheRead > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400">
                            <Zap className="size-2.5" aria-hidden />
                            {step.tokens.cacheHitRate}%
                          </span>
                        )}
                        {step.thinkingText && (
                          <span className="rounded-md bg-surface-grouped px-1.5 py-0.5 font-sans text-[10px] text-fg-muted">
                            {t('Thinking', '含思考')}
                          </span>
                        )}
                      </div>

                      {step.assistantText && (
                        <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-fg-muted">{step.assistantText}</p>
                      )}

                      {step.interventionLabels.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {step.interventionLabels.map((lbl) => (
                            <span
                              key={lbl}
                              className="inline-flex items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300"
                            >
                              <AlertTriangle className="size-2.5" aria-hidden />
                              {lbl}
                            </span>
                          ))}
                        </div>
                      )}
                    </button>

                    {step.pairedTools.length > 0 && (
                      <div className="space-y-0.5 border-t border-edge-subtle bg-surface-grouped/60 px-2.5 py-2">
                        {step.pairedTools.map((tool) => (
                          <button
                            key={tool.toolCallId}
                            type="button"
                            onClick={() => onSelectNode(node.id, step.id)}
                            className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-xs transition-colors hover:bg-surface-hover"
                          >
                            <span className="inline-flex min-w-0 items-center gap-1.5">
                              {tool.status === 'error' ? (
                                <XCircle className="size-3 shrink-0 text-rose-500" aria-hidden />
                              ) : (
                                <CheckCircle2 className="size-3 shrink-0 text-emerald-500" aria-hidden />
                              )}
                              <Wrench className="size-3 shrink-0 text-fg-subtle" aria-hidden />
                              <span className="truncate font-mono text-[11px] text-fg">{tool.toolName}</span>
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-fg-subtle">
                              {formatDuration(tool.durationMs)}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              }

              return (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => onSelectNode(node.id)}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-xl bg-surface-panel/75 px-3 py-2 text-left text-xs hover:bg-surface-panel',
                    selected && 'bg-surface-panel shadow-surface ring-1 ring-accent/40',
                  )}
                >
                  <span className="truncate font-mono text-fg">{node.title}</span>
                  <span className="shrink-0 font-mono text-[11px] text-fg-subtle">{formatDuration(node.durationMs)}</span>
                </button>
              );
            })}

            {relatedTraces.length > 0 && (
              <div className="mt-4 space-y-1.5 border-t border-edge-subtle pt-3">
                <div className="flex items-center gap-1.5 px-1 text-[11px] font-medium text-fg-subtle">
                  <GitBranch className="size-3.5" aria-hidden />
                  {t('Concurrent / Child Runs', '并发 / 子智能体执行')} ({relatedTraces.length})
                </div>
                {relatedTraces.map((rel) => (
                  <button
                    key={rel.traceId}
                    type="button"
                    onClick={() => onSelectRelatedTrace(rel.traceId)}
                    className="flex w-full items-center justify-between gap-2 rounded-xl bg-surface-panel/75 px-3 py-2 text-left text-xs transition-colors hover:bg-surface-panel"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-fg">
                        {rel.name}
                        {rel.attributes['xopc.agentId'] ? ` · ${String(rel.attributes['xopc.agentId'])}` : ''}
                      </div>
                      <div className="font-mono text-[10px] text-fg-subtle">
                        {rel.stats ? `${rel.stats.generations} steps · ${formatTokens(rel.stats.tokens)} tok` : rel.traceId.slice(0, 12)}
                      </div>
                    </div>
                    <span className="shrink-0 text-[11px] font-medium text-accent-fg">
                      {t('Inspect', '查看')}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-1.5 rounded-xl bg-surface-panel p-2.5 shadow-surface">
            {waterfall.map((row) => {
              const selected = selectedNodeId === row.span.spanId;
              return (
                <button
                  key={row.span.spanId}
                  type="button"
                  onClick={() => onSelectNode(row.span.spanId, row.span.type === 'generation' ? row.span.spanId : undefined)}
                  className={cn(
                    'w-full rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-surface-hover',
                    selected && 'bg-surface-active',
                  )}
                >
                  <div className="flex items-center justify-between gap-2 text-xs" style={{ paddingLeft: `${row.depth * 10}px` }}>
                    <span className="truncate font-mono text-[11px] text-fg">
                      {row.stepIndex ? `#${row.stepIndex} ` : ''}
                      {row.span.name}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-fg-subtle">{formatDuration(row.durationMs)}</span>
                  </div>
                  <div className="relative mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface-inset">
                    <div
                      className={cn('absolute top-0 h-full rounded-full', waterfallBarColor(row.span))}
                      style={{ left: `${row.leftPct}%`, width: `${row.widthPct}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
