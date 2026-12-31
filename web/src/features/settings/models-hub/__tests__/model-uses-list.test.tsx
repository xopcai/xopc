// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ModelSetupPreview, ModelSetupUse } from '@xopcai/gateway-contract';

const api = vi.hoisted(() => ({ fetch: vi.fn(), preview: vi.fn(), apply: vi.fn(), defaults: vi.fn(), voiceConfig: vi.fn<() => unknown>(), boson: vi.fn(), saveBoson: vi.fn() }));
vi.mock('@/features/settings/voice-config-api', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/settings/voice-config-api')>(),
  fetchBosonVoiceSettings: api.boson, saveBosonVoiceSettings: api.saveBoson,
  fetchVoiceProviders: async () => ({providers: []}),
  fetchVoiceSttProviders: async () => ({providers: []}),
}));
vi.mock('@/features/settings/image-generation-api', () => ({fetchImageCatalog: async () => ({providers: []})}));
vi.mock('../provider-setup-api', () => ({ fetchModelSetup: api.fetch, previewModelSetup: api.preview, applyModelSetup: api.apply }));
vi.mock('@/features/settings/global-defaults-api', () => ({ fetchGlobalDefaults: api.defaults }));
vi.mock('@/features/gateway/gateway-config-swr', () => ({ useGatewayConfigSwr: () => ({ data: api.voiceConfig() }), revalidateGatewayConfig: vi.fn(async () => {}) }));
vi.mock('@/components/ui/popover-select', () => ({ PopoverSelect: ({ options, value, disabled, ariaLabel, selectedLabel, onChange, footer }: {
  options: Array<{ value: string; label: string }>; value: string; disabled: boolean; ariaLabel: string; selectedLabel?: unknown; onChange: (ref: string) => void; footer?: unknown;
}) => <fieldset aria-label={ariaLabel} data-value={value}><legend>{selectedLabel as never}</legend>{options.map(option => <button key={option.value} data-value={option.value} disabled={disabled} onClick={() => onChange(option.value)}>{option.label}</button>)}{(typeof footer === 'function' ? (footer as (close: () => void) => never)(() => {}) : footer) as never}</fieldset> }));

import { ModelUsesList, modelUseOptions } from '../model-uses-list';
import type { ConnectedProvidersData } from '../connected-providers-grid';

const plan = 'qwen-token-plan-cn';
const cloud = 'xopc-cloud';
const preview = (provider: string): ModelSetupPreview => ({
  providerId: provider, profile: { id: provider, name: provider, brand: provider, access: 'api', credential: 'api-key', interactiveOnly: provider === plan },
  revision: 'a'.repeat(64), configured: true, mode: 'fill', taskModels: {},
  uses: (['chat', 'browser', 'vision', 'image', 'background', 'transcription', 'speech', 'conversation'] as ModelSetupUse[]).map(id => ({
    id, selected: false, choices: id === 'background' && provider === plan ? [] : [{ id: `${provider}/${id}`, name: `${provider} ${id}` }],
  })),
});
const data = { cards: [plan, cloud].map(id => ({ id, configured: true })), builtinRows: [], allModels: [], loading: false } as unknown as ConnectedProvidersData;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let current: string;
beforeEach(() => {
  vi.clearAllMocks(); current = 'old/chat';
  api.voiceConfig.mockReturnValue(undefined);
  api.boson.mockResolvedValue({ credentialSource: null, defaultForNatural: false, legacyModel: null });
  api.fetch.mockImplementation(async provider => preview(provider));
  api.preview.mockImplementation(async provider => preview(provider));
  api.apply.mockResolvedValue(undefined);
  api.defaults.mockImplementation(async () => ({ defaults: { models: { chat: { primary: current } } }, builtinTools: [] }));
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const render = async () => act(async () => root.render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ModelUsesList data={data} zh onChange={() => {}} /></SWRConfig>));
const choose = async (name: string) => {
  const button = [...container.querySelectorAll('button')].find(button => button.textContent === name)!;
  expect(button).toBeDefined(); await act(async () => button.click());
};

it('uses server capabilities for every use, including background restrictions', async () => {
  await render();
  expect(api.fetch.mock.calls.map(([provider]) => provider).sort()).toEqual([plan, cloud].sort());
  const background = container.querySelector('[aria-label="选择 自动与后台任务"]')!;
  expect(background.textContent).toContain(`${cloud} background`);
  expect(background.textContent).not.toContain(plan);
  expect(modelUseOptions([preview(plan)], 'speech')[0]?.value).toBe(`${plan}/speech`);
});

it('keeps each provider together and sorts model versions naturally within the provider', async () => {
  api.fetch.mockImplementation(async provider => {
    const result = preview(provider);
    result.uses.find(row => row.id === 'chat')!.choices = [
      { id: `${provider}/gpt-6`, name: 'GPT-6' },
      { id: `${provider}/gpt-10`, name: 'GPT-10' },
      { id: `${provider}/gpt-6.1`, name: 'GPT-6.1' },
    ];
    return result;
  });
  await render();
  const options = [...container.querySelectorAll('[aria-label="选择 对话与任务"] button')];
  expect(options.map(option => option.getAttribute('data-value'))).toEqual([
    `${cloud}/gpt-10`, `${cloud}/gpt-6.1`, `${cloud}/gpt-6`,
    `${plan}/gpt-10`, `${plan}/gpt-6.1`, `${plan}/gpt-6`,
  ]);
});

it('honors server restrictions for a model alias even when provider metadata looks unrestricted', async () => {
  api.defaults.mockResolvedValue({ defaults: { models: { chat: { primary: 'alias/plan' }, background: { primary: 'alias/plan' } } }, builtinTools: [] });
  await render();
  expect(container.querySelector('[aria-label="选择 自动与后台任务"]')?.getAttribute('data-value')).toBe('');
});

it('selects Higgs in the same picker as Cloud without sending an unrelated voice change', async () => {
  api.boson.mockResolvedValue({ credentialSource: 'env', defaultForNatural: false, legacyModel: null });
  api.saveBoson.mockResolvedValue({ credentialSource: 'env', defaultForNatural: true, legacyModel: null });
  await render();
  const picker = container.querySelector('[aria-label="选择 自然语音模型"]');
  expect(picker?.textContent).toContain(`${cloud} conversation`);
  await choose('Higgs Realtime');
  expect(api.saveBoson).toHaveBeenCalledExactlyOnceWith({ defaultForNatural: true });
  expect(picker?.getAttribute('data-value')).toBe('boson/higgs-realtime');
});

it.each([[false, 'omni'], [true, 'agent']] as const)('shows the active natural model independently of the call mode when enabled=%s and engine=%s', async (enabled, defaultEngine) => {
  api.voiceConfig.mockReturnValue({ payload: { config: { voice: { realtime: { enabled, defaultEngine, omni: { provider: plan, model: 'conversation' } } } } } });
  await render();
  expect(container.querySelector('[aria-label="选择 自然语音模型"]')?.getAttribute('data-value')).toBe(enabled ? `${plan}/conversation` : '');
  await choose(`${enabled ? cloud : plan} conversation`);
  expect(api.apply).toHaveBeenCalledExactlyOnceWith(enabled ? cloud : plan, { mode: 'replace', selected: ['conversation'], overrides: { conversation: `${enabled ? cloud : plan}/conversation` } }, 'a'.repeat(64));
});

it.each([['chat', plan], ['browser', cloud], ['transcription', plan], ['background', cloud]] as const)('switches only %s with a fresh server revision', async (use, provider) => {
  await render(); await choose(`${provider} ${use}`);
  const request = { mode: 'replace', selected: [use], overrides: { [use]: `${provider}/${use}` } };
  expect(api.preview).toHaveBeenCalledExactlyOnceWith(provider, request);
  expect(api.apply).toHaveBeenCalledExactlyOnceWith(provider, request, 'a'.repeat(64));
  expect(container.textContent).toContain('已切换');
});

it('keeps the current model and shows a concurrent-write error without retrying the write', async () => {
  api.apply.mockRejectedValue(new Error('Settings changed; refresh and retry'));
  await render(); await choose(`${plan} chat`);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Settings changed');
  expect(container.querySelector('[aria-label="选择 对话与任务"]')?.getAttribute('data-value')).toBe('old/chat');
  expect(api.apply).toHaveBeenCalledOnce();
});

it('blocks concurrent selections until saving finishes and refreshes the saved selection', async () => {
  let finish!: () => void;
  api.apply.mockImplementation(() => new Promise<void>(resolve => { finish = () => { current = `${plan}/chat`; resolve(); }; }));
  await render(); await choose(`${plan} chat`);
  expect(container.textContent).toContain('正在切换');
  expect([...container.querySelectorAll('fieldset button')].every(button => (button as HTMLButtonElement).disabled)).toBe(true);
  await act(async () => finish());
  expect(container.querySelector('[aria-label="选择 对话与任务"]')?.getAttribute('data-value')).toBe(`${plan}/chat`);
});


it('opens settings and service management from distinct controls', async () => {
  const settings = vi.fn(); const connect = vi.fn();
  await act(async () => root.render(<MemoryRouter><SWRConfig value={{ provider: () => new Map() }}><ModelUsesList data={data} zh onChange={connect} onSettings={settings} /></SWRConfig></MemoryRouter>));
  expect(container.querySelectorAll('[aria-label^="选择 "]')).toHaveLength(8);
  expect(container.querySelector('a')).toBeNull();
  const row = container.querySelector('[data-capability="speech"]')!;
  await act(async () => row.querySelector<HTMLButtonElement>('button[aria-label^="设置 "]')!.click());
  expect(settings).toHaveBeenCalledExactlyOnceWith('speech');
  await act(async () => row.querySelector<HTMLButtonElement>('button[aria-label^="管理服务"]')!.click());
  expect(connect).toHaveBeenCalledExactlyOnceWith('speech');
});
it('does not query a preset whose model registry connection has not been created', async () => {
  const pendingPreset = { ...data, cards: [...data.cards, { id: 'dashscope-cn', configured: true }] } as ConnectedProvidersData;
  await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}><ModelUsesList data={pendingPreset} zh onChange={() => {}} /></SWRConfig>));
  expect(api.fetch.mock.calls.map(([provider]) => provider)).not.toContain('dashscope-cn');
});

it('keeps a legacy implicit speech model and presents it as a default model', async () => {
  api.voiceConfig.mockReturnValue({ payload: { config: { tts: { enabled: true, provider: cloud, providers: {} } } } });
  await render();
  const speech = container.querySelector('[aria-label="选择 文字转语音"]');
  expect(speech?.getAttribute('data-value')).toBe(`${cloud}/default`);
  expect(speech?.querySelector('legend')?.textContent).toContain('默认模型');
  expect(api.apply).not.toHaveBeenCalled();
});

it('filters visible groups by activeSection and searchQuery', async () => {
  await act(async () => root.render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ModelUsesList data={data} zh activeSection="vision" onChange={() => {}} /></SWRConfig>));
  expect(container.querySelector('[data-capability="vision"]')).not.toBeNull();
  expect(container.querySelector('[data-capability="chat"]')).toBeNull();

  await act(async () => root.render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ModelUsesList data={data} zh activeSection="all" searchQuery="录音" onChange={() => {}} /></SWRConfig>));
  expect(container.querySelector('[data-capability="transcription"]')).not.toBeNull();
  expect(container.querySelector('[data-capability="chat"]')).toBeNull();
});

it('gives an unconnected capability one direct connection action instead of an empty picker', async () => {
  const connect = vi.fn();
  await act(async () => root.render(<SWRConfig value={{provider:()=>new Map()}}><ModelUsesList data={{...data, cards:[]}} zh onChange={connect} onSettings={()=>{}} /></SWRConfig>));
  const row = container.querySelector('[data-capability="transcription"]')!;
  expect(row.querySelector('[aria-label="选择 录音与听写"]')).toBeNull();
  expect(row.querySelectorAll('button')).toHaveLength(1);
  await act(async () => row.querySelector<HTMLButtonElement>('button')!.click());
  expect(connect).toHaveBeenCalledExactlyOnceWith('transcription');
  expect(api.apply).not.toHaveBeenCalled();
});


it('disables the empty connection action while another settings save is pending', async () => {
  const connect = vi.fn();
  await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}><ModelUsesList data={{ ...data, cards: [] }} zh disabled onChange={connect} onSettings={() => {}} /></SWRConfig>));
  const action = container.querySelector<HTMLButtonElement>('[aria-label="连接 录音与听写"]')!;
  expect(action.disabled).toBe(true);
  await act(async () => action.click());
  expect(connect).not.toHaveBeenCalled();
});
