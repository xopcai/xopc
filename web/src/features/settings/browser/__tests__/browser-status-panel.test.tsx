// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
  fetchBrowserStatus: vi.fn(),
  openChromeRemoteDebuggingPage: vi.fn(),
  installBrowserExtension: vi.fn(),
  openBrowserExtension: vi.fn(),
  testBrowserConnection: vi.fn(),
}));

vi.mock('../browser-control-api', () => apiMocks);

import { BrowserStatusPanel } from '../browser-status-panel';

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  apiMocks.fetchBrowserStatus.mockReset();
  apiMocks.openChromeRemoteDebuggingPage.mockReset();
  apiMocks.fetchBrowserStatus.mockResolvedValue({
    ok: true,
    payload: {
      enabled: true,
      driverKind: 'chrome_attach',
      localManagementAvailable: true,
      state: 'needs_attention',
      reason: 'cdp_unreachable',
      detail: 'No running Chrome with remote debugging found. Enable it at chrome://inspect/#remote-debugging.',
      driverStatus: { available: false, endpoints: [] },
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('BrowserStatusPanel (chrome_attach)', () => {
  it('auto-expands setup guide when needs_attention, localizes driver copy, and supports direct open + clipboard fallback', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    apiMocks.openChromeRemoteDebuggingPage.mockResolvedValueOnce({
      ok: true,
      payload: {
        brand: 'chrome',
        url: 'chrome://inspect/#remote-debugging',
        openedDirectly: true,
        method: 'applescript',
      },
    });

    await act(async () => {
      root.render(
        <MemoryRouter>
          <SWRConfig value={{ provider: () => new Map() }}>
            <BrowserStatusPanel enabled={true} driverKind="chrome_attach" attachChannel="chrome" autosaveStatus="idle" zh={true} />
          </SWRConfig>
        </MemoryRouter>,
      );
    });

    // Localized Chinese driver name and no duplicated raw English detail.
    expect(container.textContent).toContain('附着本机 Chrome（原生远程调试 · 零重登）');
    expect(container.textContent).toContain('自动检测中');
    expect(container.textContent).not.toContain('No running Chrome with remote debugging found');

    // Setup details are auto-expanded when needs_attention (no click on disclosure needed).
    const openBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('打开远程调试页'));
    expect(openBtn).toBeDefined();

    await act(async () => openBtn!.click());
    expect(apiMocks.openChromeRemoteDebuggingPage).toHaveBeenCalledWith('chrome');
    expect(container.textContent).toContain('已在 Google Chrome 中打开远程调试页');

    apiMocks.openChromeRemoteDebuggingPage.mockResolvedValueOnce({
      ok: true,
      payload: {
        brand: 'chrome',
        url: 'chrome://inspect/#remote-debugging',
        openedDirectly: false,
        method: 'launch_browser',
      },
    });

    const inlineUrlBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === 'chrome://inspect/#remote-debugging');
    expect(inlineUrlBtn).toBeDefined();
    await act(async () => inlineUrlBtn!.click());
    expect(writeText).toHaveBeenCalledWith('chrome://inspect/#remote-debugging');
    expect(container.textContent).toContain('已唤起 Google Chrome 并复制 chrome://inspect/#remote-debugging');
  });
});
