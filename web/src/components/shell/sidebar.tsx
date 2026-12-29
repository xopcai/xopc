import { Plus } from 'lucide-react';
import { motion } from 'motion/react';
import { memo, useMemo, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';

import { SidebarFooter } from '@/components/shell/sidebar-footer';
import { DEFAULT_VISIBLE_NAV_ITEMS, SidebarNavItems } from '@/components/shell/sidebar-nav-items';
import { SidebarTaskList } from '@/components/shell/sidebar-task-list';
import { NewChatLink } from '@/features/chat/session/new-chat-navigation';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useZeroRenderLayoutAnchor } from '@/lib/layout-anchor';
import { useLocaleStore } from '@/stores/locale-store';
import {
  clampVisibleAppCount,
  MAX_VISIBLE_NAV_ITEMS,
  MIN_VISIBLE_NAV_ITEMS,
  useNavOrderStore,
} from '@/stores/nav-order-store';

const NAV_ITEM_PITCH_PX = 38;

/**
 * Zero-re-render sliding active pill for primary sidebar navigation using pure
 * `offsetParent` coordinates wired directly to MotionValues.
 */
function SidebarAnchoredNavTrack({
  collapsed = false,
  children,
}: {
  collapsed?: boolean;
  children: ReactNode;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const anchor = useZeroRenderLayoutAnchor({
    containerRef: trackRef,
    targetSelector: 'a[aria-current="page"]',
  });

  return (
    <div
      ref={trackRef}
      data-sidebar-anchored-nav="true"
      className="relative isolate flex flex-col gap-0.5"
    >
      <motion.span
        aria-hidden="true"
        data-sidebar-nav-anchor=""
        style={{
          x: anchor.x,
          y: anchor.y,
          width: anchor.width,
          height: anchor.height,
          opacity: anchor.opacity,
        }}
        className={cn(
          'pointer-events-none absolute left-0 top-0 z-0 bg-surface-active',
          collapsed ? 'rounded-xl' : 'rounded-lg',
        )}
      />
      {children}
    </div>
  );
}

/**
 * Isolated top-of-sidebar header: owns the `visibleAppCount` subscription and
 * resize handle so dragging the separator or promoting/demoting nav items never
 * re-renders `SidebarTaskList` and its conversation rows.
 */
const SidebarScrollHeader = memo(function SidebarScrollHeader({
  onNavigate,
}: {
  onNavigate?: () => void;
}) {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const visibleAppCount = useNavOrderStore((s) => s.visibleAppCount);
  const setVisibleAppCount = useNavOrderStore((s) => s.setVisibleAppCount);
  const resizeStartRef = useRef<{
    clientY: number;
    visibleCount: number;
    lastAppliedCount: number;
  } | null>(null);

  function onResizePointerDown(event: PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    resizeStartRef.current = {
      clientY: event.clientY,
      visibleCount: visibleAppCount,
      lastAppliedCount: visibleAppCount,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onResizePointerMove(event: PointerEvent<HTMLDivElement>) {
    const start = resizeStartRef.current;
    if (!start) return;
    const rowDelta = Math.round((event.clientY - start.clientY) / NAV_ITEM_PITCH_PX);
    const nextCount = clampVisibleAppCount(start.visibleCount + rowDelta);
    if (nextCount === start.lastAppliedCount) return;
    start.lastAppliedCount = nextCount;
    setVisibleAppCount(nextCount);
  }

  function onResizePointerEnd(event: PointerEvent<HTMLDivElement>) {
    resizeStartRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function onResizeKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      setVisibleAppCount(clampVisibleAppCount(visibleAppCount + 1));
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      setVisibleAppCount(clampVisibleAppCount(visibleAppCount - 1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setVisibleAppCount(MIN_VISIBLE_NAV_ITEMS);
    } else if (event.key === 'End') {
      event.preventDefault();
      setVisibleAppCount(MAX_VISIBLE_NAV_ITEMS);
    }
  }

  return (
    <>
      <div className="app-sidebar-sticky-surface sticky top-0 z-20 px-4 pt-1.5 pb-0.5">
        <NewChatLink
          to="/chat/new"
          state={{ forceNewChat: true }}
          className={cn(
            'flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-[0.9375rem] font-medium leading-6 transition-colors duration-200 ease-out md:py-1.5',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base',
            'text-fg-muted hover:bg-surface-hover hover:text-fg',
          )}
          title={m.sidebar.newTask}
          onClick={() => onNavigate?.()}
        >
          <Plus className="size-4 shrink-0 opacity-90" strokeWidth={1.75} aria-hidden />
          <span className="truncate">{m.sidebar.newTask}</span>
        </NewChatLink>
      </div>

      <nav className="px-4" aria-label="Main">
        <SidebarAnchoredNavTrack>
          <SidebarNavItems onNavigate={onNavigate} visibleLimit={visibleAppCount} />
        </SidebarAnchoredNavTrack>
      </nav>

      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={m.sidebar.resizeApps}
        aria-valuemin={MIN_VISIBLE_NAV_ITEMS}
        aria-valuemax={MAX_VISIBLE_NAV_ITEMS}
        aria-valuenow={visibleAppCount}
        tabIndex={0}
        className="group flex h-3 touch-none cursor-row-resize items-center px-4 focus-visible:outline-none"
        title={m.sidebar.resizeApps}
        onPointerDown={onResizePointerDown}
        onPointerMove={onResizePointerMove}
        onPointerUp={onResizePointerEnd}
        onPointerCancel={onResizePointerEnd}
        onKeyDown={onResizeKeyDown}
      >
        <span className="h-px w-full bg-transparent transition-colors group-focus-visible:bg-accent" />
      </div>

      <div className="h-2" aria-hidden />
    </>
  );
});

export const SidebarNav = memo(function SidebarNav({
  onNavigate,
  collapsed = false,
}: {
  onNavigate?: () => void;
  collapsed?: boolean;
}) {
  const scrollHeader = useMemo(
    () => <SidebarScrollHeader onNavigate={onNavigate} />,
    [onNavigate],
  );

  return (
    <div className="app-sidebar-content flex min-h-0 flex-1 flex-col">
      <div
        className={cn(
          'app-sidebar-scroll-fade flex min-h-0 flex-1 flex-col overflow-hidden',
          collapsed && 'hidden',
        )}
        aria-hidden={collapsed ? true : undefined}
      >
        <SidebarTaskList onNavigate={onNavigate} scrollHeader={scrollHeader} />
      </div>

      {collapsed ? (
        <nav className="app-sidebar-nav-scroll app-sidebar-scroll-fade min-h-0 flex-1 overflow-y-auto px-1.5 pb-8 pt-4" aria-label="Main">
          <SidebarAnchoredNavTrack collapsed>
            <SidebarNavItems collapsed onNavigate={onNavigate} visibleLimit={DEFAULT_VISIBLE_NAV_ITEMS} />
          </SidebarAnchoredNavTrack>
        </nav>
      ) : null}

      <SidebarFooter collapsed={collapsed} onNavigate={onNavigate} />
    </div>
  );
});
