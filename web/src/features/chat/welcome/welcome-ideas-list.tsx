import {
  ArrowUpRight,
  AudioLines,
  Calendar,
  CircleHelp,
  Clock,
  Compass,
  FileSearch,
  FolderKanban,
  FolderOpen,
  Globe,
  Image,
  LayoutGrid,
  ListChecks,
  MessageCircle,
  Monitor,
  Plug,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  X,
  type LucideIcon,
} from 'lucide-react';
import { memo } from 'react';

import type { WelcomeIdeaIcon, WelcomeIdeaItem } from '@/features/chat/welcome/welcome-ideas';
import { cn } from '@/lib/cn';
import type { StoredLanguage } from '@/lib/storage';

const IDEA_ICON_MAP: Record<WelcomeIdeaIcon, LucideIcon> = {
  context: Compass,
  folder: FolderOpen,
  project: FolderKanban,
  research: FileSearch,
  app: LayoutGrid,
  schedule: Clock,
  calendar: Calendar,
  mcp: Plug,
  channel: MessageCircle,
  search: Globe,
  image: Image,
  skills: Sparkles,
  browser: Monitor,
  voice: AudioLines,
  customize: SlidersHorizontal,
  externalAgent: Terminal,
  tasks: ListChecks,
  question: CircleHelp,
};

const IDEA_ICON_COLOR: Record<WelcomeIdeaIcon, string> = {
  context: 'text-accent',
  folder: 'text-fg-muted',
  project: 'text-fg-muted group-hover:text-fg',
  research: 'text-accent',
  app: 'text-fg-muted group-hover:text-fg',
  schedule: 'text-fg-muted group-hover:text-fg',
  calendar: 'text-fg-muted group-hover:text-fg',
  mcp: 'text-accent',
  channel: 'text-fg-muted group-hover:text-fg',
  search: 'text-accent',
  image: 'text-accent',
  skills: 'text-accent',
  browser: 'text-accent',
  voice: 'text-fg-muted group-hover:text-fg',
  customize: 'text-fg-muted group-hover:text-fg',
  externalAgent: 'text-accent',
  tasks: 'text-fg-muted group-hover:text-fg',
  question: 'text-fg-muted group-hover:text-fg',
};

export interface WelcomeIdeasListProps {
  items: readonly WelcomeIdeaItem[];
  language: StoredLanguage;
  disabled?: boolean;
  className?: string;
  onSelect: (item: WelcomeIdeaItem) => void;
  onDismiss: (item: WelcomeIdeaItem) => void;
  onRefresh?: () => void;
  refreshing?: boolean;
}

export const WelcomeIdeasList = memo(function WelcomeIdeasList({
  items,
  language,
  disabled = false,
  className,
  onSelect,
  onDismiss,
  onRefresh,
  refreshing = false,
}: WelcomeIdeasListProps) {
  if (items.length === 0) return null;

  const zh = language === 'zh';
  const regionLabel = zh ? '推荐起点' : 'Suggested ideas';

  return (
    <div
      role="region"
      aria-label={regionLabel}
      data-welcome-ideas=""
      className={cn('flex w-full flex-col gap-0.5 text-left', className)}
    >
      {onRefresh ? (
        <div className="mb-0.5 flex items-center justify-between px-3">
          <span className="text-[11px] font-medium text-fg-subtle">{regionLabel}</span>
          <button
            type="button"
            disabled={disabled || refreshing}
            onClick={onRefresh}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
          >
            <RefreshCw className={cn('size-3', refreshing && 'animate-spin')} aria-hidden />
            {zh ? '换一批' : 'Refresh'}
          </button>
        </div>
      ) : null}
      {items.map((item) => {
        const Icon = IDEA_ICON_MAP[item.icon];
        const dismissLabel = zh ? `隐藏建议：${item.title}` : `Dismiss idea: ${item.title}`;
        return (
          <div
            key={item.id}
            data-welcome-idea-id={item.id}
            className="group relative flex min-w-0 items-center rounded-xl transition-colors hover:bg-surface-hover focus-within:bg-surface-hover"
          >
            <button
              type="button"
              disabled={disabled}
              onClick={() => onSelect(item)}
              className="flex min-h-10 min-w-0 flex-1 items-center gap-3 rounded-xl py-2 pl-3 pr-9 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-50"
            >
              <Icon
                className={cn(
                  'size-4 shrink-0 transition-colors',
                  item.submitMode === 'pick_workspace' ? 'text-accent' : IDEA_ICON_COLOR[item.icon],
                )}
                strokeWidth={1.75}
                aria-hidden
              />
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="truncate text-sm font-normal text-fg">
                  {item.title}
                </span>
                {item.submitMode === 'navigate' ? (
                  <ArrowUpRight
                    className="size-3.5 shrink-0 text-fg-subtle transition-colors group-hover:text-fg-muted"
                    strokeWidth={1.75}
                    aria-hidden
                  />
                ) : null}
                {item.subtitle ? (
                  <span className="hidden shrink-0 truncate text-xs text-fg-subtle sm:inline">
                    · {item.subtitle}
                  </span>
                ) : null}
              </span>
            </button>
            <button
              type="button"
              aria-label={dismissLabel}
              title={zh ? '隐藏这条建议' : 'Dismiss'}
              onClick={(event) => {
                event.stopPropagation();
                onDismiss(item);
              }}
              className="absolute right-1.5 inline-flex size-7 items-center justify-center rounded-lg text-fg-subtle opacity-0 transition-[opacity,background-color,color] hover:bg-surface-inset hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
            >
              <X className="size-3.5" strokeWidth={1.75} aria-hidden />
            </button>
          </div>
        );
      })}
    </div>
  );
});
