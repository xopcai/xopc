import {
  HostEffectProductLocatorSchema,
  type HostEffectSpec,
  type UiSurfaceActionDescriptor,
  type UiSurfaceCloseReason,
  type UiSurfaceStatus,
} from '@xopcai/gateway-contract';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  BarChart3,
  Bell,
  Bookmark,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Code2,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  File,
  FileText,
  Folder,
  Globe,
  HelpCircle,
  Home,
  Info,
  Layers,
  Link2,
  List as ListIcon,
  Loader2,
  Lock,
  Mail,
  MessageSquare,
  Minus,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Star,
  Tag,
  Terminal,
  Trash2,
  TrendingDown,
  TrendingUp,
  Unlock,
  Upload,
  User,
  Users,
  X,
  XCircle,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useId, useState } from 'react';

import { Button, type ButtonVariant } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { dispatchHostEffect } from '@/features/chat/ui-surface/host-effects';
import { cn } from '@/lib/cn';

import {
  escapeJsonPointerSegment,
  extractA2uiBindingPath,
  isA2uiPlainObject,
  resolveA2uiActionContext,
  resolveA2uiValue,
  resolvePointerWithScope,
  type A2uiComponentRecord,
  type A2uiJsonObject,
  type A2uiJsonValue,
  type A2uiSurfaceState,
} from './processor';
import { A2uiXopcChartNode } from './xopc-chart-node';

export interface A2uiActionEvent {
  name: string;
  sourceComponentId: string;
  context: A2uiJsonObject;
}

export interface A2uiCatalogRendererProps {
  state: A2uiSurfaceState;
  rootId?: string;
  language: 'en' | 'zh';
  disabled?: boolean;
  surfaceStatus?: UiSurfaceStatus;
  closeReason?: UiSurfaceCloseReason | null;
  pendingComponentId?: string | null;
  selectedComponentId?: string | null;
  actionDescriptors?: Record<string, UiSurfaceActionDescriptor>;
  onDataChange: (pointer: string, value: A2uiJsonValue) => void;
  onAction: (event: A2uiActionEvent) => void;
  onHostEffect?: (effect: HostEffectSpec) => void;
}

interface RenderContext {
  state: A2uiSurfaceState;
  language: 'en' | 'zh';
  disabled: boolean;
  surfaceStatus?: UiSurfaceStatus;
  closeReason?: UiSurfaceCloseReason | null;
  pendingComponentId?: string | null;
  selectedComponentId?: string | null;
  actionDescriptors?: Record<string, UiSurfaceActionDescriptor>;
  onDataChange: (pointer: string, value: A2uiJsonValue) => void;
  onAction: (event: A2uiActionEvent) => void;
  onHostEffect: (effect: HostEffectSpec) => void;
}

const MAX_RENDER_DEPTH = 32;
const MAX_LIST_TEMPLATE_ITEMS = 200;

const SAFE_ICON_ALLOWLIST: Record<string, LucideIcon> = {
  activity: Activity,
  'alert-circle': AlertCircle,
  'alert-triangle': AlertTriangle,
  warning: AlertTriangle,
  'arrow-down': ArrowDown,
  'arrow-left': ArrowLeft,
  'arrow-right': ArrowRight,
  'arrow-up': ArrowUp,
  'arrow-up-right': ArrowUpRight,
  'bar-chart': BarChart3,
  chart: BarChart3,
  bell: Bell,
  bookmark: Bookmark,
  calendar: Calendar,
  check: Check,
  'check-circle': CheckCircle2,
  success: CheckCircle2,
  'chevron-down': ChevronDown,
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  clock: Clock,
  code: Code2,
  copy: Copy,
  download: Download,
  edit: Edit3,
  'external-link': ExternalLink,
  file: File,
  'file-text': FileText,
  folder: Folder,
  globe: Globe,
  'help-circle': HelpCircle,
  help: HelpCircle,
  home: Home,
  info: Info,
  layers: Layers,
  link: Link2,
  list: ListIcon,
  lock: Lock,
  mail: Mail,
  'message-square': MessageSquare,
  message: MessageSquare,
  minus: Minus,
  pause: Pause,
  play: Play,
  plus: Plus,
  refresh: RefreshCw,
  search: Search,
  send: Send,
  settings: Settings,
  shield: Shield,
  sliders: SlidersHorizontal,
  sparkles: Sparkles,
  star: Star,
  tag: Tag,
  terminal: Terminal,
  trash: Trash2,
  'trending-down': TrendingDown,
  'trending-up': TrendingUp,
  unlock: Unlock,
  upload: Upload,
  user: User,
  users: Users,
  x: X,
  close: X,
  'x-circle': XCircle,
  error: XCircle,
  zap: Zap,
};

function normalizeIconName(raw: string): string {
  return raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[_\s]+/g, '-')
    .toLowerCase();
}

/**
 * Strictly validates image URLs: only `https:` URLs and relative paths (`/`, `./`, `../`)
 * are permitted. Rejects `javascript:`, `data:`, `http:`, `file:`, and protocol-relative `//`.
 */
export function isSafeImageUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return false;

  const queryOrHashIndex = trimmed.search(/[?#]/);
  const pathPrefix = queryOrHashIndex === -1 ? trimmed : trimmed.slice(0, queryOrHashIndex);
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\') || pathPrefix.includes('\\')) {
    return false;
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function asDisplayString(value: A2uiJsonValue | undefined): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function asNumber(value: A2uiJsonValue | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function gapClass(raw: unknown, defaultClass: string): string {
  if (raw === 'none' || raw === 0) return 'gap-0';
  if (raw === 'xs') return 'gap-1';
  if (raw === 'sm') return 'gap-1.5';
  if (raw === 'md') return 'gap-2.5';
  if (raw === 'lg') return 'gap-4';
  if (typeof raw === 'number') {
    if (raw <= 4) return 'gap-1';
    if (raw <= 8) return 'gap-2';
    if (raw <= 12) return 'gap-3';
    return 'gap-4';
  }
  return defaultClass;
}

function alignClass(raw: unknown): string {
  switch (raw) {
    case 'start':
      return 'items-start';
    case 'center':
      return 'items-center';
    case 'end':
      return 'items-end';
    case 'stretch':
      return 'items-stretch';
    case 'baseline':
      return 'items-baseline';
    default:
      return '';
  }
}

function justifyClass(raw: unknown): string {
  switch (raw) {
    case 'start':
      return 'justify-start';
    case 'center':
      return 'justify-center';
    case 'end':
      return 'justify-end';
    case 'spaceBetween':
    case 'space-between':
    case 'between':
      return 'justify-between';
    case 'spaceAround':
    case 'space-around':
      return 'justify-around';
    case 'spaceEvenly':
    case 'space-evenly':
      return 'justify-evenly';
    default:
      return '';
  }
}

function extractExplicitChildren(node: A2uiComponentRecord): string[] {
  if (Array.isArray(node.children)) {
    return node.children.filter((id): id is string => typeof id === 'string' && id.length > 0);
  }
  if (isA2uiPlainObject(node.children) && Array.isArray(node.children.explicitList)) {
    return node.children.explicitList.filter((id): id is string => typeof id === 'string' && id.length > 0);
  }
  if (typeof node.child === 'string' && node.child.length > 0) {
    return [node.child];
  }
  return [];
}

function resolveBindingTarget(raw: unknown, scopePath?: string): string | null {
  const path = extractA2uiBindingPath(raw);
  if (path === null) return null;
  return resolvePointerWithScope(path, scopePath);
}

interface ParsedOption {
  value: string;
  label: string;
  description?: string;
  disabled: boolean;
}

function parseChoiceOptions(
  rawOptions: unknown,
  dataModel: A2uiJsonValue,
  scopePath?: string,
): ParsedOption[] {
  const resolvedList = extractA2uiBindingPath(rawOptions)
    ? resolveA2uiValue(rawOptions, dataModel, scopePath)
    : rawOptions;

  if (!Array.isArray(resolvedList)) return [];
  const options: ParsedOption[] = [];
  for (const item of resolvedList) {
    if (typeof item === 'string') {
      options.push({ value: item, label: item, disabled: false });
      continue;
    }
    if (!isA2uiPlainObject(item)) continue;
    const rawVal = item.value ?? item.id;
    const resolvedVal = asDisplayString(resolveA2uiValue(rawVal, dataModel, scopePath));
    if (!resolvedVal) continue;
    const resolvedLabel = asDisplayString(resolveA2uiValue(item.label ?? rawVal, dataModel, scopePath)) || resolvedVal;
    const resolvedDescription = asDisplayString(
      resolveA2uiValue(item.description ?? item.subtitle, dataModel, scopePath),
    );
    const disabled = Boolean(resolveA2uiValue(item.disabled, dataModel, scopePath));
    options.push({
      value: resolvedVal,
      label: resolvedLabel,
      ...(resolvedDescription ? { description: resolvedDescription } : {}),
      disabled,
    });
  }
  return options;
}

const TONE_BADGE_CLASS: Record<string, string> = {
  neutral: 'bg-surface-inset text-fg-muted border-edge',
  info: 'bg-info-soft text-info-fg border-info/20',
  accent: 'bg-accent-soft text-accent-fg border-accent/20',
  success: 'bg-success-soft text-success-fg border-success/20',
  warning: 'bg-warning-soft text-warning-fg border-warning/20',
  danger: 'bg-danger-soft text-danger-fg border-danger/20',
};

const TONE_PROGRESS_CLASS: Record<string, string> = {
  neutral: 'bg-fg-muted',
  info: 'bg-info-solid',
  accent: 'bg-accent',
  success: 'bg-success-solid',
  warning: 'bg-warning-solid',
  danger: 'bg-danger-solid',
};

interface A2uiNodeProps {
  id: string;
  scopePath?: string;
  depth: number;
  ctx: RenderContext;
}

function A2uiTabsNode({
  node,
  scopePath,
  depth,
  ctx,
}: {
  node: A2uiComponentRecord;
  scopePath?: string;
  depth: number;
  ctx: RenderContext;
}) {
  const tabListId = useId();
  const [activeIndex, setActiveIndex] = useState(0);
  const rawTabs = Array.isArray(node.tabItems)
    ? node.tabItems
    : Array.isArray(node.tabs)
      ? node.tabs
      : [];

  const tabs = rawTabs
    .filter(isA2uiPlainObject)
    .map((item, idx) => ({
      key: typeof item.id === 'string' && item.id ? item.id : `tab-${idx}`,
      title:
        asDisplayString(resolveA2uiValue(item.title ?? item.label, ctx.state.dataModel, scopePath)) ||
        `Tab ${idx + 1}`,
      child:
        typeof item.child === 'string'
          ? item.child
          : typeof item.contentChild === 'string'
            ? item.contentChild
            : '',
    }))
    .filter((item) => item.child.length > 0);

  if (tabs.length === 0) return null;
  const safeIndex = Math.min(activeIndex, tabs.length - 1);
  const current = tabs[safeIndex];
  if (!current) return null;

  return (
    <div className="flex min-w-0 flex-col gap-3" data-a2ui-component="Tabs">
      <SlidingTabList
        role="tablist"
        indicatorClassName="rounded-lg bg-surface-panel shadow-surface dark:ring-1 dark:ring-edge-strong/40"
        className="flex flex-wrap items-center gap-1 rounded-xl bg-surface-grouped p-1"
      >
        {tabs.map((tab, idx) => {
          const selected = idx === safeIndex;
          return (
            <button
              key={`${tab.key}:${idx}`}
              id={`${tabListId}-tab-${idx}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`${tabListId}-panel-${idx}`}
              onClick={() => setActiveIndex(idx)}
              className={cn(
                'relative z-[1] min-h-8 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors duration-150',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                selected ? 'text-fg' : 'text-fg-muted hover:text-fg',
              )}
            >
              {tab.title}
            </button>
          );
        })}
      </SlidingTabList>
      <div
        id={`${tabListId}-panel-${safeIndex}`}
        role="tabpanel"
        aria-labelledby={`${tabListId}-tab-${safeIndex}`}
        className="min-w-0"
      >
        <A2uiNode key={`${current.key}:${safeIndex}`} id={current.child} scopePath={scopePath} depth={depth + 1} ctx={ctx} />
      </div>
    </div>
  );
}

function A2uiTextFieldNode({
  node,
  scopePath,
  ctx,
}: {
  node: A2uiComponentRecord;
  scopePath?: string;
  ctx: RenderContext;
}) {
  const inputId = useId();
  const valueProp = node.value !== undefined ? node.value : node.text;
  const bindingPath = resolveBindingTarget(valueProp, scopePath);
  const resolvedValue = resolveA2uiValue(valueProp, ctx.state.dataModel, scopePath);
  const [localFallback, setLocalFallback] = useState(() => asDisplayString(resolvedValue));

  const label = asDisplayString(resolveA2uiValue(node.label, ctx.state.dataModel, scopePath));
  const placeholder = asDisplayString(resolveA2uiValue(node.placeholder, ctx.state.dataModel, scopePath));
  const helperText = asDisplayString(resolveA2uiValue(node.helperText, ctx.state.dataModel, scopePath));
  const fieldDisabled = ctx.disabled || Boolean(resolveA2uiValue(node.disabled, ctx.state.dataModel, scopePath));

  const rawVariant = asDisplayString(
    resolveA2uiValue(node.variant ?? node.textFieldType, ctx.state.dataModel, scopePath),
  );
  const isMultiline =
    node.multiline === true || rawVariant === 'longText' || rawVariant === 'multiline';
  const rows = Math.max(2, Math.min(12, Math.round(asNumber(resolveA2uiValue(node.rows, ctx.state.dataModel, scopePath), 3))));

  const displayValue = bindingPath !== null ? asDisplayString(resolvedValue) : localFallback;

  const handleChange = (rawNext: string) => {
    if (bindingPath !== null) {
      const nextVal: A2uiJsonValue =
        rawVariant === 'number' && typeof resolvedValue === 'number' && rawNext.trim() !== '' && Number.isFinite(Number(rawNext))
          ? Number(rawNext)
          : rawNext;
      ctx.onDataChange(bindingPath, nextVal);
    } else {
      setLocalFallback(rawNext);
    }
  };

  let inputType: 'text' | 'number' | 'password' | 'email' | 'url' = 'text';
  if (rawVariant === 'number') inputType = 'number';
  else if (rawVariant === 'obscured' || rawVariant === 'password') inputType = 'password';
  else if (rawVariant === 'email') inputType = 'email';
  else if (rawVariant === 'url') inputType = 'url';

  const fieldClasses = cn(
    'w-full min-w-0 rounded-xl border border-edge bg-surface-panel px-3 py-2 text-sm text-fg placeholder:text-fg-subtle dark:bg-surface-inset/50',
    'transition-colors hover:border-edge-strong focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20',
    fieldDisabled && 'cursor-not-allowed opacity-60',
  );

  return (
    <div className="flex min-w-0 flex-col gap-1" data-a2ui-component="TextField">
      {label ? (
        <label htmlFor={inputId} className="text-xs font-medium text-fg-muted">
          {label}
        </label>
      ) : null}
      {isMultiline ? (
        <textarea
          id={inputId}
          rows={rows}
          value={displayValue}
          placeholder={placeholder || undefined}
          disabled={fieldDisabled}
          onChange={(event) => handleChange(event.target.value)}
          className={cn(fieldClasses, 'resize-y')}
        />
      ) : (
        <input
          id={inputId}
          type={inputType}
          value={displayValue}
          placeholder={placeholder || undefined}
          disabled={fieldDisabled}
          onChange={(event) => handleChange(event.target.value)}
          className={cn(fieldClasses, 'h-9')}
        />
      )}
      {helperText ? <span className="text-xs text-fg-subtle">{helperText}</span> : null}
    </div>
  );
}

function A2uiCheckBoxNode({
  node,
  scopePath,
  ctx,
}: {
  node: A2uiComponentRecord;
  scopePath?: string;
  ctx: RenderContext;
}) {
  const inputId = useId();
  const valueProp = node.value !== undefined ? node.value : node.checked;
  const bindingPath = resolveBindingTarget(valueProp, scopePath);
  const resolvedValue = resolveA2uiValue(valueProp, ctx.state.dataModel, scopePath);
  const [localFallback, setLocalFallback] = useState(() => Boolean(resolvedValue));

  const label = asDisplayString(resolveA2uiValue(node.label, ctx.state.dataModel, scopePath));
  const description = asDisplayString(resolveA2uiValue(node.description, ctx.state.dataModel, scopePath));
  const fieldDisabled = ctx.disabled || Boolean(resolveA2uiValue(node.disabled, ctx.state.dataModel, scopePath));
  const checked = bindingPath !== null ? Boolean(resolvedValue) : localFallback;

  const handleToggle = (nextChecked: boolean) => {
    if (bindingPath !== null) {
      ctx.onDataChange(bindingPath, nextChecked);
    } else {
      setLocalFallback(nextChecked);
    }
  };

  return (
    <label
      htmlFor={inputId}
      data-a2ui-component="CheckBox"
      className={cn(
        'flex min-w-0 items-start gap-2.5 rounded-xl px-2.5 py-2 -mx-2.5 text-sm text-fg transition-colors duration-150',
        fieldDisabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-surface-hover/50',
      )}
    >
      <input
        id={inputId}
        type="checkbox"
        checked={checked}
        disabled={fieldDisabled}
        onChange={(event) => handleToggle(event.target.checked)}
        className="ui-checkbox mt-0.5"
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="wrap-anywhere text-sm text-fg">{label}</span>
        {description ? <span className="wrap-anywhere text-xs text-fg-muted">{description}</span> : null}
      </span>
    </label>
  );
}

function A2uiChoicePickerNode({
  node,
  scopePath,
  ctx,
}: {
  node: A2uiComponentRecord;
  scopePath?: string;
  ctx: RenderContext;
}) {
  const controlId = useId();
  const valueProp = node.value !== undefined ? node.value : node.selections;
  const bindingPath = resolveBindingTarget(valueProp, scopePath);
  const resolvedValue = resolveA2uiValue(valueProp, ctx.state.dataModel, scopePath);
  const [localSingle, setLocalSingle] = useState<string>(() =>
    Array.isArray(resolvedValue)
      ? asDisplayString(resolvedValue[0])
      : asDisplayString(resolvedValue),
  );
  const [localMulti, setLocalMulti] = useState<string[]>(() =>
    Array.isArray(resolvedValue)
      ? resolvedValue.map(asDisplayString).filter(Boolean)
      : resolvedValue
        ? [asDisplayString(resolvedValue)]
        : [],
  );

  const label = asDisplayString(resolveA2uiValue(node.label, ctx.state.dataModel, scopePath));
  const placeholder =
    asDisplayString(resolveA2uiValue(node.placeholder, ctx.state.dataModel, scopePath)) ||
    (ctx.language === 'zh' ? '请选择' : 'Select an option');
  const fieldDisabled = ctx.disabled || Boolean(resolveA2uiValue(node.disabled, ctx.state.dataModel, scopePath));
  const options = parseChoiceOptions(node.options, ctx.state.dataModel, scopePath);

  const variant = asDisplayString(resolveA2uiValue(node.variant, ctx.state.dataModel, scopePath));
  const maxAllowed =
    node.maxAllowedSelections !== undefined
      ? asNumber(resolveA2uiValue(node.maxAllowedSelections, ctx.state.dataModel, scopePath), Number.POSITIVE_INFINITY)
      : undefined;

  const isMultiple =
    variant === 'multiple' ||
    variant === 'multipleSelection' ||
    node.multiple === true ||
    (maxAllowed !== undefined && maxAllowed > 1) ||
    (node.component === 'MultipleChoice' &&
      maxAllowed !== 1 &&
      variant !== 'single' &&
      variant !== 'mutuallyExclusive');

  if (!isMultiple) {
    const storesArray = Array.isArray(resolvedValue);
    const currentValue =
      bindingPath !== null
        ? storesArray
          ? asDisplayString(resolvedValue[0])
          : asDisplayString(resolvedValue)
        : localSingle;

    const handleSingleChange = (nextVal: string) => {
      if (bindingPath !== null) {
        ctx.onDataChange(bindingPath, storesArray ? (nextVal ? [nextVal] : []) : nextVal);
      } else {
        setLocalSingle(nextVal);
      }
    };

    const displayHint = asDisplayString(
      resolveA2uiValue(node.display ?? node.presentation, ctx.state.dataModel, scopePath),
    );
    const forceDropdown =
      variant === 'select' || variant === 'dropdown' || displayHint === 'select' || displayHint === 'dropdown';
    const useSegmented =
      !forceDropdown &&
      (variant === 'segmented' || displayHint === 'segmented') &&
      options.length >= 2 &&
      options.length <= 4 &&
      options.every((opt) => !opt.description);
    const useOptionCards = !forceDropdown && !useSegmented && options.length > 0 && options.length <= 4;

    if (useSegmented) {
      return (
        <fieldset className="flex min-w-0 flex-col gap-1.5" data-a2ui-component={node.component}>
          {label ? <legend className="text-xs font-medium text-fg-muted">{label}</legend> : null}
          <SlidingTabList
            role="radiogroup"
            aria-label={label || placeholder}
            indicatorClassName="rounded-lg bg-surface-panel shadow-surface dark:ring-1 dark:ring-edge-strong/40"
            className="flex w-full items-center gap-1 rounded-xl bg-surface-grouped p-1"
          >
            {options.map((opt, idx) => {
              const selected = currentValue === opt.value;
              const optDisabled = fieldDisabled || opt.disabled;
              return (
                <button
                  key={`${opt.value}:${idx}`}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-pressed={selected}
                  disabled={optDisabled}
                  onClick={() => handleSingleChange(opt.value)}
                  className={cn(
                    'relative z-[1] min-h-8 flex-1 rounded-lg px-3 py-1.5 text-center text-xs font-medium transition-colors duration-150',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                    selected ? 'text-fg' : 'text-fg-muted hover:text-fg',
                    optDisabled && 'pointer-events-none cursor-not-allowed opacity-55',
                  )}
                >
                  <span className="truncate">{opt.label}</span>
                </button>
              );
            })}
          </SlidingTabList>
        </fieldset>
      );
    }

    if (useOptionCards) {
      return (
        <fieldset className="flex min-w-0 flex-col gap-1.5" data-a2ui-component={node.component}>
          {label ? <legend className="text-xs font-medium text-fg-muted">{label}</legend> : null}
          <div role="radiogroup" aria-label={label || placeholder} className="flex flex-col gap-2">
            {options.map((opt, idx) => {
              const selected = currentValue === opt.value;
              const optDisabled = fieldDisabled || opt.disabled;
              return (
                <button
                  key={`${opt.value}:${idx}`}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={optDisabled}
                  onClick={() => handleSingleChange(opt.value)}
                  className={cn(
                    'group flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left text-sm',
                    'transition-[border-color,background-color,color,transform] duration-150 ease-out active:scale-[0.995]',
                    'motion-reduce:transition-none motion-reduce:active:scale-100',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-panel',
                    selected
                      ? 'border-accent/80 bg-accent-soft/85 text-accent-fg ring-1 ring-inset ring-accent/20'
                      : 'border-edge bg-surface-panel text-fg hover:border-edge-strong hover:bg-surface-hover/55',
                    optDisabled && 'pointer-events-none cursor-not-allowed opacity-55',
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className={cn('block wrap-anywhere font-medium leading-snug', selected ? 'text-accent-fg' : 'text-fg')}>
                      {opt.label}
                    </span>
                    {opt.description ? (
                      <span className="mt-0.5 block wrap-anywhere text-xs leading-snug text-fg-muted">
                        {opt.description}
                      </span>
                    ) : null}
                  </span>
                  <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center">
                    {selected ? (
                      <Check className="size-4 text-accent-fg" strokeWidth={2.25} />
                    ) : (
                      <span className="size-4 rounded-full border border-edge-strong/50 opacity-0 transition-opacity duration-150 group-hover:opacity-100 motion-reduce:transition-none" />
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>
      );
    }

    return (
      <div className="flex min-w-0 flex-col gap-1.5" data-a2ui-component={node.component}>
        {label ? (
          <label htmlFor={controlId} className="text-xs font-medium text-fg-muted">
            {label}
          </label>
        ) : null}
        <Select
          id={controlId}
          value={currentValue}
          disabled={fieldDisabled}
          placeholder={placeholder}
          aria-label={label || placeholder}
          triggerClassName="h-9 rounded-xl"
          onChange={(event) => handleSingleChange(event.target.value)}
        >
          {options.map((opt, idx) => (
            <SelectOption key={`${opt.value}:${idx}`} value={opt.value} disabled={opt.disabled}>
              {opt.label}
            </SelectOption>
          ))}
        </Select>
      </div>
    );
  }

  const currentValues: string[] =
    bindingPath !== null
      ? Array.isArray(resolvedValue)
        ? resolvedValue.map(asDisplayString).filter(Boolean)
        : resolvedValue
          ? [asDisplayString(resolvedValue)]
          : []
      : localMulti;

  const handleToggleMulti = (optionValue: string, checked: boolean) => {
    let next: string[];
    if (checked) {
      if (currentValues.includes(optionValue)) return;
      if (maxAllowed !== undefined && currentValues.length >= maxAllowed) return;
      next = [...currentValues, optionValue];
    } else {
      next = currentValues.filter((val) => val !== optionValue);
    }

    if (bindingPath !== null) {
      ctx.onDataChange(bindingPath, next);
    } else {
      setLocalMulti(next);
    }
  };

  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5" data-a2ui-component={node.component}>
      {label ? <legend className="mb-0.5 text-xs font-medium text-fg-muted">{label}</legend> : null}
      <div className="flex flex-wrap gap-2">
        {options.map((opt, idx) => {
          const selected = currentValues.includes(opt.value);
          const atLimit =
            !selected && maxAllowed !== undefined && currentValues.length >= maxAllowed;
          const optDisabled = fieldDisabled || opt.disabled || atLimit;
          return (
            <label
              key={`${opt.value}:${idx}`}
              className={cn(
                'inline-flex min-h-9 items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-medium',
                'transition-[border-color,background-color,color,transform] duration-150 active:scale-[0.98]',
                'motion-reduce:transition-none motion-reduce:active:scale-100',
                'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent has-[:focus-visible]:ring-offset-1 has-[:focus-visible]:ring-offset-surface-panel',
                selected
                  ? 'border-accent/70 bg-accent-soft/85 text-accent-fg ring-1 ring-inset ring-accent/20'
                  : 'border-edge bg-surface-panel text-fg hover:border-edge-strong hover:bg-surface-hover/55',
                optDisabled ? 'cursor-not-allowed opacity-55' : 'cursor-pointer',
              )}
            >
              <input
                type="checkbox"
                checked={selected}
                disabled={optDisabled}
                onChange={(event) => handleToggleMulti(opt.value, event.target.checked)}
                className="sr-only"
              />
              <span
                aria-hidden="true"
                className={cn(
                  'flex size-3.5 shrink-0 items-center justify-center rounded-sm transition-colors duration-150',
                  selected ? 'text-accent-fg' : 'border border-edge-strong/60 bg-surface-grouped',
                )}
              >
                {selected ? <Check className="size-3.5" strokeWidth={2.5} /> : null}
              </span>
              <span className="wrap-anywhere">{opt.label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function A2uiDateTimeInputNode({
  node,
  scopePath,
  ctx,
}: {
  node: A2uiComponentRecord;
  scopePath?: string;
  ctx: RenderContext;
}) {
  const inputId = useId();
  const bindingPath = resolveBindingTarget(node.value, scopePath);
  const resolvedValue = resolveA2uiValue(node.value, ctx.state.dataModel, scopePath);
  const [localFallback, setLocalFallback] = useState(() => asDisplayString(resolvedValue));

  const label = asDisplayString(resolveA2uiValue(node.label, ctx.state.dataModel, scopePath));
  const fieldDisabled = ctx.disabled || Boolean(resolveA2uiValue(node.disabled, ctx.state.dataModel, scopePath));
  const enableDate = node.enableDate !== false;
  const enableTime = node.enableTime === true;
  const min = asDisplayString(resolveA2uiValue(node.min, ctx.state.dataModel, scopePath)) || undefined;
  const max = asDisplayString(resolveA2uiValue(node.max, ctx.state.dataModel, scopePath)) || undefined;

  const inputType =
    enableDate && enableTime ? 'datetime-local' : enableTime && !enableDate ? 'time' : 'date';
  const displayValue = bindingPath !== null ? asDisplayString(resolvedValue) : localFallback;

  const handleChange = (nextVal: string) => {
    if (bindingPath !== null) {
      ctx.onDataChange(bindingPath, nextVal);
    } else {
      setLocalFallback(nextVal);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-1" data-a2ui-component="DateTimeInput">
      {label ? (
        <label htmlFor={inputId} className="text-xs font-medium text-fg-muted">
          {label}
        </label>
      ) : null}
      <input
        id={inputId}
        type={inputType}
        value={displayValue}
        min={min}
        max={max}
        disabled={fieldDisabled}
        onChange={(event) => handleChange(event.target.value)}
        className={cn(
          'h-9 w-full min-w-0 rounded-xl border border-edge bg-surface-panel px-3 text-sm text-fg [color-scheme:light] dark:bg-surface-inset/50 dark:[color-scheme:dark]',
          'transition-colors hover:border-edge-strong focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20',
          fieldDisabled && 'cursor-not-allowed opacity-60',
        )}
      />
    </div>
  );
}

function A2uiSliderNode({
  node,
  scopePath,
  ctx,
}: {
  node: A2uiComponentRecord;
  scopePath?: string;
  ctx: RenderContext;
}) {
  const inputId = useId();
  const bindingPath = resolveBindingTarget(node.value, scopePath);
  const resolvedValue = resolveA2uiValue(node.value, ctx.state.dataModel, scopePath);
  const min = asNumber(resolveA2uiValue(node.min ?? node.minValue, ctx.state.dataModel, scopePath), 0);
  const max = asNumber(resolveA2uiValue(node.max ?? node.maxValue, ctx.state.dataModel, scopePath), 100);
  const step = asNumber(resolveA2uiValue(node.step, ctx.state.dataModel, scopePath), 1);
  const [localFallback, setLocalFallback] = useState(() => asNumber(resolvedValue, min));

  const label = asDisplayString(resolveA2uiValue(node.label, ctx.state.dataModel, scopePath));
  const unit = asDisplayString(resolveA2uiValue(node.unit, ctx.state.dataModel, scopePath));
  const fieldDisabled = ctx.disabled || Boolean(resolveA2uiValue(node.disabled, ctx.state.dataModel, scopePath));
  const numericValue = bindingPath !== null ? asNumber(resolvedValue, min) : localFallback;

  const handleChange = (nextVal: number) => {
    if (bindingPath !== null) {
      ctx.onDataChange(bindingPath, nextVal);
    } else {
      setLocalFallback(nextVal);
    }
  };

  const percent =
    max > min ? Math.max(0, Math.min(100, ((numericValue - min) / (max - min)) * 100)) : 0;

  return (
    <div className="flex min-w-0 flex-col gap-2" data-a2ui-component="Slider">
      <div className="flex items-center justify-between gap-2 text-xs">
        {label ? (
          <label htmlFor={inputId} className="font-medium text-fg-muted">
            {label}
          </label>
        ) : (
          <span />
        )}
        <span className="rounded-md bg-surface-grouped px-2 py-0.5 font-medium tabular-nums text-fg">
          {numericValue}
          {unit ? ` ${unit}` : ''}
        </span>
      </div>
      <div
        className={cn(
          'group relative flex h-5 w-full items-center',
          fieldDisabled && 'opacity-55',
        )}
      >
        <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-surface-inset">
          <div
            className="h-full rounded-full bg-accent transition-[width] duration-75 motion-reduce:transition-none"
            style={{ width: `${percent}%` }}
          />
        </div>
        <span
          aria-hidden="true"
          style={{ left: `calc(${percent}% - 8px)` }}
          className={cn(
            'pointer-events-none absolute top-1/2 size-4 -translate-y-1/2 rounded-full border-2 border-accent bg-surface-panel shadow-surface',
            'transition-transform duration-150 group-hover:scale-110 motion-reduce:transition-none motion-reduce:group-hover:scale-100',
            'group-has-[:focus-visible]:ring-2 group-has-[:focus-visible]:ring-accent group-has-[:focus-visible]:ring-offset-2 group-has-[:focus-visible]:ring-offset-surface-panel',
          )}
        />
        <input
          id={inputId}
          type="range"
          min={min}
          max={max}
          step={step}
          value={numericValue}
          disabled={fieldDisabled}
          onChange={(event) => handleChange(Number(event.target.value))}
          className={cn(
            'absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0',
            fieldDisabled && 'cursor-not-allowed',
          )}
        />
      </div>
    </div>
  );
}

function renderTextNode(
  node: A2uiComponentRecord,
  scopePath: string | undefined,
  ctx: RenderContext,
) {
  const rawText = asDisplayString(resolveA2uiValue(node.text, ctx.state.dataModel, scopePath));
  const variant = asDisplayString(
    resolveA2uiValue(node.variant ?? node.usageHint, ctx.state.dataModel, scopePath),
  );

  const allowMarkdownHeading = !variant || variant === 'body';

  if (variant === 'h1' || (allowMarkdownHeading && rawText.startsWith('# '))) {
    return (
      <h1 className="wrap-anywhere text-lg font-semibold tracking-tight text-fg">
        {rawText.replace(/^# /, '')}
      </h1>
    );
  }
  if (variant === 'h2' || (allowMarkdownHeading && rawText.startsWith('## '))) {
    return (
      <h2 className="wrap-anywhere text-base font-semibold tracking-tight text-fg">
        {rawText.replace(/^## /, '')}
      </h2>
    );
  }
  if (variant === 'h3' || (allowMarkdownHeading && rawText.startsWith('### '))) {
    return (
      <h3 className="wrap-anywhere text-base font-semibold text-fg">
        {rawText.replace(/^### /, '')}
      </h3>
    );
  }
  if (variant === 'h4' || (allowMarkdownHeading && rawText.startsWith('#### '))) {
    return (
      <h4 className="wrap-anywhere text-base font-semibold text-fg">
        {rawText.replace(/^#### /, '')}
      </h4>
    );
  }
  if (variant === 'h5' || (allowMarkdownHeading && rawText.startsWith('##### '))) {
    return (
      <h5 className="wrap-anywhere text-sm font-semibold text-fg">
        {rawText.replace(/^##### /, '')}
      </h5>
    );
  }
  if (variant === 'code') {
    return (
      <code className="wrap-anywhere rounded-md border border-edge bg-surface-inset px-1.5 py-0.5 font-mono text-xs text-fg">
        {rawText}
      </code>
    );
  }
  if (variant === 'caption') {
    return <span className="wrap-anywhere text-xs text-fg-muted">{rawText}</span>;
  }
  if (variant === 'muted') {
    return <span className="wrap-anywhere text-sm text-fg-muted">{rawText}</span>;
  }
  return <span className="wrap-anywhere text-sm text-fg">{rawText}</span>;
}

function renderButtonNode(
  node: A2uiComponentRecord,
  scopePath: string | undefined,
  depth: number,
  ctx: RenderContext,
) {
  const variantRaw = asDisplayString(resolveA2uiValue(node.variant, ctx.state.dataModel, scopePath));

  let actionName = '';
  let contextSpec: unknown;
  if (isA2uiPlainObject(node.action)) {
    if (isA2uiPlainObject(node.action.event) && typeof node.action.event.name === 'string') {
      actionName = node.action.event.name;
      contextSpec = node.action.event.context;
    } else if (typeof node.action.name === 'string') {
      actionName = node.action.name;
      contextSpec = node.action.context;
    }
  }

  const descriptor = actionName ? ctx.actionDescriptors?.[actionName] : undefined;
  const isHostEffect = descriptor?.kind === 'host_effect';
  const isPendingThis = Boolean(ctx.pendingComponentId && ctx.pendingComponentId === node.id);
  const isSelectedThis = Boolean(ctx.selectedComponentId && ctx.selectedComponentId === node.id);
  const isFrozenSurface = ctx.surfaceStatus !== undefined && ctx.surfaceStatus !== 'active';
  const canRunWhileFrozen =
    isHostEffect
    && (ctx.surfaceStatus === 'submitted'
      || (ctx.surfaceStatus === 'closed' && ctx.closeReason === 'superseded'));

  const lockedForButton = canRunWhileFrozen
    ? Boolean(ctx.pendingComponentId)
    : ctx.disabled || isFrozenSurface || Boolean(ctx.pendingComponentId);

  const buttonDisabled =
    lockedForButton || Boolean(resolveA2uiValue(node.disabled, ctx.state.dataModel, scopePath));

  let variant: ButtonVariant = 'secondary';
  let extraClass = '';
  if (isSelectedThis) {
    variant = 'secondary';
    extraClass = 'border-accent/60 bg-accent-soft text-accent-fg opacity-100';
  } else if (variantRaw === 'primary' || node.primary === true) {
    variant = 'primary';
  } else if (variantRaw === 'borderless' || variantRaw === 'ghost') {
    variant = 'ghost';
    extraClass = 'text-accent-fg';
  } else if (variantRaw === 'danger') {
    variant = 'secondary';
    extraClass = 'border-danger/35 bg-danger-soft text-danger-fg hover:bg-danger-soft/80';
  }

  const labelFallback = asDisplayString(
    resolveA2uiValue(node.label ?? node.text, ctx.state.dataModel, scopePath),
  );
  const child = typeof node.child === 'string' ? ctx.state.components.get(node.child) : undefined;
  const textLabel = child?.component === 'Text'
    ? asDisplayString(resolveA2uiValue(child.text, ctx.state.dataModel, scopePath))
    : undefined;

  const fullWidth = Boolean(resolveA2uiValue(node.fullWidth, ctx.state.dataModel, scopePath));

  return (
    <Button
      variant={variant}
      disabled={buttonDisabled || !actionName}
      className={cn(
        'min-h-10 shrink-0 gap-1.5 shadow-none sm:shadow-none',
        fullWidth && 'w-full',
        extraClass,
      )}
      data-a2ui-component="Button"
      data-a2ui-action={actionName || undefined}
      data-a2ui-submitting={isPendingThis ? 'true' : undefined}
      data-a2ui-selected={isSelectedThis ? 'true' : undefined}
      onClick={() => {
        if (!actionName || buttonDisabled) return;
        const context = resolveA2uiActionContext(contextSpec, ctx.state.dataModel, scopePath);
        ctx.onAction({
          name: actionName,
          sourceComponentId: node.id,
          context,
        });
      }}
    >
      {isPendingThis ? (
        <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
      ) : isSelectedThis ? (
        <Check className="size-3.5 shrink-0" aria-hidden="true" />
      ) : null}
      {textLabel ?? (typeof node.child === 'string' && node.child.length > 0 ? (
        <A2uiNode id={node.child} scopePath={scopePath} depth={depth + 1} ctx={ctx} />
      ) : (
        labelFallback
      ))}
    </Button>
  );
}

function A2uiNode({ id, scopePath, depth, ctx }: A2uiNodeProps) {
  if (depth > MAX_RENDER_DEPTH) return null;
  const node = ctx.state.components.get(id);
  if (!node) return null;

  switch (node.component) {
    case 'Column': {
      const children = extractExplicitChildren(node);
      return (
        <div
          className={cn(
            'flex min-w-0 flex-1 flex-col',
            gapClass(node.gap ?? node.spacing, 'gap-2.5'),
            alignClass(node.alignment ?? node.align),
            justifyClass(node.distribution ?? node.justify),
          )}
          data-a2ui-component="Column"
        >
          {children.map((childId, idx) => (
            <A2uiNode
              key={`${id}:${childId}:${idx}`}
              id={childId}
              scopePath={scopePath}
              depth={depth + 1}
              ctx={ctx}
            />
          ))}
        </div>
      );
    }

    case 'Row': {
      const children = extractExplicitChildren(node);
      const childNodes = children.map((childId) => ctx.state.components.get(childId));
      const allCards =
        children.length >= 2 &&
        children.length <= 3 &&
        childNodes.every((childNode) => childNode?.component === 'Card');
      const allMetrics =
        children.length >= 2 &&
        children.length <= 4 &&
        childNodes.every((childNode) => childNode?.component === 'XopcMetric');

      if (allCards) {
        return (
          <div
            className={cn(
              'grid min-w-0 grid-cols-1 items-stretch',
              children.length === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-3',
              gapClass(node.gap ?? node.spacing, 'gap-3'),
            )}
            data-a2ui-component="Row"
          >
            {children.map((childId, idx) => (
              <A2uiNode
                key={`${id}:${childId}:${idx}`}
                id={childId}
                scopePath={scopePath}
                depth={depth + 1}
                ctx={ctx}
              />
            ))}
          </div>
        );
      }

      if (allMetrics) {
        return (
          <div
            className={cn(
              'grid min-w-0 grid-cols-2 items-stretch',
              children.length === 3
                ? 'sm:grid-cols-3'
                : children.length === 4
                  ? 'sm:grid-cols-4'
                  : 'sm:grid-cols-2',
              gapClass(node.gap ?? node.spacing, 'gap-2.5'),
            )}
            data-a2ui-component="Row"
          >
            {children.map((childId, idx) => (
              <A2uiNode
                key={`${id}:${childId}:${idx}`}
                id={childId}
                scopePath={scopePath}
                depth={depth + 1}
                ctx={ctx}
              />
            ))}
          </div>
        );
      }

      return (
        <div
          className={cn(
            'flex min-w-0 items-center',
            node.wrap === false ? 'flex-nowrap' : 'flex-wrap',
            gapClass(node.gap ?? node.spacing, 'gap-2.5'),
            alignClass(node.alignment ?? node.align),
            justifyClass(node.distribution ?? node.justify),
          )}
          data-a2ui-component="Row"
        >
          {children.map((childId, idx) => (
            <A2uiNode
              key={`${id}:${childId}:${idx}`}
              id={childId}
              scopePath={scopePath}
              depth={depth + 1}
              ctx={ctx}
            />
          ))}
        </div>
      );
    }

    case 'Card': {
      const children = extractExplicitChildren(node);
      const title = asDisplayString(resolveA2uiValue(node.title, ctx.state.dataModel, scopePath));
      const subtitle = asDisplayString(resolveA2uiValue(node.subtitle, ctx.state.dataModel, scopePath));
      const rawBadge = resolveA2uiValue(node.badge, ctx.state.dataModel, scopePath);
      const badgeLabel = isA2uiPlainObject(rawBadge)
        ? asDisplayString(rawBadge.label ?? rawBadge.text)
        : asDisplayString(rawBadge);
      const badgeToneRaw = isA2uiPlainObject(rawBadge)
        ? asDisplayString(rawBadge.tone ?? rawBadge.variant) || 'neutral'
        : 'accent';
      const badgeToneClass = Object.hasOwn(TONE_BADGE_CLASS, badgeToneRaw)
        ? TONE_BADGE_CLASS[badgeToneRaw]
        : TONE_BADGE_CLASS.neutral;
      const highlighted =
        Boolean(resolveA2uiValue(node.highlighted, ctx.state.dataModel, scopePath)) ||
        asDisplayString(resolveA2uiValue(node.variant, ctx.state.dataModel, scopePath)) === 'highlighted';
      const lastChildId = children.length > 1 ? children[children.length - 1] : undefined;
      const lastChildNode = lastChildId ? ctx.state.components.get(lastChildId) : undefined;
      const pinLastActionBottom =
        lastChildNode?.component === 'Button' ||
        (lastChildNode?.component === 'Row' &&
          extractExplicitChildren(lastChildNode).every(
            (cid) => ctx.state.components.get(cid)?.component === 'Button',
          ));

      return (
        <div
          className={cn(
            'flex h-full min-w-0 flex-col gap-2.5 rounded-xl border p-4 transition-colors',
            highlighted
              ? 'border-accent/45 bg-accent-soft/20 ring-1 ring-inset ring-accent/15'
              : 'border-edge-subtle bg-surface-grouped',
          )}
          data-a2ui-component="Card"
          data-a2ui-highlighted={highlighted ? 'true' : undefined}
        >
          {title || subtitle || badgeLabel ? (
            <div className="flex flex-col gap-0.5">
              {title || badgeLabel ? (
                <div className="flex items-start justify-between gap-2">
                  {title ? (
                    <h4 className="min-w-0 flex-1 wrap-anywhere text-sm font-semibold tracking-tight text-fg">
                      {title}
                    </h4>
                  ) : (
                    <span />
                  )}
                  {badgeLabel ? (
                    <span
                      className={cn(
                        'inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium leading-none',
                        badgeToneClass,
                      )}
                    >
                      {badgeLabel}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {subtitle ? <p className="wrap-anywhere text-xs leading-relaxed text-fg-muted">{subtitle}</p> : null}
            </div>
          ) : null}
          {children.map((childId, idx) => {
            const isPinnedFooter = pinLastActionBottom && idx === children.length - 1;
            const rendered = (
              <A2uiNode
                key={`${id}:${childId}:${idx}`}
                id={childId}
                scopePath={scopePath}
                depth={depth + 1}
                ctx={ctx}
              />
            );
            return isPinnedFooter ? (
              <div
                key={`${id}:${childId}:${idx}:footer`}
                className={cn(
                  'mt-auto pt-1.5',
                  lastChildNode?.component === 'Button' && '[&>button]:w-full',
                )}
              >
                {rendered}
              </div>
            ) : (
              rendered
            );
          })}
        </div>
      );
    }

    case 'Tabs':
      return <A2uiTabsNode node={node} scopePath={scopePath} depth={depth} ctx={ctx} />;

    case 'Divider': {
      const isVertical = node.axis === 'vertical';
      return isVertical ? (
        <div role="separator" aria-orientation="vertical" className="w-px self-stretch bg-edge" />
      ) : (
        <hr className="my-0.5 border-edge" />
      );
    }

    case 'List': {
      const isHorizontal = node.direction === 'horizontal';
      const listClass = cn(
        'flex min-w-0',
        isHorizontal ? 'flex-row flex-wrap' : 'flex-col',
        gapClass(node.gap ?? node.spacing, 'gap-2'),
      );

      if (isA2uiPlainObject(node.children) && isA2uiPlainObject(node.children.template)) {
        const templateComponentId =
          typeof node.children.template.componentId === 'string'
            ? node.children.template.componentId
            : '';
        const dataBinding =
          typeof node.children.template.dataBinding === 'string'
            ? node.children.template.dataBinding
            : '';
        if (!templateComponentId || !dataBinding) return null;

        const targetPath = resolvePointerWithScope(dataBinding, scopePath);
        const collection = resolveA2uiValue({ '@path': targetPath }, ctx.state.dataModel);
        const itemScopes: string[] = [];
        if (Array.isArray(collection)) {
          const limit = Math.min(collection.length, MAX_LIST_TEMPLATE_ITEMS);
          for (let i = 0; i < limit; i += 1) {
            itemScopes.push(`${targetPath === '/' ? '' : targetPath}/${i}`);
          }
        } else if (isA2uiPlainObject(collection)) {
          for (const key of Object.keys(collection)) {
            if (itemScopes.length >= MAX_LIST_TEMPLATE_ITEMS) break;
            itemScopes.push(
              `${targetPath === '/' ? '' : targetPath}/${escapeJsonPointerSegment(key)}`,
            );
          }
        }

        return (
          <div className={listClass} data-a2ui-component="List">
            {itemScopes.map((itemScope) => (
              <A2uiNode
                key={`${id}:${itemScope}`}
                id={templateComponentId}
                scopePath={itemScope}
                depth={depth + 1}
                ctx={ctx}
              />
            ))}
          </div>
        );
      }

      const explicit = extractExplicitChildren(node);
      return (
        <div className={listClass} data-a2ui-component="List">
          {explicit.map((childId, idx) => (
            <A2uiNode
              key={`${id}:${childId}:${idx}`}
              id={childId}
              scopePath={scopePath}
              depth={depth + 1}
              ctx={ctx}
            />
          ))}
        </div>
      );
    }

    case 'Text':
      return renderTextNode(node, scopePath, ctx);

    case 'Image': {
      const url = asDisplayString(
        resolveA2uiValue(node.url ?? node.src, ctx.state.dataModel, scopePath),
      );
      const alt = asDisplayString(
        resolveA2uiValue(node.alt ?? node.description, ctx.state.dataModel, scopePath),
      );
      if (!isSafeImageUrl(url)) {
        return (
          <div
            data-a2ui-component="Image"
            data-a2ui-blocked-url="true"
            className="flex items-center gap-2 rounded-lg border border-dashed border-edge bg-surface-inset px-3 py-2 text-xs text-fg-muted"
          >
            <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {ctx.language === 'zh' ? '图片地址不受支持，已阻止加载' : 'Image blocked: unsupported URL scheme'}
            </span>
          </div>
        );
      }

      const fit = asDisplayString(resolveA2uiValue(node.fit, ctx.state.dataModel, scopePath));
      const usageHint = asDisplayString(
        resolveA2uiValue(node.usageHint ?? node.variant, ctx.state.dataModel, scopePath),
      );
      const fitClass =
        fit === 'contain'
          ? 'object-contain'
          : fit === 'fill'
            ? 'object-fill'
            : fit === 'scale-down'
              ? 'object-scale-down'
              : 'object-cover';
      const sizeClass =
        usageHint === 'avatar'
          ? 'size-10 rounded-full'
          : usageHint === 'icon'
            ? 'size-6 rounded'
            : usageHint === 'thumbnail'
              ? 'h-20 w-28 rounded-lg'
              : 'max-h-64 w-full rounded-lg';

      return (
        <img
          src={url.trim()}
          alt={alt}
          loading="lazy"
          referrerPolicy="no-referrer"
          data-a2ui-component="Image"
          className={cn('border border-edge bg-surface-inset', fitClass, sizeClass)}
        />
      );
    }

    case 'Icon': {
      const rawName = asDisplayString(
        resolveA2uiValue(node.name ?? node.icon, ctx.state.dataModel, scopePath),
      );
      const normalizedName = normalizeIconName(rawName);
      const IconComponent = Object.hasOwn(SAFE_ICON_ALLOWLIST, normalizedName)
        ? SAFE_ICON_ALLOWLIST[normalizedName]
        : undefined;
      if (!IconComponent) return null;
      const sizeRaw = asDisplayString(resolveA2uiValue(node.size, ctx.state.dataModel, scopePath));
      const sizeClass = sizeRaw === 'sm' ? 'size-3.5' : sizeRaw === 'lg' ? 'size-5' : 'size-4';
      return (
        <IconComponent
          data-a2ui-component="Icon"
          className={cn('shrink-0 text-fg-muted', sizeClass)}
          aria-hidden="true"
        />
      );
    }

    case 'XopcBadge': {
      const label = asDisplayString(
        resolveA2uiValue(node.label ?? node.text, ctx.state.dataModel, scopePath),
      );
      const tone =
        asDisplayString(resolveA2uiValue(node.tone ?? node.variant, ctx.state.dataModel, scopePath)) ||
        'neutral';
      const toneClass = Object.hasOwn(TONE_BADGE_CLASS, tone)
        ? TONE_BADGE_CLASS[tone]
        : TONE_BADGE_CLASS.neutral;
      return (
        <span
          data-a2ui-component="XopcBadge"
          className={cn(
            'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium',
            toneClass,
          )}
        >
          {label}
        </span>
      );
    }

    case 'XopcMetric': {
      const label = asDisplayString(resolveA2uiValue(node.label, ctx.state.dataModel, scopePath));
      const value = asDisplayString(resolveA2uiValue(node.value, ctx.state.dataModel, scopePath));
      const unit = asDisplayString(resolveA2uiValue(node.unit, ctx.state.dataModel, scopePath));
      const delta = asDisplayString(resolveA2uiValue(node.delta, ctx.state.dataModel, scopePath));
      const trend = asDisplayString(resolveA2uiValue(node.trend, ctx.state.dataModel, scopePath));
      const caption = asDisplayString(resolveA2uiValue(node.caption, ctx.state.dataModel, scopePath));

      return (
        <div
          data-a2ui-component="XopcMetric"
          className="flex h-full min-w-0 flex-1 flex-col justify-between gap-1.5 rounded-xl border border-edge-subtle bg-surface-grouped px-3.5 py-3"
        >
          {label ? <span className="truncate text-xs font-medium text-fg-subtle">{label}</span> : null}
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="text-2xl font-semibold tracking-tight tabular-nums text-fg">{value}</span>
            {unit ? <span className="text-xs text-fg-muted">{unit}</span> : null}
            {delta ? (
              <span
                className={cn(
                  'inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-medium tabular-nums',
                  trend === 'up'
                    ? 'bg-success-soft text-success-fg'
                    : trend === 'down'
                      ? 'bg-danger-soft text-danger-fg'
                      : 'bg-surface-inset text-fg-muted',
                )}
              >
                {trend === 'up' ? <TrendingUp className="size-3" aria-hidden="true" /> : null}
                {trend === 'down' ? <TrendingDown className="size-3" aria-hidden="true" /> : null}
                {delta}
              </span>
            ) : null}
          </div>
          {caption ? <span className="text-xs leading-snug text-fg-subtle">{caption}</span> : null}
        </div>
      );
    }

    case 'XopcProgress': {
      const label = asDisplayString(resolveA2uiValue(node.label, ctx.state.dataModel, scopePath));
      const caption = asDisplayString(resolveA2uiValue(node.caption, ctx.state.dataModel, scopePath));
      const max = Math.max(1, asNumber(resolveA2uiValue(node.max, ctx.state.dataModel, scopePath), 100));
      const rawVal = asNumber(resolveA2uiValue(node.value, ctx.state.dataModel, scopePath), 0);
      const clamped = Math.max(0, Math.min(max, rawVal));
      const percent = Math.round((clamped / max) * 100);
      const tone =
        asDisplayString(resolveA2uiValue(node.tone ?? node.variant, ctx.state.dataModel, scopePath)) ||
        'accent';
      const progressToneClass = Object.hasOwn(TONE_PROGRESS_CLASS, tone)
        ? TONE_PROGRESS_CLASS[tone]
        : TONE_PROGRESS_CLASS.accent;
      const showPercent = node.showPercent !== false;

      return (
        <div className="flex min-w-0 flex-col gap-1" data-a2ui-component="XopcProgress">
          {label || showPercent ? (
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate font-medium text-fg-muted">{label}</span>
              {showPercent ? <span className="tabular-nums text-fg-muted">{percent}%</span> : null}
            </div>
          ) : null}
          <div
            role="progressbar"
            aria-label={label || undefined}
            aria-valuemin={0}
            aria-valuemax={max}
            aria-valuenow={clamped}
            className="h-1.5 w-full overflow-hidden rounded-full bg-surface-inset"
          >
            <div
              className={cn(
                'h-full rounded-full transition-[width] duration-200 motion-reduce:transition-none',
                progressToneClass,
              )}
              style={{ width: `${percent}%` }}
            />
          </div>
          {caption ? <span className="text-xs text-fg-subtle">{caption}</span> : null}
        </div>
      );
    }

    case 'XopcResourceChip': {
      const resolvedLocatorRaw = isA2uiPlainObject(node.locator)
        ? resolveA2uiValue(node.locator, ctx.state.dataModel, scopePath)
        : {
            kind: resolveA2uiValue(node.resourceKind ?? node.kind, ctx.state.dataModel, scopePath),
            id: resolveA2uiValue(node.resourceId ?? node.targetId, ctx.state.dataModel, scopePath),
            ...(node.runId !== undefined
              ? { runId: resolveA2uiValue(node.runId, ctx.state.dataModel, scopePath) }
              : {}),
            ...(node.taskView !== undefined
              ? { taskView: resolveA2uiValue(node.taskView, ctx.state.dataModel, scopePath) }
              : {}),
          };

      const parsedLocator = HostEffectProductLocatorSchema.safeParse(resolvedLocatorRaw);
      const label =
        asDisplayString(
          resolveA2uiValue(node.label ?? node.title, ctx.state.dataModel, scopePath),
        ) || (parsedLocator.success ? parsedLocator.data.id : '');

      return (
        <button
          type="button"
          disabled={!parsedLocator.success}
          data-a2ui-component="XopcResourceChip"
          onClick={() => {
            if (!parsedLocator.success) return;
            ctx.onHostEffect({
              kind: 'open_product',
              locator: parsedLocator.data,
            });
          }}
          className={cn(
            'inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-lg border border-edge bg-surface-inset px-2.5 py-1 text-xs font-medium text-accent-fg transition-colors',
            'hover:border-edge-strong hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
            !parsedLocator.success && 'cursor-not-allowed opacity-50',
          )}
        >
          <span className="truncate">{label}</span>
          <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
        </button>
      );
    }

    case 'XopcKeyValue': {
      const resolvedItems = resolveA2uiValue(node.items ?? node.rows, ctx.state.dataModel, scopePath);
      const rawItems = Array.isArray(resolvedItems) ? resolvedItems : [];
      const items: Array<{ label: string; value: string; tone: string; mono: boolean }> = [];
      for (const raw of rawItems) {
        if (!isA2uiPlainObject(raw)) continue;
        const label = asDisplayString(
          resolveA2uiValue(raw.label ?? raw.key ?? raw.name, ctx.state.dataModel, scopePath),
        );
        const value = asDisplayString(
          resolveA2uiValue(raw.value ?? raw.text, ctx.state.dataModel, scopePath),
        );
        if (!label && !value) continue;
        const tone =
          asDisplayString(resolveA2uiValue(raw.tone, ctx.state.dataModel, scopePath)) || 'neutral';
        const mono = Boolean(resolveA2uiValue(raw.mono, ctx.state.dataModel, scopePath));
        items.push({ label, value, tone, mono });
      }
      if (items.length === 0) return null;

      const layout = asDisplayString(resolveA2uiValue(node.layout, ctx.state.dataModel, scopePath));
      const stacked = layout === 'stacked';
      const variant = asDisplayString(resolveA2uiValue(node.variant, ctx.state.dataModel, scopePath));
      const plain = variant === 'plain';

      const valueToneClass = (tone: string): string => {
        if (tone === 'accent' || tone === 'info') return 'text-accent-fg';
        if (tone === 'success') return 'text-success-fg';
        if (tone === 'warning') return 'text-warning-fg';
        if (tone === 'danger') return 'text-danger-fg';
        return 'text-fg';
      };

      return (
        <dl
          data-a2ui-component="XopcKeyValue"
          className={cn(
            'm-0 flex min-w-0 flex-col divide-y divide-edge-subtle',
            !plain && 'rounded-xl border border-edge-subtle bg-surface-panel/75 px-3.5',
          )}
        >
          {items.map((item, idx) => (
            <div
              key={`${item.label}:${idx}`}
              className={cn(
                'flex min-w-0 py-2 text-xs',
                stacked ? 'flex-col gap-0.5' : 'items-baseline justify-between gap-3',
              )}
            >
              <dt className="shrink-0 text-fg-subtle">{item.label}</dt>
              <dd
                className={cn(
                  'm-0 min-w-0 wrap-anywhere font-medium tabular-nums',
                  !stacked && 'text-right',
                  item.mono && 'font-mono text-[11px]',
                  valueToneClass(item.tone),
                )}
              >
                {item.value}
              </dd>
            </div>
          ))}
        </dl>
      );
    }

    case 'XopcStepList': {
      const resolvedSteps = resolveA2uiValue(node.steps ?? node.items, ctx.state.dataModel, scopePath);
      const rawSteps = Array.isArray(resolvedSteps) ? resolvedSteps : [];
      const steps: Array<{ label: string; detail?: string; status: string }> = [];
      for (const raw of rawSteps) {
        if (typeof raw === 'string' && raw.trim()) {
          steps.push({ label: raw.trim(), status: 'pending' });
          continue;
        }
        if (!isA2uiPlainObject(raw)) continue;
        const label = asDisplayString(
          resolveA2uiValue(raw.label ?? raw.title ?? raw.text, ctx.state.dataModel, scopePath),
        );
        if (!label) continue;
        const detail = asDisplayString(
          resolveA2uiValue(raw.detail ?? raw.description ?? raw.caption, ctx.state.dataModel, scopePath),
        );
        const status =
          asDisplayString(resolveA2uiValue(raw.status ?? raw.state, ctx.state.dataModel, scopePath)) ||
          'pending';
        steps.push({ label, ...(detail ? { detail } : {}), status });
      }
      if (steps.length === 0) return null;

      return (
        <ol
          data-a2ui-component="XopcStepList"
          className="m-0 flex min-w-0 list-none flex-col gap-2 p-0"
        >
          {steps.map((step, idx) => {
            const isDone = step.status === 'done' || step.status === 'completed';
            const isRunning = step.status === 'running' || step.status === 'in_progress' || step.status === 'active';
            const isFailed = step.status === 'failed' || step.status === 'error';
            const isSkipped = step.status === 'skipped';
            return (
              <li
                key={`${step.label}:${idx}`}
                data-a2ui-step-status={step.status}
                className="flex min-w-0 items-start gap-2.5 text-xs"
              >
                <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
                  {isDone ? (
                    <CheckCircle2 className="size-4 text-success-fg" />
                  ) : isRunning ? (
                    <Loader2 className="size-3.5 animate-spin text-accent-fg motion-reduce:animate-none" />
                  ) : isFailed ? (
                    <XCircle className="size-4 text-danger-fg" />
                  ) : isSkipped ? (
                    <Minus className="size-3.5 text-fg-disabled" />
                  ) : (
                    <span className="size-2 rounded-full border border-edge-strong bg-surface-panel" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      'block wrap-anywhere leading-snug',
                      isRunning
                        ? 'font-medium text-fg'
                        : isDone
                          ? 'text-fg-muted'
                          : isFailed
                            ? 'font-medium text-danger-fg'
                            : isSkipped
                              ? 'text-fg-disabled line-through'
                              : 'text-fg-subtle',
                    )}
                  >
                    {step.label}
                  </span>
                  {step.detail ? (
                    <span className="mt-0.5 block wrap-anywhere text-[11px] leading-snug text-fg-subtle">
                      {step.detail}
                    </span>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ol>
      );
    }

    case 'XopcChart':
      return (
        <A2uiXopcChartNode
          node={node}
          dataModel={ctx.state.dataModel}
          scopePath={scopePath}
          language={ctx.language}
        />
      );

    case 'TextField':
      return <A2uiTextFieldNode node={node} scopePath={scopePath} ctx={ctx} />;

    case 'CheckBox':
      return <A2uiCheckBoxNode node={node} scopePath={scopePath} ctx={ctx} />;

    case 'ChoicePicker':
    case 'MultipleChoice':
      return <A2uiChoicePickerNode node={node} scopePath={scopePath} ctx={ctx} />;

    case 'DateTimeInput':
      return <A2uiDateTimeInputNode node={node} scopePath={scopePath} ctx={ctx} />;

    case 'Slider':
      return <A2uiSliderNode node={node} scopePath={scopePath} ctx={ctx} />;

    case 'Button':
      return renderButtonNode(node, scopePath, depth, ctx);

    default:
      return (
        <div
          data-a2ui-unknown={node.component}
          className="rounded-lg border border-dashed border-edge bg-surface-inset/60 px-2.5 py-1.5 text-xs text-fg-muted"
        >
          {ctx.language === 'zh'
            ? `暂不支持的组件：${node.component}`
            : `Unsupported component: ${node.component}`}
        </div>
      );
  }
}

export function A2uiCatalogRenderer({
  state,
  rootId = 'root',
  language,
  disabled = false,
  surfaceStatus,
  closeReason,
  pendingComponentId,
  selectedComponentId,
  actionDescriptors,
  onDataChange,
  onAction,
  onHostEffect,
}: A2uiCatalogRendererProps) {
  const ctx: RenderContext = {
    state,
    language,
    disabled,
    surfaceStatus,
    closeReason,
    pendingComponentId,
    selectedComponentId,
    actionDescriptors,
    onDataChange,
    onAction,
    onHostEffect: onHostEffect ?? ((effect) => { dispatchHostEffect(effect); }),
  };

  return <A2uiNode id={rootId} depth={0} ctx={ctx} />;
}
