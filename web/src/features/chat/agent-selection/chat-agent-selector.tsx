import * as Popover from '@radix-ui/react-popover';
import { ArrowUpRight, Check, ChevronDown, ChevronsUpDown, Loader2, Plus, Search, SquarePen } from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';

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
  useResolvedPopoverPortalContainer,
  useSettingsShellPopoverLayer,
} from '@/lib/settings-shell-layer-context';

import { ExternalRuntimeAvatar } from '@/components/brand/external-runtime-avatar';
import {
  ExternalRuntimePill,
  externalRuntimeLabel,
} from '@/components/brand/external-runtime-badge';
import type { ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import { prefetchAgentRuntimeModels } from '@/features/chat/api/registry-api';
import { AgentAvatarDisplay } from '@/features/settings/agents/agent-avatar-display';
import {
  agentListDisplayDescription,
  agentListDisplayName,
} from '@/features/settings/agents/agent-display-names';
import type { ExternalAgentKind } from '@/features/settings/types/agent-gateway';
import type { AgentsSettingsMessages } from '@/i18n/messages';
import { messages } from '@/i18n/messages';
import { useListKeyboardNavigation } from '@/lib/use-list-keyboard-navigation';
import { useLocaleStore } from '@/stores/locale-store';

function haystack(a: ChatAgentOption, agentsMessages: AgentsSettingsMessages): string {
  const name = agentListDisplayName(a, agentsMessages);
  const desc = agentListDisplayDescription(a, agentsMessages);
  const runtime = a.execution ? `${a.execution} ${externalRuntimeLabel(a.execution, 'full')}` : '';
  return `${a.id} ${name} ${desc} ${runtime}`.toLowerCase();
}

function agentsMatchingQuery(
  agents: ChatAgentOption[],
  query: string,
  agentsMessages: AgentsSettingsMessages,
): ChatAgentOption[] {
  const raw = query.trim().toLowerCase();
  if (!raw) return agents;
  const tokens = raw.split(/\s+/).filter(Boolean);
  return agents.filter((a) => {
    const h = haystack(a, agentsMessages);
    return tokens.every((tok) => h.includes(tok));
  });
}

export function ChatAgentSelector({
  items,
  value,
  disabled,
  placeholder,
  newChatLabel,
  searchPlaceholder,
  noMatches,
  compact,
  variant = 'default',
  contentSide = 'bottom',
  contentAlign = 'end',
  className,
  onChange,
  onStartBlankChat,
  blankChatLabel,
  connectableExternalKinds,
  connectingExternalKind,
  onQuickConnectExternal,
  onManageExternalRuntimes,
}: {
  items: ChatAgentOption[];
  value: string;
  disabled?: boolean;
  placeholder: string;
  newChatLabel?: string;
  searchPlaceholder: string;
  noMatches: string;
  compact?: boolean;
  variant?: 'default' | 'composer';
  contentSide?: 'top' | 'bottom';
  contentAlign?: 'start' | 'center' | 'end';
  className?: string;
  onChange: (agentId: string) => void;
  onStartBlankChat?: (agentId: string) => void;
  blankChatLabel?: string;
  connectableExternalKinds?: readonly ExternalAgentKind[];
  connectingExternalKind?: ExternalAgentKind | null;
  onQuickConnectExternal?: (kind: ExternalAgentKind) => void | Promise<void>;
  onManageExternalRuntimes?: () => void;
}) {
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const agentsMessages = messages(language).agentsSettings;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [triggerElement, setTriggerElement] = useState<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLUListElement>(null);
  const settingsShellLayer = useSettingsShellPopoverLayer();
  const portalContainer = useResolvedPopoverPortalContainer(triggerElement);
  const popoverZ = settingsShellPopoverZClass(settingsShellLayer, portalContainer !== null);

  const filtered = useMemo(
    () => agentsMatchingQuery(items, query, agentsMessages),
    [items, query, agentsMessages],
  );
  const selected = items.find((a) => a.id === value);
  const label = selected ? agentListDisplayName(selected, agentsMessages) : value || placeholder;
  const selectedTitle = selected
    ? [
        agentListDisplayName(selected, agentsMessages),
        selected.execution ? externalRuntimeLabel(selected.execution, 'full') : undefined,
        agentListDisplayDescription(selected, agentsMessages),
      ]
        .filter(Boolean)
        .join(' — ')
    : undefined;
  const isComposer = variant === 'composer';
  const showSearch = items.length > 4;
  const hasConnectedExternal = useMemo(
    () => items.some((item) => Boolean(item.execution)),
    [items],
  );
  const visibleConnectableExternalKinds = useMemo(() => {
    if (!connectableExternalKinds?.length || !onQuickConnectExternal) return [];
    const normalized = query.trim().toLowerCase();
    return connectableExternalKinds.filter((kind) => {
      if (!normalized) return true;
      const haystackText = `${kind} ${externalRuntimeLabel(kind, 'full')} ${externalRuntimeLabel(kind, 'short')}`.toLowerCase();
      return haystackText.includes(normalized);
    });
  }, [connectableExternalKinds, onQuickConnectExternal, query]);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      const externalIds = items.filter((item) => Boolean(item.execution)).map((item) => item.id);
      if (externalIds.length > 0) prefetchAgentRuntimeModels(externalIds);
    } else {
      setQuery('');
    }
  };

  const selectedAgentIndex = useMemo(
    () => filtered.findIndex((a) => a.id === value),
    [filtered, value],
  );

  const handleSelectAgent = useCallback(
    (agent: ChatAgentOption) => {
      onChange(agent.id);
      setOpen(false);
      setQuery('');
    },
    [onChange],
  );

  const {
    activeIndex,
    registerItem,
    handleKeyDown,
    handleOptionPointerHover,
  } = useListKeyboardNavigation({
    items: filtered,
    isOpen: open,
    selectedIndex: selectedAgentIndex,
    resetKey: showSearch ? query : '',
    onSelect: handleSelectAgent,
  });

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange}>
      <Popover.Trigger asChild>
        <button
          ref={setTriggerElement}
          type="button"
          disabled={disabled}
          data-chat-agent-selector-trigger
          aria-label={label === placeholder ? placeholder : `${placeholder} · ${label}`}
          title={selectedTitle ?? placeholder}
          className={cn(
            isComposer
              ? [
                  'inline-flex h-8 min-w-0 max-w-[min(11.5rem,38vw)] items-center gap-1.5 rounded-lg bg-surface-hover/70 px-2 text-[13px] text-fg hover:bg-surface-hover sm:max-w-[13rem] @max-[30rem]/composer:max-w-[9rem] @max-[30rem]/composer:gap-1 @max-[30rem]/composer:px-1.5 @max-[30rem]/composer:text-xs @max-[22rem]/composer:h-7',
                  interaction.focusRingPanel,
                  interaction.transition,
                  'disabled:cursor-not-allowed disabled:opacity-50',
                ]
              : [
                  comboboxTriggerLayoutClass,
                  'items-center gap-2 rounded-lg border border-edge-subtle bg-surface-panel px-2.5 py-2 text-left text-sm font-normal text-fg',
                  interaction.transition,
                  'hover:border-edge hover:bg-surface-hover/45',
                  formControlBorderFocusClass,
                  selectComboboxTriggerFocusClass,
                  'disabled:cursor-not-allowed disabled:opacity-50',
                  'dark:border-edge-subtle dark:hover:bg-surface-hover/55',
                  compact &&
                    'min-w-0 max-w-[min(calc(15ch+3rem),calc(100vw-8rem))] py-1.5 text-[13px]',
                ],
            className,
          )}
        >
          {value ? (
            <AgentAvatarDisplay
              agentId={value}
              avatar={selected?.avatar}
              runtimeBadge={selected?.execution}
              size={isComposer ? 20 : 28}
              className="shrink-0"
            />
          ) : null}
          <span
            className={cn(
              'min-w-0 truncate text-left',
              isComposer ? cn('font-medium', value && '@max-[26rem]/composer:hidden') : compact ? 'max-w-[15ch] shrink' : 'flex-1',
            )}
          >
            {label}
          </span>
          {isComposer ? (
            <ChevronDown className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
          ) : (
            <ChevronsUpDown className="size-4 shrink-0 text-fg-subtle opacity-70" aria-hidden />
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal container={portalContainer ?? undefined}>
        <Popover.Content
          side={contentSide}
          align={contentAlign}
          sideOffset={8}
          collisionPadding={12}
          className={cn(
            popoverZ,
            selectPopoverContentLayoutClass,
            'xopc-composer-config-popover flex max-h-[min(24rem,calc(100dvh-4rem))] w-[min(22rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-popover',
            interaction,
          )}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            if (showSearch) searchInputRef.current?.focus();
            else listboxRef.current?.focus();
          }}
          onKeyDown={handleKeyDown}
        >
          {showSearch ? (
            <div className="shrink-0 border-b border-edge-subtle px-2.5 py-2">
              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2.5 size-3.5 text-fg-subtle" aria-hidden />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={searchPlaceholder}
                  className={cn(
                    'h-8 w-full rounded-lg border border-edge-subtle bg-surface-base/70 pl-8 pr-2.5 text-[13px] text-fg placeholder:text-fg-muted transition-colors',
                    'hover:border-edge focus:bg-surface-base',
                    formControlBorderFocusClass,
                  )}
                  aria-label={searchPlaceholder}
                />
              </div>
            </div>
          ) : null}
          <ul
            ref={listboxRef}
            tabIndex={-1}
            data-select-scroll-region
            className={cn(selectPopoverScrollAreaClass, 'max-h-72 space-y-0.5 p-1.5 outline-none')}
            role="listbox"
          >
            {filtered.length === 0 ? (
              <li className="px-3 py-6 text-center text-xs text-fg-muted">{noMatches}</li>
            ) : (
              filtered.map((a, idx) => {
                const isSel = a.id === value;
                const isActive = idx === activeIndex;
                const name = agentListDisplayName(a, agentsMessages);
                const desc = agentListDisplayDescription(a, agentsMessages);
                const descTitle = desc.length > 0 ? desc : undefined;
                return (
                  <li
                    key={a.id}
                    ref={registerItem(idx)}
                    role="option"
                    aria-selected={isSel}
                    data-active={isActive ? 'true' : undefined}
                    onMouseMove={() => handleOptionPointerHover(idx)}
                    className={cn(
                      'group flex items-center gap-1 rounded-xl transition-colors',
                      isActive
                        ? 'bg-surface-hover ring-1 ring-inset ring-accent/45'
                        : isSel
                          ? 'bg-surface-hover/85 ring-1 ring-inset ring-edge-subtle'
                          : 'hover:bg-surface-hover/70',
                    )}
                  >
                    <button
                      type="button"
                      data-list-option="true"
                      className={cn(
                        'flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm text-fg',
                        interaction.focusRingPanel,
                      )}
                      onClick={() => {
                        onChange(a.id);
                        setOpen(false);
                        setQuery('');
                      }}
                    >
                      <AgentAvatarDisplay
                        agentId={a.id}
                        avatar={a.avatar}
                        runtimeBadge={a.execution}
                        size={32}
                        className="shrink-0"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="min-w-0 truncate text-[13.5px] font-medium leading-snug text-fg" title={name}>
                            {name}
                          </span>
                          {a.execution ? (
                            <ExternalRuntimePill
                              kind={a.execution}
                              variant="short"
                              className="border border-edge-subtle/80 bg-surface-base/70 text-[10px] text-fg-subtle"
                            />
                          ) : null}
                        </span>
                        {desc ? (
                          <span
                            className="mt-0.5 block truncate text-xs leading-snug text-fg-muted"
                            title={descTitle}
                          >
                            {desc}
                          </span>
                        ) : null}
                      </span>
                      {isSel ? (
                        <Check className="size-4 shrink-0 text-accent-fg" strokeWidth={2.25} aria-hidden />
                      ) : null}
                    </button>
                    {!isSel && onStartBlankChat ? (
                      <button
                        type="button"
                        title={blankChatLabel ?? name}
                        aria-label={blankChatLabel ? `${blankChatLabel} · ${name}` : name}
                        className={cn(
                          'mr-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-subtle opacity-65 transition-colors hover:bg-surface-active/80 hover:text-fg hover:opacity-100 group-hover:opacity-100',
                          interaction.focusRingPanel,
                        )}
                        onClick={(e) => {
                          e.stopPropagation();
                          onStartBlankChat(a.id);
                          setOpen(false);
                          setQuery('');
                        }}
                      >
                        <SquarePen className="size-3.5" aria-hidden />
                      </button>
                    ) : null}
                  </li>
                );
              })
            )}
          </ul>
          {visibleConnectableExternalKinds.length > 0 && onQuickConnectExternal ? (
            <div
              data-chat-agent-selector-quick-connect
              className="shrink-0 border-t border-edge-subtle bg-surface-panel/45 p-1.5"
            >
              <div className="flex items-center justify-between px-2 pb-1 pt-0.5">
                <span className="text-[11px] font-medium text-fg-subtle">
                  {zh ? '本机已检测到，一键接入' : 'Detected locally · Quick connect'}
                </span>
                {onManageExternalRuntimes ? (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setQuery('');
                      onManageExternalRuntimes();
                    }}
                    className="text-[11px] font-medium text-fg-muted transition-colors hover:text-fg"
                  >
                    {zh ? '管理' : 'Manage'}
                  </button>
                ) : null}
              </div>
              <div className="space-y-0.5">
                {visibleConnectableExternalKinds.map((kind) => {
                  const busyKind = connectingExternalKind === kind;
                  const runtimeName = externalRuntimeLabel(kind, 'full');
                  return (
                    <button
                      key={kind}
                      type="button"
                      data-quick-connect-runtime={kind}
                      disabled={Boolean(connectingExternalKind)}
                      onClick={() => {
                        void Promise.resolve(onQuickConnectExternal(kind)).then(() => {
                          setOpen(false);
                          setQuery('');
                        });
                      }}
                      className={cn(
                        'flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left text-sm text-fg transition-colors hover:bg-surface-hover/75 disabled:cursor-wait disabled:opacity-60',
                        interaction.focusRingPanel,
                      )}
                    >
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-inset/75">
                        <ExternalRuntimeAvatar kind={kind} size={18} />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg">
                        {runtimeName}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg">
                        {busyKind ? (
                          <Loader2 className="size-3 animate-spin" aria-hidden />
                        ) : (
                          <Plus className="size-3" aria-hidden />
                        )}
                        {busyKind ? (zh ? '接入中…' : 'Connecting…') : (zh ? '一键接入' : 'Connect')}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : !hasConnectedExternal && onManageExternalRuntimes ? (
            <div
              data-chat-agent-selector-external-promo
              className="shrink-0 border-t border-edge-subtle bg-surface-panel/45 p-1.5"
            >
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setQuery('');
                  onManageExternalRuntimes();
                }}
                className={cn(
                  'flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover/75 hover:text-fg',
                  interaction.focusRingPanel,
                )}
              >
                <span className="flex shrink-0 items-center -space-x-1">
                  <ExternalRuntimeAvatar kind="claude" size={16} />
                  <ExternalRuntimeAvatar kind="codex" size={16} />
                  <ExternalRuntimeAvatar kind="agy" size={16} />
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {zh ? '接入 Claude Code / Codex / Antigravity' : 'Connect Claude Code, Codex, or Antigravity'}
                </span>
                <ArrowUpRight className="size-3.5 shrink-0 opacity-70" aria-hidden />
              </button>
            </div>
          ) : null}
          {newChatLabel || (hasConnectedExternal && onManageExternalRuntimes && visibleConnectableExternalKinds.length === 0) ? (
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-edge-subtle bg-surface-panel/50 px-3 py-2">
              {newChatLabel ? (
                <p className="min-w-0 flex-1 truncate text-[11px] leading-tight text-fg-subtle">{newChatLabel}</p>
              ) : (
                <span />
              )}
              {hasConnectedExternal && onManageExternalRuntimes && visibleConnectableExternalKinds.length === 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    setQuery('');
                    onManageExternalRuntimes();
                  }}
                  className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-fg-muted transition-colors hover:text-fg"
                >
                  <span>{zh ? '外部智能体' : 'External agents'}</span>
                  <ArrowUpRight className="size-3" aria-hidden />
                </button>
              ) : null}
            </div>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
