// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useGatewayStore } from '@/stores/gateway-store';
import {
  NPM_PENDING_RESTART_KEY,
  notifyNpmUpdateInstalled,
  useUpdateStatus,
} from '../use-update-status';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('notifyNpmUpdateInstalled', () => {
  afterEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('starts the gateway recovery flow after an automatic restart is scheduled', () => {
    const installed = vi.fn();
    const restarting = vi.fn();
    window.addEventListener('xopc:npm-update-installed', installed);
    window.addEventListener('gateway-restart-initiated', restarting);

    notifyNpmUpdateInstalled('0.0.287', true);

    expect(JSON.parse(sessionStorage.getItem(NPM_PENDING_RESTART_KEY) ?? '{}')).toEqual({
      installedVersion: '0.0.287',
      automaticRestart: true,
    });
    expect(installed).toHaveBeenCalledOnce();
    expect(restarting).toHaveBeenCalledOnce();

    window.removeEventListener('xopc:npm-update-installed', installed);
    window.removeEventListener('gateway-restart-initiated', restarting);
  });

  it('does not refresh while a manual gateway restart is still required', () => {
    const restarting = vi.fn();
    window.addEventListener('gateway-restart-initiated', restarting);

    notifyNpmUpdateInstalled('0.0.287', false);

    expect(restarting).not.toHaveBeenCalled();

    window.removeEventListener('gateway-restart-initiated', restarting);
  });
});

function UpdateStatusProbe() {
  useUpdateStatus();
  return null;
}

describe('useUpdateStatus auth gating', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useGatewayStore.setState({
      conversationId: undefined,
      cloudMode: false,
      tokenExpired: false,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('does not fetch /api/update/status before authenticated and fetches once a session is established', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) =>
      Response.json({
        payload: {
          currentVersion: '1.0.0',
          updateAvailable: false,
          latestVersion: null,
          channel: null,
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(createElement(UpdateStatusProbe));
    });
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      useGatewayStore.getState().setBrowserSession('gw:browser:1');
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/update/status');
  });
});
