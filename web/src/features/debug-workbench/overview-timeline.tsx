import { Clock, X } from 'lucide-react';
import { useCallback, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import {
  formatDuration,
  formatTokens,
  type ProjectedModelStep,
  type StorylineNode,
} from './workbench-projection';

export interface OverviewTimeRange {
  startMs: number;
  endMs: number;
}

interface TimelineBlock {
  id: string;
  lane: 0 | 1 | 2; // 0 = system/prep, 1 = model, 2 = tool
  startMs: number;
  endMs: number;
  durationMs: number;
  ttftFraction?: number;
  isError: boolean;
  isCacheMiss?: boolean;
  nodeId: string;
  stepId?: string;
  toolCallId?: string;
  label: string;
  detail: string;
}

const MIN_DRAG_PX = 4;

export function OverviewTimeline({
  storyline,
  steps,
  runStartMs,
  runEndMs,
  selectedNodeId,
  selectedToolCallId,
  timeRange,
  onTimeRangeChange,
  onSelectBlock,
}: {
  storyline: StorylineNode[];
  steps: ProjectedModelStep[];
  runStartMs: number;
  runEndMs?: number;
  selectedNodeId?: string;
  selectedToolCallId?: string;
  timeRange: OverviewTimeRange | null;
  onTimeRangeChange: (range: OverviewTimeRange | null) => void;
  onSelectBlock: (target: { nodeId: string; stepId?: string; toolCallId?: string }) => void;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const t = useCallback((en: string, cn: string) => (zh ? cn : en), [zh]);
  const [actualDuration, setActualDuration] = useState(true);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [draftRange, setDraftRange] = useState<{ startPct: number; endPct: number } | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startPct: number; moved: boolean } | null>(null);

  const { blocks, domainStart, domainEnd } = useMemo(() => {
    const items: TimelineBlock[] = [];

    for (const node of storyline) {
      if (node.kind === 'prep' || node.kind === 'compaction' || node.kind === 'fallback') {
        const start = node.startedAt;
        const end = start + Math.max(1, node.durationMs);
        items.push({
          id: `sys:${node.id}`,
          lane: 0,
          startMs: start,
          endMs: end,
          durationMs: node.durationMs,
          isError: node.status === 'error',
          nodeId: node.id,
          label: node.kind === 'prep' ? t('Prep & Recall', '准备与召回') : node.title,
          detail: `${node.title} · ${formatDuration(node.durationMs)}`,
        });
      }
    }

    for (const step of steps) {
      const start = step.startedAt;
      const end = step.endedAt ?? (start + Math.max(1, step.durationMs));
      const hasCacheInvalidation = Boolean(step.promptCache?.changes.length);
      const ttftFraction = step.ttftMs !== undefined && step.durationMs > 0
        ? Math.min(0.95, Math.max(0.05, step.ttftMs / step.durationMs))
        : undefined;
      const timingParts = [formatDuration(step.durationMs)];
      if (step.ttftMs !== undefined && step.decodingMs !== undefined) {
        timingParts.push(`TTFT ${formatDuration(step.ttftMs)} / ${t('Decode', '解码')} ${formatDuration(step.decodingMs)}`);
      }
      if (step.tokensPerSec !== undefined) {
        timingParts.push(`${step.tokensPerSec} tok/s`);
      }
      if (step.tokens.cacheRead > 0) {
        timingParts.push(`KV ${step.tokens.cacheHitRate}%`);
      }

      items.push({
        id: `step:${step.id}`,
        lane: 1,
        startMs: start,
        endMs: end,
        durationMs: step.durationMs,
        ttftFraction,
        isError: step.status === 'error',
        isCacheMiss: hasCacheInvalidation,
        nodeId: step.id,
        stepId: step.id,
        label: `${step.actor.kind === 'subagent' ? step.actor.label : t('Main', '主 Agent')} #${step.actorStepIndex}`,
        detail: `${timingParts.join(' · ')} · ${formatTokens(step.tokens.totalInput)} in → ${formatTokens(step.tokens.output)} out`,
      });

      for (const tool of step.pairedTools) {
        const tStart = tool.startedAt ?? end;
        const tDur = tool.durationMs ?? 0;
        const tEnd = tool.endedAt ?? (tStart + Math.max(1, tDur));
        items.push({
          id: `tool:${tool.toolCallId}`,
          lane: 2,
          startMs: tStart,
          endMs: tEnd,
          durationMs: tDur,
          isError: tool.status === 'error',
          nodeId: step.id,
          stepId: step.id,
          toolCallId: tool.toolCallId,
          label: tool.toolName,
          detail: `${tool.toolName} · ${formatDuration(tDur)}${tool.status === 'error' ? ` · ${t('Error', '失败')}` : ''}`,
        });
      }
    }

    items.sort((a, b) => a.startMs - b.startMs || a.lane - b.lane);

    let minMs = runStartMs;
    let maxMs = runEndMs ?? runStartMs;
    for (const item of items) {
      if (item.startMs < minMs) minMs = item.startMs;
      if (item.endMs > maxMs) maxMs = item.endMs;
    }
    if (maxMs <= minMs) maxMs = minMs + 1;

    return { blocks: items, domainStart: minMs, domainEnd: maxMs };
  }, [storyline, steps, runStartMs, runEndMs, t]);

  const domainDuration = Math.max(1, domainEnd - domainStart);
  const hoveredBlock = hoveredId ? blocks.find((b) => b.id === hoveredId) : undefined;

  const pctToTime = useCallback(
    (pct: number) => domainStart + (Math.min(100, Math.max(0, pct)) / 100) * domainDuration,
    [domainStart, domainDuration],
  );

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button === 2) {
      if (timeRange) onTimeRangeChange(null);
      return;
    }
    if (event.button !== 0 || !actualDuration || !trackRef.current) return;
    if ((event.target as HTMLElement).closest('button[data-timeline-block]')) return;
    const rect = trackRef.current.getBoundingClientRect();
    const startPct = Math.min(100, Math.max(0, ((event.clientX - rect.left) / Math.max(1, rect.width)) * 100));
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startPct, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !trackRef.current) return;
    if (!drag.moved && Math.abs(event.clientX - drag.startX) < MIN_DRAG_PX) return;
    drag.moved = true;
    const rect = trackRef.current.getBoundingClientRect();
    const currentPct = Math.min(100, Math.max(0, ((event.clientX - rect.left) / Math.max(1, rect.width)) * 100));
    setDraftRange({
      startPct: Math.min(drag.startPct, currentPct),
      endPct: Math.max(drag.startPct, currentPct),
    });
  };

  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      /* ignore */
    }
    if (drag.moved && draftRange && draftRange.endPct - draftRange.startPct > 0.5) {
      onTimeRangeChange({
        startMs: pctToTime(draftRange.startPct),
        endMs: pctToTime(draftRange.endPct),
      });
    } else if (!drag.moved && timeRange) {
      onTimeRangeChange(null);
    }
    setDraftRange(null);
  };

  if (blocks.length === 0) return null;

  const selectionStyle = draftRange
    ? { left: `${draftRange.startPct}%`, width: `${Math.max(0.5, draftRange.endPct - draftRange.startPct)}%` }
    : timeRange && actualDuration
      ? {
          left: `${Math.max(0, ((timeRange.startMs - domainStart) / domainDuration) * 100)}%`,
          width: `${Math.max(0.5, ((timeRange.endMs - timeRange.startMs) / domainDuration) * 100)}%`,
        }
      : null;

  return (
    <div className="shrink-0 select-none border-b border-edge-subtle bg-surface-panel">
      {/* Mini control strip */}
      <div className="flex items-center justify-between gap-2 border-b border-edge-subtle/60 px-3.5 py-1 text-[11px]">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              setActualDuration((v) => !v);
              if (timeRange) onTimeRangeChange(null);
            }}
            aria-pressed={actualDuration}
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-medium transition-colors',
              actualDuration
                ? 'bg-accent-soft text-accent-fg'
                : 'bg-surface-grouped text-fg-muted hover:bg-surface-hover hover:text-fg',
            )}
            title={actualDuration
              ? t('Showing actual duration · Click for equal width', '当前按实际时长排列 · 点击切换为等宽分布')
              : t('Showing equal width · Click for actual duration', '当前等宽分布 · 点击切换为实际时长')}
          >
            <Clock className="size-3" aria-hidden />
            <span>{actualDuration ? t('Actual time', '实际时长') : t('Equal width', '等宽分布')}</span>
          </button>

          <span className="hidden items-center gap-2 text-[10px] text-fg-subtle sm:inline-flex">
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-2 w-2.5 rounded-[2px] bg-accent/45" />
              TTFT
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-2 w-2.5 rounded-[2px] bg-accent" />
              {t('Decode', '解码')}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-2 w-2.5 rounded-[2px] bg-warning-solid/85" />
              {t('Tool', '工具')}
            </span>
          </span>
        </div>

        <div className="flex min-w-0 items-center gap-2 font-mono text-[10px] text-fg-muted">
          {hoveredBlock ? (
            <span className="truncate text-fg">
              <strong className="font-semibold">{hoveredBlock.label}</strong> · {hoveredBlock.detail}
            </span>
          ) : timeRange ? (
            <span className="inline-flex items-center gap-1.5 text-accent-fg">
              <span>
                {t('Focus', '选区')}: {formatDuration(timeRange.startMs - domainStart)} – {formatDuration(timeRange.endMs - domainStart)}
              </span>
              <button
                type="button"
                onClick={() => onTimeRangeChange(null)}
                className="inline-flex items-center rounded p-0.5 hover:bg-accent-soft"
                title={t('Clear time filter', '清除时间选区')}
              >
                <X className="size-3" />
              </button>
            </span>
          ) : (
            <span className="hidden text-fg-subtle md:inline">
              {actualDuration
                ? t('Drag to focus time range · Click bar to inspect', '拖选区间过滤事件 · 点击色块直达详情')
                : t('Click bar to inspect', '点击色块直达详情')}
            </span>
          )}
        </div>
      </div>

      {/* 3-lane plot (48px tall) */}
      <div className="grid h-12 grid-cols-[44px_minmax(0,1fr)] bg-surface-grouped/60">
        <div className="relative border-r border-edge-subtle text-[10px] leading-none text-fg-subtle">
          <span className="absolute right-1.5 top-[6px]">{t('Sys', '系统')}</span>
          <span className="absolute right-1.5 top-[20px]">{t('LLM', '模型')}</span>
          <span className="absolute right-1.5 top-[34px]">{t('Tool', '工具')}</span>
        </div>

        <div
          ref={trackRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onContextMenu={(e) => {
            if (timeRange) {
              e.preventDefault();
              onTimeRangeChange(null);
            }
          }}
          className={cn(
            'relative overflow-hidden',
            actualDuration ? 'cursor-crosshair' : 'cursor-default',
          )}
        >
          {/* Subtle lane divider hairlines */}
          <div className="pointer-events-none absolute inset-x-0 top-[16px] h-px bg-edge-subtle/40" />
          <div className="pointer-events-none absolute inset-x-0 top-[32px] h-px bg-edge-subtle/40" />

          {/* Active drag or committed focus range */}
          {selectionStyle && (
            <div
              style={selectionStyle}
              className="pointer-events-none absolute inset-y-0 z-10 border-x border-accent/60 bg-accent/12"
            />
          )}

          {/* Projected event spans */}
          {blocks.map((block, idx) => {
            const leftPct = actualDuration
              ? ((block.startMs - domainStart) / domainDuration) * 100
              : (idx / Math.max(1, blocks.length)) * 100;
            const widthPct = actualDuration
              ? Math.max(0.4, ((block.endMs - block.startMs) / domainDuration) * 100)
              : Math.max(0.6, (1 / Math.max(1, blocks.length)) * 100 - 0.25);

            const isSelected = block.toolCallId
              ? selectedToolCallId === block.toolCallId
              : (!selectedToolCallId && selectedNodeId === block.nodeId);

            const inRange = !timeRange
              || (block.endMs >= timeRange.startMs && block.startMs <= timeRange.endMs);

            const topPx = block.lane === 0 ? 5 : block.lane === 1 ? 19 : 33;

            const barStyle: React.CSSProperties = {
              top: `${topPx}px`,
              left: `${leftPct}%`,
              width: `max(4px, ${widthPct}%)`,
            };

            if (block.lane === 1 && !block.isError && block.ttftFraction !== undefined) {
              const splitPct = Math.round(block.ttftFraction * 100);
              barStyle.background = `linear-gradient(to right, color-mix(in srgb, var(--color-accent) 42%, transparent) 0%, color-mix(in srgb, var(--color-accent) 42%, transparent) ${splitPct}%, var(--color-accent) ${splitPct}%, var(--color-accent) 100%)`;
            }

            return (
              <button
                key={block.id}
                type="button"
                data-timeline-block={block.id}
                style={barStyle}
                title={`${block.label} · ${block.detail}`}
                onMouseEnter={() => setHoveredId(block.id)}
                onMouseLeave={() => setHoveredId((prev) => (prev === block.id ? null : prev))}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectBlock({
                    nodeId: block.nodeId,
                    stepId: block.stepId,
                    toolCallId: block.toolCallId,
                  });
                }}
                className={cn(
                  'absolute z-20 h-[9px] cursor-pointer rounded-[2px] transition-opacity focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent',
                  block.isError
                    ? 'bg-danger-solid'
                    : block.lane === 0
                      ? 'bg-fg-subtle/60'
                      : block.lane === 1
                        ? (block.ttftFraction === undefined ? 'bg-accent' : '')
                        : 'bg-warning-solid/85',
                  block.isCacheMiss && !block.isError && 'ring-1 ring-warning-solid',
                  !inRange && 'opacity-20',
                  isSelected && 'z-30 opacity-100 ring-2 ring-fg ring-offset-1 ring-offset-surface-panel',
                )}
                aria-label={`${block.label}: ${block.detail}`}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
