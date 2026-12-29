import { animate } from 'motion/react';
import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ContextType,
  type ReactNode,
} from 'react';
import {
  UNSAFE_LocationContext,
  UNSAFE_RouteContext,
  useInRouterContext,
} from 'react-router-dom';

import { useHistoryTraversalInstantNav, useIosHistoryTraversalTracker } from '@/lib/ios-history-traversal';
import {
  NAV_SPRING,
  prefersReducedMotion,
  resolveScaledSpring,
  useAnimationSpeed,
} from '@/lib/motion';
import { useMediaQuery } from '@/lib/use-media-query';

const MOBILE_ROUTE_MQ = '(max-width: 767px)';
const UNDERLAY_PARALLAX_PERCENT = -35;
const SCRIM_MAX_OPACITY = 0.14;

type LocationContextValue = ContextType<typeof UNSAFE_LocationContext>;
type RouteContextValue = ContextType<typeof UNSAFE_RouteContext>;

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
 * list-to-detail transitions on mobile animate with dual-layer push/pop parallax.
 */
export function resolveMobileRouteDepth(pathname: string): number {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (TOP_LEVEL_PATHS.has(normalized)) return 0;
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length <= 1) return 0;
  if (segments.length === 2) return 1;
  return 2;
}

/**
 * Freezes React Router location & matched route contexts for an exiting route
 * subtree so it continues rendering the previous page during a push/pop exit
 * transition instead of flashing to the incoming route's content.
 */
export function FrozenRouter({
  locationContext,
  routeContext,
  children,
}: {
  locationContext: LocationContextValue;
  routeContext: RouteContextValue;
  children: ReactNode;
}) {
  const [frozenLocation] = useState(locationContext);
  const [frozenRoute] = useState(routeContext);

  return (
    <UNSAFE_LocationContext.Provider value={frozenLocation}>
      <UNSAFE_RouteContext.Provider value={frozenRoute}>
        {children}
      </UNSAFE_RouteContext.Provider>
    </UNSAFE_LocationContext.Provider>
  );
}

interface FrozenExitLayer {
  id: number;
  direction: -1 | 1;
  locationContext: LocationContextValue;
  routeContext: RouteContextValue;
  children: ReactNode;
}

function captureFrozenSnapshot(source: HTMLElement): HTMLDivElement | null {
  if (!source.firstElementChild) return null;
  const snapshot = document.createElement('div');
  snapshot.setAttribute('aria-hidden', 'true');
  snapshot.setAttribute('inert', '');
  snapshot.dataset.mobileRouteSnapshot = 'true';
  snapshot.style.position = 'absolute';
  snapshot.style.inset = '0';
  snapshot.style.overflow = 'hidden';
  snapshot.style.pointerEvents = 'none';
  snapshot.style.backgroundColor = 'var(--color-surface-base)';
  snapshot.style.willChange = 'transform';

  const clone = source.cloneNode(true) as HTMLElement;
  clone.removeAttribute('id');
  clone.style.position = 'relative';
  clone.style.transform = '';
  clone.style.opacity = '';
  clone.querySelectorAll('[data-mobile-route-snapshot], [data-mobile-route-scrim]').forEach((node) => node.remove());
  snapshot.append(clone);
  return snapshot;
}

export interface MobileRouteTransitionProps {
  pathname: string;
  transitionKey: string;
  className?: string;
  children: ReactNode;
}

/**
 * Wraps the main route outlet with depth-aware dual-layer mobile push/pop parallax:
 * - Desktop and top-level tab switches (depth 0 -> 0) stay instant with zero remounts.
 * - Push (0 -> 1, 1 -> 2): incoming view slides `100% -> 0%` while a live `FrozenRouter`
 *   layer of the outgoing route recedes `0% -> -35%` beneath a subtle dimming scrim.
 * - Pop (1 -> 0, 2 -> 1): `FrozenRouter` outgoing view slides `0% -> 100%` off the right
 *   edge while the underlying view glides `-35% -> 0%` as the scrim clears.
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
  const speed = useAnimationSpeed();
  const inRouter = useInRouterContext();
  const locationContext = useContext(UNSAFE_LocationContext);
  const routeContext = useContext(UNSAFE_RouteContext);
  const depth = resolveMobileRouteDepth(pathname);
  const routeKey = isMobile ? `${transitionKey}:${depth}:${pathname}` : transitionKey;
  const instantTraversal = useHistoryTraversalInstantNav(routeKey);

  const prevRef = useRef({
    pathname,
    depth,
    locationContext,
    routeContext,
    children,
  });
  const directionRef = useRef<-1 | 0 | 1>(0);
  const exitSeqRef = useRef(0);
  const transitionSeqRef = useRef(0);
  const lastAnimatedSeqRef = useRef(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const frozenLayerRef = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);
  const frozenSnapshotRef = useRef<HTMLDivElement | null>(null);
  const [exitingLayer, setExitingLayer] = useState<FrozenExitLayer | null>(null);

  if (prevRef.current.pathname !== pathname) {
    const prev = prevRef.current;
    const nextDirection: -1 | 0 | 1 = depth > prev.depth ? 1 : depth < prev.depth ? -1 : 0;
    directionRef.current = nextDirection;

    const willAnimate = isMobile && !instantTraversal && nextDirection !== 0 && !prefersReducedMotion();
    if (willAnimate) {
      transitionSeqRef.current += 1;
    }
    if (willAnimate && inRouter) {
      exitSeqRef.current += 1;
      setExitingLayer({
        id: exitSeqRef.current,
        direction: nextDirection,
        locationContext: prev.locationContext,
        routeContext: prev.routeContext,
        children: prev.children,
      });
      frozenSnapshotRef.current = null;
    } else if (willAnimate && containerRef.current) {
      if (exitingLayer !== null) setExitingLayer(null);
      frozenSnapshotRef.current = captureFrozenSnapshot(containerRef.current);
    } else {
      if (exitingLayer !== null) setExitingLayer(null);
      frozenSnapshotRef.current = null;
    }

    prevRef.current = { pathname, depth, locationContext, routeContext, children };
  } else {
    prevRef.current.locationContext = locationContext;
    prevRef.current.routeContext = routeContext;
    prevRef.current.children = children;
  }

  const direction = directionRef.current;
  const shouldSlide = isMobile && !instantTraversal && direction !== 0;
  // On mobile, strip CSS `page-enter` (opacity 0 -> 1 fade) completely:
  // - Depth 0 -> 0 tab switches stay instant with zero blank-frame flash.
  // - Depth changes (push/pop) run dual-layer spring parallax without double animation.
  const resolvedClassName = isMobile && className
    ? className.replace(/\bpage-enter\b/g, '').trim()
    : className;

  useLayoutEffect(() => {
    const el = containerRef.current;
    const snapshot = frozenSnapshotRef.current;
    frozenSnapshotRef.current = null;

    if (!el) return;

    if (!shouldSlide || prefersReducedMotion()) {
      el.style.transform = '';
      el.style.opacity = '';
      el.style.boxShadow = '';
      el.style.zIndex = '';
      if (exitingLayer) setExitingLayer(null);
      return;
    }

    const currentTransitionSeq = transitionSeqRef.current;
    if (currentTransitionSeq === lastAnimatedSeqRef.current) {
      return;
    }
    lastAnimatedSeqRef.current = currentTransitionSeq;

    const spring = resolveScaledSpring(NAV_SPRING, speed);
    const activeControls: Array<{ stop: () => void }> = [];
    const liveFrozenNode = frozenLayerRef.current;
    const liveScrimNode = scrimRef.current;

    // Preferred path inside React Router: animate the live `FrozenRouter` sibling layer.
    if (exitingLayer && liveFrozenNode && liveScrimNode) {
      if (direction > 0) {
        liveFrozenNode.style.zIndex = '1';
        liveScrimNode.style.zIndex = '2';
        el.style.position = 'relative';
        el.style.zIndex = '3';
        el.style.boxShadow = '-12px 0 32px rgba(15, 23, 42, 0.16)';

        activeControls.push(
          animate(liveFrozenNode, { x: ['0%', `${UNDERLAY_PARALLAX_PERCENT}%`] }, spring),
          animate(liveScrimNode, { opacity: [0, SCRIM_MAX_OPACITY] }, spring),
          animate(el, { x: ['100%', '0%'] }, spring),
        );
      } else {
        el.style.position = 'relative';
        el.style.zIndex = '1';
        liveScrimNode.style.zIndex = '2';
        liveFrozenNode.style.zIndex = '3';
        liveFrozenNode.style.boxShadow = '-12px 0 32px rgba(15, 23, 42, 0.16)';

        activeControls.push(
          animate(el, { x: [`${UNDERLAY_PARALLAX_PERCENT}%`, '0%'] }, spring),
          animate(liveScrimNode, { opacity: [SCRIM_MAX_OPACITY, 0] }, spring),
          animate(liveFrozenNode, { x: ['0%', '100%'] }, spring),
        );
      }

      const activeExitId = exitingLayer.id;
      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        for (const ctrl of activeControls) ctrl.stop();
        el.style.transform = '';
        el.style.opacity = '';
        el.style.boxShadow = '';
        el.style.zIndex = '';
        el.style.position = '';
        setExitingLayer((current) => (current?.id === activeExitId ? null : current));
      };

      const primaryControl = activeControls[activeControls.length - 1];
      if (primaryControl && 'then' in primaryControl && typeof primaryControl.then === 'function') {
        void (primaryControl as PromiseLike<void>).then(cleanup, cleanup);
      }

      return () => {
        cleaned = true;
        for (const ctrl of activeControls) ctrl.stop();
        el.style.transform = '';
        el.style.opacity = '';
        el.style.boxShadow = '';
        el.style.zIndex = '';
        el.style.position = '';
      };
    }

    // Fallback when rendered outside a Router context (e.g. standalone unit tests).
    const parent = el.parentElement;
    let scrim: HTMLDivElement | null = null;
    let prevParentPosition = '';
    let prevParentOverflow = '';
    const hasDualLayer = Boolean(snapshot && parent);

    if (hasDualLayer && snapshot && parent) {
      prevParentPosition = parent.style.position;
      prevParentOverflow = parent.style.overflow;
      if (!prevParentPosition) parent.style.position = 'relative';
      parent.style.overflow = 'hidden';

      scrim = document.createElement('div');
      scrim.setAttribute('aria-hidden', 'true');
      scrim.dataset.mobileRouteScrim = 'true';
      Object.assign(scrim.style, {
        position: 'absolute',
        inset: '0',
        backgroundColor: 'rgb(0 0 0)',
        pointerEvents: 'none',
        willChange: 'opacity',
      } satisfies Partial<CSSStyleDeclaration>);

      if (direction > 0) {
        snapshot.style.zIndex = '1';
        scrim.style.zIndex = '2';
        el.style.position = 'relative';
        el.style.zIndex = '3';
        el.style.boxShadow = '-12px 0 32px rgba(15, 23, 42, 0.16)';
        parent.append(snapshot, scrim);

        activeControls.push(
          animate(snapshot, { x: ['0%', `${UNDERLAY_PARALLAX_PERCENT}%`] }, spring),
          animate(scrim, { opacity: [0, SCRIM_MAX_OPACITY] }, spring),
          animate(el, { x: ['100%', '0%'] }, spring),
        );
      } else {
        el.style.position = 'relative';
        el.style.zIndex = '1';
        scrim.style.zIndex = '2';
        snapshot.style.zIndex = '3';
        snapshot.style.boxShadow = '-12px 0 32px rgba(15, 23, 42, 0.16)';
        parent.append(scrim, snapshot);

        activeControls.push(
          animate(el, { x: [`${UNDERLAY_PARALLAX_PERCENT}%`, '0%'] }, spring),
          animate(scrim, { opacity: [SCRIM_MAX_OPACITY, 0] }, spring),
          animate(snapshot, { x: ['0%', '100%'] }, spring),
        );
      }
    } else {
      const fromX = direction > 0 ? '24%' : '-16%';
      const fromOpacity = direction > 0 ? 0.45 : 0.7;
      activeControls.push(
        animate(el, { x: [fromX, '0%'], opacity: [fromOpacity, 1] }, spring),
      );
    }

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      for (const ctrl of activeControls) ctrl.stop();
      snapshot?.remove();
      scrim?.remove();
      if (hasDualLayer && parent) {
        parent.style.position = prevParentPosition;
        parent.style.overflow = prevParentOverflow;
      }
      el.style.transform = '';
      el.style.opacity = '';
      el.style.boxShadow = '';
      el.style.zIndex = '';
      el.style.position = '';
    };

    const primaryControl = activeControls[activeControls.length - 1];
    if (primaryControl && 'then' in primaryControl && typeof primaryControl.then === 'function') {
      void (primaryControl as PromiseLike<void>).then(cleanup, cleanup);
    }

    return cleanup;
  }, [direction, exitingLayer, pathname, shouldSlide, speed, transitionKey]);

  const activeLayer = (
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

  if (!isMobile || !inRouter) {
    return activeLayer;
  }

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {exitingLayer ? (
        <>
          <div
            key={`frozen-${exitingLayer.id}`}
            ref={frozenLayerRef}
            aria-hidden="true"
            inert
            data-mobile-route-frozen="true"
            className="pointer-events-none absolute inset-0 flex min-h-0 min-w-0 flex-col overflow-hidden bg-surface-base will-change-transform"
          >
            <FrozenRouter
              locationContext={exitingLayer.locationContext}
              routeContext={exitingLayer.routeContext}
            >
              {exitingLayer.children}
            </FrozenRouter>
          </div>
          <div
            ref={scrimRef}
            aria-hidden="true"
            data-mobile-route-scrim="true"
            className="pointer-events-none absolute inset-0 bg-black will-change-[opacity]"
          />
        </>
      ) : null}
      {activeLayer}
    </div>
  );
}
