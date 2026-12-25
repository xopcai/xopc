// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mediaState = vi.hoisted(() => ({ coarseOrNarrow: true }));

vi.mock('@/lib/use-media-query', () => ({
  useMediaQuery: () => mediaState.coarseOrNarrow,
}));

import { TimePicker } from '@/components/ui/time-picker';

describe('MobileTimeWheelPicker integration in TimePicker', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mediaState.coarseOrNarrow = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('opens the bottom floating wheel sheet on coarse/mobile viewports and commits chosen hour/minute', () => {
    const onChange = vi.fn();

    act(() => {
      root.render(<TimePicker ariaLabel="Schedule time" value="09:30" onChange={onChange} />);
    });

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Schedule time"]')!;
    act(() => {
      trigger.click();
    });

    const sheet = document.querySelector<HTMLElement>('[data-mobile-time-wheel-sheet]');
    expect(sheet).not.toBeNull();

    const hourList = sheet!.querySelector('[role="listbox"][aria-label="Schedule time HH"]')!;
    const hourOption = Array.from(hourList.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent === '14',
    )!;
    const minuteList = sheet!.querySelector('[role="listbox"][aria-label="Schedule time MM"]')!;
    const minuteOption = Array.from(minuteList.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent === '45',
    )!;

    act(() => {
      hourOption.click();
      minuteOption.click();
    });

    // Does not commit until confirm button is tapped.
    expect(onChange).not.toHaveBeenCalled();

    const confirmBtn = sheet!.querySelector<HTMLButtonElement>('[data-mobile-time-wheel-confirm]')!;
    act(() => {
      confirmBtn.click();
    });

    expect(onChange).toHaveBeenCalledWith('14:45');
    expect(document.querySelector('[data-mobile-time-wheel-sheet]')).toBeNull();
  });

  it('snaps unmatched minuteStep values, avoids scroll-smooth recenter conflicts, and exposes only canonical options', () => {
    const onChange = vi.fn();

    act(() => {
      root.render(<TimePicker ariaLabel="Step time" value="09:32" minuteStep={5} onChange={onChange} />);
    });

    act(() => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Step time"]')!.click();
    });

    const sheet = document.querySelector<HTMLElement>('[data-mobile-time-wheel-sheet]')!;
    const minuteList = sheet.querySelector<HTMLDivElement>('[role="listbox"][aria-label="Step time MM"]')!;
    expect(minuteList.classList.contains('scroll-smooth')).toBe(false);

    const canonicalOptions = minuteList.querySelectorAll('[role="option"]');
    expect(canonicalOptions.length).toBe(12);
    const selectedOptions = minuteList.querySelectorAll('[role="option"][aria-selected="true"]');
    expect(selectedOptions.length).toBe(1);
    expect(selectedOptions[0]?.textContent).toBe('30');

    act(() => {
      sheet.querySelector<HTMLButtonElement>('[data-mobile-time-wheel-confirm]')!.click();
    });
    expect(onChange).toHaveBeenCalledWith('09:30');
  });
});
