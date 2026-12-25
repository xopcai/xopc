import { useLayoutEffect, type RefObject } from 'react';

const OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper], [data-browser-occluder]';
const LAYOUT_ANIMATION_PROPERTIES = new Set([
  'transform',
  'translate',
  'scale',
  'width',
  'height',
  'minWidth',
  'maxWidth',
  'minHeight',
  'maxHeight',
  'flexBasis',
  'left',
  'right',
  'top',
  'bottom',
  'inset',
  'marginLeft',
  'marginRight',
  'marginTop',
  'marginBottom',
]);

function isLayoutMovingAnimation(animation: Animation): boolean {
  if (animation.playState !== 'running') return false;
  const transitionProp = (animation as { transitionProperty?: unknown }).transitionProperty;
  if (typeof transitionProp === 'string' && transitionProp.length > 0) {
    const camel = transitionProp.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    return LAYOUT_ANIMATION_PROPERTIES.has(camel);
  }
  const effect = animation.effect as { getKeyframes?: () => Array<Record<string, unknown>> } | null;
  if (effect && typeof effect.getKeyframes === 'function') {
    const frames = effect.getKeyframes();
    if (frames.length > 0) {
      return frames.some((frame) =>
        Object.keys(frame).some((prop) => LAYOUT_ANIMATION_PROPERTIES.has(prop)),
      );
    }
  }
  return true;
}

function rectsIntersect(a: DOMRect, b: DOMRect): boolean {
  return (
    a.width > 0
    && a.height > 0
    && b.width > 0
    && b.height > 0
    && a.left < b.right
    && a.right > b.left
    && a.top < b.bottom
    && a.bottom > b.top
  );
}

function elementTouchesOverlayOrNode(el: Element, node: HTMLElement): boolean {
  if (el.matches(OVERLAY_SELECTOR) || el.contains(node) || Boolean(el.closest(OVERLAY_SELECTOR))) {
    return true;
  }
  return el.childElementCount > 0 && Boolean(el.querySelector(OVERLAY_SELECTOR));
}

function isRelevantMutation(records: MutationRecord[], node: HTMLElement): boolean {
  for (const record of records) {
    if (record.type === 'attributes') {
      const target = record.target;
      if (target instanceof Element && (target.matches(OVERLAY_SELECTOR) || target.contains(node) || Boolean(target.closest(OVERLAY_SELECTOR)))) {
        return true;
      }
      continue;
    }
    if (record.type === 'childList') {
      const target = record.target;
      if (target instanceof Element && (target.matches(OVERLAY_SELECTOR) || Boolean(target.closest(OVERLAY_SELECTOR)))) {
        return true;
      }
      for (const added of record.addedNodes) {
        if (added instanceof Element && elementTouchesOverlayOrNode(added, node)) return true;
      }
      for (const removed of record.removedNodes) {
        if (removed instanceof Element && elementTouchesOverlayOrNode(removed, node)) return true;
      }
    }
  }
  return false;
}

/** Native guests must yield to DOM overlays; CSS z-index cannot cover a WebContentsView. */
export function useBrowserLayout(
  ref: RefObject<HTMLDivElement | null>,
  id: string | undefined,
  visible: boolean,
  readOnly = false,
) {
  useLayoutEffect(() => {
    const api = window.electronAPI?.browser;
    const node = ref.current;
    if (!api || !id || !node) return;
    if (!visible) {
      void api.present(id, null, { readOnly: false }).catch(() => {});
      return;
    }
    let frame = 0;
    let previous = '';
    let disposed = false;
    const sync = () => {
      frame = 0;
      if (disposed) return;
      const rect = node.getBoundingClientRect();
      const hasLayoutBox = node.getClientRects().length > 0 && rect.width > 0 && rect.height > 0;
      const overlay = hasLayoutBox
        && [...document.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR)].some((el) => {
          if (el.contains(node)) return false;
          if (el.getClientRects().length === 0) return false;
          const elRect = el.getBoundingClientRect();
          if (!rectsIntersect(elRect, rect)) return false;
          return getComputedStyle(el).visibility !== 'hidden';
        });
      const ancestors = [node.closest('[data-right-workspace]'), node.closest('[role="tabpanel"]')].filter(Boolean) as HTMLElement[];
      const moving = ancestors.some((el) => typeof el.getAnimations === 'function' && el.getAnimations().some(isLayoutMovingAnimation));
      const shown = !overlay && !moving && hasLayoutBox && document.visibilityState === 'visible';
      const bounds = shown
        ? {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          }
        : null;
      const key = JSON.stringify({ bounds, readOnly });
      if (key !== previous) { previous = key; void api.present(id, bounds, { readOnly }).catch(() => {}); }
      if (moving) frame = requestAnimationFrame(sync);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(sync); };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target === document || target === window || (target instanceof Node && target.contains(node))) {
        schedule();
      }
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(node);
    const workspace = node.closest('[data-right-workspace]');
    if (workspace) resize.observe(workspace);
    const mutations = new MutationObserver((records) => {
      if (isRelevantMutation(records, node)) schedule();
    });
    // Observe direct children of document.body for Radix portals/dialogs without scanning every chat token mutation.
    mutations.observe(document.body, { childList: true });
    if (workspace) {
      mutations.observe(workspace, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'hidden', 'aria-hidden', 'data-state'],
      });
    }
    const focus = () => { previous = ''; schedule(); };
    window.addEventListener('focus', focus);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', onScroll, true);
    document.addEventListener('visibilitychange', schedule);
    schedule();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener('focus', focus);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('visibilitychange', schedule);
      void api.present(id, null, { readOnly: false }).catch(() => {});
    };
  }, [id, readOnly, ref, visible]);
}
