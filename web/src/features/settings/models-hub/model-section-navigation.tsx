import { Search, X } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';

import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { cn } from '@/lib/cn';

import { capabilityGroups } from './capability-navigation';

export type ModelSectionId = 'all' | 'chat' | 'vision' | 'transcription' | 'background' | 'services';

const allSection = { id: 'all' as const, label: ['全部', 'All'] as const };
const servicesSection = { id: 'services' as const, label: ['服务账户', 'Service accounts'] as const };

const sections: ReadonlyArray<{ id: ModelSectionId; label: readonly [string, string] }> = [
  allSection,
  ...capabilityGroups.map((group) => ({ id: group.uses[0] as ModelSectionId, label: group.label })),
  servicesSection,
];

export function ModelSectionNavigation({
  zh,
  active: controlledActive,
  onChange,
  searchQuery,
  onSearchChange,
  counts,
  children,
}: {
  zh: boolean;
  active?: ModelSectionId;
  onChange?: (section: ModelSectionId) => void;
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
  counts?: Partial<Record<ModelSectionId, number>>;
  children: ReactNode;
}) {
  const tablistId = useId();
  const [uncontrolledActive, setUncontrolledActive] = useState<ModelSectionId>('all');
  const active = controlledActive ?? uncontrolledActive;
  const selectSection = (next: ModelSectionId) => {
    if (controlledActive === undefined) setUncontrolledActive(next);
    onChange?.(next);
  };

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <SlidingTabList
          as="nav"
          role="tablist"
          aria-label={zh ? '模型配置分区' : 'Model settings sections'}
          scrollFocusedItemIntoView={false}
          className="inline-flex max-w-full gap-0.5 overflow-x-auto rounded-xl border border-edge-subtle bg-surface-grouped p-1"
          indicatorClassName="rounded-lg bg-surface-panel shadow-surface ring-1 ring-edge-subtle/80 dark:bg-surface-inset dark:ring-edge motion-reduce:transition-none"
        >
          {sections.map((section, index) => {
            const selected = active === section.id;
            const count = counts?.[section.id];
            return (
              <button
                key={section.id}
                id={`${tablistId}-${section.id}`}
                type="button"
                role="tab"
                tabIndex={selected ? 0 : -1}
                aria-selected={selected}
                aria-current={selected ? 'location' : undefined}
                className={cn(
                  'touch-target relative z-10 inline-flex min-h-8 min-w-max items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
                  selected ? 'text-fg' : 'text-fg-muted hover:text-fg',
                )}
                onClick={() => selectSection(section.id)}
                onKeyDown={(event) => {
                  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                  event.preventDefault();
                  const nextIndex =
                    event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? sections.length - 1
                        : (index + (event.key === 'ArrowRight' ? 1 : -1) + sections.length) % sections.length;
                  const next = sections[nextIndex];
                  selectSection(next.id);
                  document.getElementById(`${tablistId}-${next.id}`)?.focus();
                }}
              >
                <span>{section.label[zh ? 0 : 1]}</span>
                {typeof count === 'number' ? (
                  <span className="text-[11px] font-normal text-fg-subtle">{count}</span>
                ) : null}
              </button>
            );
          })}
        </SlidingTabList>

        {onSearchChange && active !== 'services' ? (
          <div className="relative w-full min-w-0 sm:w-52">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle"
              aria-hidden
            />
            <input
              type="text"
              value={searchQuery ?? ''}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder={zh ? '筛选能力或模型…' : 'Filter capabilities or models…'}
              aria-label={zh ? '筛选能力或模型' : 'Filter capabilities or models'}
              autoComplete="off"
              className="h-9 w-full rounded-lg border border-edge bg-surface-panel pl-8 pr-7 text-xs text-fg placeholder:text-fg-subtle transition-colors duration-150 hover:border-edge-strong focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent dark:bg-surface-inset/60"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label={zh ? '清空筛选' : 'Clear filter'}
                onClick={() => onSearchChange('')}
                className="absolute right-1.5 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-fg-subtle transition-colors duration-150 hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {children}
    </div>
  );
}
