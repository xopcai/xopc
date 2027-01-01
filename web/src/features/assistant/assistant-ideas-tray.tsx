import * as Popover from '@radix-ui/react-popover';
import {
  ArrowUp,
  ArrowUpRight,
  Bell,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronsLeft,
  ChevronsRight,
  Clock,
  Eye,
  FileText,
  Folder,
  ListChecks,
  Mic,
  Plug,
  Search,
  Shield,
  SlidersHorizontal,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { cn } from '@/lib/cn';
import type { StoredLanguage } from '@/lib/storage';

import {
  assistantIdeasShortcutLabel,
  getAssistantIdeaFloors,
  getQuickCollarIdeaItems,
  isAssistantIdeasShortcut,
  splitPromptTokens,
  type ActiveIdeaSlotSession,
  type AssistantIdeaFloorId,
  type AssistantIdeaIcon,
  type AssistantIdeaItem,
  type AssistantIdeaTone,
} from './assistant-ideas';

const COMPACT_STORAGE_KEY = 'xopc.assistant.ideasTrayCompact';
const ELEVATOR_JUMP_LOCK_MS = 450;

function readInitialCompact(): boolean {
  try {
    return window.localStorage.getItem(COMPACT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeCompactPreference(compact: boolean): void {
  try {
    window.localStorage.setItem(COMPACT_STORAGE_KEY, compact ? '1' : '0');
  } catch {
    // Ignore storage quota / privacy mode failures.
  }
}

function IdeaIcon({ name, className }: { name: AssistantIdeaIcon; className?: string }) {
  const props = { className: cn('size-3.5 shrink-0', className), strokeWidth: 1.9, 'aria-hidden': true as const };
  switch (name) {
    case 'search':
      return <Search {...props} />;
    case 'checklist':
      return <ListChecks {...props} />;
    case 'doc':
      return <FileText {...props} />;
    case 'bell':
      return <Bell {...props} />;
    case 'eye':
      return <Eye {...props} />;
    case 'shield':
      return <Shield {...props} />;
    case 'clock':
      return <Clock {...props} />;
    case 'calendar':
      return <Calendar {...props} />;
    case 'mic':
      return <Mic {...props} />;
    case 'user':
      return <User {...props} />;
    case 'plug':
      return <Plug {...props} />;
    case 'sliders':
      return <SlidersHorizontal {...props} />;
    case 'folder':
      return <Folder {...props} />;
    case 'sparkles':
    default:
      return <Sparkles {...props} />;
  }
}

function cardIconToneClass(tone: AssistantIdeaTone): string {
  switch (tone) {
    case 'accent':
      return 'bg-accent-soft text-accent-fg';
    case 'warning':
      return 'bg-warning-soft text-warning-fg';
    case 'success':
      return 'bg-success-soft text-success-fg';
    case 'neutral':
    default:
      return 'bg-surface-hover text-fg-muted';
  }
}

export interface AssistantIdeasTrayProps {
  language: StoredLanguage;
  isColdStart: boolean;
  disabled: boolean;
  canDirectSend: boolean;
  activeSlotSession: ActiveIdeaSlotSession | null;
  onApplyIdea: (item: AssistantIdeaItem, directSend: boolean) => void;
  onSelectSlotOption: (option: string) => void;
  onDismissSlotSession: () => void;
  onRestoreEditorFocus?: () => void;
}

export function AssistantIdeasTray({
  language,
  isColdStart,
  disabled,
  canDirectSend,
  activeSlotSession,
  onApplyIdea,
  onSelectSlotOption,
  onDismissSlotSession,
  onRestoreEditorFocus,
}: AssistantIdeasTrayProps) {
  const zh = language === 'zh';
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [compact, setCompact] = useState<boolean>(readInitialCompact);
  const [activeFloorId, setActiveFloorId] = useState<AssistantIdeaFloorId>(
    isColdStart ? 'onboarding' : 'delegate',
  );

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const railRef = useRef<HTMLElement | null>(null);
  const mobileElevatorRef = useRef<HTMLElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const jumpLockUntilRef = useRef(0);
  const shouldRestoreFocusOnCloseRef = useRef(false);

  if ((disabled || activeSlotSession) && popoverOpen) {
    setPopoverOpen(false);
  }
  const effectivePopoverOpen = popoverOpen && !disabled && !activeSlotSession;

  const shortcutLabel = useMemo(() => assistantIdeasShortcutLabel(), []);
  const floors = useMemo(
    () => getAssistantIdeaFloors(language, isColdStart, searchQuery),
    [language, isColdStart, searchQuery],
  );
  const quickItems = useMemo(
    () => (compact ? [] : getQuickCollarIdeaItems(language, isColdStart)),
    [compact, language, isColdStart],
  );
  const totalScenarioCount = useMemo(
    () => floors.reduce((sum, floor) => sum + floor.items.length, 0),
    [floors],
  );

  const resolvedActiveFloorId = useMemo<AssistantIdeaFloorId | null>(() => {
    if (floors.length === 0) return null;
    return floors.some((floor) => floor.id === activeFloorId) ? activeFloorId : floors[0].id;
  }, [activeFloorId, floors]);

  const openPopover = useCallback(() => {
    if (disabled) return;
    setSearchQuery('');
    setActiveFloorId(isColdStart ? 'onboarding' : 'delegate');
    setPopoverOpen(true);
    requestAnimationFrame(() => {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }
    });
  }, [disabled, isColdStart]);

  const closePopover = useCallback((restoreEditorFocus = false) => {
    shouldRestoreFocusOnCloseRef.current = restoreEditorFocus;
    setPopoverOpen(false);
  }, []);

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      openPopover();
    } else {
      setPopoverOpen(false);
    }
  }, [openPopover]);

  useEffect(() => {
    if (disabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (!isAssistantIdeasShortcut(event)) return;
      const hasBlockingDialog = Array.from(
        document.querySelectorAll('[role="dialog"], [role="alertdialog"]'),
      ).some((node) => !node.hasAttribute('data-assistant-ideas-popover'));
      if (hasBlockingDialog) return;
      event.preventDefault();
      if (effectivePopoverOpen) {
        closePopover(true);
      } else {
        if (activeSlotSession) onDismissSlotSession();
        openPopover();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeSlotSession, closePopover, disabled, effectivePopoverOpen, onDismissSlotSession, openPopover]);

  useEffect(() => {
    if (!effectivePopoverOpen || !resolvedActiveFloorId) return;
    const railItem = railRef.current?.querySelector<HTMLElement>(`[data-elevator-floor="${resolvedActiveFloorId}"]`);
    if (railItem && typeof railItem.scrollIntoView === 'function') {
      railItem.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    const mobileItem = mobileElevatorRef.current?.querySelector<HTMLElement>(`[data-elevator-floor-compact="${resolvedActiveFloorId}"]`);
    if (mobileItem && typeof mobileItem.scrollIntoView === 'function') {
      mobileItem.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [effectivePopoverOpen, resolvedActiveFloorId]);

  const jumpToFloor = useCallback((floorId: AssistantIdeaFloorId) => {
    const sc = scrollContainerRef.current;
    if (!sc) return;
    const target = sc.querySelector<HTMLElement>(`[data-idea-floor="${floorId}"]`);
    if (!target) return;
    jumpLockUntilRef.current = Date.now() + ELEVATOR_JUMP_LOCK_MS;
    setActiveFloorId(floorId);
    sc.scrollTo({ top: Math.max(0, target.offsetTop - 12), behavior: 'smooth' });
  }, []);

  const handleScroll = useCallback(() => {
    if (Date.now() < jumpLockUntilRef.current) return;
    const sc = scrollContainerRef.current;
    if (!sc) return;
    const sections = Array.from(sc.querySelectorAll<HTMLElement>('[data-idea-floor]'));
    if (sections.length === 0) return;

    if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 24) {
      const lastId = sections[sections.length - 1].dataset.ideaFloor as AssistantIdeaFloorId | undefined;
      if (lastId && lastId !== activeFloorId) setActiveFloorId(lastId);
      return;
    }

    const probeY = sc.scrollTop + 32;
    let current = sections[0].dataset.ideaFloor as AssistantIdeaFloorId | undefined;
    for (const section of sections) {
      if (section.offsetTop <= probeY) {
        current = section.dataset.ideaFloor as AssistantIdeaFloorId | undefined;
      } else {
        break;
      }
    }
    if (current && current !== activeFloorId) {
      setActiveFloorId(current);
    }
  }, [activeFloorId]);

  const handleSelectIdea = useCallback((item: AssistantIdeaItem, directSend: boolean) => {
    closePopover(false);
    onApplyIdea(item, directSend);
  }, [closePopover, onApplyIdea]);

  const toggleCompact = useCallback(() => {
    setCompact((prev) => {
      const next = !prev;
      writeCompactPreference(next);
      return next;
    });
  }, []);

  const activeSlot = activeSlotSession?.item.slots?.[activeSlotSession.slotIndex] ?? null;
  const totalSlots = activeSlotSession?.item.slots?.length ?? 0;

  return (
    <Popover.Root open={effectivePopoverOpen} onOpenChange={handleOpenChange}>
      <Popover.Anchor asChild>
        <div
          data-assistant-ideas-tray
          className="mx-3 -mb-3 flex min-w-0 shrink-0 items-center gap-1 rounded-t-2xl border border-b-0 border-edge-subtle bg-surface-base px-2 pb-4 pt-1.5 sm:mx-4"
          aria-label={zh ? 'Ada 灵感与场景托盘' : 'Ada ideas and scenarios tray'}
        >
          {activeSlotSession && activeSlot ? (
            <>
              <button
                type="button"
                disabled={disabled}
                onClick={onDismissSlotSession}
                title={zh ? '退出槽位快选 (Esc)' : 'Exit slot quick-fill (Esc)'}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-accent/40 bg-accent-soft px-2.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-soft/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-45"
              >
                <ChevronLeft className="size-3.5 shrink-0" aria-hidden />
                <span>
                  {zh ? `填入${activeSlot.label}` : `Fill ${activeSlot.label}`}
                  {totalSlots > 1 ? ` (${activeSlotSession.slotIndex + 1}/${totalSlots})` : ''}
                </span>
              </button>
              <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                {activeSlot.options.map((option) => (
                  <button
                    key={option}
                    type="button"
                    disabled={disabled}
                    onClick={() => onSelectSlotOption(option)}
                    className="inline-flex h-7 shrink-0 items-center rounded-full border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg transition-colors hover:border-accent hover:text-accent-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-45"
                  >
                    {option}
                  </button>
                ))}
              </div>
              <span className="hidden shrink-0 pr-1 text-[11px] text-fg-subtle md:inline">
                {zh ? 'Tab 下一槽位 · Esc 退出' : 'Tab next slot · Esc exit'}
              </span>
            </>
          ) : (
            <>
              <Popover.Trigger asChild>
                <button
                  type="button"
                  disabled={disabled}
                  data-assistant-ideas-trigger
                  aria-expanded={effectivePopoverOpen}
                  aria-haspopup="dialog"
                  title={zh ? `打开灵感与场景 (${shortcutLabel})` : `Open ideas & scenarios (${shortcutLabel})`}
                  className={cn(
                    'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-45',
                    effectivePopoverOpen
                      ? 'border-accent bg-accent-soft text-accent-fg'
                      : 'border-edge bg-surface-panel text-fg hover:border-edge-strong hover:bg-surface-hover',
                  )}
                >
                  <Sparkles className="size-3.5 shrink-0 text-accent-fg" strokeWidth={1.9} aria-hidden />
                  <span>{zh ? '灵感' : 'Ideas'}</span>
                  {isColdStart ? (
                    <span className="size-1.5 rounded-full bg-accent" aria-hidden />
                  ) : null}
                  <kbd className="hidden font-mono text-[10px] font-medium text-fg-subtle sm:inline">
                    {shortcutLabel}
                  </kbd>
                  <ChevronDown
                    className={cn(
                      'size-3 shrink-0 text-fg-subtle transition-transform duration-150',
                      effectivePopoverOpen && 'rotate-180 text-accent-fg',
                    )}
                    aria-hidden
                  />
                </button>
              </Popover.Trigger>

              {quickItems.length > 0 ? (
                <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                  {quickItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      disabled={disabled}
                      title={item.prompt}
                      data-assistant-quick-idea={item.id}
                      onClick={() => handleSelectIdea(item, false)}
                      className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-45"
                    >
                      <IdeaIcon name={item.icon} className="size-3.5 text-fg-subtle" />
                      <span>{item.shortLabel}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex-1" />
              )}

              <button
                type="button"
                disabled={disabled}
                onClick={toggleCompact}
                aria-label={compact
                  ? (zh ? '展开快捷场景胶囊' : 'Expand quick scenario pills')
                  : (zh ? '收起快捷场景胶囊' : 'Collapse quick scenario pills')}
                title={compact
                  ? (zh ? '展开快捷场景胶囊' : 'Expand quick scenario pills')
                  : (zh ? '收起为极简单胶囊' : 'Collapse to minimal pill')}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-45"
              >
                {compact ? (
                  <ChevronsRight className="size-3.5" aria-hidden />
                ) : (
                  <ChevronsLeft className="size-3.5" aria-hidden />
                )}
              </button>
            </>
          )}
        </div>
      </Popover.Anchor>

      <Popover.Portal>
        <Popover.Content
          data-assistant-ideas-popover
          side="top"
          align="start"
          sideOffset={10}
          collisionPadding={12}
          aria-label={zh ? 'Ada 灵感与场景面板' : 'Ada ideas and scenarios panel'}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            searchInputRef.current?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(event) => {
            if (shouldRestoreFocusOnCloseRef.current) {
              event.preventDefault();
              shouldRestoreFocusOnCloseRef.current = false;
              onRestoreEditorFocus?.();
            }
          }}
          onEscapeKeyDown={() => {
            shouldRestoreFocusOnCloseRef.current = true;
          }}
          className="z-50 flex h-[min(29.25rem,64dvh)] max-h-[var(--radix-popover-content-available-height)] min-h-0 w-[min(var(--radix-popover-trigger-width,46rem),calc(100vw-1.5rem))] min-w-[min(20rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-float outline-none"
        >
          {/* Fixed Header */}
          <div className="flex shrink-0 items-center gap-3 border-b border-edge-subtle px-4 py-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-fg">
                {zh ? '灵感与场景' : 'Ideas & Scenarios'}
              </div>
              <div className="truncate text-xs text-fg-subtle">
                {zh
                  ? '左侧直达楼层，右侧连续浏览 · 点击填入，悬停可直发'
                  : 'Jump by floor on the left, scroll continuously on the right'}
              </div>
            </div>

            <label className="ml-auto flex h-8 w-44 shrink-0 items-center gap-1.5 rounded-lg border border-edge bg-surface-grouped px-2.5 text-fg-subtle transition-colors focus-within:border-accent sm:w-56">
              <Search className="size-3.5 shrink-0" aria-hidden />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(event) => {
                  setSearchQuery(event.target.value);
                  if (scrollContainerRef.current) {
                    scrollContainerRef.current.scrollTop = 0;
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing && floors.length > 0 && floors[0].items.length > 0) {
                    event.preventDefault();
                    handleSelectIdea(floors[0].items[0], false);
                  }
                }}
                aria-label={zh ? '搜索场景或关键词' : 'Search scenarios or keywords'}
                placeholder={zh ? '搜索场景或关键词…' : 'Search scenarios…'}
                className="w-full min-w-0 bg-transparent text-xs text-fg placeholder:text-fg-subtle focus:outline-none"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    searchInputRef.current?.focus();
                  }}
                  aria-label={zh ? '清除搜索' : 'Clear search'}
                  className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-fg-subtle hover:bg-surface-hover hover:text-fg"
                >
                  <X className="size-3" aria-hidden />
                </button>
              ) : null}
            </label>

            <button
              type="button"
              onClick={() => closePopover(true)}
              aria-label={zh ? '关闭灵感面板' : 'Close ideas panel'}
              title={zh ? '关闭 (Esc)' : 'Close (Esc)'}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>

          {/* Narrow-window horizontal elevator strip (< 640px fallback) */}
          {floors.length > 0 ? (
            <nav
              ref={mobileElevatorRef}
              aria-label={zh ? '场景分类电梯（窄屏）' : 'Scenario categories (compact)'}
              className="no-scrollbar flex shrink-0 items-center gap-1 overflow-x-auto border-b border-edge-subtle bg-surface-rail px-3 py-1.5 sm:hidden"
            >
              {floors.map((floor) => {
                const isActive = floor.id === resolvedActiveFloorId;
                return (
                  <button
                    key={floor.id}
                    type="button"
                    data-elevator-floor-compact={floor.id}
                    aria-current={isActive ? 'location' : undefined}
                    onClick={() => jumpToFloor(floor.id)}
                    className={cn(
                      'inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                      isActive
                        ? 'bg-accent-soft font-semibold text-accent-fg'
                        : 'font-medium text-fg-muted hover:bg-surface-hover hover:text-fg',
                    )}
                  >
                    <span>{floor.label}</span>
                  </button>
                );
              })}
            </nav>
          ) : null}

          {/* Fixed Body: Left Vertical Elevator Rail + Right Scrollable 2-Column Floor Stream */}
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <nav
              ref={railRef}
              aria-label={zh ? '场景分类电梯' : 'Scenario categories'}
              className="hidden w-36 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-edge-subtle bg-surface-rail p-2 sm:flex"
            >
              {floors.length > 0 ? (
                floors.map((floor) => {
                  const isActive = floor.id === resolvedActiveFloorId;
                  return (
                    <button
                      key={floor.id}
                      type="button"
                      data-elevator-floor={floor.id}
                      aria-current={isActive ? 'location' : undefined}
                      onClick={() => jumpToFloor(floor.id)}
                      className={cn(
                        'flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                        isActive
                          ? 'bg-accent-soft font-semibold text-accent-fg'
                          : 'font-medium text-fg-muted hover:bg-surface-hover hover:text-fg',
                      )}
                    >
                      <span
                        className={cn(
                          'size-1.5 shrink-0 rounded-full bg-current transition-opacity',
                          isActive ? 'opacity-100' : 'opacity-30',
                        )}
                        aria-hidden
                      />
                      <span className="truncate">{floor.label}</span>
                      <span
                        className={cn(
                          'ml-auto text-[11px] tabular-nums',
                          isActive ? 'text-accent-fg/85' : 'text-fg-subtle',
                        )}
                      >
                        {floor.items.length}
                      </span>
                    </button>
                  );
                })
              ) : (
                <div className="px-2 py-2 text-xs text-fg-subtle">
                  {zh ? '无匹配分类' : 'No categories'}
                </div>
              )}

              <div className="mt-auto px-2 pt-3 text-[11px] leading-relaxed text-fg-subtle">
                {zh ? (
                  <>
                    悬停卡片可一键直发
                    <br />
                    点击卡片填入编辑
                  </>
                ) : (
                  <>
                    Hover card to send directly
                    <br />
                    Click card to fill & edit
                  </>
                )}
              </div>
            </nav>

            <div
              ref={scrollContainerRef}
              onScroll={handleScroll}
              data-elevator-scroll
              className="relative min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-3.5 pb-6"
            >
              {floors.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center px-6 text-center text-xs text-fg-subtle">
                  {zh
                    ? `没有找到匹配「${searchQuery}」的场景，按 Esc 回输入框直接告诉 Ada 即可。`
                    : `No scenarios match "${searchQuery}". Press Esc to tell Ada directly.`}
                </div>
              ) : (
                <div className="flex flex-col gap-5">
                  {floors.map((floor) => {
                    const isActive = floor.id === resolvedActiveFloorId;
                    return (
                      <section
                        key={floor.id}
                        data-idea-floor={floor.id}
                        className="flex flex-col gap-2.5"
                      >
                        <div className="flex items-baseline justify-between gap-2 px-0.5">
                          <h3
                            className={cn(
                              'flex items-center gap-1.5 text-xs font-semibold',
                              isActive ? 'text-accent-fg' : 'text-fg',
                            )}
                          >
                            <span
                              className={cn(
                                'size-1.5 rounded-full',
                                isActive ? 'bg-accent' : 'bg-fg-subtle/50',
                              )}
                              aria-hidden
                            />
                            {floor.label}
                          </h3>
                          <span className="truncate text-[11px] text-fg-subtle">
                            {floor.subtitle}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          {floor.items.map((item) => {
                            const tokens = splitPromptTokens(item.prompt, language);
                            return (
                              <div
                                key={item.id}
                                role="button"
                                tabIndex={0}
                                data-idea-card={item.id}
                                onClick={() => handleSelectIdea(item, false)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter' || event.key === ' ') {
                                    event.preventDefault();
                                    handleSelectIdea(item, false);
                                  }
                                }}
                                className="group flex cursor-pointer flex-col gap-2 rounded-xl border border-edge bg-surface-grouped p-3 text-left transition-colors hover:border-accent/60 hover:bg-surface-panel focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                              >
                                <div className="flex items-start gap-2.5">
                                  <div
                                    className={cn(
                                      'flex size-7 shrink-0 items-center justify-center rounded-lg',
                                      cardIconToneClass(item.tone),
                                    )}
                                  >
                                    <IdeaIcon name={item.icon} />
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <div className="text-xs font-semibold leading-snug text-fg">
                                      {item.title}
                                    </div>
                                    <div className="mt-0.5 text-[11px] leading-relaxed text-fg-muted">
                                      {item.desc}
                                    </div>
                                  </div>
                                  {item.directSend && canDirectSend ? (
                                    <button
                                      type="button"
                                      data-idea-direct-send={item.id}
                                      aria-label={zh ? `直接发送：${item.title}` : `Send directly: ${item.title}`}
                                      title={zh ? '直接发送' : 'Send now'}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        handleSelectIdea(item, true);
                                      }}
                                      className="inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-edge bg-surface-panel text-accent-fg opacity-0 transition-[opacity,border-color,background-color,color,box-shadow] hover:border-accent hover:bg-accent hover:text-on-accent focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent group-hover:opacity-100"
                                    >
                                      <ArrowUp className="size-3.5" strokeWidth={2.2} aria-hidden />
                                    </button>
                                  ) : item.navigateHref ? (
                                    <span className="inline-flex size-6 shrink-0 items-center justify-center text-fg-subtle">
                                      <ArrowUpRight className="size-3.5" aria-hidden />
                                    </span>
                                  ) : null}
                                </div>

                                {!item.navigateHref ? (
                                  <div className="line-clamp-2 rounded-lg border border-edge-subtle bg-surface-panel px-2.5 py-1.5 text-[11px] leading-relaxed text-fg-subtle">
                                    {tokens.map((part, index) => (
                                      part.isSlot ? (
                                        <span
                                          key={index}
                                          className="mx-0.5 rounded bg-accent-soft px-1 font-semibold text-accent-fg"
                                        >
                                          {part.text}
                                        </span>
                                      ) : (
                                        <span key={index}>{part.text}</span>
                                      )
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    );
                  })}

                  <div className="pt-1 text-center text-[11px] text-fg-subtle">
                    {zh
                      ? `已展示全部 ${totalScenarioCount} 个场景 · 也可以直接输入告诉 Ada`
                      : `Showing all ${totalScenarioCount} scenarios · or just type directly to Ada`}
                  </div>
                </div>
              )}
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
