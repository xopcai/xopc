// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  cloudMode: false,
  fetchProjectEnvironments: vi.fn(),
  removeExecutionEnvironment: vi.fn(),
  fetchProjectWorkspaceTrust: vi.fn(),
  setProjectWorkspaceTrust: vi.fn(),
  fetchProjectSkills: vi.fn(),
  deleteProjectSkill: vi.fn(),
  fetchProjectSessions: vi.fn(),
  archiveProject: vi.fn(),
  restoreProject: vi.fn(),
  deleteProject: vi.fn(),
  relocateProjectWorkspace: vi.fn(),
  fetchJson: vi.fn(),
}));

vi.mock('@/lib/cloud-mode', () => ({
  isCloudModeEnabled: () => mocks.cloudMode,
}));

vi.mock('@/lib/fetch', () => ({
  fetchJson: mocks.fetchJson,
}));

vi.mock('@/features/projects/api', () => ({
  archiveProject: mocks.archiveProject,
  deleteProject: mocks.deleteProject,
  fetchProjectEnvironments: mocks.fetchProjectEnvironments,
  fetchProjectSessions: mocks.fetchProjectSessions,
  relocateProjectWorkspace: mocks.relocateProjectWorkspace,
  removeExecutionEnvironment: mocks.removeExecutionEnvironment,
  restoreProject: mocks.restoreProject,
}));

vi.mock('@/features/projects/project-skills-api', () => ({
  deleteProjectSkill: mocks.deleteProjectSkill,
  fetchProjectSkill: vi.fn(),
  fetchProjectSkills: mocks.fetchProjectSkills,
  fetchProjectWorkspaceTrust: mocks.fetchProjectWorkspaceTrust,
  installProjectSkillFromMarketplace: vi.fn(),
  installProjectSkillFromSource: vi.fn(),
  setProjectWorkspaceTrust: mocks.setProjectWorkspaceTrust,
  uploadProjectSkill: vi.fn(),
}));

vi.mock('@/features/agents/use-external-runtimes-discovery', () => ({
  useExternalRuntimesFast: () => ({ installedKinds: [] }),
  useQuickConnectExternalRuntime: () => ({ connectingKind: null, connect: vi.fn() }),
}));

vi.mock('@/features/workspace/workspace-open-location-menu', () => ({
  WorkspaceOpenLocationMenu: () => null,
}));

vi.mock('@/features/chat/composer/composer-notifications', () => ({
  showComposerNotification: vi.fn(),
}));

import { ProjectSettingsTab } from '../project-settings-tab';
import { ProjectSkillsPanel } from '../../project-skills-panel';
import { messages } from '@/i18n/messages';
import type { ProjectWithDetails } from '../../api';

const baseProject: ProjectWithDetails = {
  id: 'proj-12345678-abcd-efgh',
  name: 'xopc',
  slug: 'xopc',
  description: 'Personal AI workstation',
  status: 'active',
  workspaceRoot: '/Users/dev/xopc',
  executionMode: 'local_checkout',
  successCriteria: [],
  scope: {},
  nonGoals: [],
  health: 'unknown',
  version: 3,
  createdAt: '2026-09-12T00:00:00.000Z',
  updatedAt: '2026-09-13T00:00:00.000Z',
  sessionCount: 2,
  recentSessions: [],
  milestones: [],
  recentUpdates: [],
};

describe('ProjectSettingsTab & ProjectSkillsPanel redesign', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    mocks.cloudMode = false;
    mocks.fetchJson.mockResolvedValue({ options: { localAvailable: true } });
    mocks.fetchProjectEnvironments.mockResolvedValue([]);
    mocks.fetchProjectWorkspaceTrust.mockResolvedValue({
      ok: true,
      trust: { workspacePath: '/Users/dev/xopc', required: true, decision: true, trusted: true },
    });
    mocks.setProjectWorkspaceTrust.mockResolvedValue({
      ok: true,
      trust: { workspacePath: '/Users/dev/xopc', required: true, decision: false, trusted: false },
    });
    mocks.fetchProjectSessions.mockResolvedValue([]);
    mocks.fetchProjectSkills.mockResolvedValue({
      ok: true,
      workspaceRoot: '/Users/dev/xopc',
      sources: [],
      trust: { workspacePath: '/Users/dev/xopc', required: false, decision: true, trusted: true },
      items: [
        {
          key: 'k1',
          directoryId: 'workspace-brief',
          name: 'workspace-brief',
          description: 'Brief repo context',
          origin: 'xopc-workspace',
          path: '/Users/dev/xopc/.xopc/skills/workspace-brief',
          managed: true,
          writable: true,
          removable: true,
          effective: true,
          disableModelInvocation: false,
        },
      ],
      inheritedItems: [
        {
          key: 'g1',
          directoryId: 'global-doc',
          name: 'global-doc',
          description: 'Global skill',
          origin: 'xopc-global',
          path: '/global/global-doc',
          managed: false,
          writable: false,
          removable: false,
          effective: true,
          disableModelInvocation: false,
        },
      ],
      diagnostics: [],
    });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  async function renderSettings(
    project: ProjectWithDetails = baseProject,
    options: { onError?: (msg: string | null) => void } = {},
  ) {
    const msg = messages('zh');
    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <MemoryRouter>
            <ProjectSettingsTab
              project={project}
              draft={{
                name: project.name,
                description: project.description ?? '',
                defaultAgentId: project.defaultAgentId ?? '',
              }}
              agents={[]}
              projectRootFileResource={null}
              autosaveStatus="idle"
              autosaveError={null}
              onBlurCapture={vi.fn()}
              onFlushSave={vi.fn()}
              onUpdateDraft={vi.fn()}
              onProjectUpdated={vi.fn()}
              onError={options.onError ?? vi.fn()}
              msg={msg}
              pm={msg.projectDetailPage}
              wd={msg.chat.workingDirectory}
            />
          </MemoryRouter>
        </SWRConfig>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('renders streamlined settings without legacy instructions, brief, or paused status controls and supports bidirectional trust toggle', async () => {
    await renderSettings();

    expect(container.querySelectorAll('textarea')).toHaveLength(1);
    expect(container.textContent).not.toContain('智能体工作指引');
    expect(container.textContent).not.toContain('已暂停');
    expect(container.textContent).not.toContain('当前项目信息');

    const trustSwitch = await vi.waitFor(() => {
      const el = container.querySelector<HTMLButtonElement>('[role="switch"]');
      expect(el).not.toBeNull();
      expect(el?.disabled).toBe(false);
      return el!;
    });
    expect(trustSwitch.getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      trustSwitch.click();
      await Promise.resolve();
    });
    expect(mocks.setProjectWorkspaceTrust).toHaveBeenCalledWith(baseProject.id, false);
  });

  it('surfaces active managed worktrees inline with cleanup action', async () => {
    mocks.fetchProjectEnvironments.mockResolvedValue([
      {
        id: 'env-wt-1',
        projectId: baseProject.id,
        kind: 'managed_worktree',
        status: 'ready',
        rootPath: '/tmp/wt/feature-a',
        branchName: 'xopc/feature-a',
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    mocks.removeExecutionEnvironment.mockResolvedValue(undefined);

    await renderSettings();

    const wtBox = await vi.waitFor(() => {
      const el = container.querySelector('[data-project-managed-worktrees]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(wtBox.textContent).toContain('xopc/feature-a');

    const cleanButton = wtBox.querySelector('button');
    expect(cleanButton).not.toBeNull();
    await act(async () => {
      cleanButton!.click();
      await Promise.resolve();
    });
    expect(mocks.removeExecutionEnvironment).toHaveBeenCalledWith('env-wt-1');
  });

  it('hides local workspace and trust controls in cloud mode', async () => {
    mocks.cloudMode = true;
    await renderSettings();
    expect(container.textContent).not.toContain('项目工作区');
    expect(container.querySelector('[role="switch"]')).toBeNull();
  });

  it('hides workspace trust switch and skips trust fetch when fixed directory is missing on disk', async () => {
    mocks.fetchJson.mockResolvedValue({ options: { localAvailable: false } });
    await renderSettings();
    await vi.waitFor(() => {
      expect(container.textContent).toContain('当前绑定的目录已不存在或无法访问');
    });
    expect(container.querySelector('[role="switch"]')).toBeNull();
  });

  it('maps blocked project deletion error codes to localized messages and refreshes worktrees', async () => {
    const msg = messages('zh');
    const onError = vi.fn();
    await renderSettings(baseProject, { onError });
    const initialEnvCalls = mocks.fetchProjectEnvironments.mock.calls.length;

    const triggerDelete = async () => {
      const openBtn = [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find((b) => b.textContent?.includes(msg.projectDetailPage.settings.deleteConfirmAction));
      expect(openBtn).not.toBeNull();
      await act(async () => { openBtn!.click(); });
      const confirmBtn = [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
        .find((b) => b.textContent?.includes(msg.projectDetailPage.settings.deleteConfirmAction));
      expect(confirmBtn).not.toBeNull();
      await act(async () => {
        confirmBtn!.click();
        await Promise.resolve();
      });
    };

    mocks.deleteProject.mockRejectedValueOnce(Object.assign(new Error('blocked'), {
      body: { code: 'execution_environments_exist' },
    }));
    await triggerDelete();
    expect(onError).toHaveBeenLastCalledWith(msg.projectDetailPage.settings.deleteBlockedWorktrees);
    expect(mocks.fetchProjectEnvironments.mock.calls.length).toBeGreaterThan(initialEnvCalls);

    mocks.deleteProject.mockRejectedValueOnce(Object.assign(new Error('running'), {
      body: { code: 'active_session_runs' },
    }));
    await triggerDelete();
    expect(onError).toHaveBeenLastCalledWith(msg.projectDetailPage.settings.deleteBlockedActiveRuns);
  });

  it('renders friendly empty guidance in ProjectSkillsPanel without calling API when project has no fixed workspace', async () => {
    const msg = messages('zh');
    const onOpenSettings = vi.fn();

    await act(async () => {
      root.render(
        <ProjectSkillsPanel
          projectId={baseProject.id}
          hasFixedWorkspace={false}
          onOpenSettings={onOpenSettings}
          copy={msg.projectDetailPage.skills}
        />,
      );
      await Promise.resolve();
    });

    expect(mocks.fetchProjectSkills).not.toHaveBeenCalled();
    expect(container.textContent).toContain(msg.projectDetailPage.skills.needWorkspaceTitle);
    const bindBtn = container.querySelector('button');
    expect(bindBtn).not.toBeNull();
    await act(async () => {
      bindBtn!.click();
    });
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('keeps inherited skills collapsed by default and opens Radix dialog instead of window.confirm on skill removal', async () => {
    const msg = messages('zh');
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

    await act(async () => {
      root.render(
        <ProjectSkillsPanel
          projectId={baseProject.id}
          hasFixedWorkspace
          copy={msg.projectDetailPage.skills}
        />,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('workspace-brief');
    expect(container.textContent).not.toContain('global-doc');

    const expandBtn = [...container.querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]')]
      .find((btn) => btn.textContent?.includes('继承'));
    expect(expandBtn).not.toBeNull();
    await act(async () => {
      expandBtn!.click();
    });
    expect(container.textContent).toContain('global-doc');

    const removeBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('移除'));
    expect(removeBtn).not.toBeNull();
    await act(async () => {
      removeBtn!.click();
    });
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(msg.projectDetailPage.skills.removeConfirmTitle);
    confirmSpy.mockRestore();
  });
});
