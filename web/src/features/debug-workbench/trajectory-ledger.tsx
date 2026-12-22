import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  GitBranch,
  RefreshCw,
  Settings2,
  Sparkles,
  User,
  Wrench,
  XCircle,
  Zap,
} from 'lucide-react';
import { useCallback, useMemo, useRef, type KeyboardEvent } from 'react';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';

import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import type { OverviewTimeRange } from './overview-timeline';
import type { InspectorSelection } from './record-inspector-drawer';
import {
  formatDuration,
  formatTokens,
  type LedgerRow,
  type LedgerRowKind,
  type ProjectedModelStep,
} from './workbench-projection';

const VIRTUALIZE_THRESHOLD = 80;

type DisplayItem =
  | { type: 'row'; row: LedgerRow }
  | { type: 'collapsed-tools'; id: string; stepId: string; count: number; toolNames: string[] };

const KIND_BADGE: Record<LedgerRowKind, { labelEn: string; labelZh: string; className: string }> = {
  system: { labelEn: 'System', labelZh: '系统', className: 'bg-surface-hover text-fg-muted' },
  user: { labelEn: 'User', labelZh: '用户', className: 'bg-accent-soft text-accent-fg' },
  context: { labelEn: 'Context', labelZh: '上下文', className: 'bg-success-soft text-success-fg' },
  compacted: { labelEn: 'Compact', labelZh: '压缩', className: 'bg-warning-soft text-warning-fg' },
  message: { labelEn: 'Assistant', labelZh: '助手', className: 'bg-accent-soft/80 text-accent-fg' },
  tool: { labelEn: 'Tool', labelZh: '工具', className: 'bg-warning-soft/80 text-warning-fg' },
  subtool: { labelEn: 'Subtool', labelZh: '子工具', className: 'bg-warning-soft/60 text-warning-fg' },
};

function KindIcon({ kind }: { kind: LedgerRowKind }) {
  switch (kind) {
    case 'system': return <Settings2 className="size-3 shrink-0" aria-hidden />;
    case 'user': return <User className="size-3 shrink-0" aria-hidden />;
    case 'context': return <Brain className="size-3 shrink-0" aria-hidden />;
    case 'compacted': return <RefreshCw className="size-3 shrink-0" aria-hidden />;
    case 'message': return <Sparkles className="size-3 shrink-0" aria-hidden />;
    case 'tool':
    case 'subtool': return <Wrench className="size-3 shrink-0" aria-hidden />;
  }
}

export function TrajectoryLedger({
  rows,
  selection,
  actorFilter,
  searchQuery,
  timeRange,
  collapseAllTools,
  collapseSubagents,
  toggledStepTools,
  onToggleStepTools,
  onSelectRow,
  onSelectRequest,
  onClearTimeRange,
}: {
  rows: LedgerRow[];
  selection: InspectorSelection | null;
  actorFilter: string;
  searchQuery: string;
  timeRange: OverviewTimeRange | null;
  collapseAllTools: boolean;
  collapseSubagents: boolean;
  toggledStepTools: Record<string, boolean>;
  onToggleStepTools: (stepId: string) => void;
  onSelectRow: (row: LedgerRow) => void;
  onSelectRequest: (step: ProjectedModelStep, requestNumber: number) => void;
  onClearTimeRange: () => void;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const t = useCallback((en: string, cn: string) => (zh ? cn : en), [zh]);
  const virtuosoRef = useRef<VirtuosoHandle | null>(null);
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const isToolsCollapsedForStep = useCallback((stepId: string, isSubagent?: boolean) => {
    if (normalizedQuery) return false;
    if (stepId in toggledStepTools) return toggledStepTools[stepId];
    if (isSubagent && collapseSubagents) return true;
    return collapseAllTools;
  }, [normalizedQuery, toggledStepTools, collapseSubagents, collapseAllTools]);

  const displayItems = useMemo<DisplayItem[]>(() => {
    const filtered = rows.filter((row) => {
      if (actorFilter !== 'all' && row.actorId && row.actorId !== actorFilter) {
        return false;
      }
      if (timeRange) {
        const end = row.endedAt ?? (row.startedAt + Math.max(1, row.durationMs));
        if (end < timeRange.startMs || row.startedAt > timeRange.endMs) return false;
      }
      if (normalizedQuery) {
        const haystack = [
          row.title,
          row.summary,
          row.argsPreview,
          row.resultPreview,
          row.step?.modelRef,
          ...(row.systemChangeReasons ?? []),
        ].filter(Boolean).join(' ').toLowerCase();
        if (!haystack.includes(normalizedQuery)) return false;
      }
      return true;
    });

    const out: DisplayItem[] = [];
    let i = 0;
    while (i < filtered.length) {
      const row = filtered[i];
      if ((row.kind === 'tool' || row.kind === 'subtool') && row.stepId && isToolsCollapsedForStep(row.stepId, row.isSubagent)) {
        const stepId = row.stepId;
        const grouped: LedgerRow[] = [];
        while (
          i < filtered.length
          && (filtered[i].kind === 'tool' || filtered[i].kind === 'subtool')
          && filtered[i].stepId === stepId
        ) {
          grouped.push(filtered[i]);
          i += 1;
        }
        out.push({
          type: 'collapsed-tools',
          id: `collapsed:${stepId}`,
          stepId,
          count: grouped.length,
          toolNames: grouped.map((g) => g.tool?.toolName ?? g.title),
        });
        continue;
      }
      out.push({ type: 'row', row });
      i += 1;
    }
    return out;
  }, [rows, actorFilter, timeRange, normalizedQuery, isToolsCollapsedForStep]);

  const selectableRows = useMemo(
    () => displayItems.filter((item): item is { type: 'row'; row: LedgerRow } => item.type === 'row').map((item) => item.row),
    [displayItems],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    if (!selectableRows.length) return;
    event.preventDefault();
    const currentId = selection?.kind === 'row' ? selection.row.id : undefined;
    const currentIdx = currentId ? selectableRows.findIndex((r) => r.id === currentId) : -1;
    const nextIdx = event.key === 'ArrowDown'
      ? Math.min(selectableRows.length - 1, currentIdx + 1)
      : Math.max(0, currentIdx <= 0 ? 0 : currentIdx - 1);
    const nextRow = selectableRows[nextIdx];
    if (nextRow) {
      onSelectRow(nextRow);
      const itemIdx = displayItems.findIndex((it) => it.type === 'row' && it.row.id === nextRow.id);
      if (itemIdx >= 0) {
        virtuosoRef.current?.scrollToIndex({ index: itemIdx, align: 'center' });
      }
    }
  };

  const renderItem = (item: DisplayItem) => {
    if (item.type === 'collapsed-tools') {
      return (
        <div key={item.id} className="border-b border-edge-subtle/50 bg-surface-grouped/40">
          <button
            type="button"
            onClick={() => onToggleStepTools(item.stepId)}
            className="flex w-full items-center gap-2 px-3 py-1 text-left text-[11px] text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
          >
            <span className="w-[104px] shrink-0 text-right font-mono text-[10px]">…</span>
            <span className="truncate font-mono text-[11px]">
              {t(`${item.count} tool call(s) collapsed`, `已收起 ${item.count} 个工具调用`)} · {item.toolNames.join(', ')}
            </span>
          </button>
        </div>
      );
    }

    const { row } = item;
    const isRowSelected = selection?.kind === 'row' && selection.row.id === row.id;
    const isReqSelected = Boolean(
      row.requestBoundary
      && selection?.kind === 'request'
      && selection.step.id === row.requestBoundary.stepId,
    );
    const badge = KIND_BADGE[row.kind];

    return (
      <div key={row.id} className="group relative">
        {/* Clickable Request #N boundary divider (matches deepseek-harness RequestBoundaryControl) */}
        {row.requestBoundary && row.step && (
          <div className="relative flex items-center border-t border-edge-subtle bg-surface-grouped/50 px-2.5 py-0.5">
            <button
              type="button"
              data-request-boundary={row.requestBoundary.requestNumber}
              onClick={() => onSelectRequest(row.step!, row.requestBoundary!.requestNumber)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 font-mono text-[10px] transition-colors',
                isReqSelected
                  ? 'bg-accent text-on-accent font-semibold'
                  : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
              )}
              title={t('Inspect request usage, KV Cache, timing and options', '查看本次请求的用量、KV Cache、计时与选项')}
            >
              <span
                className={cn(
                  'size-1.5 rounded-full',
                  row.requestBoundary.status === 'error'
                    ? 'bg-danger-solid'
                    : row.requestBoundary.cacheInvalidated
                      ? 'bg-warning-solid'
                      : 'bg-success-solid',
                )}
                aria-hidden
              />
              <span>{t(`Request #${row.requestBoundary.requestNumber}`, `请求 #${row.requestBoundary.requestNumber}`)}</span>
              <span className={cn('hidden sm:inline', isReqSelected ? 'opacity-90' : 'text-fg-subtle')}>
                · {row.requestBoundary.modelRef}
              </span>
              {row.requestBoundary.cacheHitRate !== undefined && (
                <span className={cn('inline-flex items-center gap-0.5', isReqSelected ? 'opacity-95' : 'text-success-fg')}>
                  <Zap className="size-2.5" aria-hidden />
                  {row.requestBoundary.cacheHitRate}%
                </span>
              )}
              {row.requestBoundary.cacheInvalidated && (
                <span className={cn('inline-flex items-center gap-0.5', isReqSelected ? 'opacity-95' : 'text-warning-fg')}>
                  <AlertTriangle className="size-2.5" aria-hidden />
                </span>
              )}
            </button>
          </div>
        )}

        {/* Main 2-column ledger row */}
        <div
          role="row"
          tabIndex={0}
          aria-selected={isRowSelected}
          data-ledger-row={row.id}
          data-kind={row.kind}
          onClick={() => onSelectRow(row)}
          onDoubleClick={() => {
            if (row.kind === 'message' && row.step && row.step.pairedTools.length > 0) {
              onToggleStepTools(row.step.id);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onSelectRow(row);
            }
          }}
          className={cn(
            'relative flex cursor-pointer items-center gap-2 border-b border-edge-subtle/50 px-2.5 py-1.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent',
            isRowSelected
              ? 'bg-surface-active text-fg'
              : 'bg-surface-panel hover:bg-surface-hover/75',
            row.isError && !isRowSelected && 'bg-danger-soft/20',
          )}
        >
          {/* Left selection rail */}
          {isRowSelected && (
            <span className="absolute inset-y-0 left-0 w-0.5 bg-accent" aria-hidden />
          )}

          {/* Column 1: Role badge + indentation for subagent / tools */}
          <div className={cn(
            'flex w-[108px] shrink-0 items-center gap-1.5',
            (row.kind === 'tool' || row.kind === 'subtool') && 'pl-3',
            row.isSubagent && row.kind === 'message' && 'pl-1.5',
          )}>
            <span className={cn(
              'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium leading-none',
              badge.className,
              row.isError && 'bg-danger-soft text-danger-fg',
            )}>
              <KindIcon kind={row.kind} />
              <span>{zh ? badge.labelZh : badge.labelEn}</span>
            </span>
            {row.isSubagent && row.kind === 'message' && (
              <GitBranch className="size-3 shrink-0 text-accent-fg" aria-label={t('Subagent', '子 Agent')} />
            )}
          </div>

          {/* Column 2: Single-line summary + inline tool result + right-aligned compact metrics */}
          <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 truncate">
              {row.kind === 'tool' || row.kind === 'subtool' ? (
                <>
                  {row.isError
                    ? <XCircle className="size-3 shrink-0 text-danger-fg" aria-hidden />
                    : <CheckCircle2 className="size-3 shrink-0 text-success-fg" aria-hidden />}
                  <span className="shrink-0 font-mono text-[11px] font-semibold text-fg">{row.title}</span>
                  {row.argsPreview && (
                    <span className="truncate font-mono text-[11px] text-fg-muted">{row.argsPreview}</span>
                  )}
                  {row.resultPreview && (
                    <span className={cn(
                      'truncate font-mono text-[11px]',
                      row.isError ? 'text-danger-fg' : 'text-fg-subtle',
                    )}>
                      → {row.resultPreview}
                    </span>
                  )}
                </>
              ) : row.kind === 'system' ? (
                <>
                  <span className="shrink-0 font-medium text-fg">
                    {row.isInitialSystem ? t('Initial System Prompt', '初始系统提示词') : t('System / Tools Updated', '系统提示词 / 工具已更新')}
                  </span>
                  <span className="truncate text-[11px] text-fg-muted">{row.summary}</span>
                </>
              ) : (
                <>
                  {row.kind === 'message' && row.step?.thinkingText && (
                    <span className="shrink-0 rounded bg-surface-grouped px-1 py-px text-[10px] text-accent-fg">
                      {t('Think', '思考')}
                    </span>
                  )}
                  <span className="truncate text-fg">{row.summary}</span>
                </>
              )}
            </div>

            {/* Right-aligned quiet metrics */}
            <div className="flex shrink-0 items-center gap-2 font-mono text-[10px] text-fg-subtle">
              {row.kind === 'message' && row.step && (
                <>
                  {row.step.tokens.cacheRead > 0 && (
                    <span className="hidden items-center gap-0.5 text-success-fg sm:inline-flex">
                      <Zap className="size-2.5" aria-hidden />
                      {row.step.tokens.cacheHitRate}%
                    </span>
                  )}
                  <span className="hidden md:inline">
                    {formatTokens(row.step.tokens.totalInput)}→{formatTokens(row.step.tokens.output)}
                  </span>
                </>
              )}
              <span className="w-14 text-right tabular-nums">
                {row.durationMs > 0 ? formatDuration(row.durationMs) : '—'}
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div
      role="grid"
      aria-label={t('Execution trajectory ledger', '执行轨迹账本')}
      onKeyDown={handleKeyDown}
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface-panel"
    >
      {timeRange && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-edge-subtle bg-accent-soft/50 px-3 py-1 text-[11px] text-accent-fg">
          <span>
            {t('Filtered by timeline selection', '已按时间概览选区过滤')} ({selectableRows.length} / {rows.length})
          </span>
          <button type="button" onClick={onClearTimeRange} className="font-medium underline hover:opacity-80">
            {t('Clear range', '清除选区')}
          </button>
        </div>
      )}

      {displayItems.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-8 text-xs text-fg-subtle">
          {rows.length === 0
            ? t('No execution records captured yet.', '暂无已采集的执行轨迹记录。')
            : t('No records match the current filter.', '当前筛选条件下无匹配记录。')}
        </div>
      ) : displayItems.length > VIRTUALIZE_THRESHOLD ? (
        <Virtuoso
          ref={virtuosoRef}
          data={displayItems}
          itemContent={(_idx, item) => renderItem(item)}
          className="min-h-0 flex-1"
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {displayItems.map((item) => renderItem(item))}
        </div>
      )}
    </div>
  );
}
