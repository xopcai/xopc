// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { TimezoneSelect } from './timezone-select';

const mounted: Array<{ container: HTMLDivElement; unmount: () => void }> = [];

beforeAll(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(entry.unmount);
    entry.container.remove();
  }
});

describe('TimezoneSelect', () => {
  it('filters timezones by city or UTC offset and emits the selected IANA zone', async () => {
    const onChange = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <TimezoneSelect
          language="zh"
          value="Asia/Shanghai"
          onChange={onChange}
        />,
      );
    });
    mounted.push({ container, unmount: () => root.unmount() });

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="时区"]');
    expect(trigger?.textContent).toContain('Asia/Shanghai');
    expect(trigger?.textContent).toContain('UTC+8');

    await act(async () => {
      trigger?.click();
    });

    const search = document.body.querySelector<HTMLInputElement>('input[type="search"]');
    expect(search).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Tokyo');
      search!.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const tokyo = Array.from(document.body.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Asia/Tokyo'));
    expect(tokyo).toBeDefined();

    await act(async () => {
      tokyo?.click();
    });

    expect(onChange).toHaveBeenCalledWith('Asia/Tokyo');
  });
});
