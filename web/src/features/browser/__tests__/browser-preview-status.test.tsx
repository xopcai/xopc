// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { subscribeRealtimeTopic } from '@/features/gateway/gateway-realtime';
import { fetchJson } from '@/lib/fetch';

import { useBrowserPreviewStatus, useManagedBrowserControl } from '../managed-browser-control';

vi.mock('@/features/gateway/gateway-realtime', () => ({ subscribeRealtimeTopic: vi.fn() }));
vi.mock('@/lib/fetch', () => ({ fetchJson: vi.fn() }));

const subscribe = vi.mocked(subscribeRealtimeTopic);
const request = vi.mocked(fetchJson);
const running = { available: true, mode: 'managed', status: 'running', ownControl: false, browserSessionId: 'browser' };
const idle = { available: false };
let root: Root;

function Preview({ id = 'chat', interval = 3500 }) {
  const { data } = useBrowserPreviewStatus(id, interval);
  return data?.status ?? null;
}

function Managed() {
  useManagedBrowserControl('chat', 'tab');
  return null;
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

async function notify(event = 'browser.live.updated') {
  const [topic, listener] = subscribe.mock.calls.at(-1)!;
  await act(async () => { listener.onEvent({ topic, event, seq: 1, data: {} }); });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
  subscribe.mockReset().mockReturnValue(vi.fn());
  request.mockReset().mockResolvedValue(idle);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('shares one initial check and one event refresh, then polls only while the browser is active', async () => {
  await act(async () => root.render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <Preview />
      <Preview interval={1200} />
    </SWRConfig>,
  ));
  expect(subscribe).toHaveBeenCalledExactlyOnceWith('session:chat', expect.anything());
  await notify('session.updated');
  await advance(60_000);
  expect(request).toHaveBeenCalledTimes(1);

  request.mockResolvedValue(running);
  await notify();
  expect(request).toHaveBeenCalledTimes(2);
  await advance(3500);
  expect(request).toHaveBeenCalledTimes(3);

  request.mockResolvedValue(idle);
  await notify();
  await advance(60_000);
  expect(request).toHaveBeenCalledTimes(4);
});

it.each(['needs_user', 'human'])('polls during %s and stops when a poll detects completion', async status => {
  request.mockResolvedValueOnce({ ...running, status }).mockResolvedValue({ ...idle, status: 'ended' });
  await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}><Preview /></SWRConfig>));
  await advance(3500);
  expect(request).toHaveBeenCalledTimes(2);
  await advance(60_000);
  expect(request).toHaveBeenCalledTimes(2);
});

it('refreshes on a gap, reconnect or matching assistance request and cleans up on session change', async () => {
  const render = (id: string) => act(async () => root.render(
    <SWRConfig value={{ provider: () => new Map() }}><Preview id={id} /></SWRConfig>,
  ));
  await render('chat');
  const [topic, listener] = subscribe.mock.calls[0];
  await act(async () => listener.onGap?.({ topic, requestedSeq: 1, earliestSeq: 3, recoverable: true }));
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => { window.dispatchEvent(new Event('gateway-realtime-connected')); });
  expect(request).toHaveBeenCalledTimes(3);
  await render('next');
  expect(subscribe.mock.results[0].value).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledTimes(4);
  for (const conversationId of ['chat', 'next']) {
    await act(async () => {
      window.dispatchEvent(new CustomEvent('browser-assistance-required', { detail: { conversationId } }));
    });
  }
  expect(request).toHaveBeenCalledTimes(5);
  expect(request).toHaveBeenLastCalledWith(expect.stringMatching(/\/api\/browser\/preview\/next$/));
});

it('stops client-specific polling when an open managed panel becomes idle and wakes it on browser events', async () => {
  await act(async () => root.render(<Managed />));
  await advance(30_000);
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(running);
  await notify();
  expect(request).toHaveBeenCalledTimes(2);
  await advance(1500);
  expect(request).toHaveBeenCalledTimes(3);
  await advance(30_000);
  expect(request).toHaveBeenCalledTimes(3);
});
