// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { ModelSectionNavigation, type ModelSectionId } from '../model-section-navigation';

it('filters capability sections with real tab selection and supports quick search', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const onChange = vi.fn<(section: ModelSectionId) => void>();
  const onSearchChange = vi.fn<(query: string) => void>();

  try {
    act(() => {
      root.render(
        <ModelSectionNavigation
          zh={false}
          active="all"
          onChange={onChange}
          searchQuery=""
          onSearchChange={onSearchChange}
          counts={{ all: 10, chat: 2, vision: 4, transcription: 3, background: 1, services: 2 }}
        >
          <section data-model-section="chat" />
        </ModelSectionNavigation>,
      );
    });

    const nav = host.querySelector('nav')!;
    const tabs = [...nav.querySelectorAll<HTMLButtonElement>('button[role="tab"]')];
    const allTab = tabs.find((button) => button.textContent?.includes('All'))!;
    const visualTab = tabs.find((button) => button.textContent?.includes('Visual'))!;
    const servicesTab = tabs.find((button) => button.textContent?.includes('Service accounts'))!;

    expect(allTab.getAttribute('aria-selected')).toBe('true');
    expect(allTab.getAttribute('aria-current')).toBe('location');
    expect(visualTab.textContent).toContain('4');

    act(() => visualTab.click());
    expect(onChange).toHaveBeenCalledWith('vision');

    act(() => {
      allTab.focus();
      allTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith('chat');

    act(() => servicesTab.click());
    expect(onChange).toHaveBeenCalledWith('services');

    const searchInput = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    expect(searchInput).not.toBeNull();
    act(() => {
      const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      valueSetter.call(searchInput, 'video');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onSearchChange).toHaveBeenCalledWith('video');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('hides the capability search input when viewing service accounts', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  try {
    act(() => {
      root.render(
        <ModelSectionNavigation
          zh
          active="services"
          onChange={() => {}}
          searchQuery=""
          onSearchChange={() => {}}
        >
          <section data-model-section="services" />
        </ModelSectionNavigation>,
      );
    });

    expect(host.querySelector('input[type="text"]')).toBeNull();
    const activeTab = host.querySelector('button[aria-current="location"]');
    expect(activeTab?.textContent).toContain('服务账户');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
