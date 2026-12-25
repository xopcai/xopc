// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bridgeMocks = vi.hoisted(() => ({
  mutate: vi.fn((_matcher?: (key: unknown) => boolean) => Promise.resolve()),
  invalidateConfiguredModelsCache: vi.fn(async () => {}),
  fetchJson: vi.fn(),
  topicListeners: new Map<string, { onEvent: (event: { topic: string; event: string; data: unknown }) => void; onGap?: () => void }>(),
}));

vi.mock('@/features/chat/api/registry-api', () => ({ invalidateConfiguredModelsCache: bridgeMocks.invalidateConfiguredModelsCache }));

vi.mock('swr', async () => {
  const actual = await vi.importActual<typeof import('swr')>('swr');
  return {
    ...actual,
    useSWRConfig: () => ({ mutate: bridgeMocks.mutate }),
  };
});

vi.mock('@/features/gateway/use-gateway-realtime', () => ({
  useGatewayRealtime: () => {},
}));

vi.mock('@/features/gateway/agent-run-stream-event-bridge', () => ({
  startAgentRunStreamEventBridge: () => () => {},
}));

vi.mock('@/features/chat/session/chat-run-state-bridge', () => ({
  startChatRunStateBridge: () => () => {},
}));

vi.mock('@/features/gateway/gateway-realtime', () => ({
  subscribeRealtimeTopic: (
    topic: string,
    listener: { onEvent: (event: { topic: string; event: string; data: unknown }) => void; onGap?: () => void },
  ) => {
    bridgeMocks.topicListeners.set(topic, listener);
    return () => {
      bridgeMocks.topicListeners.delete(topic);
    };
  },
}));

vi.mock('@/lib/fetch', () => ({
  fetchJson: bridgeMocks.fetchJson,
}));

import { GatewayRealtimeBridge } from '@/features/gateway/gateway-realtime-bridge';
import { dispatchGatewayRealtimeEvent } from '@/features/gateway/dispatch-realtime-event';
import { dispatchAppEvent, subscribeAppEvent } from '@/lib/app-events';
import { useGatewayStore } from '@/stores/gateway-store';

describe('app-events and GatewayRealtimeBridge coalescing', () => {
  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    bridgeMocks.mutate.mockClear();
    bridgeMocks.invalidateConfiguredModelsCache.mockClear();
    bridgeMocks.fetchJson.mockReset();
    bridgeMocks.topicListeners.clear();
    useGatewayStore.setState({ conversationId: undefined });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('dispatches and subscribes with full DOM CustomEvent compatibility', () => {
    const received: string[] = [];
    const rawReceived: string[] = [];

    const unsubscribe = subscribeAppEvent('navigate-to-chat', (detail) => {
      received.push(detail.conversationId);
    });
    const rawHandler = (event: Event) => {
      rawReceived.push((event as CustomEvent<{ conversationId: string }>).detail.conversationId);
    };
    window.addEventListener('navigate-to-chat', rawHandler);

    dispatchAppEvent('navigate-to-chat', { conversationId: 'conv-1' });
    window.dispatchEvent(new CustomEvent('navigate-to-chat', { detail: { conversationId: 'conv-2' } }));

    unsubscribe();
    dispatchAppEvent('navigate-to-chat', { conversationId: 'conv-3' });
    window.removeEventListener('navigate-to-chat', rawHandler);

    expect(received).toEqual(['conv-1', 'conv-2']);
    expect(rawReceived).toEqual(['conv-1', 'conv-2', 'conv-3']);
  });

  it('revalidates open model pickers after model discovery or credential changes', async () => {
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(createElement(GatewayRealtimeBridge)));
    for (const event of ['model-catalog.updated', 'models-json.updated', 'models-json.reloaded', 'provider.auth.changed']) {
      dispatchGatewayRealtimeEvent(event, {});
    }
    expect(bridgeMocks.invalidateConfiguredModelsCache).toHaveBeenCalledTimes(4);
    await act(async () => root.unmount());
  });

  it('coalesces initial discovery and burst resource.changed refreshes into one SWR mutate per microtask', async () => {
    bridgeMocks.fetchJson.mockResolvedValue({
      capabilities: [
        { id: 'xopc.notes.list' },
        { id: 'xopc.tasks.list' },
        { id: 'xopc.projects.list' },
      ],
    });
    useGatewayStore.setState({ conversationId: 'conv-auth' });

    const projectEvents: Array<{ id?: string } | undefined> = [];
    const noteEvents: Array<{ noteId: string }> = [];
    const stopProject = subscribeAppEvent('project-resource-changed', (detail) => {
      projectEvents.push(detail);
    });
    const stopNote = subscribeAppEvent('note-updated', (detail) => {
      noteEvents.push(detail);
    });

    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(createElement(GatewayRealtimeBridge));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Initial discovery across all 3 resource topics coalesces into a single mutate call!
    expect(bridgeMocks.mutate).toHaveBeenCalledTimes(1);
    const initialMatcher = bridgeMocks.mutate.mock.calls[0]?.[0];
    expect(initialMatcher).toBeTypeOf('function');
    expect(initialMatcher?.('automation-projects')).toBe(true);
    expect(initialMatcher?.(['notes-home', 'tok'])).toBe(true);
    expect(initialMatcher?.(['task-detail', 't-1'])).toBe(true);
    expect(initialMatcher?.('gateway-config')).toBe(false);
    expect(projectEvents).toEqual([{ id: undefined }]);

    bridgeMocks.mutate.mockClear();
    projectEvents.length = 0;

    // Burst realtime updates in the same tick coalesce into a single mutate call.
    await act(async () => {
      bridgeMocks.topicListeners.get('resources:projects')?.onEvent({
        topic: 'resources:projects',
        event: 'resource.changed',
        data: { eventId: 'e-1', kind: 'project', id: 'p-1', revision: 1, operation: 'updated' },
      });
      bridgeMocks.topicListeners.get('resources:notes')?.onEvent({
        topic: 'resources:notes',
        event: 'resource.changed',
        data: { eventId: 'e-2', kind: 'note', id: 'n-1', revision: 1, operation: 'updated' },
      });
      bridgeMocks.topicListeners.get('resources:notes')?.onEvent({
        topic: 'resources:notes',
        event: 'resource.changed',
        data: { eventId: 'e-3', kind: 'note', id: 'n-2', revision: 1, operation: 'updated' },
      });
      await Promise.resolve();
    });

    expect(bridgeMocks.mutate).toHaveBeenCalledTimes(1);
    expect(projectEvents).toEqual([{ id: 'p-1' }]);
    expect(noteEvents).toEqual([{ noteId: 'n-1' }, { noteId: 'n-2' }]);

    stopProject();
    stopNote();
    act(() => root.unmount());
  });
});
