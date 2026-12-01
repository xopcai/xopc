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
function button(text: string) { return [...document.querySelectorAll('button')].find(node => node.textContent === text)!; }
it.each([{ state: 'cancelled' }, { stale: true }, { conversationId: 'foreign-chat' }])('does not expose credential forms for an invalid original setup: %j', async patch => {
  mock.data = { ...mock.data, ...patch };
  await act(async () => root.render(<MemoryRouter initialEntries={[`/configuration/models/goal?conversationId=${conversationId}`]}><Routes><Route path="/configuration/:scene/:setupId" element={<SetupInteractionPage />} /><Route path="/chat/:conversationId" element={<p>Original chat</p>} /></Routes><LocationProbe /></MemoryRouter>));
  expect(document.querySelector('[role="alert"]')).not.toBeNull(); expect(mock.fetch).not.toHaveBeenCalled();
});
it('submits managed scene credentials to /api/setup/:scene and preserves resumeObjective on return', async () => {
  mock.data = {
    id: 'setup-models-1',
    conversationId,
    revision: 1,
    state: 'needs_input',
    resumeObjective: '帮我画一只猫头像',
  };
  await act(async () => root.render(
    <MemoryRouter initialEntries={[`/configuration/models/setup-models-1?conversationId=${conversationId}`]}>
      <Routes>
        <Route path="/configuration/:scene/:setupId" element={<SetupInteractionPage />} />
        <Route path="/chat/:conversationId" element={<p>Original chat</p>} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  ));
  expect(document.body.textContent).toContain('帮我画一只猫头像');
  const input = document.querySelector('input[type="password"]') as HTMLInputElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, 'sk-demo-key');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button('保存并返回原对话继续').click());
  const [url, req] = mock.fetch.mock.calls[0];
  expect(url).toBe('/api/setup/models');
  expect(JSON.parse(req.body)).toMatchObject({
    action: 'submit_secret',
    setupId: 'setup-models-1',
    payload: { providerId: 'openai', apiKey: 'sk-demo-key' },
  });
  const destination = container.querySelector('output')!.textContent;
  expect(destination.startsWith(`/chat/${conversationId}?`)).toBe(true);
  const query = new URL(destination, 'https://xopc.test').searchParams;
  expect(query.get('autoSend')).toBe('1');
  expect(query.get('draft')).toContain('帮我画一只猫头像');
  expect(query.get('draft')).not.toContain('sk-demo-key');
});
