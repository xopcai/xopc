// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentDefaults } from '@/features/settings/types/agent-gateway';
import { useLocaleStore } from '@/stores/locale-store';

import { AgentDefaultsRuntimePanel } from '../agent-defaults-runtime-panel';
import { AgentDefaultsSkillsPanel } from '../agent-defaults-skills-panel';

const { getSkills } = vi.hoisted(() => ({ getSkills: vi.fn() }));
vi.mock('@/features/skills/skill-list-api', () => ({ getSkills }));

const baseDraft = (): AgentDefaults => ({
  models: { chat: { primary: 'test/main', fallbacks: [] }, intents: {} },
  skills: { mode: 'all-enabled', exclude: [] },
  tools: {},
  runtime: {
    maxTurns: 12,
    timeoutMs: 9876,
    promptCache: { mode: 'off', lifetime: 'short' },
    codemode: { enabled: false },
  },
});

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useLocaleStore.setState({ language: 'en' });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  getSkills.mockReset().mockResolvedValue({
    catalog: [
      { name: 'architect', description: 'Long architectural planning description.', enabled: true },
      { name: 'arena', description: 'Parallel candidate generation.', enabled: true },
    ],
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('AgentDefaultsRuntimePanel compact interactions', () => {
  it('merges prompt cache mode and lifetime into one 3-way control and toggles codemode switch', async () => {
    let latest = baseDraft();
    function Harness() {
      const [draft, setDraft] = useState(baseDraft);
      latest = draft;
      return <AgentDefaultsRuntimePanel draft={draft} setDraft={setDraft} zh={false} />;
    }

    await act(async () => root.render(<Harness />));

    const longBtn = [...container.querySelectorAll('button')].find((btn) => btn.textContent === 'Long')!;
    await act(async () => longBtn.click());
    expect(latest.runtime.promptCache).toEqual({ mode: 'auto', lifetime: 'long' });

    const offBtn = [...container.querySelectorAll('button')].find((btn) => btn.textContent === 'Off')!;
    await act(async () => offBtn.click());
    expect(latest.runtime.promptCache).toEqual({ mode: 'off', lifetime: 'long' });

    const codemodeSwitch = container.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Codemode read pilot"]')!;
    await act(async () => codemodeSwitch.click());
    expect(latest.runtime.codemode?.enabled).toBe(true);

    // Billing scope explanation stays hidden until requested
    expect(container.textContent).not.toContain('Excludes realtime voice');
    const infoBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Show spend limit details"]')!;
    await act(async () => infoBtn.click());
    expect(container.textContent).toContain('Excludes realtime voice');
  });
});

describe('AgentDefaultsSkillsPanel compact interactions', () => {
  it('hides skill descriptions by default and reveals them on inspect click', async () => {
    function Harness() {
      const [draft, setDraft] = useState(baseDraft);
      return <AgentDefaultsSkillsPanel draft={draft} setDraft={setDraft} zh={false} />;
    }

    await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}><Harness /></SWRConfig>));

    expect(container.textContent).toContain('architect');
    expect(container.textContent).not.toContain('Long architectural planning description.');

    const inspectBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Inspect architect"]')!;
    await act(async () => inspectBtn.click());
    expect(container.textContent).toContain('Long architectural planning description.');

    const closeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Close skill details"]')!;
    await act(async () => closeBtn.click());
    expect(container.textContent).not.toContain('Long architectural planning description.');
  });
});
