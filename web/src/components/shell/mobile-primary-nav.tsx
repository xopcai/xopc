import { motion } from 'motion/react';
import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { UI_SPRING } from '@/lib/motion';
import { preloadRouteForPath } from '@/lib/route-preload';
import {
  MOBILE_PRIMARY_SECTIONS,
  productSectionAtLocation,
  productSectionDefinition,
} from '@/navigation/product-navigation';
import { PRODUCT_SECTION_ICONS } from '@/navigation/section-icons';
import { useLocaleStore } from '@/stores/locale-store';
import { resolveRememberedRoute, useNavRouteMemoryStore } from '@/stores/nav-route-memory-store';

export function MobilePrimaryNav() {
  const { pathname, search } = useLocation();
  const language = useLocaleStore((state) => state.language);
  const rememberedRoutes = useNavRouteMemoryStore((state) => state.routes);
  const copy = messages(language).productNavigation;
  const activeSection = productSectionAtLocation(pathname, search);

  // Warm the primary mobile tab chunks during idle time on mobile viewports so
  // first-time tab switches never fall back to a loading skeleton flash.
  useEffect(() => {
    if (typeof window.matchMedia === 'function' && !window.matchMedia('(max-width: 767px)').matches) {
      return;
    }
    const warm = () => {
      for (const sectionId of MOBILE_PRIMARY_SECTIONS) {
        const section = productSectionDefinition(sectionId);
        const to = resolveRememberedRoute(rememberedRoutes, `nav:${sectionId}`, section.path, sectionId === activeSection);
        preloadRouteForPath(to);
      }
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(warm, { timeout: 1500 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(warm, 350);
    return () => window.clearTimeout(timer);
    // Warm once when mounted; pointerdown/focus handles remembered-route updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <nav
      data-mobile-primary-nav=""
      aria-label={copy.primaryAria}
      className={cn(
        'flex shrink-0 items-start justify-center bg-gradient-to-t from-surface-base/95 via-surface-base/80 to-transparent',
        'px-3 pt-1.5 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] md:hidden',
      )}
      style={{ minHeight: 'var(--xopc-mobile-nav-clearance)' }}
    >
      <div
        data-mobile-nav-capsule=""
        className={cn(
          'relative flex h-14 w-full max-w-md items-center rounded-full border border-edge-subtle',
          'bg-surface-overlay/85 p-1.5 shadow-elevated backdrop-blur-2xl',
        )}
      >
        {MOBILE_PRIMARY_SECTIONS.map((sectionId) => {
          const section = productSectionDefinition(sectionId);
          const Icon = PRODUCT_SECTION_ICONS[sectionId];
          const active = sectionId === activeSection;
          const to = resolveRememberedRoute(rememberedRoutes, `nav:${sectionId}`, section.path, active);

          return (
            <Link
              key={sectionId}
              to={to}
              aria-current={active ? 'page' : undefined}
              onPointerDown={() => preloadRouteForPath(to)}
              onFocus={() => preloadRouteForPath(to)}
              className={cn(
                'relative flex h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-1.5',
                'text-[11px] leading-3.5 font-medium transition-[color,transform] duration-150 select-none active:scale-[0.96]',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
                active ? 'text-fg' : 'text-fg-muted',
              )}
            >
              {active ? (
                <motion.span
                  aria-hidden="true"
                  data-mobile-nav-active-pill=""
                  layoutId="xopc-mobile-nav-active-pill"
                  transition={UI_SPRING}
                  className="pointer-events-none absolute inset-0 rounded-full bg-surface-active shadow-xs"
                />
              ) : null}
              <Icon
                className={cn('relative z-10 size-[19px] shrink-0', active && 'text-accent-fg')}
                strokeWidth={active ? 2 : 1.75}
                aria-hidden
              />
              <span className="relative z-10 max-w-full truncate">{copy.sections[sectionId]}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
