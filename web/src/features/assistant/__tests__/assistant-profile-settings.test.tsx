// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { fetchJson } from '@/lib/fetch';
import { AssistantProfileSettings } from '../assistant-profile-settings';

vi.mock('@/lib/fetch', () => ({ fetchJson: vi.fn() }));
vi.mock('../assistant-model-setting', () => ({ AssistantModelSetting: () => <div data-testid="chat-model" /> }));
vi.mock('../assistant-avatar', () => ({ AssistantAvatar: ({ appearance }: { appearance: string }) => <span data-appearance={appearance} /> }));
vi.mock('@/components/ui/popover-select', () => ({
  Select: ({ children, ...props }: import('react').SelectHTMLAttributes<HTMLSelectElement>) => <select {...props}>{children}</select>,
  SelectOption: ({ children, ...props }: import('react').OptionHTMLAttributes<HTMLOptionElement>) => <option {...props}>{children}</option>,
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let profile = { agentId: 'personal', conversationId: 'conversation-1', state: 'ready', displayName: 'Ada',
    appearance: 'loopi', voiceCallPreferences: {},
    messageReactionsEnabled: false, revision: 1 };
  vi.mocked(fetchJson).mockImplementation(async (url, options) => {
    if (String(url).includes('/api/voice/boson')) return { payload: { credentialSource: 'env', defaultForNatural: true, voice: 'default', legacyModel: null } };
    if (options?.method === 'PATCH') profile = { ...profile, ...JSON.parse(String(options.body)), revision: profile.revision + 1 };
    return { ok: true, payload: profile };
  });
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}><MemoryRouter><AssistantProfileSettings zh={false} showMessageReactions /></MemoryRouter></SWRConfig>));
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.clearAllMocks(); });

it('saves a single message reactions preference in either direction', async () => {
  const switches = container.querySelectorAll<HTMLButtonElement>('[role="switch"]');
  expect(switches).toHaveLength(1);
  const toggle = switches[0];
  expect(toggle.getAttribute('aria-label')).toBe('Message reactions');
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  const patches = vi.mocked(fetchJson).mock.calls.filter(([, options]) => options?.method === 'PATCH');
  expect(patches.map(([, options]) => JSON.parse(String(options?.body)))).toEqual([
    expect.objectContaining({ revision: 1, messageReactionsEnabled: true }),
    expect.objectContaining({ revision: 2, messageReactionsEnabled: false }),
  ]);
});

it('edits the avatar on the settings page and saves the chosen appearance', async () => {
  const avatar = container.querySelector<HTMLButtonElement>('[aria-label="Choose avatar"]')!;
  expect(avatar).not.toBeNull();
  expect(container.querySelector('#personal-appearance-options')).toBeNull();
  await act(async () => avatar.click());
  const curious = [...container.querySelectorAll<HTMLButtonElement>('#personal-appearance-options button')].find(button => button.textContent === 'Curious')!;
  await act(async () => curious.click());
  const patch = vi.mocked(fetchJson).mock.calls.find(([, options]) => options?.method === 'PATCH');
  expect(JSON.parse(String(patch?.[1]?.body)).appearance).toBe('loopi-curious');
  expect(avatar.getAttribute('aria-expanded')).toBe('false');
  expect(avatar.querySelector('[data-appearance]')?.getAttribute('data-appearance')).toBe('loopi-curious');
});

it('saves the assistant name on blur and keeps the call preferences available', async () => {
  const name = container.querySelector<HTMLInputElement>('[aria-label="Agent name"]')!;
  await act(async () => { name.focus(); name.value = 'Nova'; name.blur(); });
  const patch = vi.mocked(fetchJson).mock.calls.find(([, options]) => options?.method === 'PATCH');
  expect(JSON.parse(String(patch?.[1]?.body)).displayName).toBe('Nova');
  expect(container.querySelector('[data-testid="chat-model"]')).not.toBeNull();
  const model = container.querySelector<HTMLSelectElement>('[aria-label="Natural voice model"]')!;
  expect(model.closest('details')).toBeNull();
  await act(async () => { model.value = 'boson/higgs-realtime'; model.dispatchEvent(new Event('change', { bubbles: true })); });
  const lastPatch = vi.mocked(fetchJson).mock.calls.filter(([, options]) => options?.method === 'PATCH').at(-1);
  expect(JSON.parse(String(lastPatch?.[1]?.body)).voiceCallPreferences).toEqual({ naturalModel: 'boson/higgs-realtime' });
  expect(container.textContent).not.toContain('Privacy');
});

it('uses the latest profile revision when an earlier quick-setting save completes after navigation', async () => {
  await act(async () => window.dispatchEvent(new CustomEvent('assistant-updated', { detail: {
    agentId: 'personal', conversationId: 'conversation-1', state: 'ready', displayName: 'Nova', appearance: 'loopi',
    voiceCallPreferences: { naturalModel: 'boson/higgs-realtime' }, revision: 7,
  } })));
  expect(container.querySelector<HTMLInputElement>('[aria-label="Agent name"]')?.value).toBe('Nova');
  const model = container.querySelector<HTMLSelectElement>('[aria-label="Natural voice model"]')!;
  expect(model.value).toBe('boson/higgs-realtime');
  await act(async () => { model.value = 'inherit'; model.dispatchEvent(new Event('change', { bubbles: true })); });
  const patch = vi.mocked(fetchJson).mock.calls.find(([, options]) => options?.method === 'PATCH');
  expect(JSON.parse(String(patch?.[1]?.body)).revision).toBe(7);
});
