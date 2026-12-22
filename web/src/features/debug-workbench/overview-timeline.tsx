import { Clock, RotateCcw, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import {
  formatDuration,
  formatTokens,
  type LedgerRow,
  type ProjectedModelStep,
  type StorylineNode,
} from './workbench-projection';

export interface OverviewTimeRange {
  startMs: number;
  endMs: number;
}

type TimelineScaleMode = 'compressed' | 'actual' | 'equal';

interface TimelineBlock {
  id: string;
  rowId: string;
  lane: 0 | 1 | 2; // 0 = system/input, 1 = model, 2 = tool
  rawStartMs: number;
  rawEndMs: number;
  projStart: number;
  projEnd: number;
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
const IDLE_GAP_THRESHOLD_MS = 1500;

export function OverviewTimeline({
  storyline,
  steps,
  ledgerRows,
  runStartMs,
  runEndMs,
  selectedRowId,
  selectedRequestStepId,
  matchedRowIds,
  timeRange,
  onTimeRangeChange,
  onSelectBlock,
}: {
  storyline: StorylineNode[];
  steps: ProjectedModelStep[];
  ledgerRows?: LedgerRow[];
  runStartMs: number;
  runEndMs?: number;
  selectedRowId?: string;
  selectedRequestStepId?: string;
  matchedRowIds?: ReadonlySet<string> | null;
  timeRange: OverviewTimeRange | null;
  onTimeRangeChange: (range: OverviewTimeRange | null) => void;
  onSelectBlock: (target: { rowId: string; nodeId: string; stepId?: string; toolCallId?: string }) => void;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const t = useCallback((en: string, cn: string) => (zh ? cn : en), [zh]);
  const [scaleMode, setScaleMode] = useState<TimelineScaleMode>('compressed');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [viewport, setViewport] = useState<{ start: number; end: number } | null>(null);
  const [panning, setPanning] = useState(false);
  const [draftRange, setDraftRange] = useState<{ startPct: number; endPct: number } | null>(null);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startPct: number; moved: boolean } | null>(null);
  const panRef = useRef<{ pointerId: number; startX: number; startVpStart: number; startVpEnd: number; moved: boolean } | null>(null);

  const { blocks, fullStart, fullEnd } = useMemo(() => {
    const rawItems: Array<Omit<TimelineBlock, 'projStart' | 'projEnd'>> = [];

    for (const node of storyline) {
      if (node.kind === 'prep' || node.kind === 'compaction' || node.kind === 'fallback') {
        const start = node.startedAt;
        const end = start + Math.max(1, node.durationMs);
        rawItems.push({
          id: `sys:${node.id}`,
          rowId: node.id,
          lane: 0,
          rawStartMs: start,
          rawEndMs: end,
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

      rawItems.push({
        id: `step:${step.id}`,
        rowId: `msg:${step.id}`,
        lane: 1,
        rawStartMs: start,
        rawEndMs: end,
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
        rawItems.push({
          id: `tool:${tool.toolCallId}`,
          rowId: `tool:${tool.toolCallId}`,
          lane: 2,
          rawStartMs: tStart,
          rawEndMs: tEnd,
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

    rawItems.sort((a, b) => a.rawStartMs - b.rawStartMs || a.lane - b.lane);

    if (rawItems.length === 0) {
      return { blocks: [] as TimelineBlock[], fullStart: 0, fullEnd: 1 };
    }

    if (scaleMode === 'equal') {
      const equalBlocks: TimelineBlock[] = rawItems.map((item, idx) => ({
        ...item,
        projStart: idx,
        projEnd: idx + 1,
      }));
      return { blocks: equalBlocks, fullStart: 0, fullEnd: Math.max(1, equalBlocks.length) };
    }

    if (scaleMode === 'compressed') {
      let removedIdle = 0;
      let coveredUntil: number | null = null;
      const compressed: TimelineBlock[] = rawItems.map((item) => {
        if (coveredUntil !== null && item.rawStartMs - coveredUntil > IDLE_GAP_THRESHOLD_MS) {
          removedIdle += item.rawStartMs - coveredUntil - 300;
        }
        coveredUntil = coveredUntil === null ? item.rawEndMs : Math.max(coveredUntil, item.rawEndMs);
        return {
          ...item,
          projStart: item.rawStartMs - removedIdle,
          projEnd: item.rawEndMs - removedIdle,
        };
      });
      const minP = compressed[0].projStart;
      const maxP = compressed.reduce((acc, b) => Math.max(acc, b.projEnd), minP + 1);
      return { blocks: compressed, fullStart: minP, fullEnd: Math.max(minP + 1, maxP) };
    }

    let minMs = runStartMs;
    let maxMs = runEndMs ?? runStartMs;
    for (const item of rawItems) {
      if (item.rawStartMs < minMs) minMs = item.rawStartMs;
      if (item.rawEndMs > maxMs) maxMs = item.rawEndMs;
    }
    if (maxMs <= minMs) maxMs = minMs + 1;
    const actualBlocks: TimelineBlock[] = rawItems.map((item) => ({
      ...item,
      projStart: item.rawStartMs,
      projEnd: item.rawEndMs,
    }));
    return { blocks: actualBlocks, fullStart: minMs, fullEnd: maxMs };
  }, [storyline, steps, runStartMs, runEndMs, scaleMode, t]);

  // Reset zoom viewport when scale mode or trace data bounds change
  useEffect(() => {
    setViewport(null);
  }, [scaleMode, runStartMs]);

  const fullDuration = Math.max(1, fullEnd - fullStart);
  const vpStart = viewport ? Math.max(fullStart, Math.min(viewport.start, fullEnd - 1)) : fullStart;
  const vpEnd = viewport ? Math.min(fullEnd, Math.max(viewport.end, vpStart + 1)) : fullEnd;
  const vpDuration = Math.max(1, vpEnd - vpStart);
  const isZoomed = viewport !== null && vpDuration < fullDuration * 0.99;

  // Auto-pan zoomed viewport when selected block is outside current window
  useEffect(() => {
    if (!viewport || (!selectedRowId && !selectedRequestStepId)) return;
    const target = blocks.find((b) =>
      (selectedRowId && b.rowId === selectedRowId)
      || (selectedRequestStepId && b.lane === 1 && b.stepId === selectedRequestStepId),
    );
    if (!target) return;
    if (target.projEnd > viewport.start && target.projStart < viewport.end) return;
    const width = viewport.end - viewport.start;
    const nextStart = Math.min(
      Math.max(target.projStart - width * 0.15, fullStart),
      Math.max(fullStart, fullEnd - width),
    );
    setViewport({ start: nextStart, end: nextStart + width });
  }, [selectedRowId, selectedRequestStepId, blocks, fullStart, fullEnd]);

  // Wheel zoom anchored at cursor X (matches deepseek-harness TrajectoryTimeline)
  useEffect(() => {
    const el = trackRef.current;
    if (!el || blocks.length === 0) return;
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) < 1 && Math.abs(event.deltaX) < 1) return;
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const anchor = Math.min(1, Math.max(0, (event.clientX - rect.left) / Math.max(1, rect.width)));
      const factor = event.deltaY < 0 ? 0.78 : 1.28;
      setViewport((prev) => {
        const curStart = prev?.start ?? fullStart;
        const curEnd = prev?.end ?? fullEnd;
        const curDur = Math.max(1, curEnd - curStart);
        const minDur = Math.max(1, fullDuration / 25);
        const nextDur = Math.min(fullDuration, Math.max(minDur, curDur * factor));
        if (nextDur >= fullDuration * 0.99) return null;
        const anchorTime = curStart + anchor * curDur;
        const nextStart = Math.min(
          Math.max(anchorTime - anchor * nextDur, fullStart),
          fullEnd - nextDur,
        );
        return { start: nextStart, end: nextStart + nextDur };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [blocks.length, fullStart, fullEnd, fullDuration]);

  const hoveredBlock = hoveredId ? blocks.find((b) => b.id === hoveredId) : undefined;

  const projToRawTime = useCallback((projVal: number) => {
    if (scaleMode === 'actual') return projVal;
    let nearest = blocks[0];
    let bestDist = Number.POSITIVE_INFINITY;
    for (const b of blocks) {
      const mid = (b.projStart + b.projEnd) / 2;
      const dist = Math.abs(mid - projVal);
      if (dist < bestDist) {
        bestDist = dist;
        nearest = b;
      }
    }
    return nearest ? (projVal <= nearest.projStart ? nearest.rawStartMs : nearest.rawEndMs) : runStartMs;
  }, [scaleMode, blocks, runStartMs]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!trackRef.current) return;
    // Right-button pan when zoomed, or clear range on click
    if (event.button === 2) {
      if (isZoomed) {
        panRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startVpStart: vpStart,
          startVpEnd: vpEnd,
          moved: false,
        };
        setPanning(true);
        event.currentTarget.setPointerCapture(event.pointerId);
      } else if (timeRange) {
        onTimeRangeChange(null);
      }
      return;
    }

    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest('button[data-timeline-block]')) return;
    const rect = trackRef.current.getBoundingClientRect();
    const startPct = Math.min(100, Math.max(0, ((event.clientX - rect.left) / Math.max(1, rect.width)) * 100));
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startPct, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (panRef.current && trackRef.current) {
      const pan = panRef.current;
      const dx = event.clientX - pan.startX;
      if (!pan.moved && Math.abs(dx) < MIN_DRAG_PX) return;
      pan.moved = true;
      const rect = trackRef.current.getBoundingClientRect();
      const deltaDomain = -(dx / Math.max(1, rect.width)) * (pan.startVpEnd - pan.startVpStart);
      const width = pan.startVpEnd - pan.startVpStart;
      const nextStart = Math.min(Math.max(pan.startVpStart + deltaDomain, fullStart), fullEnd - width);
      setViewport({ start: nextStart, end: nextStart + width });
      return;
    }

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

  const finishPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (panRef.current) {
      const pan = panRef.current;
      panRef.current = null;
      setPanning(false);
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {
        /* ignore */
      }
      if (!pan.moved && timeRange) {
        onTimeRangeChange(null);
      }
      return;
    }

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
      const p1 = vpStart + (draftRange.startPct / 100) * vpDuration;
      const p2 = vpStart + (draftRange.endPct / 100) * vpDuration;
      const r1 = projToRawTime(p1);
      const r2 = projToRawTime(p2);
      onTimeRangeChange({ startMs: Math.min(r1, r2), endMs: Math.max(r1, r2) });
    } else if (!drag.moved && trackRef.current) {
      // Click on whitespace: focus nearest record (or clear time range if already filtered)
      const clickProj = vpStart + (drag.startPct / 100) * vpDuration;
      let nearest: TimelineBlock | undefined;
      let bestDist = Number.POSITIVE_INFINITY;
      for (const b of blocks) {
        const dist = clickProj < b.projStart
          ? b.projStart - clickProj
          : clickProj > b.projEnd
            ? clickProj - b.projEnd
            : 0;
        if (dist < bestDist) {
          bestDist = dist;
          nearest = b;
        }
      }
      if (nearest) {
        onSelectBlock({
          rowId: nearest.rowId,
          nodeId: nearest.nodeId,
          stepId: nearest.stepId,
          toolCallId: nearest.toolCallId,
        });
      }
    }
    setDraftRange(null);
  };

  if (blocks.length === 0) return null;

  const cycleScaleMode = () => {
    setScaleMode((prev) => (prev === 'compressed' ? 'actual' : prev === 'actual' ? 'equal' : 'compressed'));
    if (timeRange) onTimeRangeChange(null);
  };

  const scaleLabel = scaleMode === 'compressed'
    ? t('Compact time', '紧凑时长')
    : scaleMode === 'actual'
      ? t('Wall clock', '真实时间')
      : t('Equal width', '等宽分布');

  const selectionStyle = draftRange
    ? { left: `${draftRange.startPct}%`, width: `${Math.max(0.5, draftRange.endPct - draftRange.startPct)}%` }
    : timeRange && scaleMode === 'actual'
      ? {
          left: `${((timeRange.startMs - vpStart) / vpDuration) * 100}%`,
          width: `${Math.max(0.5, ((timeRange.endMs - timeRange.startMs) / vpDuration) * 100)}%`,
        }
      : null;

  void ledgerRows;

  return (
    <div className="shrink-0 select-none border-b border-edge-subtle bg-surface-panel">
      {/* Mini control strip */}
      <div className="flex items-center justify-between gap-2 border-b border-edge-subtle/60 px-3.5 py-1 text-[11px]">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={cycleScaleMode}
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-medium transition-colors',
              scaleMode !== 'equal'
                ? 'bg-accent-soft text-accent-fg'
                : 'bg-surface-grouped text-fg-muted hover:bg-surface-hover hover:text-fg',
            )}
            title={t('Cycle scale: Compact time / Wall clock / Equal width', '切换比例：紧凑时长（压缩空闲）/ 真实时间 / 等宽分布')}
          >
            <Clock className="size-3" aria-hidden />
            <span>{scaleLabel}</span>
          </button>

          {isZoomed && (
            <button
              type="button"
              onClick={() => setViewport(null)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-surface-grouped px-1.5 py-0.5 text-[10px] text-fg-muted hover:bg-surface-hover hover:text-fg"
              title={t('Reset zoom', '还原缩放')}
            >
              <RotateCcw className="size-2.5" aria-hidden />
              <span>{Math.round((fullDuration / vpDuration) * 10) / 10}×</span>
            </button>
          )}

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
              <span>{t('Range active', '时间选区生效')}</span>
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
              {t('Drag to focus · Wheel to zoom · Right-drag to pan', '拖选聚焦 · 滚轮缩放 · 右键平移/清除')}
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
          onPointerUp={finishPointer}
          onPointerCancel={finishPointer}
          onContextMenu={(e) => {
            e.preventDefault();
          }}
          className={cn(
            'relative overflow-hidden',
            panning ? 'cursor-grabbing' : 'cursor-crosshair',
          )}
        >
          <div className="pointer-events-none absolute inset-x-0 top-[16px] h-px bg-edge-subtle/40" />
          <div className="pointer-events-none absolute inset-x-0 top-[32px] h-px bg-edge-subtle/40" />

          {selectionStyle && (
            <div
              style={selectionStyle}
              className="pointer-events-none absolute inset-y-0 z-10 border-x border-accent/60 bg-accent/12"
            />
          )}

          {blocks.map((block) => {
            if (block.projEnd < vpStart || block.projStart > vpEnd) return null;
            const leftPct = ((block.projStart - vpStart) / vpDuration) * 100;
            const widthPct = Math.max(0.35, ((block.projEnd - block.projStart) / vpDuration) * 100);

            const isSelected = (selectedRowId !== undefined && selectedRowId === block.rowId)
              || (selectedRequestStepId !== undefined && block.lane === 1 && block.stepId === selectedRequestStepId);

            const inRange = !timeRange
              || (block.rawEndMs >= timeRange.startMs && block.rawStartMs <= timeRange.endMs);
            const matchesSearch = !matchedRowIds || matchedRowIds.has(block.rowId);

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
                    rowId: block.rowId,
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
                  (!inRange || !matchesSearch) && 'opacity-20',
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
