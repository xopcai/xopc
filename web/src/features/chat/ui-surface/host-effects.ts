import {
  HostEffectSpecSchema,
  parseSystemSettingsRoutePane,
  productReferenceOpenRoute,
  type HostEffectSpec,
  type ProductReference,
} from '@xopcai/gateway-contract';

import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import { openDesktopSystemSettingsPane } from '@/lib/app-link';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

import { useUiSurfaceStore, type UiSurfaceHostKind } from './ui-surface-store';

export const UI_SURFACE_TOAST_EVENT = 'xopc-ui-surface-toast';
export const UI_SURFACE_PERMISSION_REVIEW_EVENT = 'xopc-ui-surface-permission-review';
export const UI_SURFACE_PROMOTE_TO_SPACE_EVENT = 'xopc-ui-surface-promote-to-space';

export interface HostEffectDispatchContext {
  scope?: string;
  conversationId?: string;
  defaultSurfaceKind?: UiSurfaceHostKind;
  defaultTitle?: string;
  navigate?: (route: string) => void;
  onToast?: (toast: { level: 'info' | 'success' | 'warning' | 'error'; title: string; message?: string }) => void;
  onOpenPermissionReview?: (requestId?: string) => void;
  onPromoteToSpace?: (payload: { surfaceId: string; suggestedTitle?: string; conversationId?: string }) => void;
}

export function dispatchHostEffect(
  rawEffect: HostEffectSpec,
  context: HostEffectDispatchContext = {},
): boolean {
  const parsed = HostEffectSpecSchema.safeParse(rawEffect);
  if (!parsed.success) return false;
  const effect = parsed.data;

  switch (effect.kind) {
    case 'set_display_mode': {
      const workspace = useRightWorkspaceStore.getState();
      const surfaceStore = useUiSurfaceStore.getState();
      const scope = context.scope ?? workspace.scope;
      const surfaceKind = effect.surfaceKind ?? context.defaultSurfaceKind ?? 'a2ui_surface';
      const title = effect.title ?? context.defaultTitle ?? 'Panel';

      if (effect.mode === 'sidepane') {
        surfaceStore.closeModalSurface(effect.surfaceId);
        workspace.openUiSurface(
          {
            surfaceId: effect.surfaceId,
            surfaceKind,
            title,
            conversationId: context.conversationId,
          },
          scope,
        );
        surfaceStore.setDisplayMode(effect.surfaceId, 'sidepane');
        return true;
      }

      if (effect.mode === 'modal') {
        workspace.closeUiSurface(effect.surfaceId, scope);
        surfaceStore.openModalSurface({
          surfaceId: effect.surfaceId,
          surfaceKind,
          title,
          conversationId: context.conversationId,
        });
        return true;
      }

      workspace.closeUiSurface(effect.surfaceId, scope);
      surfaceStore.closeModalSurface(effect.surfaceId);
      surfaceStore.setDisplayMode(effect.surfaceId, 'inline');
      return true;
    }

    case 'open_product': {
      const ref: ProductReference = {
        kind: effect.locator.kind,
        id: effect.locator.id,
        title: effect.locator.id,
        capabilities: ['open'],
        ...(effect.locator.runId ? { runId: effect.locator.runId } : {}),
      };
      const route = productReferenceOpenRoute(ref);
      if (!route) return false;
      const openInternal = (targetRoute: string) => {
        if (context.navigate) {
          context.navigate(targetRoute);
          return;
        }
        window.location.hash = targetRoute.startsWith('#') ? targetRoute : `#${targetRoute}`;
      };
      const systemPane = parseSystemSettingsRoutePane(route);
      if (systemPane) {
        if (window.electronAPI?.system?.openPrivacy) {
          void openDesktopSystemSettingsPane(systemPane).then((opened) => {
            if (!opened) openInternal('/settings/system');
          });
          return true;
        }
        openInternal('/settings/system');
        return true;
      }
      if (context.navigate) {
        context.navigate(route);
        return true;
      }
      if (effect.locator.kind === 'session') {
        window.dispatchEvent(
          new CustomEvent('navigate-to-chat', { detail: { conversationId: effect.locator.id } }),
        );
        return true;
      }
      window.location.hash = route.startsWith('#') ? route : `#${route}`;
      return true;
    }

    case 'fill_composer': {
      if (!context.conversationId) return false;
      dispatchFillChatComposer(effect.text, undefined, undefined, {
        conversationId: context.conversationId,
        replace: effect.replace,
      });
      return true;
    }

    case 'toast': {
      if (context.onToast) {
        context.onToast({ level: effect.level, title: effect.title, message: effect.message });
      } else {
        window.dispatchEvent(
          new CustomEvent(UI_SURFACE_TOAST_EVENT, {
            detail: { level: effect.level, title: effect.title, message: effect.message },
          }),
        );
      }
      return true;
    }

    case 'open_permission_review': {
      if (context.onOpenPermissionReview) {
        context.onOpenPermissionReview(effect.requestId);
      } else {
        window.dispatchEvent(
          new CustomEvent(UI_SURFACE_PERMISSION_REVIEW_EVENT, {
            detail: { requestId: effect.requestId },
          }),
        );
      }
      return true;
    }

    case 'promote_to_space': {
      const detail = {
        surfaceId: effect.surfaceId,
        suggestedTitle: effect.suggestedTitle ?? context.defaultTitle,
        conversationId: context.conversationId,
      };
      if (context.onPromoteToSpace) {
        context.onPromoteToSpace(detail);
      } else {
        window.dispatchEvent(
          new CustomEvent(UI_SURFACE_PROMOTE_TO_SPACE_EVENT, { detail }),
        );
      }
      return true;
    }
  }
}

export function dispatchHostEffects(
  effects: readonly HostEffectSpec[],
  context: HostEffectDispatchContext = {},
): number {
  let handled = 0;
  for (const effect of effects) {
    if (dispatchHostEffect(effect, context)) handled += 1;
  }
  return handled;
}
