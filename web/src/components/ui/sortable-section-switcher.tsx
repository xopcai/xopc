import {
  ArrowLeft,
  ArrowLeftToLine,
  ArrowRight,
  RotateCcw,
  type LucideIcon,
} from 'lucide-react';
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { Link } from 'react-router-dom';

import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { useHorizontalTabReorder } from '@/components/ui/use-horizontal-tab-reorder';
import {
  NavContextMenu,
  type NavContextMenuItem,
  type NavContextMenuState,
} from '@/features/navigation/nav-context-menu';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { interpolateTemplate } from '@/lib/format-template';
import { preloadRouteForPath } from '@/lib/route-preload';
import { useLocaleStore } from '@/stores/locale-store';
import {
  resolveRememberedRoute,
  useNavRouteMemoryStore,
} from '@/stores/nav-route-memory-store';
import {
  isCustomSectionOrder,
  resolveOrderedSections,
  useSectionTabOrderStore,
  type SectionTabOrderScope,
} from '@/stores/section-tab-order-store';

export interface SortableSectionItem<T extends string = string> {
  id: T;
  label: string;
  to: string;
  icon: LucideIcon;
  memoryKey: string;
}

export function SortableSectionSwitcher<T extends string>({
  scope,
  active,
  ariaLabel,
  items,
}: {
  scope: SectionTabOrderScope;
  active: T;
  ariaLabel: string;
  items: readonly SortableSectionItem<T>[];
}) {
  const language = useLocaleStore((state) => state.language);
  const copy = messages(language).productNavigation;
  const rememberedRoutes = useNavRouteMemoryStore((state) => state.routes);
  const storedOrder = useSectionTabOrderStore((state) => state.orders[scope]);
  const moveItem = useSectionTabOrderStore((state) => state.moveItem);
  const moveToFront = useSectionTabOrderStore((state) => state.moveToFront);
  const resetScope = useSectionTabOrderStore((state) => state.resetScope);

  const trackRef = useRef<HTMLElement>(null);
  const pendingFocusIdRef = useRef<T | null>(null);
  const [contextMenu, setContextMenu] = useState<NavContextMenuState | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const defaultIds = useMemo(() => items.map((item) => item.id), [items]);
  const orderedIds = useMemo(
    () => resolveOrderedSections(storedOrder, defaultIds),
    [storedOrder, defaultIds],
  );
  const orderedItems = useMemo(() => {
    const byId = new Map(items.map((item) => [item.id, item]));
    return orderedIds
      .map((id) => byId.get(id))
      .filter((item): item is SortableSectionItem<T> => item !== undefined);
  }, [items, orderedIds]);

  const activeItem = items.find((item) => item.id === active) ?? orderedItems[0] ?? items[0];
  const hasCustomOrder = isCustomSectionOrder(storedOrder, defaultIds);

  const announceMove = useCallback(
    (label: string, positionIndex: number) => {
      setAnnouncement(
        interpolateTemplate(copy.navReorderedAria, {
          label,
          position: positionIndex + 1,
        }),
      );
    },
    [copy.navReorderedAria],
  );

  const handleReorder = useCallback(
    (draggedId: string, toIndex: number) => {
      const target = items.find((item) => item.id === draggedId);
      if (!target) return;
      moveItem(scope, defaultIds, target.id, toIndex);
      announceMove(target.label, toIndex);
    },
    [announceMove, defaultIds, items, moveItem, scope],
  );

  const {
    draggingId,
    settlingId,
    settlingMode,
    isReordering,
    shifts,
    pocket,
    handleTabPointerDown,
    handleClickCapture,
  } = useHorizontalTabReorder({
    containerRef: trackRef,
    itemCount: orderedItems.length,
    onReorder: handleReorder,
  });

  // Preserve keyboard focus on the moved tab after Alt+Arrow reordering mutates DOM order.
  useLayoutEffect(() => {
    const focusId = pendingFocusIdRef.current;
    if (!focusId) return;
    pendingFocusIdRef.current = null;
    const target = trackRef.current
      ? Array.from(trackRef.current.querySelectorAll<HTMLElement>('[data-sortable-tab-id]'))
          .find((el) => el.dataset.sortableTabId === focusId) ?? null
      : null;
    target?.focus({ preventScroll: true });
  }, [orderedIds]);

  const openContextMenu = useCallback(
    (event: MouseEvent<HTMLElement>, item: SortableSectionItem<T>, index: number) => {
      event.preventDefault();
      event.stopPropagation();
      if (isReordering) return;

      const menuItems: NavContextMenuItem[] = [
        {
          id: 'move-to-front',
          label: copy.moveToFront,
          icon: ArrowLeftToLine,
          disabled: index <= 0,
          onSelect: () => {
            if (index <= 0) return;
            moveToFront(scope, defaultIds, item.id);
            announceMove(item.label, 0);
          },
        },
        {
          id: 'move-left',
          label: copy.moveLeft,
          icon: ArrowLeft,
          disabled: index <= 0,
          onSelect: () => {
            if (index <= 0) return;
            moveItem(scope, defaultIds, item.id, index - 1);
            announceMove(item.label, index - 1);
          },
        },
        {
          id: 'move-right',
          label: copy.moveRight,
          icon: ArrowRight,
          disabled: index >= orderedItems.length - 1,
          onSelect: () => {
            if (index >= orderedItems.length - 1) return;
            moveItem(scope, defaultIds, item.id, index + 1);
            announceMove(item.label, index + 1);
          },
        },
        { type: 'separator', id: 'sep-reset' },
        {
          id: 'reset-tab-order',
          label: copy.resetTabOrder,
          icon: RotateCcw,
          disabled: !hasCustomOrder,
          onSelect: () => {
            resetScope(scope);
            setAnnouncement(copy.tabOrderResetAria);
          },
        },
      ];

      setContextMenu({ x: event.clientX, y: event.clientY, items: menuItems });
    },
    [
      announceMove,
      copy.moveLeft,
      copy.moveRight,
      copy.moveToFront,
      copy.resetTabOrder,
      copy.tabOrderResetAria,
      defaultIds,
      hasCustomOrder,
      isReordering,
      moveItem,
      moveToFront,
      orderedItems.length,
      resetScope,
      scope,
    ],
  );

  const handleTabKeyDown = useCallback(
    (event: KeyboardEvent<HTMLAnchorElement>, item: SortableSectionItem<T>, index: number) => {
      if (!event.altKey) return;
      if (event.key === 'ArrowLeft' && index > 0) {
        event.preventDefault();
        pendingFocusIdRef.current = item.id;
        moveItem(scope, defaultIds, item.id, index - 1);
        announceMove(item.label, index - 1);
      } else if (event.key === 'ArrowRight' && index < orderedItems.length - 1) {
        event.preventDefault();
        pendingFocusIdRef.current = item.id;
        moveItem(scope, defaultIds, item.id, index + 1);
        announceMove(item.label, index + 1);
      } else if (event.key === 'Home' && index > 0) {
        event.preventDefault();
        pendingFocusIdRef.current = item.id;
        moveToFront(scope, defaultIds, item.id);
        announceMove(item.label, 0);
      }
    },
    [announceMove, defaultIds, moveItem, moveToFront, orderedItems.length, scope],
  );

  return (
    <div className="flex min-w-0 max-w-full items-center">
      <h1 className="sr-only">{activeItem?.label ?? ''}</h1>
      <SlidingTabList
        as="nav"
        ref={trackRef}
        aria-label={ariaLabel}
        hideIndicator={isReordering}
        data-sortable-tab-list={scope}
        data-tab-reordering={isReordering ? 'true' : undefined}
        indicatorClassName="rounded-md bg-surface-panel shadow-surface"
        onClickCapture={handleClickCapture}
        className="inline-flex min-w-0 max-w-full items-center overflow-x-auto rounded-lg bg-surface-inset p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {draggingId !== null && pocket ? (
          <span
            aria-hidden="true"
            data-sortable-tab-pocket=""
            className="pointer-events-none absolute left-0 top-0.5 bottom-0.5 z-0 rounded-md bg-surface-hover/55 ring-1 ring-inset ring-edge-subtle/70 transition-[transform,width] duration-200 [transition-timing-function:cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
            style={{
              width: `${pocket.width}px`,
              transform: `translate3d(${pocket.left}px, 0, 0)`,
            }}
          />
        ) : null}

        {orderedItems.map((item, index) => {
          const Icon = item.icon;
          const selected = item.id === active;
          const isDragged = draggingId === item.id;
          const isSettling = settlingId === item.id;
          const shiftX = shifts[item.id] ?? 0;
          const to = resolveRememberedRoute(
            rememberedRoutes,
            item.memoryKey,
            item.to,
            selected,
          );

          const isCancellingSiblings = settlingMode === 'cancel' && !isDragged && !isSettling;

          return (
            <Link
              key={item.id}
              to={to}
              draggable={false}
              data-sortable-tab-id={item.id}
              data-tab-dragging={isDragged || isSettling ? 'true' : undefined}
              aria-current={selected ? 'page' : undefined}
              onPointerDown={(event) => {
                preloadRouteForPath(to);
                handleTabPointerDown(item.id, event);
              }}
              onMouseEnter={() => preloadRouteForPath(to)}
              onFocus={() => preloadRouteForPath(to)}
              onContextMenu={(event) => openContextMenu(event, item, index)}
              onKeyDown={(event) => handleTabKeyDown(event, item, index)}
              className={cn(
                'inline-flex h-8 shrink-0 select-none [-webkit-touch-callout:none] items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:px-3 sm:text-sm',
                (draggingId !== null && !isDragged) || isCancellingSiblings
                  ? 'transition-[transform,color,background-color] duration-200 [transition-timing-function:cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none'
                  : 'transition-colors',
                isDragged
                  ? 'z-20 cursor-grabbing bg-surface-panel text-fg shadow-md ring-1 ring-edge-strong'
                  : isSettling
                    ? cn(
                        'z-20',
                        selected
                          ? 'bg-surface-panel text-fg shadow-surface'
                          : 'bg-surface-panel/75 text-fg shadow-xs',
                      )
                    : selected
                      ? 'bg-surface-panel text-fg shadow-surface'
                      : 'text-fg-muted hover:text-fg',
              )}
              style={
                !isDragged && !isSettling && draggingId !== null
                  ? { transform: `translate3d(${shiftX}px, 0, 0)` }
                  : isCancellingSiblings
                    ? { transform: 'translate3d(0px, 0, 0)' }
                    : undefined
              }
            >
              <Icon className="size-3.5 shrink-0" aria-hidden />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </SlidingTabList>

      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>

      <NavContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </div>
  );
}
