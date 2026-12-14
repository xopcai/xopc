// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { APP_PORTALED_POPOVER_Z } from '@/lib/settings-shell-dialog-layer';
import { resolvePopoverCollisionBoundary } from '@/lib/settings-shell-layer-context';

import { PopoverSelect } from './popover-select';

const mounted: Array<{ container: HTMLDivElement; unmount: () => void }> = [];

beforeAll(() => {
  class TestResizeObserver implements ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  globalThis.ResizeObserver = TestResizeObserver;
});

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(entry.unmount);
    entry.container.remove();
  }
});

describe('PopoverSelect', () => {
  it('opens above a high app dialog when its content is portaled to the body', async () => {
    const container = document.createElement('div');
    container.className = 'z-[125]';
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <PopoverSelect
          value=""
          options={[{ value: 'project-1', label: 'Project one' }]}
          placeholder="No project"
          onChange={() => {}}
        />,
      );
    });
    mounted.push({ container, unmount: () => root.unmount() });

    const trigger = container.querySelector('button');
    expect(trigger).not.toBeNull();

    await act(async () => {
      trigger?.click();
      await Promise.resolve();
    });

    expect(trigger?.getAttribute('aria-expanded')).toBe('true');
    const option = Array.from(document.body.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Project one'));
    expect(option).toBeDefined();
    expect(option?.parentElement?.parentElement?.className).toContain(APP_PORTALED_POPOVER_Z);
  });

  it('keeps a single constrained option list as the scroll region', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <PopoverSelect
          value="option-0"
          options={Array.from({ length: 20 }, (_, index) => ({
            value: `option-${index}`,
            label: `Option ${index}`,
          }))}
          placeholder="Choose an option"
          onChange={() => {}}
        />,
      );
    });
    mounted.push({ container, unmount: () => root.unmount() });

    await act(async () => {
      container.querySelector('button')?.click();
      await Promise.resolve();
    });

    const scrollRegion = document.body.querySelector<HTMLElement>('[data-select-scroll-region]');
    expect(scrollRegion?.className).toContain('overflow-y-auto');
    expect(scrollRegion?.className).toContain('min-h-0');
    expect(scrollRegion?.parentElement?.className).toContain(
      'max-h-[min(20rem,var(--radix-popover-content-available-height))]',
    );
  });

  it('portals its scroll region inside the nearest modal container', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <div role="dialog">
          <PopoverSelect
            value="option-0"
            options={Array.from({ length: 20 }, (_, index) => ({
              value: `option-${index}`,
              label: `Option ${index}`,
            }))}
            placeholder="Choose an option"
            onChange={() => {}}
          />
        </div>,
      );
    });
    mounted.push({ container, unmount: () => root.unmount() });

    await act(async () => {
      container.querySelector('button')?.click();
      await Promise.resolve();
    });

    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
    const scrollRegion = dialog?.querySelector<HTMLElement>('[data-select-scroll-region]');
    expect(scrollRegion).not.toBeNull();
    expect(scrollRegion?.className).toContain('overflow-y-auto');
  });

  it('skips non-modal parent popovers (data-side) when resolving its portal container', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <div role="dialog" data-testid="outer-modal">
          <div role="dialog" data-side="bottom" data-testid="inner-popover">
            <PopoverSelect
              value="option-0"
              options={[{ value: 'option-0', label: 'Option 0' }]}
              placeholder="Choose an option"
              onChange={() => {}}
            />
          </div>
        </div>,
      );
    });
    mounted.push({ container, unmount: () => root.unmount() });

    await act(async () => {
      container.querySelector('button')?.click();
      await Promise.resolve();
    });

    const outerModal = container.querySelector<HTMLElement>('[data-testid="outer-modal"]');
    const innerPopover = container.querySelector<HTMLElement>('[data-testid="inner-popover"]');
    expect(innerPopover?.querySelector('[data-select-scroll-region]')).toBeNull();
    expect(outerModal?.querySelector('[data-select-scroll-region]')).not.toBeNull();
  });

  it('uses a transformed overflow-clipping modal as the collision boundary, but not a non-transformed one', () => {
    const transformedModal = document.createElement('div');
    transformedModal.style.overflow = 'hidden';
    transformedModal.style.transform = 'translate(-50%, -50%)';
    document.body.appendChild(transformedModal);

    const staticModal = document.createElement('div');
    staticModal.style.overflow = 'hidden';
    document.body.appendChild(staticModal);

    try {
      expect(resolvePopoverCollisionBoundary(transformedModal)).toBe(transformedModal);
      expect(resolvePopoverCollisionBoundary(staticModal)).toBeUndefined();
      expect(resolvePopoverCollisionBoundary(null)).toBeUndefined();
    } finally {
      transformedModal.remove();
      staticModal.remove();
    }
  });
});
