import {
  AudioLines,
  ChevronRight,
  Clock,
  Eye,
  Globe,
  Image,
  MessageSquare,
  Mic,
  Music,
  Plus,
  SlidersHorizontal,
  Video,
  Volume2,
} from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

export type CapabilityIconId =
  | 'chat'
  | 'browser'
  | 'vision'
  | 'image'
  | 'video'
  | 'music'
  | 'transcription'
  | 'speech'
  | 'conversation'
  | 'background';

export const modelPickerTriggerClassName =
  'min-h-10 bg-surface-panel shadow-surface hover:border-edge-strong dark:bg-surface-inset dark:shadow-none';

export const quietModelPickerTriggerClassName =
  'h-9 min-h-9 w-auto max-w-full border-transparent bg-transparent px-2.5 text-sm shadow-none hover:border-edge hover:bg-surface-panel focus-visible:border-accent dark:bg-transparent dark:hover:border-edge dark:hover:bg-surface-inset';

export const quietModelPickerEmptyTriggerClassName =
  'h-9 min-h-9 w-auto max-w-full border-edge bg-surface-grouped px-2.5 text-sm text-fg-muted shadow-none hover:border-edge-strong hover:text-fg dark:bg-surface-inset/70';

const CAPABILITY_ICON_MAP = {
  chat: MessageSquare,
  browser: Globe,
  vision: Eye,
  image: Image,
  video: Video,
  music: Music,
  transcription: Mic,
  speech: Volume2,
  conversation: AudioLines,
  background: Clock,
} as const;

export function CapabilityUseIcon({
  id,
  muted = false,
  className,
}: {
  id: CapabilityIconId;
  muted?: boolean;
  className?: string;
}) {
  const Icon = CAPABILITY_ICON_MAP[id];
  return (
    <span
      aria-hidden
      className={cn(
        'inline-flex size-8.5 shrink-0 items-center justify-center rounded-[9px] border border-edge-subtle bg-surface-grouped text-fg-muted dark:bg-surface-inset/70',
        muted && 'opacity-55',
        className,
      )}
    >
      <Icon className="size-4" strokeWidth={1.75} />
    </span>
  );
}

export function ModelPickerValue({
  label,
  provider,
  status = 'ready',
}: {
  label?: string;
  provider?: string;
  status?: 'ready' | 'warning' | 'empty';
}) {
  const dotClass =
    status === 'ready'
      ? 'bg-success-solid'
      : status === 'warning'
        ? 'bg-warning-solid'
        : 'bg-edge-strong';

  return (
    <span className="flex min-w-0 max-w-full items-center gap-2">
      <span className={cn('size-1.5 shrink-0 rounded-full', dotClass)} aria-hidden />
      <span className={cn('min-w-0 truncate text-[13.5px]', status === 'empty' ? 'font-normal text-fg-muted' : 'font-medium text-fg')}>
        {label}
      </span>
      {provider && status !== 'empty' ? (
        <span className="hidden max-w-[9rem] shrink-0 truncate text-xs font-normal text-fg-subtle @min-[36rem]:inline">
          {provider}
        </span>
      ) : null}
    </span>
  );
}

export function ModelPickerManageFooter({
  name,
  manageLabel,
  onManage,
  onClose,
  disabled,
}: {
  name?: string;
  manageLabel: string;
  onManage: () => void;
  onClose?: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={name ? `${manageLabel} · ${name}` : manageLabel}
      onClick={() => {
        onClose?.();
        onManage();
      }}
      className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs font-medium text-accent-fg transition-colors duration-150 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Plus className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{name ? `${manageLabel} · ${name}` : manageLabel}</span>
    </button>
  );
}

export function ModelUseSettingsButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      disabled={disabled}
      aria-label={label}
      title={label}
      onClick={onClick}
      className="size-9 shrink-0 rounded-lg p-0 text-fg-subtle hover:bg-surface-hover hover:text-fg"
    >
      <SlidersHorizontal className="size-4" aria-hidden />
    </Button>
  );
}

export function ModelUseGroup({
  section,
  title,
  hideTitle = false,
  children,
}: {
  section: string;
  title: string;
  hideTitle?: boolean;
  children: ReactNode;
}) {
  return (
    <section data-model-section={section} className="min-w-0">
      {hideTitle ? null : (
        <h3 className="mb-2 px-1 text-xs font-medium text-fg-subtle">{title}</h3>
      )}
      <div className="divide-y divide-edge-subtle overflow-hidden rounded-xl border border-edge bg-surface-panel dark:bg-surface-grouped/60">
        {children}
      </div>
    </section>
  );
}

export function ModelUseService({
  name,
  manageLabel,
  onManage,
  disabled,
}: {
  name?: string;
  manageLabel: string;
  onManage?: () => void;
  disabled?: boolean;
}) {
  if (!onManage) return name ? <p className="px-0.5 text-xs text-fg-subtle">{name}</p> : null;
  return (
    <Button
      variant="ghost"
      disabled={disabled}
      aria-label={name ? `${manageLabel} · ${name}` : manageLabel}
      className="-ml-1.5 min-h-7 max-w-full justify-start gap-1 rounded-md px-1.5 py-0.5 text-xs font-normal text-fg-subtle hover:bg-surface-hover hover:text-fg"
      onClick={onManage}
    >
      <span className="truncate">{name || manageLabel}</span>
      <ChevronRight className="size-3 shrink-0" aria-hidden />
    </Button>
  );
}

export function ModelUseRow({
  icon,
  description,
  meta,
  picker,
  actions,
  status,
  inline,
}: {
  icon?: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  picker: ReactNode;
  actions?: ReactNode;
  status?: ReactNode;
  inline?: boolean;
  actionColumn?: boolean;
}) {
  if (inline) {
    return (
      <div className="min-w-0 space-y-1.5 py-2">
        {picker}
        {status}
      </div>
    );
  }

  return (
    <div className="px-4 py-3 transition-colors duration-150 hover:bg-surface-grouped/70 dark:hover:bg-surface-hover/35 sm:px-4">
      <div className="flex flex-col gap-2.5 @min-[36rem]:flex-row @min-[36rem]:items-center @min-[36rem]:justify-between @min-[36rem]:gap-4">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {icon}
          <div className="min-w-0 flex-1">{description}</div>
        </div>
        <div className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center justify-end gap-1.5 pl-11 @min-[36rem]:max-w-[58%] @min-[36rem]:flex-nowrap @min-[36rem]:pl-0">
          {meta}
          <div className="min-w-0 max-w-full">{picker}</div>
          {actions}
        </div>
      </div>
      {status ? <div className="mt-1.5 pl-11">{status}</div> : null}
    </div>
  );
}
