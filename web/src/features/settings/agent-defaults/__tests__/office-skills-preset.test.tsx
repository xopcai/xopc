// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { AgentDefaults } from '@/features/settings/types/agent-gateway';

import { AgentDefaultsSkillsPanel } from '../agent-defaults-skills-panel';

const { getSkills, installMarketplaceSkill } = vi.hoisted(() => ({
  getSkills: vi.fn(),
  installMarketplaceSkill: vi.fn(),
}));
vi.mock('@/features/skills/skill-list-api', () => ({ getSkills }));
vi.mock('@/features/skills/skill-api', () => ({ installMarketplaceSkill }));

const original: AgentDefaults = {
  models: { chat: { primary: 'test/main', fallbacks: [] }, intents: {} },
  skills: { mode: 'selected', include: ['configure-xopc'] },
  tools: {},
  runtime: { maxTurns: 12, timeoutMs: 9876, promptCache: { mode: 'off', lifetime: 'long' }, cloudCreditLimitPerRunMicro: '1000000', codemode: { enabled: true } },
};

interface CatalogSkill { name: string; enabled: boolean }
const skill = (name: string): CatalogSkill => ({ name, enabled: true });
let catalog: CatalogSkill[];
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  catalog = [skill('configure-xopc')];
  getSkills.mockReset().mockImplementation(async () => ({ catalog: [...catalog] }));
  installMarketplaceSkill.mockReset().mockImplementation(async ({ name }) => {
    catalog.push(skill(name));
    return { skillId: name };
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render() {
  function Editor() {
    const [draft, setDraft] = useState(original);
    return <><AgentDefaultsSkillsPanel draft={draft} setDraft={setDraft} zh={false} /><output>{JSON.stringify(draft.skills)}</output></>;
  }
  await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}><Editor /></SWRConfig>));
}

async function click(label: string) {
  const button = [...container.querySelectorAll('button')].find((element) => element.textContent === label);
  expect(button).toBeDefined();
  await act(async () => button?.click());
}

function currentPolicy() {
  return JSON.parse(container.querySelector('output')!.textContent);
}

it('installs only missing Office skills from XOPC Store and keeps the existing skill IDs', async () => {
  catalog.push(skill('docx'), skill('pdf-workbench'), skill('pptx'));
  await render();
  await click('Install and apply Office');

  expect(installMarketplaceSkill).toHaveBeenCalledExactlyOnceWith({
    name: 'spreadsheet-workbench', provider: 'store', target: 'global', overwrite: false,
  });
  expect(currentPolicy()).toEqual({ mode: 'selected', include: ['configure-xopc', 'docx', 'pdf-workbench', 'pptx', 'spreadsheet-workbench'] });
});

it('keeps the current selection on a partial failure and retries only the remaining skill', async () => {
  catalog.push(skill('docx'), skill('pptx'));
  installMarketplaceSkill.mockImplementationOnce(async () => { throw new Error('Store unavailable'); });
  await render();
  await click('Install and apply Office');

  expect(currentPolicy()).toEqual(original.skills);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('pdf-workbench · Store unavailable');

  installMarketplaceSkill.mockClear();
  await click('Install and apply Office');
  expect(installMarketplaceSkill).toHaveBeenCalledExactlyOnceWith({
    name: 'pdf-workbench', provider: 'store', target: 'global', overwrite: false,
  });
  expect(currentPolicy().include).toEqual(['configure-xopc', 'docx', 'pdf-workbench', 'pptx', 'spreadsheet-workbench']);
});

it('applies the Office preset using the current bundled skill IDs without installing duplicates', async () => {
  catalog.push(...['docx', 'pdf', 'pptx', 'xlsx', 'pdf-workbench'].map(skill));
  await render();
  await click('Office');

  expect(installMarketplaceSkill).not.toHaveBeenCalled();
  expect(currentPolicy().include).toEqual(['configure-xopc', 'docx', 'pdf', 'pptx', 'xlsx']);
});

it('respects globally disabled Office skills even if a Store counterpart is available', async () => {
  catalog.push(...['docx', 'pptx', 'xlsx', 'pdf-workbench'].map(skill), { name: 'pdf', enabled: false });
  await render();
  await click('Office');

  expect(installMarketplaceSkill).not.toHaveBeenCalled();
  expect(currentPolicy()).toEqual(original.skills);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Enable pdf on the Skills page');
});
