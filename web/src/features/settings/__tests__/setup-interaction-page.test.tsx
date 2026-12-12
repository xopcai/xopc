// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ data: undefined as any, fetch: vi.fn(), mutate: vi.fn() }));
vi.mock('swr', () => ({ default: () => ({ data: mock.data, mutate: mock.mutate }) }));
vi.mock('@/lib/fetch', () => ({ fetchJson: mock.fetch }));
vi.mock('@/lib/url', () => ({ apiUrl: (path: string) => path }));
vi.mock('@/stores/locale-store', () => ({ useLocaleStore: (read: any) => read({ language: 'zh' }) }));

import { SetupInteractionPage } from '../setup-interaction-page';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let container: HTMLDivElement, root: ReturnType<typeof createRoot>;
const conversationId = '4f2d17ea-601c-4bb4-b818-95ddf9a0f3f4';
function LocationProbe() { const value = useLocation(); return <output>{value.pathname}{value.search}</output>; }
beforeEach(() => {
  vi.clearAllMocks();
  mock.data = { id: 'goal', conversationId, revision: 3, state: 'configuring', endpoints: [] };
  mock.fetch.mockImplementation(async () => ({ payload: mock.data }));
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

it.each([{ state: 'cancelled' }, { stale: true }, { conversationId: 'foreign-chat' }])('does not expose browser verification controls for an invalid setup: %j', async patch => {
  mock.data = { ...mock.data, ...patch };
  await act(async () => root.render(
    <MemoryRouter initialEntries={[`/configuration/browser/goal?conversationId=${conversationId}`]}>
      <Routes>
        <Route path="/configuration/:scene/:setupId" element={<SetupInteractionPage />} />
        <Route path="/chat/:conversationId" element={<p>Original chat</p>} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  ));
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  expect(mock.fetch).not.toHaveBeenCalled();
});

it.each([
  ['channels', '/capabilities/channels', 'Channels page'],
  ['models', `/settings/capabilities/models?returnTo=${encodeURIComponent(`/chat/${conversationId}`)}`, 'Models page'],
  ['voice', `/settings/capabilities/models?configure=speech&returnTo=${encodeURIComponent(`/chat/${conversationId}`)}`, 'Models page'],
  ['web_search', '/settings/capabilities/search', 'Search page'],
  ['computer', '/settings/computer-use', 'Computer page'],
])('redirects managed %s setup routes straight to the real dedicated configuration page', async (scene, expectedLocation, label) => {
  await act(async () => root.render(
    <MemoryRouter initialEntries={[`/configuration/${scene}/setup-1?conversationId=${conversationId}`]}>
      <Routes>
        <Route path="/configuration/:scene/:setupId" element={<SetupInteractionPage />} />
        <Route path="/capabilities/channels" element={<p>Channels page</p>} />
        <Route path="/settings/capabilities/models" element={<p>Models page</p>} />
        <Route path="/settings/capabilities/search" element={<p>Search page</p>} />
        <Route path="/settings/computer-use" element={<p>Computer page</p>} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  ));
  expect(container.querySelector('output')!.textContent).toBe(expectedLocation);
  expect(container.textContent).toContain(label);
  expect(mock.fetch).not.toHaveBeenCalled();
});
