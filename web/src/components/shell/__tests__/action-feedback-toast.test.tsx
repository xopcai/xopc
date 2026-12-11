// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ActionFeedbackToast } from '@/components/shell/action-feedback-toast';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { clearActionFeedback } from '@/stores/action-feedback-store';
import { useActivityStore } from '@/stores/activity-store';
import { useLocaleStore } from '@/stores/locale-store';

function LocationProbe() {
  const location = useLocation();
  return <output data-location>{`${location.pathname}${location.search}`}</output>;
}

describe('ActionFeedbackToast', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    useLocaleStore.setState({ language: 'zh' });
    clearActionFeedback();
    useActivityStore.setState({ items: [] });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearActionFeedback();
    useActivityStore.setState({ items: [] });
    vi.useRealTimers();
  });

  it('renders a quick-jump link for composer notifications and navigates + dismisses on click', async () => {
    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/chat/conv-1']}>
          <LocationProbe />
          <ActionFeedbackToast />
        </MemoryRouter>,
      );
    });

    act(() => {
      showComposerNotification('success', '已保存到资料库', undefined, {
        href: '/space?item=item-42',
        actionLabel: '去查看',
      });
    });

    const toast = container.querySelector('[data-action-feedback-toast]');
    expect(toast?.textContent).toContain('已保存到资料库');
    const link = toast?.querySelector<HTMLAnchorElement>('a');
    expect(link?.getAttribute('href')).toBe('/space?item=item-42');
    expect(link?.textContent).toContain('去查看');

    await act(async () => {
      link?.click();
    });

    expect(container.querySelector('[data-location]')?.textContent).toBe('/space?item=item-42');
    expect(container.querySelector('[data-action-feedback-toast]')).toBeNull();
  });

  it('surfaces error feedback as an alert and auto-dismisses after duration', () => {
    act(() => {
      root.render(
        <MemoryRouter>
          <ActionFeedbackToast />
        </MemoryRouter>,
      );
    });

    act(() => {
      showComposerNotification('error', '保存到资料库失败，请重试', undefined, { duration: 4000 });
    });

    const toast = container.querySelector('[data-action-feedback-toast]');
    expect(toast?.getAttribute('role')).toBe('alert');
    expect(toast?.textContent).toContain('保存到资料库失败，请重试');

    act(() => {
      vi.advanceTimersByTime(4000);
    });

    expect(container.querySelector('[data-action-feedback-toast]')).toBeNull();
  });
});
