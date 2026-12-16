// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useAssistantSchedules } from '@/features/assistant/assistant-schedules';
import { AutomationDeliveryStatus } from '@/features/automations/automation-delivery-status';
import { dispatchGatewayRealtimeEvent } from '@/features/gateway/dispatch-realtime-event';
import {
  usePendingAutonomyPromotions,
  useProactiveFocusRules,
  useProactiveFollowing,
} from '@/features/proactive/proactive-following';
import { fetchJson } from '@/lib/fetch';

import { EventSubscriptions } from '../context/event-subscriptions';

type Listener = {
  onEvent: (event: { event: string; data: { runId: string } }) => void;
  onGap: () => void;
};
const listeners = new Set<Listener>();
vi.mock('@/features/gateway/gateway-realtime', () => ({
  subscribeRealtimeTopic: (topic: string, listener: Listener) => {
    expect(topic).toBe('resources:automations');
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));
vi.mock('@/lib/fetch', () => ({ fetchJson: vi.fn() }));
const json = vi.mocked(fetchJson);
let root: Root;

function Panels() {
  useAssistantSchedules('chat', true);
  useProactiveFollowing(true);
  useProactiveFocusRules(true);
  usePendingAutonomyPromotions(true);
  return <>
    <EventSubscriptions conversationId="chat" zh={false} />
    <AutomationDeliveryStatus runId="current" language="en" />
    <AutomationDeliveryStatus runId="current" language="en" />
  </>;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  root = createRoot(document.createElement('div'));
  json.mockReset().mockResolvedValue({ subscriptions: [], payload: [], items: [] });
  await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}><Panels /></SWRConfig>));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  expect(listeners.size).toBe(0);
});

it('keeps idle panels quiet and shares updates by run, conversation and resource', async () => {
  expect(json).toHaveBeenCalledTimes(6);
  json.mockClear();
  const delivery = (runId: string) => {
    for (const listener of listeners) listener.onEvent({ event: 'automation.delivery.changed', data: { runId } });
  };
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    delivery('another');
    dispatchGatewayRealtimeEvent('session.event-subscriptions.changed', { conversationId: 'another' });
    await vi.advanceTimersByTimeAsync(120_000);
  });
  expect(json).not.toHaveBeenCalled();
  await act(async () => {
    delivery('current');
    delivery('current');
    dispatchGatewayRealtimeEvent('session.event-subscriptions.changed', { conversationId: 'chat' });
    dispatchGatewayRealtimeEvent('session.event-subscriptions.changed', { conversationId: 'chat' });
    await vi.advanceTimersByTimeAsync(200);
  });
  expect(json).toHaveBeenCalledTimes(2);
  expect(json).toHaveBeenCalledWith(expect.stringContaining('/automation-deliveries?'));
  expect(json).toHaveBeenCalledWith(expect.stringContaining('/sessions/chat/event-subscriptions'));
  json.mockClear();
  await act(async () => dispatchGatewayRealtimeEvent('proactivity.follow_up.updated', {}));
  expect(json).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/proactivity/following'));
});

it('recovers automation data on a topic gap and all six resources on reconnect', async () => {
  json.mockClear();
  await act(async () => { for (const listener of listeners) listener.onGap(); });
  expect(json).toHaveBeenCalledTimes(2);
  json.mockClear();
  await act(async () => { window.dispatchEvent(new Event('gateway-realtime-connected')); });
  expect(json).toHaveBeenCalledTimes(6);
});
