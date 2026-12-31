import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronsUpDown } from 'lucide-react';
import { Children, Fragment, isValidElement, useCallback, useId, useMemo, useRef, useState, type ReactNode, type SelectHTMLAttributes } from 'react';

import { cn } from '@/lib/cn';
import { Skeleton } from '@/components/ui/skeleton';
import { settingsShellPopoverZClass } from '@/lib/settings-shell-layer.utils';
import {
  resolvePopoverCollisionBoundary,
  useResolvedPopoverPortalContainer,
  useSettingsShellPopoverLayer,
} from '@/lib/settings-shell-layer-context';
import { useListKeyboardNavigation } from '@/lib/use-list-keyboard-navigation';

export type PopoverSelectOption = {
  value: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  group?: string;
};

/** Inline choices for an existing panel; avoids stacking another popover above it. */
export function SelectOptionList({ options, values, multiple = false, onChange, ariaLabel }: {
  options: PopoverSelectOption[];
  values: string[];
  multiple?: boolean;
  onChange: (values: string[]) => void;
  ariaLabel: string;
}) {
  const name = useId();
  return (
    <fieldset aria-label={ariaLabel} className="min-w-0 space-y-0.5">
      {options.map((option) => (
        <label key={option.value} className={cn(
          'touch-target flex min-h-10 min-w-0 items-center gap-3 rounded-md px-2 py-2 text-sm text-fg has-focus-visible:ring-2 has-focus-visible:ring-accent',
          option.disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-surface-hover',
        )}>
          <input
            type={multiple ? 'checkbox' : 'radio'} name={name} value={option.value}
            checked={values.includes(option.value)} disabled={option.disabled}
            className="shrink-0 accent-accent"
            onChange={(event) => onChange(multiple
              ? event.target.checked ? [...values, option.value] : values.filter((value) => value !== option.value)
              : [option.value])}
          />
          {option.icon}
          <span className="min-w-0 flex-1 break-words">{option.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

export type SelectChangeEvent = {
  target: { value: string };
  currentTarget: { value: string };
};

export const selectPopoverContentLayoutClass =
  'flex max-h-[min(20rem,var(--radix-popover-content-available-height))] flex-col overflow-hidden';

export const selectPopoverScrollAreaClass =
  'min-h-0 flex-1 overflow-y-auto overscroll-y-contain touch-pan-y [scrollbar-gutter:stable]';

type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'children' | 'multiple' | 'onChange' | 'size'> & {
  align?: 'start' | 'center' | 'end';
  children: ReactNode;
  contentClassName?: string;
  onChange?: (event: SelectChangeEvent) => void;
  placeholder?: string;
  side?: 'top' | 'bottom' | 'left' | 'right';
  triggerClassName?: string;
};

export type SelectOptionProps = {
  children?: ReactNode;
  disabled?: boolean;
  value?: string | number;
};

export type SelectGroupProps = {
  children?: ReactNode;
  label?: ReactNode;
};

export function PopoverSelect({
  value,
  options,
  placeholder,
  allowEmpty = true,
  emptyLabel = placeholder,
  emptyDisabled = false,
  disabledValues,
  disabled,
  id,
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  title,
  triggerClassName,
  triggerIcon,
  contentClassName,
  side = 'bottom',
  align = 'start',
  onChange,
  searchPlaceholder,
  searchValue,
  onSearchChange,
  loading = false,
  statusMessage,
  selectedLabel,
  footer,
}: {
  value: string;
  options: PopoverSelectOption[];
  placeholder: string;
  allowEmpty?: boolean;
  emptyLabel?: string;
  emptyDisabled?: boolean;
  disabledValues?: Set<string>;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  title?: string;
  triggerClassName?: string;
  triggerIcon?: ReactNode;
  contentClassName?: string;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  onChange: (value: string) => void;
  searchPlaceholder?: string;
  searchValue?: string;
  onSearchChange?: (query: string) => void;
  loading?: boolean;
  statusMessage?: string;
  selectedLabel?: ReactNode;
  footer?: ReactNode | ((close: () => void) => ReactNode);
}) {
  const [open, setOpen] = useState(false);
  const [triggerElement, setTriggerElement] = useState<HTMLButtonElement | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const settingsShellLayer = useSettingsShellPopoverLayer();
  const portalContainer = useResolvedPopoverPortalContainer(triggerElement);
  const popoverZ = settingsShellPopoverZClass(settingsShellLayer, portalContainer !== null);
  const selected = options.find((option) => option.value === value);
  const label = selectedLabel ?? selected?.label ?? (value ? `${value} · unavailable` : placeholder);
  let lastGroup: string | undefined;

  const visibleOptions = useMemo(() => (loading ? [] : options), [loading, options]);
  const navEntries = useMemo(() => {
    const entries: Array<{ value: string; disabled: boolean }> = [];
    if (allowEmpty) entries.push({ value: '', disabled: emptyDisabled });
    for (const option of visibleOptions) {
      const itemDisabled =
        option.disabled === true || (disabledValues?.has(option.value) === true && option.value !== value);
      entries.push({ value: option.value, disabled: itemDisabled });
    }
    return entries;
  }, [allowEmpty, disabledValues, emptyDisabled, value, visibleOptions]);

  const selectedNavIndex = useMemo(
    () => navEntries.findIndex((entry) => entry.value === value),
    [navEntries, value],
  );

  const isNavItemDisabled = useCallback(
    (entry: { value: string; disabled: boolean }) => entry.disabled,
    [],
  );

  const handleSelectNavEntry = useCallback(
    (entry: { value: string; disabled: boolean }) => {
      if (entry.disabled) return;
      onChange(entry.value);
      setOpen(false);
    },
    [onChange],
  );

  const {
    activeIndex,
    registerItem,
    handleKeyDown,
    handleOptionPointerHover,
  } = useListKeyboardNavigation({
    items: navEntries,
    isOpen: open,
    selectedIndex: selectedNavIndex,
    isDisabled: isNavItemDisabled,
    resetKey: searchPlaceholder ? (searchValue ?? '') : '',
    onSelect: handleSelectNavEntry,
  });

  const optionNavOffset = allowEmpty ? 1 : 0;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          ref={setTriggerElement}
          id={id}
          type="button"
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-describedby={ariaDescribedBy}
          title={title}
          disabled={disabled}
          onKeyDown={(event) => {
            if (!open && !disabled && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault();
              setOpen(true);
            }
          }}
          className={cn(
            'touch-target box-border flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-edge bg-surface-inset px-3 text-left text-sm font-normal text-fg',
            'hover:border-edge-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
            disabled && 'cursor-not-allowed opacity-50 hover:border-edge',
            triggerClassName,
          )}
        >
          {triggerIcon}
          <span className={cn('min-w-0 truncate', !value && 'text-fg-subtle')}>{label}</span>
          <ChevronsUpDown className="size-4 shrink-0 text-fg-subtle" aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal container={portalContainer ?? undefined}>
        <Popover.Content
          ref={contentRef}
          tabIndex={-1}
          side={side}
          align={align}
          sideOffset={4}
          collisionBoundary={open ? resolvePopoverCollisionBoundary(portalContainer) : undefined}
          collisionPadding={8}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (searchPlaceholder) searchInputRef.current?.focus();
            else contentRef.current?.focus();
          }}
          onKeyDown={handleKeyDown}
          className={cn(
            popoverZ,
            selectPopoverContentLayoutClass,
            'w-[var(--radix-popover-trigger-width)] min-w-[16rem] rounded-lg border border-edge bg-surface-overlay p-1 shadow-popover outline-none',
            contentClassName,
          )}
        >
          {searchPlaceholder ? (
            <input
              ref={searchInputRef}
              type="search"
              aria-label={searchPlaceholder}
              placeholder={searchPlaceholder}
              value={searchValue}
              onChange={(event) => onSearchChange?.(event.target.value)}
              className="mb-1 w-full shrink-0 rounded-md bg-surface-base px-3 py-2 text-base text-fg placeholder:text-fg-subtle sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            />
          ) : null}
          <div role="listbox" data-select-scroll-region className={cn(selectPopoverScrollAreaClass, 'max-h-64')}>
            {allowEmpty ? (
              <button
                ref={registerItem(0)}
                type="button"
                role="option"
                aria-selected={value === ''}
                data-list-option="true"
                data-active={activeIndex === 0 ? 'true' : undefined}
                disabled={emptyDisabled}
                className={cn(
                  'touch-target flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-fg hover:bg-surface-hover',
                  value === '' && 'bg-surface-active font-medium',
                  activeIndex === 0 && !emptyDisabled && 'bg-surface-hover ring-1 ring-inset ring-accent/45',
                  emptyDisabled && 'cursor-not-allowed opacity-45 hover:bg-transparent',
                )}
                onMouseMove={() => handleOptionPointerHover(0)}
                onClick={() => {
                  if (emptyDisabled) return;
                  onChange('');
                  setOpen(false);
                }}
              >
                <Check className={cn('size-4 shrink-0', value !== '' && 'invisible')} aria-hidden="true" />
                <span className="min-w-0 truncate text-fg-subtle">{emptyLabel}</span>
              </button>
            ) : null}
            {loading ? <div className="space-y-2 p-2" aria-busy="true">{[0, 1, 2].map((n) => <Skeleton key={n} className="h-8 w-full" />)}</div> : null}
            {statusMessage && !loading ? <p role="status" className="px-3 py-2 text-xs text-fg-muted">{statusMessage}</p> : null}
            {visibleOptions.map((option, optionIdx) => {
              const navIndex = optionIdx + optionNavOffset;
              const isActive = activeIndex === navIndex;
              const itemDisabled =
                option.disabled === true || (disabledValues?.has(option.value) === true && option.value !== value);
              const showGroup = option.group && option.group !== lastGroup;
              lastGroup = option.group;
              return (
                <Fragment key={`${option.group ?? ''}:${option.value}`}>
                  {showGroup ? (
                    <div className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
                      {option.group}
                    </div>
                  ) : null}
                  <button
                    ref={registerItem(navIndex)}
                    type="button"
                    role="option"
                    aria-selected={option.value === value}
                    data-list-option="true"
                    data-active={isActive ? 'true' : undefined}
                    disabled={itemDisabled}
                    className={cn(
                      'touch-target flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-fg hover:bg-surface-hover',
                      option.value === value && 'bg-surface-active font-medium',
                      isActive && !itemDisabled && 'bg-surface-hover ring-1 ring-inset ring-accent/45',
                      itemDisabled && 'cursor-not-allowed opacity-45 hover:bg-transparent',
                    )}
                    onMouseMove={() => handleOptionPointerHover(navIndex)}
                    onClick={() => {
                      if (itemDisabled) return;
                      onChange(option.value);
                      setOpen(false);
                    }}
                  >
                    {option.icon ?? <Check
                      className={cn('size-4 shrink-0', option.value !== value && 'invisible')}
                      aria-hidden="true"
                    />}
                    <span className="min-w-0 truncate">{option.label}</span>
                    {option.icon ? <Check className={cn('ml-auto size-4 shrink-0', option.value !== value && 'invisible')} aria-hidden /> : null}
                  </button>
                </Fragment>
              );
            })}
          </div>
          {footer ? (
            <div className="mt-1 shrink-0 border-t border-edge-subtle pt-1">
              {typeof footer === 'function' ? footer(() => setOpen(false)) : footer}
            </div>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function textFromNode(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textFromNode).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return textFromNode(node.props.children);
  return '';
}

function optionsFromChildren(children: ReactNode, group?: string): PopoverSelectOption[] {
  const options: PopoverSelectOption[] = [];
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    if (child.type === Fragment) {
      options.push(...optionsFromChildren((child.props as { children?: ReactNode }).children, group));
      return;
    }
    if (child.type === SelectGroup) {
      const props = child.props as SelectGroupProps;
      options.push(...optionsFromChildren(props.children, textFromNode(props.label)));
      return;
    }
    if (child.type !== SelectOption) return;

    const props = child.props as SelectOptionProps;
    const label = textFromNode(props.children).trim();
    const value = props.value == null ? label : String(props.value);
    options.push({ value, label, disabled: props.disabled, group });
  });
  return options;
}

export function SelectOption(_props: SelectOptionProps) {
  return null;
}

export function SelectGroup(_props: SelectGroupProps) {
  return null;
}

function selectWrapperClassName(className?: string) {
  if (!className) return undefined;
  const layoutTokens = className
    .split(/\s+/)
    .filter(Boolean)
    .filter((token) => {
      const base = token.includes(':') ? token.slice(token.lastIndexOf(':') + 1) : token;
      return (
        base === 'block' ||
        base === 'inline-block' ||
        base === 'inline-flex' ||
        base === 'flex' ||
        base === 'flex-1' ||
        base === 'flex-auto' ||
        base === 'flex-initial' ||
        base === 'flex-none' ||
        base === 'grow' ||
        base === 'shrink' ||
        base === 'min-w-0' ||
        base === 'min-h-0' ||
        base.startsWith('w-') ||
        base.startsWith('min-w-') ||
        base.startsWith('max-w-') ||
        base.startsWith('basis-') ||
        base.startsWith('grow-') ||
        base.startsWith('shrink-') ||
        base.startsWith('self-') ||
        base.startsWith('order-') ||
        base.startsWith('col-') ||
        base.startsWith('row-')
      );
    });
  return layoutTokens.length === 0 ? undefined : layoutTokens.join(' ');
}

export function Select({
  align,
  children,
  className,
  contentClassName,
  disabled,
  id,
  onChange,
  placeholder,
  side,
  triggerClassName,
  value,
  ...rest
}: SelectProps) {
  const fallbackId = useId();
  const stringValue = value == null ? '' : String(value);
  const options = optionsFromChildren(children);
  const firstEmptyOption = options.find((option) => option.value === '');
  const allowEmpty = firstEmptyOption !== undefined;
  const emptyLabel = firstEmptyOption?.label || placeholder || '';

  return (
    <div aria-disabled={disabled || undefined} className={selectWrapperClassName(className)} data-select-name={rest.name}>
      <PopoverSelect
        id={id ?? fallbackId}
        value={stringValue}
        options={options.filter((option) => option.value !== '')}
        placeholder={placeholder ?? emptyLabel}
        allowEmpty={allowEmpty}
        emptyLabel={emptyLabel}
        emptyDisabled={firstEmptyOption?.disabled === true}
        disabled={disabled}
        ariaLabel={rest['aria-label']}
        ariaLabelledBy={rest['aria-labelledby']}
        ariaDescribedBy={rest['aria-describedby']}
        title={rest.title}
        side={side}
        align={align}
        triggerClassName={cn(className, triggerClassName)}
        contentClassName={contentClassName}
        onChange={(nextValue) => onChange?.({ target: { value: nextValue }, currentTarget: { value: nextValue } })}
      />
      <input name={rest.name} value={stringValue} readOnly hidden disabled={disabled} />
    </div>
  );
}
