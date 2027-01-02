// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchAssistant } from '@/features/assistant/assistant-api';
import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import type { AssistantCreationHandoff } from '@/features/chat/composer/assistant-chat-handoff';
import { getChatSkillsCached, type ChatSkillsPayload } from '@/features/chat/palette/command-palette-api';
import { getSkills } from '@/features/skills/skill-api';
import type { SkillCatalogEntry, SkillsPayload } from '@/features/skills/skill.types';
import { useSkillsPage, type SkillsPageVm } from '@/features/skills/use-skills-page';
import { useGatewayStore } from '@/stores/gateway-store';

vi.mock('@/features/assistant/assistant-api', () => ({ fetchAssistant: vi.fn() }));
vi.mock('@/features/chat/agent-selection/chat-agents-api', () => ({ fetchChatAgents: vi.fn() }));
vi.mock('@/features/chat/palette/command-palette-api', () => ({ getChatSkillsCached: vi.fn() }));
vi.mock('@/features/skills/skill-api', () => ({
  getSkills: vi.fn(async () => ({ catalog: [], diagnostics: [] })),
  getMarketplaceCategories: vi.fn(async () => ({ items: [] })),
  getMarketplaceSkills: vi.fn(async () => ({ items: [], meta: { page: 1, pageSize: 20, total: 0, totalPages: 1 } })),
}));

let vm: SkillsPageVm;
let destination: ReturnType<typeof useLocation>;
function SkillsHarness() {
  destination = useLocation();
  vm = useSkillsPage();
  return <div>{vm.actionFeedback?.message}</div>;
}
function Destination() {
  destination = useLocation();
  return null;
}
const available: ChatSkillsPayload = {
  agentId: 'assistant', workspacePath: '/workspace', version: '1', loadedAt: 0,
  skills: [{ name: 'find-skills', description: '', enabled: true, availableForCurrentAgent: true, unavailableReason: null }],
};
const skillsPayload = (catalog: SkillCatalogEntry[] = []): SkillsPayload => ({
  catalog,
  managed: [],
  version: '1',
  loadedAt: 0,
  diagnostics: [],
  status: { version: '1', loadedAt: 0, reloadInProgress: false, reloadPending: false },
});

describe('skill discovery', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.clearAllMocks();
    useGatewayStore.setState({ conversationId: 'test-token' });
    vi.mocked(fetchAssistant).mockResolvedValue({
      payload: { agentId: 'assistant', conversationId: 'conv-ada', state: 'ready' },
    } as never);
    vi.mocked(fetchChatAgents).mockResolvedValue({ defaultId: 'main', items: [{ id: 'main' }] });
    vi.mocked(getChatSkillsCached).mockResolvedValue(available);
    vi.mocked(getSkills).mockResolvedValue(skillsPayload());
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useGatewayStore.setState({ conversationId: '' });
  });
  async function renderPage(initialEntry = '/capabilities/skills?q=meeting%20%26%20notes') {
    await act(async () => root.render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/capabilities/skills" element={<SkillsHarness />} />
          <Route path="/assistant" element={<Destination />} />
        </Routes>
      </MemoryRouter>,
    ));
  }
  it('hands off non-empty search queries directly to Ada with autoSend enabled', async () => {
    await renderPage();
    await act(async () => { await vm.onFindSkills(); });
    expect(destination.pathname).toBe('/assistant');
    const handoff = (destination.state as { assistantHandoff?: AssistantCreationHandoff } | null)?.assistantHandoff;
    expect(handoff?.skill).toBe('find-skills');
    expect(handoff?.text).toContain('meeting & notes');
    expect(handoff?.autoSend).toBe(true);
    expect(getChatSkillsCached).toHaveBeenCalledWith('assistant', undefined, true);
  });
  it('hands off empty search queries to Ada as an editable composer draft without autoSend', async () => {
    await renderPage('/capabilities/skills');
    await act(async () => { await vm.onFindSkills(); });
    expect(destination.pathname).toBe('/assistant');
    const handoff = (destination.state as { assistantHandoff?: AssistantCreationHandoff } | null)?.assistantHandoff;
    expect(handoff?.skill).toBe('find-skills');
    expect(handoff?.autoSend).toBe(false);
  });
  it('coalesces repeated clicks while capability checking is pending', async () => {
    let resolve!: (value: ChatSkillsPayload) => void;
    vi.mocked(getChatSkillsCached).mockReturnValue(new Promise((done) => { resolve = done; }));
    await renderPage();
    let first!: Promise<void>;
    await act(async () => { first = vm.onFindSkills(); await vm.onFindSkills(); });
    expect(vm.findingSkills).toBe(true);
    expect(fetchAssistant).toHaveBeenCalledTimes(1);
    await act(async () => { resolve(available); await first; });
  });
  it('stays on the skills page with an actionable error when discovery is unavailable', async () => {
    vi.mocked(getChatSkillsCached).mockResolvedValue({ ...available, skills: [] });
    await renderPage();
    await act(async () => { await vm.onFindSkills(); });
    expect(vm.actionFeedback).toEqual({ kind: 'error', message: vm.sk.findUnavailable });
    expect(vm.findingSkills).toBe(false);
  });

  it('clears installed-only filters when switching to Discover', async () => {
    await renderPage('/capabilities/skills?source=global&status=disabled');

    await act(async () => vm.setMainTab('marketplace'));

    const params = new URLSearchParams(destination.search);
    expect(params.get('tab')).toBe('marketplace');
    expect(params.has('source')).toBe(false);
    expect(params.has('status')).toBe(false);
  });
});
