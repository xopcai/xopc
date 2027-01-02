import * as Popover from '@radix-ui/react-popover';
import type { SidebarSessionFilter } from '@xopcai/gateway-contract';
import {
  Check,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  SlidersHorizontal,
} from 'lucide-react';
import { useState } from 'react';

import type { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';

import type { SessionView, SidebarSortMode } from './sidebar-task-list-shared';

type ExpandedSection = 'group' | 'sort' | 'filter' | null;

export function SidebarDisplayOptionsMenu({
  view,
  onChangeView,
  sortMode,
  onChangeSortMode,
  sidebarFilter,
  onChangeSidebarFilter,
  archivedOnly,
  onChangeArchivedOnly,
  canToggleCollapseAll,
  allProjectsCollapsed,
  onToggleAllProjectsCollapsed,
  sb,
}: {
  view: SessionView;
  onChangeView: (next: SessionView) => void;
  sortMode: SidebarSortMode;
  onChangeSortMode: (next: SidebarSortMode) => void;
  sidebarFilter: SidebarSessionFilter;
  onChangeSidebarFilter: (next: SidebarSessionFilter) => void;
  archivedOnly: boolean;
  onChangeArchivedOnly: (next: boolean) => void;
  canToggleCollapseAll: boolean;
  allProjectsCollapsed: boolean;
  onToggleAllProjectsCollapsed: () => void;
  sb: ReturnType<typeof messages>['sidebar'];
}) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<ExpandedSection>(null);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) setExpanded(null);
  };

  const groupLabel = view === 'projects' ? sb.displayOptionsGroupProject : sb.displayOptionsGroupRecent;
  const sortLabel = sortMode === 'recent' ? sb.displayOptionsSortRecent : sb.displayOptionsSortManual;
  const filterLabel = sidebarFilter === 'chat'
    ? sb.displayOptionsFilterChat
    : sidebarFilter === 'automation'
      ? sb.displayOptionsFilterAutomation
      : sidebarFilter === 'channel' ? sb.displayOptionsFilterChannel : sb.displayOptionsFilterAll;
  const hasActiveFilter = archivedOnly || sidebarFilter !== 'all';

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={cn(
            'flex size-6 shrink-0 items-center justify-center rounded-md transition-colors',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-base',
            hasActiveFilter
              ? 'bg-accent-soft text-accent-fg hover:bg-accent-soft'
              : open
                ? 'bg-surface-hover text-fg'
                : 'text-fg-subtle hover:bg-surface-hover hover:text-fg',
          )}
          aria-label={sb.displayOptionsAria}
          title={sb.displayOptionsAria}
          aria-expanded={open}
        >
          <SlidersHorizontal className="size-3.5" strokeWidth={1.75} aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="z-50 w-[14.75rem] rounded-xl border border-edge bg-surface-overlay p-1.5 shadow-popover dark:border-edge"
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <div className="flex flex-col gap-0.5">
            <button
              type="button"
              className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] font-medium text-fg transition-colors hover:bg-surface-hover"
              aria-expanded={expanded === 'group'}
              onClick={() => setExpanded((current) => (current === 'group' ? null : 'group'))}
            >
              <span>{sb.displayOptionsGroupBy}</span>
              <span className="flex items-center gap-1 text-xs font-normal text-fg-subtle">
                <span>{groupLabel}</span>
                <ChevronRight
                  className={cn(
                    'size-3.5 transition-transform duration-150',
                    expanded === 'group' && 'rotate-90',
                  )}
                  strokeWidth={1.75}
                  aria-hidden
                />
              </span>
            </button>
            {expanded === 'group' ? (
              <div className="mb-0.5 ml-2 flex flex-col gap-0.5 border-l border-edge-subtle pl-1.5">
                {(
                  [
                    { value: 'projects', label: sb.displayOptionsGroupProject },
                    { value: 'recent', label: sb.displayOptionsGroupRecent },
                  ] as const
                ).map((option) => {
                  const selected = view === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      className={cn(
                        'flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-surface-hover',
                        selected ? 'font-medium text-fg' : 'text-fg-muted',
                      )}
                      onClick={() => {
                        onChangeView(option.value);
                        if (archivedOnly) onChangeArchivedOnly(false);
                        setExpanded(null);
                      }}
                    >
                      <span>{option.label}</span>
                      {selected ? <Check className="size-3.5 text-accent-fg" strokeWidth={2} aria-hidden /> : null}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {view === 'projects' && !archivedOnly ? (
              <>
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] font-medium text-fg transition-colors hover:bg-surface-hover"
                  aria-expanded={expanded === 'sort'}
                  onClick={() => setExpanded((current) => (current === 'sort' ? null : 'sort'))}
                >
                  <span>{sb.displayOptionsSortBy}</span>
                  <span className="flex items-center gap-1 text-xs font-normal text-fg-subtle">
                    <span>{sortLabel}</span>
                    <ChevronRight
                      className={cn(
                        'size-3.5 transition-transform duration-150',
                        expanded === 'sort' && 'rotate-90',
                      )}
                      strokeWidth={1.75}
                      aria-hidden
                    />
                  </span>
                </button>
                {expanded === 'sort' ? (
                  <div className="mb-0.5 ml-2 flex flex-col gap-0.5 border-l border-edge-subtle pl-1.5">
                    {(
                      [
                        { value: 'manual', label: sb.displayOptionsSortManual },
                        { value: 'recent', label: sb.displayOptionsSortRecent },
                      ] as const
                    ).map((option) => {
                      const selected = sortMode === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={selected}
                          className={cn(
                            'flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-surface-hover',
                            selected ? 'font-medium text-fg' : 'text-fg-muted',
                          )}
                          onClick={() => {
                            onChangeSortMode(option.value);
                            setExpanded(null);
                          }}
                        >
                          <span>{option.label}</span>
                          {selected ? <Check className="size-3.5 text-accent-fg" strokeWidth={2} aria-hidden /> : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </>
            ) : null}

            <button
              type="button"
              className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] font-medium text-fg transition-colors hover:bg-surface-hover"
              aria-expanded={expanded === 'filter'}
              onClick={() => setExpanded((current) => (current === 'filter' ? null : 'filter'))}
            >
              <span>{sb.displayOptionsFilterBy}</span>
              <span className="flex items-center gap-1 text-xs font-normal text-fg-subtle">
                <span>{filterLabel}</span>
                <ChevronRight
                  className={cn(
                    'size-3.5 transition-transform duration-150',
                    expanded === 'filter' && 'rotate-90',
                  )}
                  strokeWidth={1.75}
                  aria-hidden
                />
              </span>
            </button>
            {expanded === 'filter' ? (
              <div className="mb-0.5 ml-2 flex flex-col gap-0.5 border-l border-edge-subtle pl-1.5">
                {(
                  [
                    { value: 'all', label: sb.displayOptionsFilterAll },
                    { value: 'chat', label: sb.displayOptionsFilterChat },
                    { value: 'automation', label: sb.displayOptionsFilterAutomation },
                    { value: 'channel', label: sb.displayOptionsFilterChannel },
                  ] as const
                ).map((option) => {
                  const selected = sidebarFilter === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      className={cn(
                        'flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-surface-hover',
                        selected ? 'font-medium text-fg' : 'text-fg-muted',
                      )}
                      onClick={() => {
                        onChangeSidebarFilter(option.value);
                        setExpanded(null);
                      }}
                    >
                      <span>{option.label}</span>
                      {selected ? <Check className="size-3.5 text-accent-fg" strokeWidth={2} aria-hidden /> : null}
                    </button>
                  );
                })}
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-fg">
              <span>{sb.displayOptionsArchivedOnly}</span>
              <button
                type="button"
                role="switch"
                aria-checked={archivedOnly}
                aria-label={sb.displayOptionsArchivedOnly}
                className={cn(
                  'relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors duration-150',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-overlay',
                  archivedOnly ? 'bg-accent' : 'bg-surface-active',
                )}
                onClick={() => onChangeArchivedOnly(!archivedOnly)}
              >
                <span
                  className={cn(
                    'block size-4 rounded-full bg-surface-panel shadow-sm transition-transform duration-150',
                    archivedOnly ? 'translate-x-4' : 'translate-x-0',
                  )}
                />
              </button>
            </div>

            {view === 'projects' && !archivedOnly && canToggleCollapseAll ? (
              <>
                <div className="my-1 border-t border-edge-subtle" />
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                  onClick={() => {
                    onToggleAllProjectsCollapsed();
                    setOpen(false);
                  }}
                >
                  {allProjectsCollapsed ? (
                    <ChevronsUpDown className="size-3.5 shrink-0 text-fg-subtle" strokeWidth={1.75} aria-hidden />
                  ) : (
                    <ChevronsDownUp className="size-3.5 shrink-0 text-fg-subtle" strokeWidth={1.75} aria-hidden />
                  )}
                  <span>{allProjectsCollapsed ? sb.projectsExpandAll : sb.projectsCollapseAll}</span>
                </button>
              </>
            ) : null}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
