import { MoreHorizontal } from 'lucide-react';
import { createPortal } from 'react-dom';

import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';

import { navDragRegistry, useNavDragStore } from './nav-drag-store';

/**
 * Global host for the GPU-composited floating navigation drag card and
 * screen-reader announcement region. Mounted once in AppShell.
 */
export function NavDragHost() {
  const phase = useNavDragStore((s) => s.phase);
  const source = useNavDragStore((s) => s.source);
  const activeZone = useNavDragStore((s) => s.activeZone);
  const sidebarRowWidth = useNavDragStore((s) => s.sidebarRowWidth);
  const announcement = useNavDragStore((s) => s.announcement);
  const language = useLocaleStore((s) => s.language);
  const copy = messages(language).productNavigation;

  if (typeof document === 'undefined') return null;

  const showOverlay = phase !== 'idle' && source !== null;
  const isDroppingToMore =
    source?.kind === 'visible'
    && (activeZone === 'sidebar-more-trigger' || activeZone === 'sidebar-popover');
  const isOverVisible = activeZone === 'sidebar-visible';
  const cardWidth = Math.max(sidebarRowWidth, source?.originRect.width ?? 180);

  return (
    <>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      {showOverlay
        ? createPortal(
            <div
              ref={(node) => {
                navDragRegistry.overlayEl = node;
              }}
              data-nav-drag-overlay=""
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
                  'flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[0.9375rem] font-medium leading-6 shadow-popover',
                  'transition-[width,background-color,border-color,color,transform,opacity] duration-180 [transition-timing-function:cubic-bezier(0.32,0.72,0,1)]',
                  'motion-reduce:transition-none',
                  phase === 'dragging' ? 'scale-[1.025]' : 'scale-100',
                  isDroppingToMore
                    ? 'border-edge-strong bg-surface-overlay/95 text-fg-muted'
                    : isOverVisible
                      ? 'border-accent/40 bg-surface-overlay text-fg'
                      : 'border-edge-strong bg-surface-overlay text-fg',
                )}
                style={{ width: `${cardWidth}px` }}
              >
                <source.Icon className="size-4 shrink-0 opacity-90" strokeWidth={1.75} aria-hidden />
                <span className="min-w-0 flex-1 truncate">{source.label}</span>
                {isDroppingToMore ? (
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
