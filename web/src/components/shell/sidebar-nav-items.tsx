import * as Popover from '@radix-ui/react-popover';
import {
  ArrowDown,
  ArrowUp,
  MoreHorizontal,
  Pin,
  Puzzle,
  RotateCcw,
} from 'lucide-react';
import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Link, matchPath, useLocation } from 'react-router-dom';

import { AssistantAvatar } from '@/features/assistant/assistant-avatar';
import { useAssistantProfile } from '@/features/assistant/use-assistant-profile';
import { assistantUnreadLabel, useAssistantUnread } from '@/features/assistant/use-assistant-unread';
import { resolveLucideIcon, type LucideIcon } from '@/features/extensions/extension-nav-icon';
import { extensionPagePath } from '@/features/extensions/extension-paths';
import { useUiExtensions } from '@/features/extensions/extension-provider';
import {
  NavContextMenu,
  type NavContextMenuItem,
  type NavContextMenuState,
} from '@/features/navigation/nav-context-menu';
import {
  beginNavPointerDrag,
  isNavClickSuppressed,
} from '@/features/navigation/nav-drag-controller';
import {
  navDragRegistry,
  useNavDragStore,
} from '@/features/navigation/nav-drag-store';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { preloadRouteForPath } from '@/lib/route-preload';
import {
  FLAT_NAV_GROUPS,
  FLAT_SIDEBAR_NAV_ENTRIES,
  productSectionAtLocation,
  type FlatNavGroupId,
} from '@/navigation/product-navigation';
import { PRODUCT_SECTION_ICONS } from '@/navigation/section-icons';
import { useLocaleStore } from '@/stores/locale-store';
import {
  DEFAULT_VISIBLE_NAV_ITEMS,
  MIN_VISIBLE_NAV_ITEMS,
  useNavOrderStore,
} from '@/stores/nav-order-store';

export { DEFAULT_VISIBLE_NAV_ITEMS };

type MenuItem = {
  id: string;
  label: string;
  to: string;
  Icon: LucideIcon;
  active: boolean;
  group: FlatNavGroupId | 'extensions';
};

function rowClass(collapsed: boolean, active: boolean, popover = false): string {
  return cn(
    'flex w-full select-none items-center text-[0.9375rem] font-medium transition-colors duration-150 ease-out',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base',
    popover
      ? 'gap-2 rounded-md px-2 py-1.5 text-left leading-6'
      : collapsed
        ? 'justify-center rounded-xl p-2.5 leading-6'
        : 'gap-2 rounded-lg px-3 py-2.5 text-left leading-6 md:py-1.5',
    active ? 'bg-surface-active text-fg' : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
  );
}

function NavIcon({ Icon }: { Icon: LucideIcon }) {
  return <Icon className="size-4 shrink-0 opacity-90" strokeWidth={1.75} aria-hidden />;
}

function formatCopy(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(vars[key] ?? ''));
}

export function SidebarNavItems({
  collapsed = false,
  onNavigate,
  visibleLimit,
}: {
  collapsed?: boolean;
  onNavigate?: () => void;
  visibleLimit?: number;
}) {
  const { pathname, search } = useLocation();
  const language = useLocaleStore((state) => state.language);
  const m = messages(language);
  const copy = m.productNavigation;
  const activeSection = matchPath('/chat/*', pathname) ? null : productSectionAtLocation(pathname, search);
  const uiExtensions = useUiExtensions();
  const { profile, displayName } = useAssistantProfile();
  const personalUnreadCount = useAssistantUnread();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<NavContextMenuState | null>(null);

  const order = useNavOrderStore((state) => state.order);
  const storedVisibleCount = useNavOrderStore((state) => state.visibleAppCount);
  const moveToVisibleAt = useNavOrderStore((state) => state.moveToVisibleAt);
  const moveToOverflow = useNavOrderStore((state) => state.moveToOverflow);
  const resetNav = useNavOrderStore((state) => state.resetNav);

  const dragPhase = useNavDragStore((state) => state.phase);
  const dragSource = useNavDragStore((state) => state.source);
  const activeZone = useNavDragStore((state) => state.activeZone);
  const previewIndex = useNavDragStore((state) => state.previewIndex);
  const sourceIndex = useNavDragStore((state) => state.sourceIndex);
  const rowPitch = useNavDragStore((state) => state.rowPitch);
  const settlingHiddenId = useNavDragStore((state) => state.settlingHiddenId);
  const announce = useNavDragStore((state) => state.announce);

  const flatBuiltins: MenuItem[] = FLAT_SIDEBAR_NAV_ENTRIES.map((entry) => ({
    id: entry.id,
    label: copy.sections[entry.sectionId],
    to: entry.path,
    Icon: PRODUCT_SECTION_ICONS[entry.sectionId],
    active: activeSection === entry.sectionId,
    group: entry.group,
  }));

  const extensionItems: MenuItem[] = uiExtensions.flatMap((extension) => {
    if (extension.activationEligible === false) return [];
    return (extension.ui?.contributions?.pages ?? [])
      .filter((page) => page.showInNav)
      .map((page) => {
        const to = extensionPagePath(extension.id, page);
        return {
          id: `ext:${extension.id}:${page.id}`,
          label: page.title,
          to,
          Icon: page.navIcon ? resolveLucideIcon(page.navIcon) ?? Puzzle : Puzzle,
          active: pathname === to || pathname.startsWith(`${to}/`),
          group: 'extensions' as const,
        };
      });
  });

  const allItems = [...flatBuiltins, ...extensionItems];
  const byId = new Map(allItems.map((item) => [item.id, item]));
  const orderedIds = [...new Set([...order, ...allItems.map((item) => item.id)])].filter((id) => byId.has(id));
  const ordered = orderedIds.map((id) => byId.get(id)!);

  const requestedLimit = visibleLimit ?? storedVisibleCount;
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(ordered.length, Math.max(MIN_VISIBLE_NAV_ITEMS, Math.round(requestedLimit)))
    : DEFAULT_VISIBLE_NAV_ITEMS;
  const visibleItems = ordered.slice(0, limit);
  const overflow = ordered.slice(limit);
  const overflowActive = overflow.some((item) => item.active);

  const overflowGroups: Array<{ id: string; heading: string; items: MenuItem[] }> = [];
  for (const groupId of FLAT_NAV_GROUPS) {
    const groupItems = overflow.filter((item) => item.group === groupId);
    if (groupItems.length > 0) {
      overflowGroups.push({
        id: `sidebar-more-group-${groupId}`,
        heading: copy.domains[groupId],
        items: groupItems,
      });
    }
  }
  const overflowExtensions = overflow.filter((item) => item.group === 'extensions');
  if (overflowExtensions.length > 0) {
    overflowGroups.push({
      id: 'sidebar-more-extension-apps',
      heading: m.sidebar.extensionAppsHeading,
      items: overflowExtensions,
    });
  }

  // Keep latest sidebar bridge synced for the imperative pointer drag controller.
  const bridgeRef = useRef({ orderedIds, visibleIds: visibleItems.map((item) => item.id), limit, popoverOpen });
  bridgeRef.current = { orderedIds, visibleIds: visibleItems.map((item) => item.id), limit, popoverOpen };

  useLayoutEffect(() => {
    navDragRegistry.sidebarBridge = {
      getOrderedIds: () => bridgeRef.current.orderedIds,
      getVisibleIds: () => bridgeRef.current.visibleIds,
      getVisibleLimit: () => bridgeRef.current.limit,
      isMoreOpen: () => bridgeRef.current.popoverOpen,
      setMoreOpen: (open) => setPopoverOpen(open),
    };
    return () => {
      navDragRegistry.sidebarBridge = null;
      navDragRegistry.sidebarVisibleEl = null;
      navDragRegistry.sidebarMoreTriggerEl = null;
      navDragRegistry.sidebarPopoverEl = null;
    };
  }, []);

  const isDragging = dragPhase === 'dragging' && dragSource !== null;
  const isOverflowDragging = isDragging && dragSource.kind === 'overflow';
  const isVisibleDragging = isDragging && dragSource.kind === 'visible';
  const isHoveringVisible = isDragging && activeZone === 'sidebar-visible' && previewIndex !== null;
  const isHoveringMore =
    isVisibleDragging
    && (activeZone === 'sidebar-more-trigger' || activeZone === 'sidebar-popover');
  const showOverflowSpacer = isOverflowDragging && activeZone === 'sidebar-visible';

  const computeRowShiftY = (index: number): number => {
    if (!isHoveringVisible || previewIndex === null || !dragSource) return 0;
    if (dragSource.kind === 'overflow') {
      return index >= previewIndex ? rowPitch : 0;
    }
    if (sourceIndex === null || index === sourceIndex) return 0;
    if (previewIndex > sourceIndex && index > sourceIndex && index <= previewIndex) {
      return -rowPitch;
    }
    if (previewIndex < sourceIndex && index >= previewIndex && index < sourceIndex) {
      return rowPitch;
    }
    return 0;
  };

  const openItemContextMenu = useCallback(
    (event: MouseEvent<HTMLElement>, item: MenuItem, inPopover: boolean, visibleIndex: number) => {
      event.preventDefault();
      event.stopPropagation();

      const items: NavContextMenuItem[] = inPopover
        ? [
            {
              id: 'pin-to-sidebar',
              label: copy.pinToSidebar,
              icon: Pin,
              onSelect: () => {
                moveToVisibleAt(item.id, visibleItems.length, orderedIds, {
                  fromOverflow: true,
                  visibleLimit: limit,
                });
                announce(formatCopy(copy.navReorderedAria, { label: item.label, position: visibleItems.length + 1 }));
                setPopoverOpen(false);
              },
            },
            { type: 'separator', id: 'sep-reset' },
            {
              id: 'reset-nav',
              label: copy.resetSidebarOrder,
              icon: RotateCcw,
              onSelect: () => {
                resetNav();
                announce(copy.navResetAria);
                setPopoverOpen(false);
              },
            },
          ]
        : [
            {
              id: 'move-up',
              label: copy.moveUp,
              icon: ArrowUp,
              disabled: visibleIndex <= 0,
              onSelect: () => {
                if (visibleIndex <= 0) return;
                moveToVisibleAt(item.id, visibleIndex - 1, orderedIds, { visibleLimit: limit });
                announce(formatCopy(copy.navReorderedAria, { label: item.label, position: visibleIndex }));
              },
            },
            {
              id: 'move-down',
              label: copy.moveDown,
              icon: ArrowDown,
              disabled: visibleIndex >= visibleItems.length - 1,
              onSelect: () => {
                if (visibleIndex >= visibleItems.length - 1) return;
                moveToVisibleAt(item.id, visibleIndex + 1, orderedIds, { visibleLimit: limit });
                announce(formatCopy(copy.navReorderedAria, { label: item.label, position: visibleIndex + 2 }));
              },
            },
            {
              id: 'move-to-more',
              label: copy.moveToMore,
              icon: MoreHorizontal,
              disabled: visibleItems.length <= MIN_VISIBLE_NAV_ITEMS,
              onSelect: () => {
                if (visibleItems.length <= MIN_VISIBLE_NAV_ITEMS) return;
                moveToOverflow(item.id, orderedIds, { fromVisible: true, visibleLimit: limit });
                announce(formatCopy(copy.navMovedToMoreAria, { label: item.label }));
              },
            },
            { type: 'separator', id: 'sep-reset' },
            {
              id: 'reset-nav',
              label: copy.resetSidebarOrder,
              icon: RotateCcw,
              onSelect: () => {
                resetNav();
                announce(copy.navResetAria);
              },
            },
          ];

      setContextMenu({ x: event.clientX, y: event.clientY, items });
    },
    [announce, copy, limit, moveToOverflow, moveToVisibleAt, orderedIds, resetNav, visibleItems.length],
  );

  const handleVisibleKeyDown = (event: KeyboardEvent<HTMLAnchorElement>, item: MenuItem, index: number) => {
    if (!event.altKey) return;
    if (event.key === 'ArrowUp' && index > 0) {
      event.preventDefault();
      moveToVisibleAt(item.id, index - 1, orderedIds, { visibleLimit: limit });
      announce(formatCopy(copy.navReorderedAria, { label: item.label, position: index }));
    } else if (event.key === 'ArrowDown' && index < visibleItems.length - 1) {
      event.preventDefault();
      moveToVisibleAt(item.id, index + 1, orderedIds, { visibleLimit: limit });
      announce(formatCopy(copy.navReorderedAria, { label: item.label, position: index + 2 }));
    }
  };

  const renderLink = (item: MenuItem, options: { inPopover: boolean; index: number }) => {
    const { inPopover, index } = options;
    const isSourceHidden =
      (isDragging && dragSource.id === item.id && (inPopover ? dragSource.kind === 'overflow' : dragSource.kind === 'visible'))
      || (!inPopover && settlingHiddenId === item.id);
    const shiftY = !inPopover ? computeRowShiftY(index) : 0;

    return (
      <Link
        key={item.id}
        to={item.to}
        draggable={false}
        data-nav-slot-id={item.id}
        aria-current={item.active ? 'page' : undefined}
        aria-label={collapsed && !inPopover ? item.label : undefined}
        className={cn(
          rowClass(collapsed, item.active, inPopover),
          !inPopover && isDragging && 'transition-[transform,opacity,background-color,color] duration-200 [transition-timing-function:cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none',
          isSourceHidden && (inPopover ? 'opacity-35' : 'pointer-events-none opacity-0'),
        )}
        style={
          !inPopover && shiftY !== 0
            ? { transform: `translate3d(0, ${shiftY}px, 0)` }
            : !inPopover && isDragging
              ? { transform: 'translate3d(0, 0, 0)' }
              : undefined
        }
        title={item.label}
        onPointerDown={(event) => {
          beginNavPointerDrag(event, {
            kind: inPopover ? 'overflow' : 'visible',
            id: item.id,
            label: item.label,
            Icon: item.Icon,
          });
        }}
        onContextMenu={(event) => openItemContextMenu(event, item, inPopover, index)}
        onKeyDown={!inPopover ? (event) => handleVisibleKeyDown(event, item, index) : undefined}
        onMouseEnter={() => preloadRouteForPath(item.to)}
        onFocus={() => preloadRouteForPath(item.to)}
        onClick={(event) => {
          if (isNavClickSuppressed()) {
            event.preventDefault();
            return;
          }
          setPopoverOpen(false);
          onNavigate?.();
        }}
      >
        <NavIcon Icon={item.Icon} />
        {!collapsed || inPopover ? <span className="truncate">{item.label}</span> : null}
      </Link>
    );
  };

  return (
    <>
      <Link
        to="/assistant"
        draggable={false}
        aria-current={pathname === '/assistant' ? 'page' : undefined}
        className={cn('relative', rowClass(collapsed, pathname === '/assistant'))}
        title={displayName}
        onMouseEnter={() => preloadRouteForPath('/assistant')}
        onFocus={() => preloadRouteForPath('/assistant')}
        onClick={onNavigate}
      >
        <span className="flex size-5 shrink-0 items-center justify-center" aria-hidden>
          <AssistantAvatar appearance={profile?.appearance ?? 'loopi'} agentId={profile?.agentId} className="size-5" />
        </span>
        {!collapsed && <span className="min-w-0 flex-1 truncate">{displayName}</span>}
        {personalUnreadCount > 0 && <span
          aria-label={language === 'zh' ? `${personalUnreadCount} 条未读消息` : `${personalUnreadCount} unread messages`}
          className={cn('shrink-0 rounded-full bg-accent/15 px-1.5 text-center text-[10px] font-semibold leading-5 tabular-nums text-accent',
            collapsed ? 'absolute right-0 top-0 min-w-4 leading-4' : 'min-w-5')}
        >{assistantUnreadLabel(personalUnreadCount)}</span>}
      </Link>

      <div
        ref={(node) => {
          navDragRegistry.sidebarVisibleEl = node;
        }}
        data-nav-visible-list=""
        className={cn(
          'relative flex flex-col gap-0.5 rounded-xl transition-colors duration-150',
          isOverflowDragging && 'bg-accent-soft/20 ring-1 ring-accent/25',
        )}
      >
        {isHoveringVisible && previewIndex !== null ? (
          <div
            aria-hidden="true"
            data-nav-drop-pocket=""
            className="pointer-events-none absolute inset-x-0 top-0 rounded-lg border border-dashed border-accent/40 bg-accent-soft/35 transition-transform duration-200 [transition-timing-function:cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
            style={{
              height: `${Math.max(32, rowPitch - 2)}px`,
              transform: `translate3d(0, ${previewIndex * rowPitch}px, 0)`,
            }}
          />
        ) : null}

        {visibleItems.map((item, index) => renderLink(item, { inPopover: false, index }))}

        <div
          aria-hidden="true"
          className="pointer-events-none shrink-0 transition-[height] duration-180 [transition-timing-function:cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
          style={{ height: showOverflowSpacer ? `${rowPitch}px` : '0px' }}
        />
      </div>

      {overflow.length > 0 ? (
        <Popover.Root open={popoverOpen} onOpenChange={setPopoverOpen}>
          <Popover.Trigger asChild>
            <button
              ref={(node) => {
                navDragRegistry.sidebarMoreTriggerEl = node;
              }}
              type="button"
              data-nav-more-trigger=""
              aria-label={m.sidebar.moreAppsAria}
              title={m.sidebar.moreApps}
              className={cn(
                'flex w-full select-none items-center text-[0.9375rem] font-medium leading-6 transition-colors duration-150 ease-out',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base',
                collapsed ? 'justify-center rounded-xl p-2.5' : 'gap-2 rounded-lg px-3 py-2.5 text-left md:py-1.5',
                isHoveringMore && 'bg-accent-soft/55 text-accent-fg ring-1 ring-accent/45',
                !isHoveringMore && (popoverOpen || overflowActive
                  ? 'bg-surface-active text-fg'
                  : 'text-fg-muted hover:bg-surface-hover hover:text-fg'),
              )}
            >
              <MoreHorizontal className="size-4 shrink-0 opacity-90" strokeWidth={1.75} aria-hidden />
              {!collapsed ? <span className="truncate">{m.sidebar.moreApps}</span> : null}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              ref={(node) => {
                navDragRegistry.sidebarPopoverEl = node;
              }}
              side="right"
              align="start"
              sideOffset={8}
              collisionPadding={8}
              data-nav-popover-list=""
              className={cn(
                'z-50 max-h-[min(32rem,var(--radix-popover-content-available-height))] min-w-[14rem] max-w-[20rem] overflow-y-auto rounded-lg border border-edge bg-surface-overlay p-1.5 shadow-popover',
                'transition-opacity duration-150',
                isOverflowDragging && activeZone === 'sidebar-visible' && 'opacity-45',
                isVisibleDragging && activeZone === 'sidebar-popover' && 'ring-1 ring-accent/45',
              )}
              onOpenAutoFocus={(event) => event.preventDefault()}
              onPointerDownOutside={(event) => {
                if (isDragging) event.preventDefault();
              }}
              onInteractOutside={(event) => {
                if (isDragging) event.preventDefault();
              }}
            >
              <nav className="flex flex-col gap-1.5" aria-label={m.sidebar.moreAppsAria}>
                {overflowGroups.map((group, groupIndex) => (
                  <section key={group.id} aria-labelledby={group.id}>
                    <div
                      id={group.id}
                      className={cn(
                        'px-2 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle',
                        groupIndex === 0 ? 'pt-0.5' : 'pt-1',
                      )}
                    >
                      {group.heading}
                    </div>
                    <div className="flex flex-col gap-0.5">
                      {group.items.map((item, itemIndex) =>
                        renderLink(item, { inPopover: true, index: itemIndex }),
                      )}
                    </div>
                  </section>
                ))}
              </nav>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      ) : null}

      <NavContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </>
  );
}
