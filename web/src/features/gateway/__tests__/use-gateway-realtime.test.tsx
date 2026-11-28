// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const gatewayMocks = vi.hoisted(() => ({
  active: false,
  stop: vi.fn(() => {
    gatewayMocks.active = false;
  }),
  start: vi.fn(),
  wakeup: vi.fn(),
  setNetworkStatus: vi.fn(),
}));

gatewayMocks.start.mockImplementation(() => {
  gatewayMocks.active = true;
  return gatewayMocks.stop;
});

vi.mock('@/features/gateway/gateway-realtime', () => ({
  isGatewayRealtimeActive: () => gatewayMocks.active,
  startGatewayRealtime: gatewayMocks.start,
  wakeupGatewayRealtime: gatewayMocks.wakeup,
  setGatewayNetworkStatus: gatewayMocks.setNetworkStatus,
}));

import { useGatewayRealtime } from '@/features/gateway/use-gateway-realtime';
import { useGatewayStore } from '@/stores/gateway-store';

function ProbeHost() {
  useGatewayRealtime();
  return null;
}

describe('useGatewayRealtime', () => {
  let container: HTMLDivElement;
  let root: Root;
  let visibilityState: DocumentVisibilityState = 'visible';

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    gatewayMocks.active = false;
    gatewayMocks.start.mockClear();
    gatewayMocks.stop.mockClear();
    gatewayMocks.wakeup.mockClear();
    gatewayMocks.setNetworkStatus.mockClear();
    useGatewayStore.setState({ conversationId: undefined, tokenExpired: false });

    visibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibilityState,
    });

    container = document.createElement('div');
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('distinguishes short vs long visibility wakeups, wires online/offline, and ignores window focus', () => {
    vi.useFakeTimers();
    useGatewayStore.setState({ conversationId: 'conv-1' });
    act(() => root.render(<ProbeHost />));
    expect(gatewayMocks.start).toHaveBeenCalledOnce();

    // Window focus must not trigger any probe or wakeup.
    window.dispatchEvent(new Event('focus'));
    expect(gatewayMocks.wakeup).not.toHaveBeenCalled();

    // Hidden < 30s -> application-active.
    visibilityState = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(10_000);
    visibilityState = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(gatewayMocks.wakeup).toHaveBeenLastCalledWith('application-active');

    // Hidden >= 30s -> application-active-long.
    visibilityState = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(30_000);
    visibilityState = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(gatewayMocks.wakeup).toHaveBeenLastCalledWith('application-active-long');

    // Online / offline signals route to network status + network-changed wakeup.
    window.dispatchEvent(new Event('offline'));
    expect(gatewayMocks.setNetworkStatus).toHaveBeenLastCalledWith('offline');

    window.dispatchEvent(new Event('online'));
    expect(gatewayMocks.setNetworkStatus).toHaveBeenLastCalledWith('online');
    expect(gatewayMocks.wakeup).toHaveBeenLastCalledWith('network-changed');
  });

  it('defers startup until authenticated and isolates healthy socket from unrelated HTTP onUnauthorized', () => {
    act(() => root.render(<ProbeHost />));
    expect(gatewayMocks.start).not.toHaveBeenCalled();

    // Browser session becomes available -> starts once.
    act(() => {
      useGatewayStore.getState().setBrowserSession('conv-1');
    });
    expect(gatewayMocks.start).toHaveBeenCalledOnce();

    // Unrelated HTTP 401 clears conversationId -> must NOT tear down the live realtime client!
    act(() => {
      useGatewayStore.getState().onUnauthorized();
    });
    expect(gatewayMocks.stop).not.toHaveBeenCalled();

    // Re-authenticating dispatches gateway-authenticated -> wakes credentials-changed without restart.
    act(() => {
      useGatewayStore.getState().setBrowserSession('conv-1');
    });
    expect(gatewayMocks.start).toHaveBeenCalledOnce();
    expect(gatewayMocks.wakeup).toHaveBeenCalledWith('credentials-changed');

    // Only unmounting tears down the client.
    act(() => root.unmount());
    expect(gatewayMocks.stop).toHaveBeenCalledOnce();
  });
});
