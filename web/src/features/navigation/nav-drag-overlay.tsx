import { MoreHorizontal } from 'lucide-react';
import { createPortal } from 'react-dom';

import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';

import { navDragRegistry, useNavDragStore } from './nav-drag-store';
import { NavItemIcon } from './nav-item-icon';

/**
 * Global host for the GPU-composited floating navigation drag card and
 * screen-reader announcement region. Mounted once in AppShell.
 */
export function NavDragHost() {
  const phase = useNavDragStore((s) => s.phase);
  const source = useNavDragStore((s) => s.source);
  const activeZone = useNavDragStore((s) => s.activeZone);
  const sidebarRowWidth = useNavDragStore((s) => s.sidebarRowWidth);
  const overflowSlots = useNavDragStore((s) => s.overflowSlots);
  const settlingHiddenZone = useNavDragStore((s) => s.settlingHiddenZone);
  const announcement = useNavDragStore((s) => s.announcement);
  const language = useLocaleStore((s) => s.language);
  const copy = messages(language).productNavigation;

  if (typeof document === 'undefined') return null;

  const showOverlay = phase !== 'idle' && source !== null;
  const isDroppingToMoreTrigger =
    source?.kind === 'visible' && activeZone === 'sidebar-more-trigger';
  const isOverVisible = activeZone === 'sidebar-visible';
  const isTileVisual =
    settlingHiddenZone === 'overflow'
    || (source?.kind === 'overflow' && activeZone !== 'sidebar-visible' && settlingHiddenZone !== 'visible')
    || (source?.kind === 'visible' && activeZone === 'sidebar-popover');

  const tileWidth = overflowSlots[0]?.width ?? (source?.kind === 'overflow' ? source.originRect.width : 84);
  const tileHeight = overflowSlots[0]?.height ?? (source?.kind === 'overflow' ? source.originRect.height : 64);
  const rowWidth = Math.max(sidebarRowWidth, source?.kind === 'visible' ? source.originRect.width : 180);

  const showDragShield = phase === 'dragging' && source !== null;

  return (
    <>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      {showDragShield
        ? createPortal(
            <div
              data-nav-drag-shield=""
              aria-hidden="true"
              className="fixed inset-0 z-[79] cursor-grabbing select-none"
            />,
            document.body,
          )
        : null}

      {showOverlay
        ? createPortal(
            <div
              ref={(node) => {
                navDragRegistry.overlayEl = node;
              }}
              data-nav-drag-overlay=""
              data-nav-drag-visual={isTileVisual ? 'tile' : 'row'}
              aria-hidden="true"
              className="pointer-events-none fixed left-0 top-0 z-[80] select-none will-change-transform"
              style={{
                transform: `translate3d(${source.originRect.left}px, ${source.originRect.top}px, 0)`,
              }}
            >
              <div
                ref={(node) => {
                  navDragRegistry.overlayCardEl = node;
                }}
                className={cn(
                  'border font-medium shadow-popover',
                  'transition-[width,height,background-color,border-color,color,transform,opacity] duration-180 [transition-timing-function:cubic-bezier(0.32,0.72,0,1)]',
                  'motion-reduce:transition-none',
                  phase === 'dragging' ? 'scale-[1.035]' : 'scale-100',
                  isTileVisual
                    ? 'flex flex-col items-center justify-center gap-1.5 rounded-xl px-1.5 py-2 text-center text-xs leading-4'
                    : 'flex items-center gap-2 rounded-lg px-3 py-1.5 text-[0.9375rem] leading-6',
                  isDroppingToMoreTrigger
                    ? 'border-edge-strong bg-surface-overlay/95 text-fg-muted'
                    : isOverVisible || activeZone === 'sidebar-popover'
                      ? 'border-accent/40 bg-surface-overlay text-fg'
                      : 'border-edge-strong bg-surface-overlay text-fg',
                )}
                style={
                  isTileVisual
                    ? { width: `${tileWidth}px`, height: `${tileHeight}px` }
                    : { width: `${rowWidth}px` }
                }
              >
                <NavItemIcon
                  Icon={source.Icon}
                  variant={isTileVisual ? 'tile' : 'row'}
                  isCustomApp={source.isCustomApp}
                  iconUrl={source.iconUrl}
                  monogram={source.monogram}
                />
                <span className={cn('truncate', isTileVisual ? 'w-full' : 'min-w-0 flex-1')}>
                  {source.label}
                </span>
                {isDroppingToMoreTrigger ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-surface-active px-1.5 py-0.5 text-[11px] font-medium leading-none text-fg-muted">
                    <MoreHorizontal className="size-3" strokeWidth={1.75} aria-hidden />
                    {copy.dropToMore}
                  </span>
                ) : null}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
