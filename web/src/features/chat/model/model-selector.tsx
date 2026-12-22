import { compareModelsDescending } from '@/lib/model-sort';
import { openCapabilitySettings } from '@/features/settings/models-hub/open-capability-settings';
import { modelDisplayName } from '@/lib/model-display-name';
import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronsUpDown, Settings2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import useSWR from 'swr';

import { CONFIGURED_MODELS_SWR_KEY, fetchConfiguredModelsCached, type ConfiguredModel } from '@/features/chat/api/registry-api';
import {
  comboboxTriggerLayoutClass,
  formControlBorderFocusClass,
  selectComboboxTriggerFocusClass,
} from '@/lib/form-field-width';
import {
  selectPopoverContentLayoutClass,
  selectPopoverScrollAreaClass,
} from '@/components/ui/popover-select';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import { settingsShellPopoverZClass } from '@/lib/settings-shell-layer.utils';
import {
  resolvePopoverCollisionBoundary,
  useResolvedPopoverPortalContainer,
  useSettingsShellPopoverLayer,
} from '@/lib/settings-shell-layer-context';
import { messages } from '@/i18n/messages';
import { useListKeyboardNavigation } from '@/lib/use-list-keyboard-navigation';
import { useLocaleStore } from '@/stores/locale-store';

import { buildPickerModels, type ModelCapabilitiesFilter } from './model-selector.utils';

function buildOrderedModelGroups(
  allModels: ConfiguredModel[],
  filteredModels: ConfiguredModel[],
  groupByProvider: boolean,
): Array<[string, ConfiguredModel[]]> {
  const groups = new Map<string, ConfiguredModel[]>();
  for (const model of allModels) {
    const key = groupByProvider ? model.provider : '';
    if (!groups.has(key)) groups.set(key, []);
  }
  for (const model of filteredModels) {
    const key = groupByProvider ? model.provider : '';
    const bucket = groups.get(key);
    if (bucket) bucket.push(model);
    else groups.set(key, [model]);
  }
  return [...groups]
    .filter(([, entries]) => entries.length > 0)
    .map(([provider, entries]) => [provider, [...entries].sort(compareModelsDescending)]);
}

function haystack(m: ConfiguredModel): string {
  return `${m.id} ${m.name} ${Object.values(m.displayNames ?? {}).join(' ')} ${m.provider}`.toLowerCase();
}

const EMPTY_MODELS: ConfiguredModel[] = [];

function modelsMatchingQuery(models: ConfiguredModel[], query: string): ConfiguredModel[] {
  const raw = query.trim().toLowerCase();
  if (!raw) return models;
  const tokens = raw.split(/\s+/).filter(Boolean);
  return models.filter((m) => {
    const h = haystack(m);
    return tokens.every((tok) => h.includes(tok));
  });
}

export function ModelSelector({
  value,
  disabled,
  placeholder,
  searchPlaceholder,
  noMatches,
  models: suppliedModels,
  modelsLoading,
  modelsError,
  /** When set, only models matching the capability appear (plus current value if missing). */
  capabilitiesFilter,
  /** Shown under a row that is the current value but fails `capabilitiesFilter` (e.g. not flagged vision). */
  outOfFilterNote,
  /** When `capabilitiesFilter` yields an empty registry and no current value to prepend. */
  registryEmptyHint,
  allowEmpty = false,
  emptyLabel,
  compact,
  showProviderInTrigger = true,
  contentSide = 'bottom',
  contentAlign = 'start',
  className,
  popoverContentClassName,
  /** Chat header: footer link to provider (API key) settings. */
  showProviderSettingsFooter,
  settingsFooterLink,
  ariaLabel,
  onChange,
}: {
  value: string;
  disabled?: boolean;
  placeholder: string;
  searchPlaceholder: string;
  noMatches: string;
  /** Optional model source for specialized registries such as image generation. */
  models?: ConfiguredModel[];
  modelsLoading?: boolean;
  modelsError?: unknown;
  capabilitiesFilter?: ModelCapabilitiesFilter;
  outOfFilterNote?: string;
  registryEmptyHint?: string;
  /** Adds a first option that clears the current model selection. */
  allowEmpty?: boolean;
  emptyLabel?: string;
  compact?: boolean;
  /** When false, trigger shows model name only (dropdown rows still include provider). */
  showProviderInTrigger?: boolean;
  /** Radix popover placement — use `top` when the trigger sits near the viewport bottom (e.g. chat composer). */
  contentSide?: 'top' | 'bottom' | 'left' | 'right';
  contentAlign?: 'start' | 'center' | 'end';
  /** Merged onto the trigger button (e.g. full width in wide forms). */
  className?: string;
  /** Optional override merged onto `Popover.Content` (e.g. cron dialog `z-[70]`). Settings shell tiers apply automatically. */
  popoverContentClassName?: string;
  showProviderSettingsFooter?: boolean;
  settingsFooterLink?: { label: string; path: string };
  ariaLabel?: string;
  onChange: (modelId: string) => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const language = useLocaleStore((s) => s.language);
  const m = messages(language).chat;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [triggerElement, setTriggerElement] = useState<HTMLButtonElement | null>(null);
  const settingsShellLayer = useSettingsShellPopoverLayer();
  const portalContainer = useResolvedPopoverPortalContainer(triggerElement);
  const settingsShellPopoverZ = settingsShellPopoverZClass(settingsShellLayer, portalContainer !== null);
  const footerLink = settingsFooterLink ?? (showProviderSettingsFooter
    ? { label: m.modelProviderSettingsLink, path: '/settings/capabilities/models' }
    : undefined);

  const registry = useSWR(suppliedModels ? null : CONFIGURED_MODELS_SWR_KEY, fetchConfiguredModelsCached, {
    revalidateOnFocus: false,
  });
  const models = suppliedModels ?? registry.data ?? EMPTY_MODELS;
  const isLoading = suppliedModels ? Boolean(modelsLoading) : registry.isLoading;
  const error = suppliedModels ? modelsError : registry.error;

  const valueTrimmed = value.trim();
  const pickerModels = useMemo(
    () => buildPickerModels(models, capabilitiesFilter, valueTrimmed),
    [models, capabilitiesFilter, valueTrimmed],
  );

  const showSearch = pickerModels.length > 10;
  const filtered = useMemo(
    () => modelsMatchingQuery(pickerModels, showSearch ? query : ''),
    [pickerModels, query, showSearch],
  );
  const selected = useMemo(
    () => models.find((m) => m.id === value) ?? pickerModels.find((m) => m.id === value),
    [models, pickerModels, value],
  );
  const label = selected
    ? showProviderInTrigger
      ? `${modelDisplayName(selected, language)} (${selected.provider})`
      : modelDisplayName(selected, language)
    : value || placeholder;

  const showRegistryEmpty = !error && Boolean(capabilitiesFilter) && pickerModels.length === 0;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const orderedFiltered = useMemo(
    () => [...filtered].sort(compareModelsDescending),
    [filtered],
  );

  type SelectorNavItem = { kind: 'empty' } | { kind: 'model'; model: ConfiguredModel };
  const navItems = useMemo<SelectorNavItem[]>(() => {
    const list: SelectorNavItem[] = [];
    if (allowEmpty) list.push({ kind: 'empty' });
    for (const model of orderedFiltered) list.push({ kind: 'model', model });
    return list;
  }, [allowEmpty, orderedFiltered]);

  const selectedNavIndex = useMemo(() => {
    if (allowEmpty && valueTrimmed === '') return 0;
    const offset = allowEmpty ? 1 : 0;
    const idx = orderedFiltered.findIndex((model) => model.id === value);
    return idx >= 0 ? idx + offset : -1;
  }, [allowEmpty, orderedFiltered, value, valueTrimmed]);

  const handleSelectNavItem = useCallback(
    (item: SelectorNavItem) => {
      if (disabled) return;
      if (item.kind === 'empty') onChange('');
      else onChange(item.model.id);
      setOpen(false);
      setQuery('');
    },
    [disabled, onChange],
  );

  const {
    activeIndex: navActiveIndex,
    registerItem: registerNavItem,
    handleKeyDown: handleNavKeyDown,
    handleOptionPointerHover: handleNavPointerHover,
  } = useListKeyboardNavigation({
    items: navItems,
    isOpen: open,
    selectedIndex: selectedNavIndex,
    resetKey: showSearch ? query : '',
    onSelect: handleSelectNavItem,
  });

  const activeNavItem = navActiveIndex >= 0 ? navItems[navActiveIndex] : undefined;
  const activeModelId = activeNavItem?.kind === 'model' ? activeNavItem.model.id : undefined;
  const modelNavOffset = allowEmpty ? 1 : 0;
  const modelIndexById = useMemo(() => {
    const map = new Map<string, number>();
    orderedFiltered.forEach((model, idx) => map.set(model.id, idx + modelNavOffset));
    return map;
  }, [modelNavOffset, orderedFiltered]);

  const registerModelOption = useCallback(
    (modelId: string) => {
      const idx = modelIndexById.get(modelId);
      return idx === undefined ? () => {} : registerNavItem(idx);
    },
    [modelIndexById, registerNavItem],
  );

  const handleModelPointerHover = useCallback(
    (modelId: string) => {
      const idx = modelIndexById.get(modelId);
      if (idx !== undefined) handleNavPointerHover(idx);
    },
    [handleNavPointerHover, modelIndexById],
  );

  return (
    <Popover.Root
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setQuery('');
      }}
    >
      <Popover.Trigger asChild>
        <button
          ref={setTriggerElement}
          type="button"
          aria-label={ariaLabel}
          disabled={disabled || isLoading}
          title={selected ? `${modelDisplayName(selected, language)} (${selected.provider})` : placeholder}
          className={cn(
            comboboxTriggerLayoutClass,
            'items-center gap-2 rounded-lg border border-edge-subtle bg-surface-panel px-3 py-2 text-left text-sm font-normal text-fg',
            interaction.transition,
            'hover:border-edge hover:bg-surface-hover/45',
            selectComboboxTriggerFocusClass,
            'disabled:cursor-not-allowed disabled:opacity-50',
            'dark:border-edge-subtle dark:hover:bg-surface-hover/55',
            compact && 'py-1.5 text-[13px]',
            className,
          )}
        >
          <span className="min-w-0 truncate">{isLoading ? '…' : label}</span>
          <ChevronsUpDown className="size-4 shrink-0 text-fg-subtle opacity-70" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal container={portalContainer ?? undefined}>
        <Popover.Content
          ref={contentRef}
          tabIndex={-1}
          className={cn(
            settingsShellPopoverZ,
            selectPopoverContentLayoutClass,
            'w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-edge-subtle bg-surface-overlay p-1 shadow-elevated outline-none dark:border-edge-subtle',
            popoverContentClassName,
          )}
          side={contentSide}
          sideOffset={4}
          align={contentAlign}
          collisionBoundary={open ? resolvePopoverCollisionBoundary(portalContainer) : undefined}
          collisionPadding={8}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            if (showSearch) searchInputRef.current?.focus();
            else contentRef.current?.focus();
          }}
          onKeyDown={handleNavKeyDown}
        >
          {showSearch ? (
            <input
              ref={searchInputRef}
              type="search"
              aria-label={searchPlaceholder}
              className={cn(
                'mb-1 w-full shrink-0 rounded-lg border border-edge-subtle bg-surface-base px-2.5 py-1.5 text-sm text-fg placeholder:text-fg-disabled dark:bg-surface-hover/40',
                formControlBorderFocusClass,
              )}
              placeholder={searchPlaceholder}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          ) : null}
          <div className="flex min-h-0 max-h-60 flex-1 flex-col overflow-hidden">
            {allowEmpty ? (
              <button
                ref={registerNavItem(0)}
                type="button"
                data-list-option="true"
                data-active={activeNavItem?.kind === 'empty' ? 'true' : undefined}
                className={cn(
                  'flex w-full shrink-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-fg hover:bg-surface-hover',
                  valueTrimmed === '' && 'bg-surface-hover/90 font-medium dark:bg-surface-hover/70',
                  activeNavItem?.kind === 'empty' && 'bg-surface-hover ring-1 ring-inset ring-accent/45',
                )}
                onMouseMove={() => handleNavPointerHover(0)}
                onClick={() => {
                  onChange('');
                  setOpen(false);
                  setQuery('');
                }}
              >
                <Check className={cn('size-4 shrink-0', valueTrimmed !== '' && 'invisible')} aria-hidden />
                <span className="min-w-0 truncate text-fg-muted">{emptyLabel ?? placeholder}</span>
              </button>
            ) : null}
            {error ? (
              <div className="p-2 text-xs text-red-600 dark:text-red-400">
                {error instanceof Error ? error.message : 'Failed to load models'}
              </div>
            ) : null}
            {!error && showRegistryEmpty ? (
              <div className="px-2 py-3 text-center text-xs text-fg-muted">
                {registryEmptyHint ?? noMatches}
              </div>
            ) : null}
            {!error && !showRegistryEmpty && filtered.length === 0 ? (
              <div className="px-2 py-3 text-center text-xs text-fg-muted">{noMatches}</div>
            ) : null}
            <ModelPickerList
              models={orderedFiltered}
              value={value}
              searchPlaceholder={searchPlaceholder}
              noMatches={noMatches}
              showSearch={false}
              outOfFilterNote={capabilitiesFilter === 'vision' ? outOfFilterNote : undefined}
              controlledActiveId={activeModelId ?? null}
              onOptionPointerHover={handleModelPointerHover}
              registerOptionNode={registerModelOption}
              onChange={(modelId) => { onChange(modelId); setOpen(false); setQuery(''); }}
            />
          </div>
          {footerLink ? (
            <div className="mt-1 shrink-0 border-t border-edge-subtle pt-1">
              <button
                type="button"
                className={cn(
                  'flex w-full items-center gap-2 rounded-md p-2 text-left text-sm font-medium text-accent',
                  interaction.transition,
                  'hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                )}
                onClick={() => {
                  if (footerLink.path === '/settings/capabilities/models') {
                    const isAutomation = location.pathname.startsWith('/automations') || location.pathname.startsWith('/tasks/automations');
                    openCapabilitySettings(isAutomation ? 'background' : 'chat', 'services', isAutomation ? 'automation' : undefined);
                  }
                  else navigate(footerLink.path, { state: { settingsBackPath: `${location.pathname}${location.search}` } });
                  setOpen(false);
                  setQuery('');
                }}
              >
                <Settings2 className="size-4 shrink-0 opacity-90" aria-hidden />
                <span className="min-w-0">{footerLink.label}</span>
              </button>
            </div>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Shared list content for form selectors and the composer's single popover. */
export function ModelPickerList({
  models,
  value,
  onChange,
  searchPlaceholder,
  noMatches,
  disabled,
  showSearch = models.length > 10,
  outOfFilterNote,
  groupByProvider = false,
  autoFocus = false,
  controlledActiveId,
  onOptionPointerHover,
  registerOptionNode,
  onKeyboardHandlerChange,
}: {
  models: ConfiguredModel[];
  value: string;
  onChange: (id: string) => void;
  searchPlaceholder: string;
  noMatches: string;
  disabled?: boolean;
  showSearch?: boolean;
  outOfFilterNote?: string;
  groupByProvider?: boolean;
  /** Focus search input (if shown) or listbox container when mounted. */
  autoFocus?: boolean;
  /** When provided (even null), keyboard navigation is controlled by the parent selector. */
  controlledActiveId?: string | null;
  onOptionPointerHover?: (modelId: string) => void;
  registerOptionNode?: (modelId: string) => (node: HTMLElement | null) => void;
  /** Exposes the internal keydown handler so an enclosing popover can forward Arrow/Enter keys. */
  onKeyboardHandlerChange?: (handler: ((event: ReactKeyboardEvent<HTMLElement>) => void) | null) => void;
}) {
  const language = useLocaleStore((s) => s.language);
  const [query, setQuery] = useState('');
  const isControlled = controlledActiveId !== undefined;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const filtered = useMemo(() => modelsMatchingQuery(models, showSearch ? query : ''), [models, query, showSearch]);
  const orderedGroups = useMemo(
    () => buildOrderedModelGroups(models, filtered, groupByProvider),
    [filtered, groupByProvider, models],
  );
  const orderedModels = useMemo(
    () => orderedGroups.flatMap(([, entries]) => entries),
    [orderedGroups],
  );
  const indexById = useMemo(() => {
    const map = new Map<string, number>();
    orderedModels.forEach((model, idx) => map.set(model.id, idx));
    return map;
  }, [orderedModels]);

  const selectedIndex = useMemo(
    () => orderedModels.findIndex((model) => model.id === value),
    [orderedModels, value],
  );

  const handleSelectModel = useCallback(
    (model: ConfiguredModel) => {
      if (disabled) return;
      onChange(model.id);
    },
    [disabled, onChange],
  );

  const internalNav = useListKeyboardNavigation({
    items: orderedModels,
    isOpen: !isControlled,
    selectedIndex,
    resetKey: showSearch ? query : '',
    onSelect: handleSelectModel,
  });

  useEffect(() => {
    if (!onKeyboardHandlerChange) return;
    if (isControlled) {
      onKeyboardHandlerChange(null);
      return;
    }
    onKeyboardHandlerChange(internalNav.handleKeyDown);
    return () => onKeyboardHandlerChange(null);
  }, [internalNav.handleKeyDown, isControlled, onKeyboardHandlerChange]);

  useEffect(() => {
    if (!autoFocus) return;
    if (showSearch) searchInputRef.current?.focus();
    else listboxRef.current?.focus();
  }, [autoFocus, showSearch]);

  const selectedOption = useRef<HTMLButtonElement | null>(null);
  const hasSelectedOption = filtered.some(model => model.id === value);
  useLayoutEffect(() => {
    if (!query) selectedOption.current?.scrollIntoView?.({ block: 'nearest' });
  }, [value, query, hasSelectedOption]);

  const activeModelId = isControlled
    ? controlledActiveId
    : (internalNav.activeIndex >= 0 ? orderedModels[internalNav.activeIndex]?.id ?? null : null);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={isControlled ? undefined : internalNav.handleKeyDown}
    >
      {showSearch && (
        <input
          ref={searchInputRef}
          type="search"
          aria-label={searchPlaceholder}
          placeholder={searchPlaceholder}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className={cn('mx-1 mb-2 shrink-0 rounded-lg border border-edge bg-surface-base px-3 py-2 text-sm text-fg', formControlBorderFocusClass)}
        />
      )}
      <div
        ref={listboxRef}
        role="listbox"
        tabIndex={isControlled ? undefined : -1}
        data-select-scroll-region
        className={cn(selectPopoverScrollAreaClass, 'outline-none', groupByProvider && 'scroll-pt-8')}
      >
        {filtered.length === 0 && <p className="px-3 py-4 text-sm text-fg-muted">{noMatches}</p>}
        {orderedGroups.map(([provider, entries]) => (
          <div
            key={provider}
            role={groupByProvider ? 'group' : undefined}
            aria-label={groupByProvider ? provider : undefined}
            className={groupByProvider ? 'border-t border-edge-subtle pb-1 first:border-t-0' : undefined}
          >
            {groupByProvider && <p className="sticky top-0 z-10 bg-surface-overlay px-3 pb-1 pt-3 text-xs font-medium text-fg-muted">{provider}</p>}
            {entries.map((model) => {
              const isSelected = model.id === value;
              const isActive = model.id === activeModelId;
              const flatIndex = indexById.get(model.id) ?? -1;
              const registerNode = isControlled
                ? registerOptionNode?.(model.id)
                : (flatIndex >= 0 ? internalNav.registerItem(flatIndex) : undefined);
              return (
                <button
                  key={model.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={disabled}
                  title={model.id}
                  data-list-option="true"
                  data-active={isActive ? 'true' : undefined}
                  ref={(node) => {
                    if (isSelected) selectedOption.current = node;
                    registerNode?.(node);
                  }}
                  aria-pressed={isSelected}
                  className={cn(
                    'flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm text-fg hover:bg-surface-hover disabled:opacity-50',
                    interaction.focusRingPanel,
                    isSelected && 'bg-surface-hover/70',
                    isActive && 'bg-surface-hover ring-1 ring-inset ring-accent/45',
                  )}
                  onMouseMove={() => {
                    if (isControlled) onOptionPointerHover?.(model.id);
                    else if (flatIndex >= 0) internalNav.handleOptionPointerHover(flatIndex);
                  }}
                  onClick={() => onChange(model.id)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2"><span className="truncate font-medium">{modelDisplayName(model, language)}</span>{model.reasoning && <span className="shrink-0 text-xs text-fg-muted">{language === 'zh' ? '推理' : 'Reasoning'}</span>}</span>
                    {!groupByProvider && <span className="block truncate text-xs text-fg-muted">{model.provider}</span>}
                    {outOfFilterNote && !model.vision && isSelected && <span className="block text-xs text-fg-muted">{outOfFilterNote}</span>}
                  </span>
                  <Check className={cn('size-4 shrink-0 text-accent-fg', !isSelected && 'invisible')} aria-hidden />
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
