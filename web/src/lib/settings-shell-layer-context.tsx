import { createContext, useContext, type ReactNode } from 'react';

import type { SettingsShellPopoverLayer } from '@/lib/settings-shell-layer.utils';

type SettingsShellLayerContextValue = {
  layer: SettingsShellPopoverLayer;
  portalContainer: HTMLElement | null;
};

const SettingsShellLayerContext = createContext<SettingsShellLayerContextValue>({
  layer: 'default',
  portalContainer: null,
});

function mergeLayer(parent: SettingsShellPopoverLayer, layer: SettingsShellPopoverLayer): SettingsShellPopoverLayer {
  if (parent === 'modal' || layer === 'modal') return 'modal';
  if (parent === 'page' || layer === 'page') return 'page';
  return 'default';
}

export function SettingsShellLayerProvider({
  layer,
  portalContainer,
  children,
}: {
  layer: Exclude<SettingsShellPopoverLayer, 'default'>;
  portalContainer?: HTMLElement | null;
  children: ReactNode;
}) {
  const parent = useContext(SettingsShellLayerContext);
  const nextLayer = mergeLayer(parent.layer, layer);
  return (
    <SettingsShellLayerContext.Provider
      value={{
        layer: nextLayer,
        portalContainer: portalContainer ?? parent.portalContainer,
      }}
    >
      {children}
    </SettingsShellLayerContext.Provider>
  );
}

export function useSettingsShellPopoverLayer(): SettingsShellPopoverLayer {
  return useContext(SettingsShellLayerContext).layer;
}

export function useSettingsShellPopoverPortalContainer(): HTMLElement | null {
  return useContext(SettingsShellLayerContext).portalContainer;
}

/**
 * Keep interactive popovers and menus inside the nearest modal dialog so Radix Dialog's
 * scroll-lock (`react-remove-scroll`) treats their scroll regions as in-scope.
 * Excludes Radix `Popover.Content` (which also uses `role="dialog"` with `data-side`).
 */
export function useResolvedPopoverPortalContainer(triggerElement: Element | null): HTMLElement | null {
  const configuredPortalContainer = useSettingsShellPopoverPortalContainer();
  return (
    triggerElement?.closest<HTMLElement>('[role="dialog"]:not([data-side]), [role="alertdialog"]')
    ?? configuredPortalContainer
  );
}

const CLIPPING_OVERFLOW_VALUES = new Set(['hidden', 'clip', 'auto', 'scroll']);

function hasActiveCssEffect(value: string | undefined): boolean {
  return Boolean(value && value !== 'none');
}

function createsFixedContainingBlock(style: CSSStyleDeclaration): boolean {
  const contain = style.contain || '';
  return (
    hasActiveCssEffect(style.transform)
    || hasActiveCssEffect(style.translate)
    || hasActiveCssEffect(style.scale)
    || hasActiveCssEffect(style.rotate)
    || hasActiveCssEffect(style.perspective)
    || hasActiveCssEffect(style.filter)
    || hasActiveCssEffect(style.backdropFilter)
    || /\b(paint|layout|strict|content)\b/.test(contain)
  );
}

/**
 * When a popover is portaled inside a dialog that establishes a `position: fixed`
 * containing block (e.g. via `transform` / `translate`) and clips overflow, return
 * that container as Radix's `collisionBoundary` so the popover flips/shifts/constrains
 * inside the visible dialog instead of being clipped off-screen.
 */
export function resolvePopoverCollisionBoundary(
  portalContainer: HTMLElement | null,
): HTMLElement | undefined {
  if (!portalContainer || typeof window === 'undefined') return undefined;
  const style = window.getComputedStyle(portalContainer);
  const clipsOverflow =
    CLIPPING_OVERFLOW_VALUES.has(style.overflow)
    || CLIPPING_OVERFLOW_VALUES.has(style.overflowX)
    || CLIPPING_OVERFLOW_VALUES.has(style.overflowY);
  if (!clipsOverflow || !createsFixedContainingBlock(style)) return undefined;
  return portalContainer;
}
