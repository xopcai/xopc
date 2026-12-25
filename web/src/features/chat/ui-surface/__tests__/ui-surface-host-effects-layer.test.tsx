// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  promoteToSpace: vi.fn(),
}));

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: () => mocks.navigate,
  };
});

vi.mock('@/features/local-apps/api', () => ({
  promoteToSpace: (...args: unknown[]) => mocks.promoteToSpace(...args),
}));

import { useActivityStore } from '@/stores/activity-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

import { dispatchHostEffect } from '../host-effects';
import { UiSurfaceHostEffectsLayer } from '../ui-surface-host-effects-layer';
import { registerUiSurfaceSidepaneRenderer, useUiSurfaceStore } from '../ui-surface-store';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  mocks.navigate.mockReset();
  mocks.promoteToSpace.mockReset();
  useActivityStore.setState({ items: [] });
  useLocaleStore.setState({ language: 'en' });
  useRightWorkspaceStore.getState().reset();
  useUiSurfaceStore.getState().reset();

  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  useActivityStore.setState({ items: [] });
  useRightWorkspaceStore.getState().reset();
  useUiSurfaceStore.getState().reset();
  vi.useRealTimers();
});

describe('UiSurfaceHostEffectsLayer', () => {
  it('renders a modal surface via the registered renderer, switches to sidepane, and resets to inline on close', () => {
    const unregister = registerUiSurfaceSidepaneRenderer('chat_preview', ({ tab }) => (
      <div data-testid="modal-surface-body">Rendered {tab.title}</div>
    ));

    try {
      act(() => {
        root.render(<UiSurfaceHostEffectsLayer />);
      });

      act(() => {
        dispatchHostEffect(
          {
            kind: 'set_display_mode',
            surfaceId: 'surf_modal_1',
            mode: 'modal',
            title: 'Budget Planner',
            surfaceKind: 'chat_preview',
          },
          { scope: 'conv-1', conversationId: 'conv-1' },
        );
      });

      const dialog = document.querySelector('[data-ui-surface-modal="surf_modal_1"]');
      expect(dialog).not.toBeNull();
      expect(dialog?.querySelector('[data-testid="modal-surface-body"]')?.textContent).toBe(
        'Rendered Budget Planner',
      );
      expect(useUiSurfaceStore.getState().displayModes.surf_modal_1).toBe('modal');

      // Closing resets display mode back to inline.
      const closeBtn = dialog?.querySelector<HTMLButtonElement>('button[aria-label="Close dialog"]');
      expect(closeBtn).not.toBeNull();
      act(() => {
        closeBtn?.click();
      });

      expect(document.querySelector('[data-ui-surface-modal="surf_modal_1"]')).toBeNull();
      expect(useUiSurfaceStore.getState().displayModes.surf_modal_1).toBe('inline');

      // Re-open in modal, then promote to sidepane.
      act(() => {
        dispatchHostEffect(
          {
            kind: 'set_display_mode',
            surfaceId: 'surf_modal_1',
            mode: 'modal',
            title: 'Budget Planner',
            surfaceKind: 'chat_preview',
          },
          { scope: 'conv-1', conversationId: 'conv-1' },
        );
      });

      const sidepaneBtn = document.querySelector<HTMLButtonElement>(
        '[data-ui-surface-modal="surf_modal_1"] button[aria-label="Open in side workspace"]',
      );
      expect(sidepaneBtn).not.toBeNull();
      act(() => {
        sidepaneBtn?.click();
      });

      expect(document.querySelector('[data-ui-surface-modal="surf_modal_1"]')).toBeNull();
      expect(useUiSurfaceStore.getState().displayModes.surf_modal_1).toBe('sidepane');
      expect(useRightWorkspaceStore.getState().panes['conv-1']?.activeId).toBe(
        'ui-surface:surf_modal_1',
      );
    } finally {
      unregister();
    }
  });

  it('displays toast host effects, records them in Activity Center, and auto-dismisses', () => {
    vi.useFakeTimers();

    act(() => {
      root.render(<UiSurfaceHostEffectsLayer />);
    });

    act(() => {
      dispatchHostEffect({
        kind: 'toast',
        level: 'success',
        title: 'Plan saved',
        message: '3 milestones updated',
      });
    });

    const toastEl = document.querySelector('[data-ui-surface-toast="success"]');
    expect(toastEl).not.toBeNull();
    expect(toastEl?.textContent).toContain('Plan saved');
    expect(toastEl?.textContent).toContain('3 milestones updated');

    expect(useActivityStore.getState().items).toHaveLength(1);
    expect(useActivityStore.getState().items[0]).toMatchObject({
      tone: 'success',
      title: 'Plan saved',
      message: '3 milestones updated',
      source: 'Rich UI',
    });

    act(() => {
      vi.advanceTimersByTime(5_100);
    });

    expect(document.querySelector('[data-ui-surface-toast="success"]')).toBeNull();
  });

  it('opens the permission review dialog on open_permission_review and navigates to capabilities', () => {
    act(() => {
      root.render(<UiSurfaceHostEffectsLayer />);
    });

    act(() => {
      dispatchHostEffect({
        kind: 'open_permission_review',
        requestId: 'req-approval-42',
      });
    });

    const dialog = document.querySelector('[data-ui-surface-permission-dialog]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Approval required');
    expect(dialog?.textContent).toContain('req-approval-42');

    const buttons = Array.from(dialog?.querySelectorAll('button') ?? []);
    const reviewBtn = buttons.find((btn) => btn.textContent?.includes('Review capabilities'));
    expect(reviewBtn).toBeDefined();

    act(() => {
      reviewBtn?.click();
    });

    expect(mocks.navigate).toHaveBeenCalledWith('/capabilities');
    expect(document.querySelector('[data-ui-surface-permission-dialog]')).toBeNull();
  });

  it('promotes a UI surface to a Living Space on promote_to_space and navigates to its route', async () => {
    mocks.promoteToSpace.mockResolvedValue({
      appId: 'app-promo-1',
      extensionId: 'local-app-promo-1',
      name: 'Trip Compare',
      mode: 'generated_scaffold',
      seededRecordCount: 4,
      configuredFeedCount: 0,
      openRoute: '/extensions/local-app-promo-1',
    });

    act(() => {
      root.render(<UiSurfaceHostEffectsLayer />);
    });

    await act(async () => {
      dispatchHostEffect(
        {
          kind: 'promote_to_space',
          surfaceId: 'surf_trip_1',
          suggestedTitle: 'Trip Compare',
        },
        { conversationId: 'conv-trip-1' },
      );
      await Promise.resolve();
    });

    expect(mocks.promoteToSpace).toHaveBeenCalledWith({
      sourceKind: 'ui_surface',
      title: 'Trip Compare',
      payload: {
        kind: 'ui_surface',
        conversationId: 'conv-trip-1',
        surfaceId: 'surf_trip_1',
        title: 'Trip Compare',
      },
      autoPinDesktop: true,
      preferStoreMatch: true,
    });
    expect(mocks.navigate).toHaveBeenCalledWith('/extensions/local-app-promo-1');
  });
});
