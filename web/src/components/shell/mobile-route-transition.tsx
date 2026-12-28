import { animate } from 'motion/react';
import { useLayoutEffect, useRef, type ReactNode } from 'react';

import { useHistoryTraversalInstantNav, useIosHistoryTraversalTracker } from '@/lib/ios-history-traversal';
import { NAV_SPRING, prefersReducedMotion } from '@/lib/motion';
import { useMediaQuery } from '@/lib/use-media-query';

const MOBILE_ROUTE_MQ = '(max-width: 767px)';

const TOP_LEVEL_PATHS = new Set([
  '/',
  '/assistant',
  '/chat',
  '/projects',
  '/tasks',
  '/tasks/automations',
  '/tasks/calendar',
  '/automations',
  '/calendar',
  '/notes',
  '/space',
  '/capabilities',
  '/apps',
  '/local-apps',
]);

/**
 * Classifies routes into stack depths so tab switches stay instant while
 * list-to-detail transitions on mobile animate with iOS-like push/pop motion.
 */
export function resolveMobileRouteDepth(pathname: string): number {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (TOP_LEVEL_PATHS.has(normalized)) return 0;
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length <= 1) return 0;
  if (segments.length === 2) return 1;
  return 2;
}

export interface MobileRouteTransitionProps {
  pathname: string;
  transitionKey: string;
  className?: string;
  children: ReactNode;
}

/**
 * Wraps the main route outlet with depth-aware mobile push/pop motion:
 * - Top-level tab switches (depth 0 -> 0) stay instant.
 * - Deeper pushes (0 -> 1, 1 -> 2) glide in from the right on mobile.
 * - Pops (1 -> 0, 2 -> 1) settle back from the left on mobile.
 * - iOS Safari edge-swipe back/forward skips code animation to prevent double slides.
 */
export function MobileRouteTransition({
  pathname,
  transitionKey,
  className,
  children,
}: MobileRouteTransitionProps) {
  useIosHistoryTraversalTracker();
  const isMobile = useMediaQuery(MOBILE_ROUTE_MQ);
  const depth = resolveMobileRouteDepth(pathname);
  const routeKey = isMobile ? `${transitionKey}:${depth}:${pathname}` : transitionKey;
  const instantTraversal = useHistoryTraversalInstantNav(routeKey);

  const prevRef = useRef({ pathname, depth });
  const directionRef = useRef<-1 | 0 | 1>(0);
  const containerRef = useRef<HTMLDivElement | null>(null);

  if (prevRef.current.pathname !== pathname) {
    const prevDepth = prevRef.current.depth;
    if (depth > prevDepth) {
      directionRef.current = 1;
    } else if (depth < prevDepth) {
      directionRef.current = -1;
    } else {
      directionRef.current = 0;
    }
    prevRef.current = { pathname, depth };
  }

  const direction = directionRef.current;
  const shouldSlide = isMobile && !instantTraversal && direction !== 0;
  // On mobile, strip CSS `page-enter` (opacity 0 -> 1 fade) completely:
  // - Depth 0 -> 0 tab switches stay instant with zero blank-frame flash.
  // - Depth changes (push/pop) run spring horizontal slide without double animation.
  const resolvedClassName = isMobile && className
    ? className.replace(/\bpage-enter\b/g, '').trim()
    : className;

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    if (!shouldSlide || prefersReducedMotion()) {
      el.style.transform = '';
      el.style.opacity = '';
      return;
    }

    const fromX = direction > 0 ? '24%' : '-16%';
    const fromOpacity = direction > 0 ? 0.45 : 0.7;
    const controls = animate(
      el,
      { x: [fromX, '0%'], opacity: [fromOpacity, 1] },
      NAV_SPRING,
    );

    let active = true;
    void controls.then(() => {
      if (!active) return;
      el.style.transform = '';
      el.style.opacity = '';
    });

    return () => {
      active = false;
      controls.stop();
      el.style.transform = '';
      el.style.opacity = '';
    };
  }, [direction, pathname, shouldSlide, transitionKey]);

  return (
    <div
      key={isMobile ? 'mobile-route-outlet' : transitionKey}
      ref={containerRef}
      data-mobile-route-depth={depth}
      data-mobile-route-direction={shouldSlide ? direction : 0}
      className={resolvedClassName}
    >
      {children}
    </div>
  );
}
