// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';

import { AgentRunErrorBanner } from '../agent-run-error-banner';
import { useLocaleStore } from '@/stores/locale-store';

it.each([
  ['en', 'Unable to reach the AI service', 'Review any completed actions'],
  ['zh', '暂时无法连接 AI 服务', '请先确认结果'],
] as const)('explains provider connection errors in %s', (language, title, guidance) => {
  const originalLanguage = useLocaleStore.getState().language;
  const originalActEnvironment = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  useLocaleStore.setState({ language });
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    act(() => root.render(<MemoryRouter><AgentRunErrorBanner errorText={JSON.stringify({
      kind: 'provider_connection_error', code: 'provider_connection_error', message: 'Connection error.',
    })} /></MemoryRouter>));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(title);
    expect(container.textContent).toContain(guidance);
    expect(container.querySelector('pre')?.textContent).toBe('Connection error.');
  } finally {
    act(() => root.unmount());
    useLocaleStore.setState({ language: originalLanguage });
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = originalActEnvironment;
  }
});

it.each([
  ['en', 'Workspace directory unavailable', 'Choose new folder', 'Project settings'],
  ['zh', '工作区目录不可用', '重新选择目录', '打开项目设置'],
] as const)('renders workspace recovery actions for unavailable execution environments in %s', (language, title, chooseLabel, settingsLabel) => {
  const originalLanguage = useLocaleStore.getState().language;
  const originalActEnvironment = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  useLocaleStore.setState({ language });
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    act(() => root.render(
      <MemoryRouter>
        <AgentRunErrorBanner
          conversationId="conv-1"
          errorText={JSON.stringify({
            kind: 'execution_environment_unavailable',
            code: 'execution_environment_unavailable',
            workspacePath: '/Users/joyce/develop/today/today-cloud',
            projectId: 'proj-1',
            environmentKind: 'local_checkout',
            reason: 'missing',
            deepLink: '/projects/proj-1/settings',
            message: 'Execution environment root is unavailable: /Users/joyce/develop/today/today-cloud (ENOENT)',
          })}
        />
      </MemoryRouter>,
    ));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(title);
    expect(container.textContent).toContain('/Users/joyce/develop/today/today-cloud');
    expect(container.textContent).toContain(chooseLabel);
    expect(container.textContent).toContain(settingsLabel);
  } finally {
    act(() => root.unmount());
    useLocaleStore.setState({ language: originalLanguage });
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = originalActEnvironment;
  }
});
