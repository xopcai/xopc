// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), pickPath: '' }));
vi.mock('@/features/projects/api', () => ({ fetchProjects: api.list, createProject: api.create, archiveProject: vi.fn(), pinProject: vi.fn(), restoreProject: vi.fn(), unpinProject: vi.fn() }));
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
  return <output data-location="">{`${loc.pathname}${loc.search}`}</output>;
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

it('does not claim this is the first project when the list failed to load', async () => {
  api.list.mockRejectedValueOnce(new Error('Service unavailable'));
  await renderProjects();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Service unavailable');
  expect(container.textContent).not.toContain('创建第一个项目');
});
