// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { fetchJson } from '@/lib/fetch';
import { waitForActiveComposioConnection } from '../connectors-api';

vi.mock('@/lib/fetch', () => ({ fetchJson: vi.fn() }));
vi.mock('@/lib/url', () => ({ apiUrl: (url: string) => url }));
vi.mock('@/features/gateway/gateway-config-swr', () => ({ revalidateGatewayConfig: vi.fn() }));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it('waits past two minutes and selects only the newly authorized connection', async () => {
  const start = Date.now();
  const connected = { toolkit: 'gmail', status: 'active', providerConnectionId: 'new' };
  vi.mocked(fetchJson).mockImplementation(async url => {
    if (String(url).endsWith('/connections')) {
      return { payload: { connections: [{ ...connected, providerConnectionId: 'old' }, connected] } };
    }
    return { payload: { attempt: { expiresAt: start + 600_000,
      status: Date.now() - start >= 150_000 ? 'succeeded' : 'awaiting_user' } } };
  });
  const result = waitForActiveComposioConnection('gmail', 'new', undefined, 'attempt');
  await vi.advanceTimersByTimeAsync(160_000);
  expect(await result).toEqual(connected);
});

it('stops on Gateway expiry without using any other active account', async () => {
  vi.mocked(fetchJson).mockResolvedValue({ payload: { attempt: { status: 'expired' } } });
  await expect(waitForActiveComposioConnection('gmail', 'new', undefined, 'attempt')).rejects.toThrow('expired');
  expect(fetchJson).toHaveBeenCalledTimes(1);
});

it('cancels a pending poll when the dialog closes', async () => {
  const controller = new AbortController();
  vi.mocked(fetchJson).mockResolvedValue({ payload: { attempt: { status: 'awaiting_user' } } });
  const result = waitForActiveComposioConnection('gmail', 'new', undefined, 'attempt', controller.signal);
  await vi.advanceTimersByTimeAsync(500);
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(vi.getTimerCount()).toBe(0);
});

it('uses the server deadline and waits for the confirmed connection to appear', async () => {
  const start = Date.now();
  const connected = { toolkit: 'gmail', status: 'active', providerConnectionId: 'new' };
  let syncs = 0;
  vi.mocked(fetchJson).mockImplementation(async url => {
    if (String(url).endsWith('/connections')) {
      return { payload: { connections: ++syncs < 2 ? [] : [connected] } };
    }
    return { payload: { attempt: { expiresAt: start + 720_000,
      status: Date.now() - start >= 710_000 ? 'succeeded' : 'awaiting_user' } } };
  });
  const result = waitForActiveComposioConnection('gmail', 'new', undefined, 'attempt');
  await vi.advanceTimersByTimeAsync(730_000);
  expect(await result).toEqual(connected);
  expect(syncs).toBe(2);
});

it('keeps polling on temporary outages and uses the verified attempt without a second account scan', async () => {
  const connection = { id: 'attempt', accountId: 'selected', toolkit: 'slack', status: 'active', providerConnectionId: 'ca' };
  vi.mocked(fetchJson)
    .mockRejectedValueOnce(Object.assign(new Error('Temporary failure'), { status: 503 }))
    .mockRejectedValueOnce(Object.assign(new Error('Too many requests'), { status: 429 }))
    .mockResolvedValueOnce({ payload: { attempt: { id: 'attempt', status: 'succeeded', accountId: 'selected', activeConnection: connection } } });
  const result = waitForActiveComposioConnection('slack', 'ca', undefined, 'attempt');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await result).toEqual(connection);
  expect(fetchJson).toHaveBeenCalledTimes(3);
});
