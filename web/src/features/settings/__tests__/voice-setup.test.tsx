// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';
import { normalizeVoiceSettings } from '../voice-config-api';
import { VoiceSetup } from '../voice-setup';

const mockState = vi.hoisted(() => ({
  status: {
    enabled: true,
    omni: { provider: 'alibaba', model: 'qwen3.5-omni-flash-realtime', managed: false },
    stt: null,
    capabilities: {
      dictation: { available: false },
      natural: { available: true },
      languages: ['zh', 'en'],
      bargeIn: true,
      mediaTransports: ['websocket-pcm'],
    },
  },
  catalog: {
    models: [{
      id: 'cloud-omni',
      voice: {
        voices: [
          { id: 'v1', name: 'Nova', gender: 'female', modes: ['conversation'] },
          { id: 'v2', name: 'Atlas', gender: 'male', modes: ['conversation'] },
        ],
      },
    }],
  },
}));

vi.mock('swr', () => ({
  default: (key: unknown) => ({
    data: Array.isArray(key) && key[0] === 'voice-realtime-status'
      ? mockState.status
      : typeof key === 'string' && key.includes('/api/voice/catalog')
        ? mockState.catalog
        : undefined,
  }),
}));
vi.mock('@/components/ui/popover-select', () => ({ Select: ({ children, className: _className, ...props }: any) => <select {...props}>{children}</select>, SelectOption: ({ children, ...props }: any) => <option {...props}>{children}</option> }));

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLDivElement;

afterEach(async () => {
  await act(async () => root?.unmount());
  container.remove();
});

it('updates realtime omni voice without modifying stt or tts settings', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const form = normalizeVoiceSettings({
    voice: { realtime: { enabled: true, omni: { provider: 'alibaba', model: 'native', voice: 'Serena', instructions: 'Keep this' } } },
  });
  const before = structuredClone(form);
  const onChange = vi.fn();
  await act(async () => root!.render(<MemoryRouter><VoiceSetup section="listening" v={messages('en').voiceSettings} form={form} pending={false} onChange={onChange} /></MemoryRouter>));
  const select = container.querySelector<HTMLSelectElement>('#realtime-voice')!;
  await act(async () => { select.value = 'Cherry'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(onChange).toHaveBeenCalledOnce();
  const next = onChange.mock.calls[0][0];
  expect(next.voice.realtime.omni.voice).toBe('Cherry');
  expect(next.stt).toEqual(before.stt);
  expect(next.tts).toEqual(before.tts);
  expect(form).toEqual(before);
});

it('does not show natural voice as Off when capabilities.natural.available is true while realtime.enabled is false', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useLocaleStore.setState({ language: 'en' });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const form = normalizeVoiceSettings({ voice: { realtime: { enabled: false } } });
  const v = messages('en').voiceSettings;
  await act(async () => root!.render(<MemoryRouter><VoiceSetup section="diagnostics" v={v} form={form} pending={false} onChange={vi.fn()} /></MemoryRouter>));
  const paragraphs = [...container.querySelectorAll('[role="status"] p')].map(el => el.textContent);
  expect(paragraphs[0]).toBe(`${v.experience.dictationReady} · ${v.setup.disabled}`);
  expect(paragraphs[1]).toBe(`${v.experience.omniReady} · ${v.setup.unverified}`);
});

it('renders English gender labels for voice options when locale is en', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useLocaleStore.setState({ language: 'en' });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const form = normalizeVoiceSettings({
    voice: { realtime: { enabled: true, omni: { provider: 'xopc-cloud', model: 'cloud-omni', voice: 'v1', instructions: '' } } },
  });
  await act(async () => root!.render(<MemoryRouter><VoiceSetup section="listening" v={messages('en').voiceSettings} form={form} pending={false} onChange={vi.fn()} /></MemoryRouter>));
  const labels = [...container.querySelectorAll('#realtime-voice option')].map(el => el.textContent);
  expect(labels).toEqual(['Nova · Female', 'Atlas · Male']);
});
