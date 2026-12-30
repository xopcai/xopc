import * as Popover from '@radix-ui/react-popover';
import {
  ArrowDown,
  ArrowUp,
  MoreHorizontal,
  Pin,
  Puzzle,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom';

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
import { NavItemIcon } from '@/features/navigation/nav-item-icon';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { interpolateTemplate } from '@/lib/format-template';
import { preloadRouteForPath } from '@/lib/route-preload';
import {
  FLAT_SIDEBAR_NAV_ENTRIES,
  productDomainAtPath,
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
import {
  resolveRememberedRoute,
  useNavRouteMemoryStore,
} from '@/stores/nav-route-memory-store';
import {
  resolveDefaultHubPath,
  useSectionTabOrderStore,
} from '@/stores/section-tab-order-store';

export { DEFAULT_VISIBLE_NAV_ITEMS };
export const MORE_SEARCH_THRESHOLD = 12;
const GENERIC_EXTENSION_NAV_ICON = 'layout-dashboard';

type MenuItem = {
  id: string;
  label: string;
  to: string;
  Icon: LucideIcon;
  active: boolean;
  group: FlatNavGroupId | 'extensions';
  isCustomApp?: boolean;
  iconUrl?: string;
  monogram?: string;
};

function rowClass(collapsed: boolean, active: boolean): string {
  return cn(
    'relative z-[1] flex w-full select-none items-center text-[0.9375rem] font-medium transition-colors duration-150 ease-out',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base',
    collapsed
      ? 'justify-center rounded-xl p-2.5 leading-6'
      : 'gap-2 rounded-lg px-3 py-2.5 text-left leading-6 md:py-1.5',
    active ? 'bg-surface-active text-fg' : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
  );
}

const formatCopy = interpolateTemplate;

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
  const navigate = useNavigate();
  const language = useLocaleStore((state) => state.language);
  const m = messages(language);
  const copy = m.productNavigation;
  const activeDomain = matchPath('/chat/*', pathname) ? null : productDomainAtPath(pathname);
  const activeSection = matchPath('/chat/*', pathname) ? null : productSectionAtLocation(pathname, search);
  const uiExtensions = useUiExtensions();
  const { profile, displayName } = useAssistantProfile();
  const personalUnreadCount = useAssistantUnread();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [moreQuery, setMoreQuery] = useState('');
  const [contextMenu, setContextMenu] = useState<NavContextMenuState | null>(null);

  const order = useNavOrderStore((state) => state.order);
  const storedVisibleCount = useNavOrderStore((state) => state.visibleAppCount);
  const moveToVisibleAt = useNavOrderStore((state) => state.moveToVisibleAt);
  const moveToOverflow = useNavOrderStore((state) => state.moveToOverflow);
  const resetNav = useNavOrderStore((state) => state.resetNav);
  const rememberedRoutes = useNavRouteMemoryStore((state) => state.routes);
  const sectionTabOrders = useSectionTabOrderStore((state) => state.orders);

  const dragPhase = useNavDragStore((state) => state.phase);
  const dragSource = useNavDragStore((state) => state.source);
  const activeZone = useNavDragStore((state) => state.activeZone);
  const previewIndex = useNavDragStore((state) => state.previewIndex);
  const sourceIndex = useNavDragStore((state) => state.sourceIndex);
  const sourceOverflowIndex = useNavDragStore((state) => state.sourceOverflowIndex);
  const rowPitch = useNavDragStore((state) => state.rowPitch);
  const overflowSlots = useNavDragStore((state) => state.overflowSlots);
  const overflowAppendSlot = useNavDragStore((state) => state.overflowAppendSlot);
  const overflowColumns = useNavDragStore((state) => state.overflowColumns);
  const settlingHiddenId = useNavDragStore((state) => state.settlingHiddenId);
  const settlingHiddenZone = useNavDragStore((state) => state.settlingHiddenZone);
  const announce = useNavDragStore((state) => state.announce);

  const flatBuiltins: MenuItem[] = FLAT_SIDEBAR_NAV_ENTRIES.map((entry) => {
    const active = entry.group === 'capabilities'
      ? activeDomain === 'capabilities'
      : activeSection === entry.sectionId;
    const defaultPath = entry.group === 'capabilities'
      ? resolveDefaultHubPath('capabilities', sectionTabOrders)
      : entry.group === 'work'
        ? resolveDefaultHubPath('work', sectionTabOrders)
        : entry.group === 'space'
          ? resolveDefaultHubPath('library', sectionTabOrders)
          : entry.path;
    return {
      id: entry.id,
      label: entry.group === 'capabilities' ? copy.domains.capabilities : copy.sections[entry.sectionId],
      to: resolveRememberedRoute(rememberedRoutes, entry.id, defaultPath, active),
      Icon: PRODUCT_SECTION_ICONS[entry.sectionId],
      active,
      group: entry.group,
    };
  });

  const extensionItems: MenuItem[] = uiExtensions.flatMap((extension) => {
    if (extension.activationEligible === false) return [];
    const iconUrl = extension.branding?.iconUrl;
    return (extension.ui?.contributions?.pages ?? [])
      .filter((page) => page.showInNav)
      .map((page) => {
        const defaultTo = extensionPagePath(extension.id, page);
        const id = `ext:${extension.id}:${page.id}`;
        const active = pathname === defaultTo || pathname.startsWith(`${defaultTo}/`);
        const rawNavIcon = page.navIcon?.trim().toLowerCase() ?? '';
        const resolvedIcon = rawNavIcon ? resolveLucideIcon(rawNavIcon) : undefined;
        const usesGenericIcon = !resolvedIcon || rawNavIcon === GENERIC_EXTENSION_NAV_ICON;
        const monogram = !iconUrl && usesGenericIcon
          ? (page.title.trim().slice(0, 1).toUpperCase() || undefined)
          : undefined;
        return {
          id,
          label: page.title,
          to: resolveRememberedRoute(rememberedRoutes, id, defaultTo, active),
          Icon: resolvedIcon ?? Puzzle,
          active,
          group: 'extensions' as const,
          isCustomApp: true,
          iconUrl,
          monogram,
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

  const showMoreSearch = overflow.length > MORE_SEARCH_THRESHOLD;
  const normalizedQuery = showMoreSearch ? moreQuery.trim().toLowerCase() : '';
  const isMoreFiltered = normalizedQuery.length > 0;
  const displayedOverflow = isMoreFiltered
    ? overflow.filter((item) => item.label.toLowerCase().includes(normalizedQuery))
    : overflow;

  const handlePopoverOpenChange = useCallback((nextOpen: boolean) => {
    setPopoverOpen(nextOpen);
    if (!nextOpen) {
      setMoreQuery('');
    }
  }, []);

  // Keep latest sidebar bridge synced for the imperative pointer drag controller.
  const bridgeRef = useRef({
    orderedIds,
    visibleIds: visibleItems.map((item) => item.id),
    limit,
    popoverOpen,
    isMoreFiltered,
  });
  bridgeRef.current = {
    orderedIds,
    visibleIds: visibleItems.map((item) => item.id),
    limit,
    popoverOpen,
    isMoreFiltered,
  };

  useLayoutEffect(() => {
    navDragRegistry.sidebarBridge = {
      getOrderedIds: () => bridgeRef.current.orderedIds,
      getVisibleIds: () => bridgeRef.current.visibleIds,
      getVisibleLimit: () => bridgeRef.current.limit,
      isMoreOpen: () => bridgeRef.current.popoverOpen,
      setMoreOpen: (open) => handlePopoverOpenChange(open),
      isMoreFiltered: () => bridgeRef.current.isMoreFiltered,
    };
    return () => {
      navDragRegistry.sidebarBridge = null;
      navDragRegistry.sidebarVisibleEl = null;
      navDragRegistry.sidebarMoreTriggerEl = null;
      navDragRegistry.sidebarPopoverEl = null;
      navDragRegistry.sidebarPopoverGridEl = null;
    };
  }, [handlePopoverOpenChange]);

  const isDragging = dragPhase === 'dragging' && dragSource !== null;

  // Keep iframes from swallowing outside clicks or drag moves while the popover / drag is active,
  // and dismiss the popover reliably on capture-phase outside clicks or window blur.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (popoverOpen || isDragging) {
      document.documentElement.dataset.navMoreOpen = 'true';
    } else {
      delete document.documentElement.dataset.navMoreOpen;
    }
    return () => {
      delete document.documentElement.dataset.navMoreOpen;
    };
  }, [popoverOpen, isDragging]);

  useEffect(() => {
    if (!popoverOpen || isDragging || typeof document === 'undefined') return;
    const onDocumentPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (navDragRegistry.sidebarPopoverEl?.contains(target)) return;
      if (navDragRegistry.sidebarMoreTriggerEl?.contains(target)) return;
      if (navDragRegistry.sidebarVisibleEl?.contains(target)) return;
      if (target.closest('[data-nav-context-menu]')) return;
      handlePopoverOpenChange(false);
    };
    const onWindowBlur = () => {
      handlePopoverOpenChange(false);
    };
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      document.removeEventListener('pointerdown', onDocumentPointerDown, true);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [popoverOpen, isDragging, handlePopoverOpenChange]);
  const isOverflowDragging = isDragging && dragSource.kind === 'overflow';
  const isVisibleDragging = isDragging && dragSource.kind === 'visible';
  const isHoveringVisible = isDragging && activeZone === 'sidebar-visible' && previewIndex !== null;
  const isHoveringPopoverGrid =
    isDragging && !isMoreFiltered && activeZone === 'sidebar-popover' && previewIndex !== null;
  const isHoveringMore =
    isVisibleDragging
    && (activeZone === 'sidebar-more-trigger' || activeZone === 'sidebar-popover');
  const showOverflowSpacer = isOverflowDragging && activeZone === 'sidebar-visible';
  const showGridAppendSpacer =
    isVisibleDragging
    && !isMoreFiltered
    && activeZone === 'sidebar-popover'
    && overflowAppendSlot !== null
    && overflowSlots.length > 0
    && overflowSlots.length % Math.max(1, overflowColumns) === 0;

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

  const computeOverflowTileShift = (index: number): { x: number; y: number } | null => {
    if (!isHoveringPopoverGrid || previewIndex === null || !dragSource || overflowSlots.length === 0) {
      return null;
    }
    const currentSlot = overflowSlots[index];
    if (!currentSlot) return null;

    let targetSlotIdx: number | null = null;
    if (dragSource.kind === 'visible') {
      if (index >= previewIndex) {
        targetSlotIdx = index + 1;
      }
    } else if (sourceOverflowIndex !== null && index !== sourceOverflowIndex) {
      if (previewIndex > sourceOverflowIndex && index > sourceOverflowIndex && index <= previewIndex) {
        targetSlotIdx = index - 1;
      } else if (previewIndex < sourceOverflowIndex && index >= previewIndex && index < sourceOverflowIndex) {
        targetSlotIdx = index + 1;
      }
    }

    if (targetSlotIdx === null) return null;
    const targetSlot =
      targetSlotIdx < overflowSlots.length
        ? overflowSlots[targetSlotIdx]
        : targetSlotIdx === overflowSlots.length
          ? overflowAppendSlot
          : null;
    if (!targetSlot) return null;
    return {
      x: targetSlot.relLeft - currentSlot.relLeft,
      y: targetSlot.relTop - currentSlot.relTop,
    };
  };

  const gridPocketSlot =
    isHoveringPopoverGrid && previewIndex !== null
      ? (previewIndex < overflowSlots.length ? overflowSlots[previewIndex] : overflowAppendSlot)
      : null;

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
                handlePopoverOpenChange(false);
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
                handlePopoverOpenChange(false);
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
    [
      announce,
      copy,
      handlePopoverOpenChange,
      limit,
      moveToOverflow,
      moveToVisibleAt,
      orderedIds,
      resetNav,
      visibleItems.length,
    ],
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

  const handleOverflowKeyDown = (event: KeyboardEvent<HTMLAnchorElement>, item: MenuItem, index: number) => {
    if (!event.altKey || isMoreFiltered) return;
    const cols = 3;
    let delta = 0;
    if (event.key === 'ArrowLeft') delta = -1;
    else if (event.key === 'ArrowRight') delta = 1;
    else if (event.key === 'ArrowUp') delta = -cols;
    else if (event.key === 'ArrowDown') delta = cols;
    else return;

    const targetIndex = Math.max(0, Math.min(overflow.length - 1, index + delta));
    if (targetIndex === index) return;
    event.preventDefault();
    moveToOverflow(item.id, orderedIds, {
      fromVisible: false,
      visibleLimit: limit,
      overflowInsertIndex: targetIndex,
    });
    announce(formatCopy(copy.navReorderedAria, { label: item.label, position: targetIndex + 1 }));
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && displayedOverflow.length > 0) {
      event.preventDefault();
      const first = displayedOverflow[0];
      handlePopoverOpenChange(false);
      onNavigate?.();
      void navigate(first.to);
    }
  };

  const renderVisibleLink = (item: MenuItem, index: number) => {
    const isSourceHidden =
      (isVisibleDragging && dragSource.id === item.id)
      || (settlingHiddenId === item.id && settlingHiddenZone === 'visible');
    const shiftY = computeRowShiftY(index);

    return (
      <Link
        key={item.id}
        to={item.to}
        draggable={false}
        data-nav-slot-id={item.id}
        data-nav-custom-app={item.isCustomApp ? 'true' : undefined}
        aria-current={item.active ? 'page' : undefined}
        aria-label={collapsed ? item.label : undefined}
        className={cn(
          rowClass(collapsed, item.active),
          isDragging && 'transition-[transform,opacity,background-color,color] duration-200 [transition-timing-function:cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none',
          isSourceHidden && 'pointer-events-none opacity-0',
        )}
        style={
          shiftY !== 0
            ? { transform: `translate3d(0, ${shiftY}px, 0)` }
            : isDragging
              ? { transform: 'translate3d(0, 0, 0)' }
              : undefined
        }
        title={item.isCustomApp ? `${item.label} · ${copy.customAppBadge}` : item.label}
        onPointerDown={(event) => {
          beginNavPointerDrag(event, {
            kind: 'visible',
            id: item.id,
            label: item.label,
            Icon: item.Icon,
            isCustomApp: item.isCustomApp,
            iconUrl: item.iconUrl,
            monogram: item.monogram,
          });
        }}
        onContextMenu={(event) => openItemContextMenu(event, item, false, index)}
        onKeyDown={(event) => handleVisibleKeyDown(event, item, index)}
        onMouseEnter={() => preloadRouteForPath(item.to)}
        onFocus={() => preloadRouteForPath(item.to)}
        onClick={(event) => {
          if (isNavClickSuppressed()) {
            event.preventDefault();
            return;
          }
          handlePopoverOpenChange(false);
          onNavigate?.();
        }}
      >
        <NavItemIcon
          Icon={item.Icon}
          variant="row"
          isCustomApp={item.isCustomApp}
          iconUrl={item.iconUrl}
          monogram={item.monogram}
        />
        {!collapsed ? <span className="truncate">{item.label}</span> : null}
      </Link>
    );
  };

  const renderOverflowTile = (item: MenuItem, index: number) => {
    const isDraggedSource = isOverflowDragging && dragSource.id === item.id;
    const isSettlingSource = settlingHiddenId === item.id && settlingHiddenZone === 'overflow';
    const isHiddenInGrid =
      isSettlingSource || (isDraggedSource && activeZone === 'sidebar-popover');
    const isFadedOutsideGrid = isDraggedSource && activeZone !== 'sidebar-popover';
    const shift = !isMoreFiltered ? computeOverflowTileShift(index) : null;

    return (
      <Link
        key={item.id}
        to={item.to}
        draggable={false}
        data-nav-slot-id={item.id}
        data-nav-custom-app={item.isCustomApp ? 'true' : undefined}
        aria-current={item.active ? 'page' : undefined}
        title={item.isCustomApp ? `${item.label} · ${copy.customAppBadge}` : item.label}
        className={cn(
          'flex min-w-0 select-none flex-col items-center justify-center gap-1.5 rounded-xl px-1.5 py-2 text-center',
          'transition-colors duration-150 ease-out',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-overlay',
          isMoreFiltered ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing',
          item.active ? 'bg-surface-active text-fg' : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
          isDragging && !isMoreFiltered && 'transition-[transform,opacity,background-color,color] duration-200 [transition-timing-function:cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none',
          isHiddenInGrid && 'pointer-events-none opacity-0',
          isFadedOutsideGrid && 'opacity-35',
        )}
        style={
          shift !== null
            ? { transform: `translate3d(${shift.x}px, ${shift.y}px, 0)` }
            : isDragging && !isMoreFiltered
              ? { transform: 'translate3d(0, 0, 0)' }
              : undefined
        }
        onPointerDown={(event) => {
          if (isMoreFiltered) return;
          beginNavPointerDrag(event, {
            kind: 'overflow',
            id: item.id,
            label: item.label,
            Icon: item.Icon,
            isCustomApp: item.isCustomApp,
            iconUrl: item.iconUrl,
            monogram: item.monogram,
          });
        }}
        onContextMenu={(event) => openItemContextMenu(event, item, true, index)}
        onKeyDown={(event) => handleOverflowKeyDown(event, item, index)}
        onMouseEnter={() => preloadRouteForPath(item.to)}
        onFocus={() => preloadRouteForPath(item.to)}
        onClick={(event) => {
          if (isNavClickSuppressed()) {
            event.preventDefault();
            return;
          }
          handlePopoverOpenChange(false);
          onNavigate?.();
        }}
      >
        <NavItemIcon
          Icon={item.Icon}
          variant="tile"
          isCustomApp={item.isCustomApp}
          iconUrl={item.iconUrl}
          monogram={item.monogram}
        />
        <span className="w-full truncate text-xs font-medium leading-4">{item.label}</span>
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

        {visibleItems.map((item, index) => renderVisibleLink(item, index))}

        <div
          aria-hidden="true"
          className="pointer-events-none shrink-0"
          style={{ height: showOverflowSpacer ? `${rowPitch}px` : '0px' }}
        />
      </div>

      {overflow.length > 0 ? (
        <Popover.Root open={popoverOpen} onOpenChange={handlePopoverOpenChange}>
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
                'z-50 flex w-[min(calc(100vw-2rem),17.75rem)] flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay p-2.5 shadow-popover',
                showMoreSearch
                  ? 'h-[min(26.5rem,var(--radix-popover-content-available-height))]'
                  : 'max-h-[min(26.5rem,var(--radix-popover-content-available-height))]',
                'transition-opacity duration-150',
                isOverflowDragging && activeZone === 'sidebar-visible' && 'opacity-45',
                isVisibleDragging && activeZone === 'sidebar-popover' && 'ring-1 ring-accent/45',
              )}
              onOpenAutoFocus={(event) => event.preventDefault()}
              onEscapeKeyDown={(event) => {
                if (moreQuery.length > 0) {
                  event.preventDefault();
                  setMoreQuery('');
                }
              }}
              onPointerDownOutside={(event) => {
                const target = event.target instanceof Element ? event.target : null;
                if (isDragging || (target && navDragRegistry.sidebarVisibleEl?.contains(target))) {
                  event.preventDefault();
                }
              }}
              onInteractOutside={(event) => {
                const target = event.target instanceof Element ? event.target : null;
                if (isDragging || (target && navDragRegistry.sidebarVisibleEl?.contains(target))) {
                  event.preventDefault();
                }
              }}
            >
              {showMoreSearch ? (
                <div className="mb-2.5 flex items-center gap-2 rounded-full border border-edge bg-surface-base/70 px-3 py-1.5 transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20">
                  <Search className="size-3.5 shrink-0 text-fg-subtle" strokeWidth={1.75} aria-hidden />
                  <input
                    type="text"
                    value={moreQuery}
                    onChange={(event) => setMoreQuery(event.target.value)}
                    onKeyDown={handleSearchKeyDown}
                    placeholder={copy.searchMoreApps}
                    aria-label={copy.searchMoreApps}
                    data-nav-more-search=""
                    className="min-w-0 flex-1 bg-transparent text-xs leading-5 text-fg placeholder:text-fg-subtle"
                  />
                  {moreQuery.length > 0 ? (
                    <button
                      type="button"
                      aria-label={m.closeMenu}
                      className="flex size-4 shrink-0 items-center justify-center rounded-full text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
                      onClick={() => setMoreQuery('')}
                    >
                      <X className="size-3" strokeWidth={2} aria-hidden />
                    </button>
                  ) : null}
                </div>
              ) : null}

              <nav
                className="app-sidebar-nav-scroll min-h-0 flex-1 overflow-y-auto overscroll-y-contain"
                aria-label={m.sidebar.moreAppsAria}
              >
                {displayedOverflow.length > 0 ? (
                  <div
                    ref={(node) => {
                      navDragRegistry.sidebarPopoverGridEl = node;
                    }}
                    data-nav-popover-grid=""
                    className="relative grid grid-cols-3 gap-1.5"
                  >
                    {gridPocketSlot ? (
                      <div
                        aria-hidden="true"
                        data-nav-grid-drop-pocket=""
                        className="pointer-events-none absolute left-0 top-0 rounded-xl border border-dashed border-accent/45 bg-accent-soft/35 transition-transform duration-200 [transition-timing-function:cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
                        style={{
                          width: `${gridPocketSlot.width}px`,
                          height: `${gridPocketSlot.height}px`,
                          transform: `translate3d(${gridPocketSlot.relLeft}px, ${gridPocketSlot.relTop}px, 0)`,
                        }}
                      />
                    ) : null}

                    {displayedOverflow.map((item, index) => renderOverflowTile(item, index))}

                    {showGridAppendSpacer && overflowAppendSlot ? (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none"
                        style={{ height: `${overflowAppendSlot.height}px` }}
                      />
                    ) : null}
                  </div>
                ) : (
                  <p className="flex h-full min-h-[8rem] items-center justify-center text-center text-xs text-fg-subtle">
                    {copy.searchMoreAppsEmpty}
                  </p>
                )}
              </nav>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      ) : null}

      <NavContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </>
  );
}
