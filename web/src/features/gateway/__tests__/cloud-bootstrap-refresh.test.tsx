// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/gateway/use-gateway-realtime', () => ({
  useGatewayRealtime: () => {},
}));
vi.mock('@/features/gateway/gateway-realtime', () => ({
  subscribeRealtimeTopic: () => () => {},
}));
vi.mock('@/features/chat/session/chat-run-state-bridge', () => ({
  startChatRunStateBridge: () => () => {},
}));
vi.mock('@/features/gateway/agent-run-stream-event-bridge', () => ({
  startAgentRunStreamEventBridge: () => () => {},
}));
vi.mock('@/lib/fetch', () => ({
  fetchJson: vi.fn(async () => ({ capabilities: [] })),
}));

import { GatewayRealtimeBridge } from '../gateway-realtime-bridge';
import type { CloudBootstrapResponse } from '@/lib/cloud-mode';
import { useGatewayStore } from '@/stores/gateway-store';

describe('GatewayRealtimeBridge Cloud credits refresh', () => {
  let container: HTMLDivElement;
  let root: Root;
  let refreshMock: ReturnType<typeof vi.fn<() => Promise<CloudBootstrapResponse | null>>>;
  const originalRefresh = useGatewayStore.getState().refreshCloudBootstrap;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-27T08:00:00Z'));
    window.__XOPC_CLOUD_MODE__ = true;
    refreshMock = vi.fn<() => Promise<CloudBootstrapResponse | null>>(async () => null);
    useGatewayStore.setState({
      conversationId: 'cw_ws-1:cell',
      cloudMode: true,
      refreshCloudBootstrap: refreshMock,
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    delete window.__XOPC_CLOUD_MODE__;
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    useGatewayStore.setState({
      conversationId: undefined,
      cloudMode: false,
      refreshCloudBootstrap: originalRefresh,
    });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('refreshes Cloud bootstrap balance when runs finish with 10s throttling', () => {
    act(() => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <GatewayRealtimeBridge />
        </SWRConfig>,
      );
    });

    act(() => {
      window.dispatchEvent(new CustomEvent('run-completed', { detail: { conversationId: 'c1', runId: 'r1', status: 'success' } }));
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);

    // Throttled within 10 seconds
    act(() => {
      vi.advanceTimersByTime(5_000);
      window.dispatchEvent(new CustomEvent('agent-run-ended', { detail: { conversationId: 'c1', runId: 'r2', status: 'success' } }));
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);

    // Allowed after 10 seconds
    act(() => {
      vi.advanceTimersByTime(6_000);
      window.dispatchEvent(new CustomEvent('agent-run-ended', { detail: { conversationId: 'c1', runId: 'r3', status: 'success' } }));
    });
    expect(refreshMock).toHaveBeenCalledTimes(2);
  });
});
