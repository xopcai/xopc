// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, expect, it, vi } from 'vitest';

import type { ModelRoute } from '@/features/settings/types/agent-gateway';

const fixture = vi.hoisted(() => ({
  defaults: { models: { chat: { primary: 'chat/model', fallbacks: [] }, computerUse: undefined as ModelRoute | undefined,
    computerGrounding: undefined as ModelRoute | undefined }, tools: { exec: { mode: 'deny' } } },
}));
vi.mock('@/features/settings/global-defaults-api', () => ({
  fetchGlobalDefaults: vi.fn(async () => ({ defaults: structuredClone(fixture.defaults), builtinTools: [] })),
  updateGlobalDefaults: vi.fn(async (defaults) => { fixture.defaults = defaults; return { defaults, builtinTools: [] }; }),
}));
vi.mock('@/features/chat/api/registry-api', () => ({ CONFIGURED_MODELS_SWR_KEY: 'gateway-configured-models', fetchConfiguredModelsCached: async () => [
  { id: 'xopc-cloud/gui', computerUse: { profile: 'gui-plus-2026-02-26' } },
  { id: 'byok/gui', computerUse: { profile: 'structured-tools-v1' } },
  { id: 'byok/vision', vision: true },
  { id: 'byok/grounder', vision: true, computerUse: { profile: 'grounder-v1', dedicated: true } },
  { id: 'byok/text', vision: false },
] }));
vi.mock('@/features/chat/model/model-selector', () => ({ ModelSelector: ({ value, onChange, capabilitiesFilter }: any) => <div data-picker={capabilitiesFilter}>
  <span data-selected={capabilitiesFilter}>{value || 'none'}</span>
  {capabilitiesFilter === 'computer-grounding' ? <>
    <button onClick={() => onChange('byok/vision')}>Vision</button>
    <button onClick={() => onChange('byok/grounder')}>Grounder</button>
    <button onClick={() => onChange('byok/text')}>Text</button>
  </> : <>
    <button onClick={() => onChange('xopc-cloud/gui')}>Cloud</button>
    <button onClick={() => onChange('byok/gui')}>BYOK</button>
  </>}
  <button onClick={() => onChange('')}>Clear</button>
</div> }));
import { ComputerModelSettings } from '../computer-model-settings';
import { updateGlobalDefaults } from '@/features/settings/global-defaults-api';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root?.unmount());
  fixture.defaults.models.computerUse = undefined;
  fixture.defaults.models.computerGrounding = undefined;
  vi.clearAllMocks();
});

async function renderSettings(zh = true) {
  const container = document.createElement('div'); root = createRoot(container);
  await act(async () => root.render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><MemoryRouter>
    <ComputerModelSettings zh={zh} /><ComputerModelSettings zh={zh} />
  </MemoryRouter></SWRConfig>));
  return { container, first: container.querySelector('section')! };
}

const button = (container: HTMLElement, label: string) => [...container.querySelectorAll('button')].find(item => item.textContent === label)!;
const click = async (container: HTMLElement, label: string) => act(async () => button(container, label).click());
const selectedModels = (container: HTMLElement, filter: string) => [...container.querySelectorAll('[data-selected]')]
  .filter(node => node.getAttribute('data-selected') === filter).map(node => node.textContent);

it.each(['Cloud', 'BYOK'])('keeps both entry points synchronized when selecting %s and clearing', async provider => {
  const { container, first } = await renderSettings();
  const planner = first.querySelector<HTMLElement>('[data-picker="computer-use"]')!;
  const selected = provider === 'Cloud' ? 'xopc-cloud/gui' : 'byok/gui';
  await click(planner, provider);
  expect(selectedModels(container, 'computer-use')).toEqual([selected, 'none']);
  await click(first, '保存模型');
  expect(selectedModels(container, 'computer-use')).toEqual([selected, selected]);
  expect(updateGlobalDefaults).toHaveBeenCalledWith(expect.objectContaining({ tools: { exec: { mode: 'deny' } }, models: {
    chat: { primary: 'chat/model', fallbacks: [] }, computerUse: { primary: selected, fallbacks: [] },
  } }), expect.objectContaining({ scope: 'models' }));
  await click(planner, 'Clear');
  await click(first, '保存模型');
  expect(fixture.defaults.models.computerUse).toBeUndefined();
  expect(selectedModels(container, 'computer-use')).toEqual(['none', 'none']);
});

it.each([
  { zh: true, label: 'Grounder', id: 'byok/grounder', save: '保存模型', hint: '任务的视觉模型可查看 Retina 局部截图来定位控件。' },
  { zh: false, label: 'Vision', id: 'byok/vision', save: 'Save model', hint: "The task's vision model can inspect a Retina crop to locate controls." },
])('saves and clears $label independently from the planner and shows the Retina fallback', async ({ zh, label, id, save, hint }) => {
  const planner = { primary: 'older/gui', fallbacks: ['older/backup'] };
  fixture.defaults.models.computerUse = planner;
  const { container, first } = await renderSettings(zh);
  const picker = first.querySelector<HTMLElement>('[data-picker="computer-grounding"]')!;
  expect(first.textContent).toContain(hint);
  await click(picker, label);
  await click(first, save);
  expect(selectedModels(container, 'computer-grounding')).toEqual([id, id]);
  expect(fixture.defaults.models).toEqual({
    chat: { primary: 'chat/model', fallbacks: [] }, computerUse: planner, computerGrounding: { primary: id, fallbacks: [] },
  });
  await click(picker, 'Clear');
  await click(first, save);
  expect(selectedModels(container, 'computer-grounding')).toEqual(['none', 'none']);
  expect(fixture.defaults.models.computerGrounding).toBeUndefined();
  expect(fixture.defaults.models.computerUse).toEqual(planner);
  expect(first.textContent).toContain(hint);
});

it('rejects a grounding model without image input', async () => {
  const { first } = await renderSettings();
  await click(first.querySelector<HTMLElement>('[data-picker="computer-grounding"]')!, 'Text');
  expect(button(first, '保存模型').disabled).toBe(true);
  expect(first.textContent).toContain('此定位模型当前不可用');
  expect(updateGlobalDefaults).not.toHaveBeenCalled();
});
