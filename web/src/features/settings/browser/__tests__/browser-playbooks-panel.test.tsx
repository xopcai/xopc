// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
  fetchBrowserPlaybooks: vi.fn(),
  deleteBrowserPlaybook: vi.fn(),
}));

vi.mock('../browser-control-api', async () => {
  const actual = await vi.importActual<typeof import('../browser-control-api')>('../browser-control-api');
  return {
    ...actual,
    fetchBrowserPlaybooks: apiMocks.fetchBrowserPlaybooks,
    deleteBrowserPlaybook: apiMocks.deleteBrowserPlaybook,
  };
});

import { BrowserPlaybooksPanel } from '../browser-playbooks-panel';

describe('BrowserPlaybooksPanel', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    apiMocks.fetchBrowserPlaybooks.mockReset();
    apiMocks.deleteBrowserPlaybook.mockReset();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('renders learned site playbooks with drifted badge and deletes after confirmation', async () => {
    let items = [
      {
        id: 'kyfw-12306-search',
        origin: 'https://kyfw.12306.cn',
        name: '12306 查票',
        description: 'Search tickets after QR sign-in',
        hints: ['Use QR takeover for login'],
        hasRecipe: true,
        drifted: true,
        version: 2,
        successCount: 4,
        failureCount: 2,
        updatedAt: Date.now(),
      },
    ];
    apiMocks.fetchBrowserPlaybooks.mockImplementation(async () => ({
      ok: true,
      payload: { playbooks: items },
    }));
    apiMocks.deleteBrowserPlaybook.mockImplementation(async (id: string) => {
      items = items.filter((item) => item.id !== id);
      return { ok: true };
    });

    await act(async () => {
      root.render(
        <MemoryRouter>
          <SWRConfig value={{ provider: () => new Map() }}>
            <BrowserPlaybooksPanel zh={true} />
          </SWRConfig>
        </MemoryRouter>,
      );
    });

    // Expand disclosure to inspect playbooks list.
    const toggle = container.querySelector('button');
    expect(toggle?.textContent).toContain('1 个站点配方');
    expect(toggle?.textContent).toContain('1 个待自愈');

    await act(async () => {
      toggle?.click();
    });

    expect(container.textContent).toContain('12306 查票');
    expect(container.textContent).toContain('https://kyfw.12306.cn');
    expect(container.textContent).toContain('已漂移');
    expect(container.textContent).toContain('Use QR takeover for login');

    // Click delete icon -> opens ConfirmDialog -> confirm delete.
    const deleteBtn = container.querySelector<HTMLButtonElement>('button[aria-label="删除 12306 查票"]');
    expect(deleteBtn).toBeTruthy();
    await act(async () => {
      deleteBtn?.click();
    });

    const confirmBtn = [...document.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === '删除',
    );
    expect(confirmBtn).toBeTruthy();
    await act(async () => {
      confirmBtn?.click();
    });

    expect(apiMocks.deleteBrowserPlaybook).toHaveBeenCalledWith('kyfw-12306-search');
    expect(container.textContent).toContain('暂未记录站点配方');
  });
});
