// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PersonalPage } from '@/features/personal-agent/personal-page';
import { PersonalWorkStatusTicker } from '@/features/personal-agent/personal-work-status-ticker';
import { fetchJson } from '@/lib/fetch';
import { usePageHeaderStore } from '@/stores/page-header-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

vi.mock('@/features/chat/chat-page', () => ({
  ChatPage: () => <div data-testid="personal-chat" />,
}));
vi.mock('@/features/voice/realtime/voice-call-context', () => ({
  useVoiceCall: () => ({ active: false, expanded: false, open: vi.fn(), minimize: vi.fn(), setMiniAnchor: vi.fn() }),
}));
vi.mock('@/features/personal-agent/personal-avatar', () => ({
  PersonalAvatar: ({ appearance }: { appearance: string }) => <span data-testid="personal-avatar" data-appearance={appearance} />,
}));
vi.mock('@/lib/fetch', () => ({ fetchJson: vi.fn() }));
vi.mock('@/features/chat/api/registry-api', () => ({ fetchConfiguredModelsCached: vi.fn(async () => []) }));

describe('PersonalWorkStatusTicker', () => {
  let container: HTMLDivElement;
  let root: Root;
  let reducedMotion = false;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    reducedMotion = false;
    vi.stubGlobal('matchMedia', () => ({
      matches: reducedMotion,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('activates horizontal marquee when a single status line overflows its constrained viewport', () => {
    const clientWidthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('personal-status-marquee-viewport') ? 180 : 0;
    });
    const scrollWidthSpy = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.textContent?.includes('安卓折叠屏手机') ? 420 : 80;
    });

    act(() => {
      root.render(
        <PersonalWorkStatusTicker
          id="personal-work-status"
          items={[{ id: 'running:t1', text: '正在推进 · 调研并比较目前中国市场值得推荐的安卓折叠屏手机，给出适合不同需求的选择', tone: 'working' }]}
        />,
      );
    });

    const viewport = container.querySelector('.personal-status-marquee-viewport');
    expect(viewport?.getAttribute('data-overflow')).toBe('true');
    const track = container.querySelector<HTMLElement>('[data-personal-status-marquee="active"]');
    expect(track).not.toBeNull();
    expect(track?.style.getPropertyValue('--personal-status-marquee-duration')).toMatch(/s$/);
    expect(container.querySelectorAll('.personal-status-marquee-copy')).toHaveLength(2);
    expect(container.querySelector('[data-personal-status-counter]')).toBeNull();

    clientWidthSpy.mockRestore();
    scrollWidthSpy.mockRestore();
  });

  it('disables marquee and falls back to truncation when prefers-reduced-motion is enabled', () => {
    reducedMotion = true;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('personal-status-marquee-viewport') ? 160 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.textContent?.includes('Long task') ? 400 : 80;
    });

    act(() => {
      root.render(
        <PersonalWorkStatusTicker
          items={[{ id: 'running:t1', text: 'Working · Long task title that overflows', tone: 'working' }]}
        />,
      );
    });

    expect(container.querySelector('[data-personal-status-marquee="active"]')).toBeNull();
    expect(container.querySelector('.personal-status-marquee-viewport')?.getAttribute('data-overflow')).toBeNull();
  });

  it('cycles through multiple active tasks and pauses on hover', () => {
    vi.useFakeTimers();

    act(() => {
      root.render(
        <PersonalWorkStatusTicker
          intervalMs={4000}
          items={[
            { id: 'running:t1', text: 'Working · Compare foldable phones', tone: 'working' },
            { id: 'running:t2', text: 'Working · Draft Q4 launch summary', tone: 'working' },
          ]}
        />,
      );
    });

    const ticker = () => container.querySelector<HTMLElement>('[data-personal-status-ticker]');
    expect(ticker()?.getAttribute('data-personal-status-carousel')).toBe('true');
    expect(ticker()?.textContent).toContain('Working · Compare foldable phones');
    expect(container.querySelector('[data-personal-status-counter]')?.textContent).toBe('1/2');

    act(() => { vi.advanceTimersByTime(4000); });
    expect(ticker()?.textContent).toContain('Working · Draft Q4 launch summary');
    expect(container.querySelector('[data-personal-status-counter]')?.textContent).toBe('2/2');

    // Pause rotation while pointer hovers over the status pill.
    act(() => {
      ticker()?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    act(() => { vi.advanceTimersByTime(8000); });
    expect(ticker()?.textContent).toContain('Working · Draft Q4 launch summary');

    // Resume after mouse leaves.
    act(() => {
      ticker()?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    act(() => { vi.advanceTimersByTime(4000); });
    expect(ticker()?.textContent).toContain('Working · Compare foldable phones');
    expect(container.querySelector('[data-personal-status-counter]')?.textContent).toBe('1/2');
  });

  it('caps the personal header identity pill width and carousels multiple running tasks', async () => {
    useRightWorkspaceStore.getState().reset();
    vi.mocked(fetchJson).mockImplementation(async (url) => {
      if (String(url).includes('/activity')) {
        return {
          ok: true,
          payload: {
            current: [
              { id: 't1', title: 'Compare Android foldables in China', phase: 'active', operationalState: 'running', presentation: { status: 'running' }, updatedAt: Date.now() },
              { id: 't2', title: 'Summarize quarterly roadmap', phase: 'active', operationalState: 'running', presentation: { status: 'running' }, updatedAt: Date.now() - 1000 },
            ],
            items: [],
            total: 0,
          },
        };
      }
      if (String(url).includes('/clarification')) return { ok: true, payload: { clarification: null } };
      if (String(url).includes('/models')) return { ok: true, payload: [] };
      if (String(url).includes('/schedules')) return { ok: true, payload: [] };
      return {
        ok: true,
        payload: {
          agentId: 'personal',
          conversationId: 'conversation-1',
          state: 'ready',
          displayName: 'Ada',
          appearance: 'loopi',
          revision: 1,
          errorMessage: null,
        },
      };
    });

    const headerContainer = document.createElement('div');
    document.body.append(headerContainer);
    const headerRoot = createRoot(headerContainer);
    try {
      await act(async () => {
        root.render(
          <SWRConfig value={{ provider: () => new Map() }}>
            <MemoryRouter initialEntries={['/personal']}>
              <PersonalPage />
            </MemoryRouter>
          </SWRConfig>,
        );
      });
      act(() => headerRoot.render(usePageHeaderStore.getState().main));

      const pill = headerContainer.querySelector('.personal-identity-label');
      expect(pill?.className).toContain('max-w-[min(16rem,100%)]');
      expect(pill?.className).toContain('sm:max-w-[min(18rem,100%)]');
      const status = headerContainer.querySelector('#personal-work-status');
      expect(status?.getAttribute('data-personal-status-carousel')).toBe('true');
      expect(status?.getAttribute('data-personal-status-count')).toBe('2');
      expect(status?.textContent).toContain('Working · Compare Android foldables in China');
    } finally {
      act(() => headerRoot.unmount());
      headerContainer.remove();
    }
  });
});
