import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Cpu,
  GitBranch,
  Layers,
  ListTree,
  RefreshCw,
  Search,
  Sparkles,
  Wrench,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { useMemo, useState } from 'react';

import { SlidingSegmented } from '@/components/ui/sliding-segmented';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import type { OverviewTimeRange } from './overview-timeline';
import type { WorkbenchSpanRecord } from './workbench-api';
import {
  formatDuration,
  formatTokens,
  summarizeToolInline,
  type StorylineNode,
  type WaterfallRow,
} from './workbench-projection';

export type TimelineViewMode = 'storyline' | 'waterfall';

function waterfallBarColor(span: WorkbenchSpanRecord): string {
  if (span.status === 'error') return 'bg-danger-solid/80';
  if (span.name === 'context.compaction' || span.name === 'model.fallback') return 'bg-warning-solid/80';
  if (span.type === 'generation') return 'bg-accent/85';
  if (span.type === 'tool') return 'bg-success-solid/80';
  return 'bg-fg-subtle/40';
}

export function ExecutionTimeline({
  mode,
  onModeChange,
  storyline,
  waterfall,
  selectedNodeId,
  selectedToolCallId,
  timeRange,
  onClearTimeRange,
  onSelectNode,
  onSelectTool,
  relatedTraces,
  onSelectRelatedTrace,
}: {
  mode: TimelineViewMode;
  onModeChange: (mode: TimelineViewMode) => void;
  storyline: StorylineNode[];
  waterfall: WaterfallRow[];
  selectedNodeId?: string;
  selectedToolCallId?: string;
  timeRange?: OverviewTimeRange | null;
  onClearTimeRange?: () => void;
  onSelectNode: (nodeId: string, stepId?: string) => void;
  onSelectTool?: (stepId: string, toolCallId: string) => void;
  relatedTraces: WorkbenchSpanRecord[];
  onSelectRelatedTrace: (traceId: string) => void;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [query, setQuery] = useState('');
  const [collapseAllTools, setCollapseAllTools] = useState(false);
  const [toggledSteps, setToggledSteps] = useState<Record<string, boolean>>({});

  const normalizedQuery = query.trim().toLowerCase();

  const filteredStoryline = useMemo(() => {
    return storyline.filter((node) => {
      if (timeRange) {
        const nodeStart = node.startedAt;
        const nodeEnd = node.step
          ? Math.max(
              node.step.endedAt ?? (node.step.startedAt + node.step.durationMs),
              ...node.step.pairedTools.map((tl) => tl.endedAt ?? ((tl.startedAt ?? nodeStart) + (tl.durationMs ?? 0))),
            )
          : nodeStart + Math.max(1, node.durationMs);
        if (nodeEnd < timeRange.startMs || nodeStart > timeRange.endMs) {
          return false;
        }
      }
      if (!normalizedQuery) return true;
      if (node.title.toLowerCase().includes(normalizedQuery)) return true;
      if (node.subtitle?.toLowerCase().includes(normalizedQuery)) return true;
      if (node.step) {
        const s = node.step;
        if (s.modelRef.toLowerCase().includes(normalizedQuery)) return true;
        if (s.actor.label.toLowerCase().includes(normalizedQuery)) return true;
        if (s.assistantText.toLowerCase().includes(normalizedQuery)) return true;
        if (s.interventionLabels.some((lbl) => lbl.toLowerCase().includes(normalizedQuery))) return true;
        if (s.pairedTools.some((tl) => {
          if (tl.toolName.toLowerCase().includes(normalizedQuery)) return true;
          const inline = summarizeToolInline(tl);
          return Boolean(
            inline.argsPreview?.toLowerCase().includes(normalizedQuery)
            || inline.resultPreview?.toLowerCase().includes(normalizedQuery),
          );
        })) return true;
      }
      return false;
    });
  }, [storyline, timeRange, normalizedQuery]);

  const filteredWaterfall = useMemo(() => {
    if (!timeRange && !normalizedQuery) return waterfall;
    return waterfall.filter((row) => {
      if (timeRange) {
        const end = row.span.endedAt ?? (row.span.startedAt + Math.max(1, row.durationMs));
        if (end < timeRange.startMs || row.span.startedAt > timeRange.endMs) return false;
      }
      if (normalizedQuery && !row.span.name.toLowerCase().includes(normalizedQuery)) return false;
      return true;
    });
  }, [waterfall, timeRange, normalizedQuery]);

  const isToolsExpanded = (stepId: string) => {
    if (normalizedQuery) return true;
    if (stepId in toggledSteps) return toggledSteps[stepId];
    return !collapseAllTools;
  };

  const toggleStepTools = (stepId: string) => {
    setToggledSteps((prev) => ({ ...prev, [stepId]: !isToolsExpanded(stepId) }));
  };

  const handleToggleAllTools = () => {
    const nextCollapsed = !collapseAllTools;
    setCollapseAllTools(nextCollapsed);
    setToggledSteps({});
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface-grouped">
      {/* Compact ledger header + toolbar */}
      <div className="shrink-0 space-y-1.5 border-b border-edge-subtle bg-surface-panel px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <span className="whitespace-nowrap text-xs font-medium text-fg-muted">
            {t('Execution Ledger', '执行脉络')}
          </span>
          <div className="flex items-center gap-1.5">
            {mode === 'storyline' && (
              <button
                type="button"
                onClick={handleToggleAllTools}
                className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                title={collapseAllTools ? t('Expand all tool calls', '展开全部工具调用') : t('Collapse all tool calls', '折叠全部工具调用')}
                aria-label={collapseAllTools ? t('Expand all tool calls', '展开全部工具调用') : t('Collapse all tool calls', '折叠全部工具调用')}
              >
                {collapseAllTools ? <ChevronsUpDown className="size-3.5" /> : <ChevronsDownUp className="size-3.5" />}
              </button>
            )}
            <SlidingSegmented<TimelineViewMode>
              aria-label={t('Timeline view mode', '时间线视图切换')}
              value={mode}
              onChange={onModeChange}
              options={[
                { value: 'storyline', label: t('Ledger', '账本'), icon: Layers },
                { value: 'waterfall', label: t('Waterfall', '瀑布流'), icon: ListTree },
              ]}
            />
          </div>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3 -translate-y-1/2 text-fg-subtle" aria-hidden />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('Filter steps, tools, args…', '筛选步骤、工具、参数…')}
            className="w-full rounded-lg bg-surface-grouped py-1 pl-7 pr-6 text-[11px] text-fg placeholder:text-fg-subtle focus:outline-none focus:ring-1 focus:ring-accent"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-fg-subtle hover:text-fg"
              aria-label={t('Clear filter', '清除筛选')}
            >
              <X className="size-3" />
            </button>
          )}
        </div>

        {timeRange && (
          <div className="flex items-center justify-between gap-2 rounded-md bg-accent-soft/60 px-2 py-1 text-[10px] text-accent-fg">
            <span>
              {t('Filtered by timeline selection', '已按时间概览选区过滤')} ({filteredStoryline.length}/{storyline.length})
            </span>
            {onClearTimeRange && (
              <button type="button" onClick={onClearTimeRange} className="font-medium underline hover:opacity-80">
                {t('Reset', '清除')}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {mode === 'storyline' ? (
          <div className="space-y-1">
            {filteredStoryline.length === 0 && (
              <p className="px-2 py-10 text-center text-xs text-fg-subtle">
                {storyline.length === 0
                  ? t('No execution steps captured yet.', '暂无已采集的执行步骤。')
                  : t('No steps match the current filter.', '当前筛选条件下无匹配事件。')}
              </p>
            )}

            {filteredStoryline.map((node) => {
              const selected = selectedNodeId === node.id && !selectedToolCallId;

              if (node.kind === 'compaction' || node.kind === 'fallback') {
                return (
                  <button
                    key={node.id}
                    type="button"
                    onClick={() => onSelectNode(node.id)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-lg bg-warning-soft/75 px-2.5 py-1.5 text-left text-[11px] transition-colors hover:bg-warning-soft',
                      selected && 'ring-1 ring-accent',
                    )}
                    title={node.subtitle ?? node.title}
                  >
                    <RefreshCw className="size-3 shrink-0 text-warning-fg" aria-hidden />
                    <span className="shrink-0 font-medium text-warning-fg">{node.title}</span>
                    {node.subtitle && <span className="min-w-0 flex-1 truncate text-fg-muted">{node.subtitle}</span>}
                    <span className="shrink-0 font-mono text-[10px] text-fg-muted">{formatDuration(node.durationMs)}</span>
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
                      'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] transition-colors',
                      selected
                        ? 'bg-surface-panel shadow-surface ring-1 ring-accent/45'
                        : 'bg-surface-panel/70 hover:bg-surface-panel',
                    )}
                    title={node.subtitle}
                  >
                    <Brain className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                    <span className="shrink-0 font-medium text-fg">{t('Prep & Recall', '准备与记忆召回')}</span>
                    {node.subtitle && <span className="min-w-0 flex-1 truncate text-fg-subtle">{node.subtitle}</span>}
                    <span className="shrink-0 font-mono text-[10px] text-fg-subtle">{formatDuration(node.durationMs)}</span>
                  </button>
                );
              }

              if (node.kind === 'model_step' && node.step) {
                const step = node.step;
                const isSubagent = step.actor.kind === 'subagent';
                const toolsOpen = isToolsExpanded(step.id);
                const cacheInvalidated = Boolean(step.promptCache?.changes.length);
                const stepSelected = selectedNodeId === node.id;

                return (
                  <div
                    key={node.id}
                    className={cn(
                      'overflow-hidden rounded-lg border transition-[background-color,border-color,box-shadow]',
                      isSubagent && 'ml-2.5 border-l-2 border-l-accent/50',
                      stepSelected && !selectedToolCallId
                        ? 'border-accent/45 bg-surface-panel shadow-surface'
                        : stepSelected
                          ? 'border-edge bg-surface-panel'
                          : 'border-transparent bg-surface-panel/75 hover:bg-surface-panel',
                    )}
                  >
                    {/* Compact model step row */}
                    <div className="flex items-start gap-1 px-2 py-1.5">
                      {step.pairedTools.length > 0 ? (
                        <button
                          type="button"
                          onClick={() => toggleStepTools(step.id)}
                          className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded text-fg-subtle hover:bg-surface-hover hover:text-fg"
                          aria-label={toolsOpen ? t('Collapse tools', '收起工具') : t('Expand tools', '展开工具')}
                        >
                          {toolsOpen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                        </button>
                      ) : (
                        <span className="w-4 shrink-0" />
                      )}

                      <button
                        type="button"
                        onClick={() => onSelectNode(node.id, step.id)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="inline-flex min-w-0 items-center gap-1 text-[11px] font-semibold text-fg">
                            <Cpu className={cn('size-3 shrink-0', stepSelected ? 'text-accent-fg' : 'text-fg-subtle')} aria-hidden />
                            <span className="truncate">
                              {isSubagent
                                ? `${step.actor.label} #${step.actorStepIndex}`
                                : t(`Main #${step.actorStepIndex}`, `主 Agent #${step.actorStepIndex}`)}
                            </span>
                            {step.thinkingText && (
                              <Sparkles className="size-2.5 shrink-0 text-accent-fg/80" aria-label={t('Has thinking', '含思考')} />
                            )}
                            {cacheInvalidated && (
                              <span
                                className="shrink-0 rounded bg-warning-soft px-1 py-px text-[9px] font-medium text-warning-fg"
                                title={`${t('Cache invalidated', '缓存失效')}: ${step.promptCache?.changes.join(', ')}`}
                              >
                                {t('Cache miss', '缓存失效')}
                              </span>
                            )}
                            {!cacheInvalidated && step.interventionLabels.length > 0 && (
                              <span
                                className="inline-flex shrink-0 items-center gap-0.5 rounded bg-warning-soft px-1 py-px text-[9px] font-medium text-warning-fg"
                                title={step.interventionLabels.join(' · ')}
                              >
                                <AlertTriangle className="size-2.5" aria-hidden />
                                {step.interventionLabels.length > 1 ? step.interventionLabels.length : null}
                              </span>
                            )}
                          </span>

                          <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] text-fg-muted">
                            {step.tokens.cacheRead > 0 && (
                              <span className="inline-flex items-center text-success-fg" title={`KV Cache ${step.tokens.cacheHitRate}% (${formatTokens(step.tokens.cacheRead)})`}>
                                <Zap className="size-2.5" aria-hidden />
                                {step.tokens.cacheHitRate}%
                              </span>
                            )}
                            <span className="text-fg-subtle">{formatDuration(step.durationMs)}</span>
                          </span>
                        </div>

                        <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px]">
                          <span className="min-w-0 flex-1 truncate text-fg-muted">
                            {step.assistantText
                              ? step.assistantText.replace(/\s+/g, ' ').trim()
                              : step.pairedTools.length > 0
                                ? t(`${step.pairedTools.length} tool call(s)`, `${step.pairedTools.length} 次工具调用`)
                                : step.modelRef}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-fg-subtle">
                            {formatTokens(step.tokens.totalInput)}→{formatTokens(step.tokens.output)}
                          </span>
                        </div>
                      </button>
                    </div>

                    {/* Inline compact tool ledger rows: tool(args) -> result */}
                    {step.pairedTools.length > 0 && toolsOpen && (
                      <div className="space-y-px border-t border-edge-subtle/70 bg-surface-grouped/50 px-1.5 py-1">
                        {step.pairedTools.map((tool) => {
                          const isToolSelected = selectedToolCallId === tool.toolCallId;
                          const { argsPreview, resultPreview } = summarizeToolInline(tool);
                          return (
                            <button
                              key={tool.toolCallId}
                              type="button"
                              onClick={() => {
                                if (onSelectTool) {
                                  onSelectTool(step.id, tool.toolCallId);
                                } else {
                                  onSelectNode(node.id, step.id);
                                }
                              }}
                              title={`${tool.toolName}${argsPreview ? `(${argsPreview})` : ''}${resultPreview ? ` → ${resultPreview}` : ''}`}
                              className={cn(
                                'flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] transition-colors',
                                isToolSelected
                                  ? 'bg-accent-soft font-medium text-accent-fg'
                                  : 'hover:bg-surface-hover',
                              )}
                            >
                              {tool.status === 'error' ? (
                                <XCircle className="size-3 shrink-0 text-danger-fg" aria-hidden />
                              ) : (
                                <CheckCircle2 className="size-3 shrink-0 text-success-fg" aria-hidden />
                              )}
                              <Wrench className="size-2.5 shrink-0 text-fg-subtle" aria-hidden />
                              <span className={cn('shrink-0 font-mono text-[11px] font-medium', isToolSelected ? 'text-accent-fg' : 'text-fg')}>
                                {tool.toolName}
                              </span>
                              {(argsPreview || resultPreview) && (
                                <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-fg-muted">
                                  {argsPreview}
                                  {resultPreview && (
                                    <span className={cn(tool.status === 'error' ? 'text-danger-fg' : 'text-fg-subtle')}>
                                      {argsPreview ? ' → ' : '→ '}
                                      {resultPreview}
                                    </span>
                                  )}
                                </span>
                              )}
                              <span className="shrink-0 font-mono text-[10px] text-fg-subtle">
                                {formatDuration(tool.durationMs)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* Collapsed tool summary chip */}
                    {step.pairedTools.length > 0 && !toolsOpen && (
                      <button
                        type="button"
                        onClick={() => toggleStepTools(step.id)}
                        className="flex w-full items-center gap-1.5 border-t border-edge-subtle/60 bg-surface-grouped/40 px-3 py-1 text-left font-mono text-[10px] text-fg-subtle hover:bg-surface-hover hover:text-fg"
                      >
                        <Wrench className="size-2.5 shrink-0" aria-hidden />
                        <span className="truncate">
                          {step.pairedTools.map((tl) => tl.toolName).join(', ')}
                        </span>
                      </button>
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
                    'flex w-full items-center justify-between gap-2 rounded-lg bg-surface-panel/75 px-2.5 py-1.5 text-left text-[11px] hover:bg-surface-panel',
                    selected && 'bg-surface-panel shadow-surface ring-1 ring-accent/40',
                  )}
                >
                  <span className="truncate font-mono text-fg">{node.title}</span>
                  <span className="shrink-0 font-mono text-[10px] text-fg-subtle">{formatDuration(node.durationMs)}</span>
                </button>
              );
            })}

            {relatedTraces.length > 0 && (
              <div className="mt-3 space-y-1 border-t border-edge-subtle pt-2.5">
                <div className="flex items-center gap-1.5 px-1 text-[11px] font-medium text-fg-subtle">
                  <GitBranch className="size-3" aria-hidden />
                  {t('Concurrent / Child Runs', '并发 / 子智能体执行')} ({relatedTraces.length})
                </div>
                {relatedTraces.map((rel) => (
                  <button
                    key={rel.traceId}
                    type="button"
                    onClick={() => onSelectRelatedTrace(rel.traceId)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg bg-surface-panel/75 px-2.5 py-1.5 text-left text-[11px] transition-colors hover:bg-surface-panel"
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
          <div className="space-y-1 rounded-xl bg-surface-panel p-2 shadow-surface">
            {filteredWaterfall.map((row) => {
              const selected = selectedNodeId === row.span.spanId;
              return (
                <button
                  key={row.span.spanId}
                  type="button"
                  onClick={() => onSelectNode(row.span.spanId, row.span.type === 'generation' ? row.span.spanId : undefined)}
                  className={cn(
                    'w-full rounded-lg px-2 py-1 text-left transition-colors hover:bg-surface-hover',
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
