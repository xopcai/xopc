// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FILL_CHAT_COMPOSER_EVENT } from '@/features/chat/composer/fill-composer-dispatch';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

import {
  dispatchHostEffect,
  dispatchHostEffects,
  UI_SURFACE_PERMISSION_REVIEW_EVENT,
  UI_SURFACE_TOAST_EVENT,
} from '../host-effects';
import { registerUiSurfaceSidepaneRenderer, useUiSurfaceStore } from '../ui-surface-store';

afterEach(() => {
  useRightWorkspaceStore.getState().reset();
  useUiSurfaceStore.getState().reset();
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined });
});

describe('HostEffectDispatcher', () => {
  it('switches a surface between sidepane, modal, and inline modes cleanly', () => {
    const scope = 'conv-1';

    expect(
      dispatchHostEffect(
        {
          kind: 'set_display_mode',
          surfaceId: 'surface_plan',
          mode: 'sidepane',
          title: 'Trip Planner',
          surfaceKind: 'a2ui_surface',
        },
        { scope, conversationId: scope },
      ),
    ).toBe(true);

    const paneAfterSidepane = useRightWorkspaceStore.getState().panes[scope];
    expect(paneAfterSidepane?.open).toBe(true);
    expect(paneAfterSidepane?.activeId).toBe('ui-surface:surface_plan');
    expect(useUiSurfaceStore.getState().displayModes.surface_plan).toBe('sidepane');

    expect(
      dispatchHostEffect(
        {
          kind: 'set_display_mode',
          surfaceId: 'surface_plan',
          mode: 'modal',
          title: 'Trip Planner',
          surfaceKind: 'a2ui_surface',
        },
        { scope },
      ),
    ).toBe(true);

    expect(useRightWorkspaceStore.getState().panes[scope]?.tabs).toEqual([]);
    expect(useUiSurfaceStore.getState().modalSurface?.surfaceId).toBe('surface_plan');
    expect(useUiSurfaceStore.getState().displayModes.surface_plan).toBe('modal');

    expect(
      dispatchHostEffect(
        { kind: 'set_display_mode', surfaceId: 'surface_plan', mode: 'inline' },
        { scope },
      ),
    ).toBe(true);

    expect(useUiSurfaceStore.getState().modalSurface).toBeNull();
    expect(useUiSurfaceStore.getState().displayModes.surface_plan).toBe('inline');
  });

  it('dispatches open_product, fill_composer, toast, and permission review effects', () => {
    const navigate = vi.fn();
    const fillListener = vi.fn();
    const toastListener = vi.fn();
    const reviewListener = vi.fn();

    window.addEventListener(FILL_CHAT_COMPOSER_EVENT, fillListener);
    window.addEventListener(UI_SURFACE_TOAST_EVENT, toastListener);
    window.addEventListener(UI_SURFACE_PERMISSION_REVIEW_EVENT, reviewListener);

    try {
      const handled = dispatchHostEffects(
        [
          { kind: 'open_product', locator: { kind: 'project', id: 'proj-42' } },
          { kind: 'fill_composer', text: 'Summarize the selected milestones', replace: false },
          { kind: 'toast', level: 'success', title: 'Updated', message: 'Selection saved' },
          { kind: 'open_permission_review', requestId: 'req-9' },
        ],
        { navigate, conversationId: 'conv-1' },
      );

      expect(handled).toBe(4);
      expect(navigate).toHaveBeenCalledWith(expect.stringContaining('proj-42'));
      expect(fillListener).toHaveBeenCalledTimes(1);
      expect(fillListener.mock.calls[0][0].detail).toMatchObject({ conversationId: 'conv-1', replace: false });
      expect(toastListener).toHaveBeenCalledTimes(1);
      expect(reviewListener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(FILL_CHAT_COMPOSER_EVENT, fillListener);
      window.removeEventListener(UI_SURFACE_TOAST_EVENT, toastListener);
      window.removeEventListener(UI_SURFACE_PERMISSION_REVIEW_EVENT, reviewListener);
    }
  });

  it('rejects malformed host effect payloads safely', () => {
    expect(dispatchHostEffect({ kind: 'fill_composer', text: '', replace: false } as never)).toBe(false);
  });

  it('resets surface displayMode back to inline when the sidepane tab is removed directly', () => {
    const scope = 'conv-remove';

    expect(
      dispatchHostEffect(
        {
          kind: 'set_display_mode',
          surfaceId: 'surface_plan',
          mode: 'sidepane',
          title: 'Trip Planner',
          surfaceKind: 'a2ui_surface',
        },
        { scope, conversationId: scope },
      ),
    ).toBe(true);

    expect(useUiSurfaceStore.getState().displayModes.surface_plan).toBe('sidepane');

    useRightWorkspaceStore.getState().remove('ui-surface:surface_plan', scope);

    expect(useUiSurfaceStore.getState().displayModes.surface_plan).toBe('inline');
  });

  it('increments sidepaneRendererVersion reactively when renderers register and unregister', () => {
    const before = useUiSurfaceStore.getState().sidepaneRendererVersion;
    const unregister = registerUiSurfaceSidepaneRenderer('chat_preview', () => null);
    expect(useUiSurfaceStore.getState().sidepaneRendererVersion).toBe(before + 1);
    unregister();
    expect(useUiSurfaceStore.getState().sidepaneRendererVersion).toBe(before + 2);
  });

  it('opens native OS system settings on desktop for system:<pane> open_product effects and falls back on web', async () => {
    const navigate = vi.fn();
    expect(
      dispatchHostEffect(
        { kind: 'open_product', locator: { kind: 'settings', id: 'system:storage' } },
        { navigate },
      ),
    ).toBe(true);
    expect(navigate).toHaveBeenCalledWith('/settings/system');

    navigate.mockReset();
    const openPrivacy = vi.fn(async () => ({ ok: true as const }));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { system: { openPrivacy } },
    });

    expect(
      dispatchHostEffect(
        { kind: 'open_product', locator: { kind: 'settings', id: 'system:storage' } },
        { navigate },
      ),
    ).toBe(true);
    await Promise.resolve();
    expect(openPrivacy).toHaveBeenCalledWith('storage');
    expect(navigate).not.toHaveBeenCalled();
  });
});
