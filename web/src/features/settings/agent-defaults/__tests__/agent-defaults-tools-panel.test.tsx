// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { AgentDefaults } from '@/features/settings/types/agent-gateway';
import { useLocaleStore } from '@/stores/locale-store';

vi.mock('swr', () => ({ default: () => ({ data: [{ id: 'daily', title: 'Daily work' }] }) }));

import { AgentDefaultsToolsPanel } from '../agent-defaults-tools-panel';

let root: Root;
let container: HTMLDivElement;
let draft: AgentDefaults;
const saveDraft = vi.fn((next: AgentDefaults) => { draft = next; });

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useLocaleStore.setState({ language: 'en' });
  draft = {
    models: { chat: { primary: 'test/main', fallbacks: ['test/backup'] }, intents: {} },
    skills: { mode: 'selected', include: [] },
    tools: { read_file: { mode: 'allow', timeoutMs: 4321, maxCallsPerTurn: 7 } },
    runtime: { maxTurns: 12, timeoutMs: 9876, promptCache: { mode: 'off', lifetime: 'long' }, cloudCreditLimitPerRunMicro: '1000000', codemode: { enabled: true } },
  };
  saveDraft.mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it('keeps tool authorization editable and exposes call limits directly', async () => {
  await act(async () => root.render(<AgentDefaultsToolsPanel draft={draft} setDraft={saveDraft} zh={false} builtinTools={[{ id: 'read_file', description: { en: 'Read a file', zh: '读取文件' } }]} />));
  expect(container.querySelector('input[type="number"]')).toBeNull();
  const deny = [...container.querySelectorAll('button')].find(button => button.textContent === 'Deny')!;
  await act(async () => deny.click());
  expect(draft.tools.read_file).toEqual({ mode: 'deny', timeoutMs: 4321, maxCallsPerTurn: 7 });
  expect(draft.models.chat.fallbacks).toEqual(['test/backup']);
  const limitsBtn = container.querySelector<HTMLButtonElement>('button[aria-label="read_file call limits"]')!;
  await act(async () => limitsBtn.click());
  expect(container.querySelectorAll('input[type="number"]')).toHaveLength(2);
});

it('collapses multiple tool groups by default, supports batch updates, and expands on search', async () => {
  const multiTools = [
    { id: 'read_file', description: { en: 'Read a file', zh: '读取文件' } },
    { id: 'list_dir', description: { en: 'List directory', zh: '列出目录' } },
    { id: 'write_file', description: { en: 'Write a file', zh: '写入文件' } },
  ];
  await act(async () => root.render(<AgentDefaultsToolsPanel draft={draft} setDraft={saveDraft} zh={false} builtinTools={multiTools} />));
  // Multiple groups stay collapsed initially (and hide batch actions until expanded)
  expect(container.querySelector('button[aria-label="read_file call limits"]')).toBeNull();
  expect([...container.querySelectorAll('button')].find(button => button.textContent === 'Ask all')).toBeUndefined();

  // Expanding a group reveals individual tool controls and batch actions
  const groupToggle = [...container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find(button => button.textContent?.includes('Read and find information'))!;
  await act(async () => groupToggle.click());
  expect(container.querySelector('button[aria-label="read_file call limits"]')).not.toBeNull();

  // Group batch action updates every tool in the expanded group
  const askAll = [...container.querySelectorAll('button')].find(button => button.textContent === 'Ask all')!;
  await act(async () => askAll.click());
  expect(draft.tools.read_file?.mode).toBe('ask');
  expect(draft.tools.list_dir?.mode).toBe('ask');
});
