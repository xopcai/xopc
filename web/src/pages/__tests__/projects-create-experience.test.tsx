// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  inferDefaults: vi.fn(),
  fetchAgents: vi.fn(),
  pickPath: '',
}));
vi.mock('@/features/projects/api', () => ({
  fetchProjects: api.list,
  createProject: api.create,
  inferProjectDefaults: api.inferDefaults,
  archiveProject: vi.fn(),
  pinProject: vi.fn(),
  restoreProject: vi.fn(),
  unpinProject: vi.fn(),
}));
vi.mock('@/features/settings/agents-admin-api', () => ({
  fetchGatewayAgents: api.fetchAgents,
}));
vi.mock('@/features/fs/use-directory-picker', () => ({
  useDirectoryPicker: ({ onPicked }: { onPicked: (path: string) => void }) => ({
    hasNativePicker: true,
    picking: false,
    pick: () => { if (api.pickPath) onPicked(api.pickPath); },
  }),
}));
import { ProjectsPage } from '../projects-page';
import { useLocaleStore } from '@/stores/locale-store';
import { useGatewayStore } from '@/stores/gateway-store';
let container: HTMLDivElement; let root: ReturnType<typeof createRoot>;
function LocationEcho() {
  const loc = useLocation();
  const state = loc.state as { agentId?: string } | null;
  return (
    <>
      <output data-location="">{`${loc.pathname}${loc.search}`}</output>
      <output data-location-agent="">{state?.agentId ?? ''}</output>
    </>
  );
}
let previousConversationId: ReturnType<typeof useGatewayStore.getState>['conversationId'];

async function renderProjects() {
  await act(async () => root.render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <MemoryRouter initialEntries={['/projects']}>
        <ProjectsPage />
        <LocationEcho />
      </MemoryRouter>
    </SWRConfig>,
  ));
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  api.pickPath = '';
  api.list.mockResolvedValue({ items: [], total: 0 });
  api.create.mockReturnValue(new Promise(() => {}));
  api.inferDefaults.mockResolvedValue({
    inference: { kind: 'general', confidence: 0.55, reasons: [] },
    defaultAgentId: undefined,
    executionMode: 'local_checkout',
  });
  api.fetchAgents.mockResolvedValue({
    defaultId: 'main',
    builtinToolIds: [],
    agents: [
      { id: 'main', name: 'Main', workspace: '/ws', profileDir: '/p', isDefault: true, override: { enabled: true }, effective: { enabled: true }, sources: {} },
      { id: 'coder', name: 'Coder', workspace: '/ws', profileDir: '/p', isDefault: false, override: { enabled: true }, effective: { enabled: true }, sources: {} },
    ],
  });
  useLocaleStore.setState({ language: 'zh' });
  previousConversationId = useGatewayStore.getState().conversationId;
  useGatewayStore.setState({ conversationId: 'fixture-session' });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  useGatewayStore.setState({ conversationId: previousConversationId });
  container.remove();
  vi.clearAllMocks();
});

it('creates an organizational project from its name without sending a directory or starting project analysis', async () => {
  await renderProjects();
  expect(container.textContent).toContain('创建第一个项目');
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '创建')!.click());
  const form = document.querySelector('form')!;
  const name = form.querySelector('input')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Plan an event'); name.dispatchEvent(new Event('input', { bubbles: true })); });
  expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(api.create).toHaveBeenCalledWith({ name: 'Plan an event' });
});

it('hands off to workspace-brief chat automatically when creating a project with a working directory', async () => {
  api.pickPath = '/Users/dev/xopc';
  api.create.mockResolvedValueOnce({ id: 'proj-new', name: 'xopc', status: 'active', workspaceRoot: '/Users/dev/xopc', version: 1, updatedAt: Date.now() });
  await renderProjects();
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '创建')!.click());
  const form = document.querySelector('form')!;
  const name = form.querySelector<HTMLInputElement>('input[type="text"], input:not([type])')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'xopc'); name.dispatchEvent(new Event('input', { bubbles: true })); });
  const pickDirButton = [...form.querySelectorAll('button')].find(button => button.textContent?.includes('工作目录') || button.textContent?.includes('文件夹'))!;
  await act(async () => pickDirButton.click());
  expect(form.textContent).toContain('创建后让 AI 熟悉此目录并沉淀项目背景');
  expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')?.textContent).toContain('创建并熟悉目录');
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(api.create).toHaveBeenCalledWith({ name: 'xopc', workspaceRoot: '/Users/dev/xopc' });
  const loc = container.querySelector('[data-location]')?.textContent ?? '';
  expect(loc).toContain('/chat/new?');
  expect(loc).toContain('projectId=proj-new');
  expect(loc).toContain('skill=workspace-brief');
  expect(loc).toContain('autoSend=1');
});

it('allows leaving project name empty when a folder is selected and previews folder fallback', async () => {
  api.pickPath = '/Users/dev/my-repo';
  api.create.mockResolvedValueOnce({
    id: 'proj-folder',
    name: 'my-repo',
    status: 'active',
    workspaceRoot: '/Users/dev/my-repo',
    version: 1,
    updatedAt: Date.now(),
  });
  await renderProjects();
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '创建')!.click());
  const form = document.querySelector('form')!;
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(submit.disabled).toBe(true);

  const pickDirButton = [...form.querySelectorAll('button')].find(button => button.textContent?.includes('工作目录') || button.textContent?.includes('文件夹'))!;
  await act(async () => pickDirButton.click());

  const nameInput = form.querySelector<HTMLInputElement>('input:not([type="checkbox"])')!;
  expect(nameInput.placeholder).toContain('my-repo');
  expect(submit.disabled).toBe(false);

  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(api.create).toHaveBeenCalledWith({ workspaceRoot: '/Users/dev/my-repo' });
  expect(form.textContent).not.toContain('默认编程智能体');
});

it('shows coding agent selector only for coding projects when external coding agents are bound', async () => {
  api.pickPath = '/Users/dev/xopc';
  api.fetchAgents.mockResolvedValueOnce({
    defaultId: 'main',
    builtinToolIds: [],
    agents: [
      { id: 'main', name: 'Main', workspace: '/ws', profileDir: '/p', isDefault: true, override: { enabled: true }, effective: { enabled: true }, sources: {} },
      { id: 'coder', name: 'Coder', workspace: '/ws', profileDir: '/p', isDefault: false, override: { enabled: true }, effective: { enabled: true }, sources: {} },
      { id: 'codex-1', name: 'Codex', workspace: '/ws', profileDir: '/p', isDefault: false, override: { enabled: true, execution: { kind: 'codex' } }, effective: { enabled: true }, sources: {} },
    ],
  });
  api.inferDefaults.mockResolvedValueOnce({
    inference: { kind: 'coding', confidence: 0.9, reasons: ['found package.json'] },
    defaultAgentId: 'coder',
    executionMode: 'local_checkout',
  });
  api.create.mockResolvedValueOnce({
    id: 'proj-coding',
    name: 'xopc',
    status: 'active',
    workspaceRoot: '/Users/dev/xopc',
    defaultAgentId: 'codex-1',
    version: 1,
    updatedAt: Date.now(),
  });

  await renderProjects();
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '创建')!.click());
  const form = document.querySelector('form')!;
  const pickDirButton = [...form.querySelectorAll('button')].find(button => button.textContent?.includes('工作目录') || button.textContent?.includes('文件夹'))!;
  await act(async () => pickDirButton.click());
  await act(async () => { await Promise.resolve(); });

  expect(form.textContent).toContain('默认编程智能体');
  const trigger = form.querySelector<HTMLButtonElement>('button[aria-label="默认编程智能体"]')!;
  expect(trigger).not.toBeNull();
  await act(async () => trigger.click());
  const codexOption = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent?.includes('Codex'))!;
  expect(codexOption).not.toBeUndefined();
  await act(async () => codexOption.click());

  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(api.create).toHaveBeenCalledWith({
    workspaceRoot: '/Users/dev/xopc',
    defaultAgentId: 'codex-1',
  });
  expect(container.querySelector('[data-location-agent]')?.textContent).toBe('codex-1');
});

it('does not claim this is the first project when the list failed to load', async () => {
  api.list.mockRejectedValueOnce(new Error('Service unavailable'));
  await renderProjects();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Service unavailable');
  expect(container.textContent).not.toContain('创建第一个项目');
});
