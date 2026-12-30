// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetchProject: vi.fn(),
  fetchProjectOperatingView: vi.fn(),
  fetchProjectSessions: vi.fn(),
  fetchProjectRootFileResource: vi.fn(),
  fetchProjectActivity: vi.fn(),
  fetchGatewayAgents: vi.fn(),
  pinProject: vi.fn(),
  unpinProject: vi.fn(),
}));

vi.mock('@/features/projects/api', () => ({
  fetchProject: mocks.fetchProject,
  fetchProjectOperatingView: mocks.fetchProjectOperatingView,
  fetchProjectSessions: mocks.fetchProjectSessions,
  fetchProjectRootFileResource: mocks.fetchProjectRootFileResource,
  fetchProjectActivity: mocks.fetchProjectActivity,
  pinProject: mocks.pinProject,
  unpinProject: mocks.unpinProject,
  createProjectBlocker: vi.fn(),
  saveProjectDigest: vi.fn(),
  updateProject: vi.fn(),
}));

vi.mock('@/features/settings/agents-admin-api', () => ({
  fetchGatewayAgents: mocks.fetchGatewayAgents,
}));

vi.mock('@/features/projects/detail/project-switcher', () => ({
  ProjectSwitcher: () => <div data-testid="project-switcher" />,
}));

vi.mock('@/features/projects/project-skills-panel', () => ({
  ProjectSkillsPanel: ({
    projectId,
    hasFixedWorkspace,
  }: {
    projectId: string;
    hasFixedWorkspace: boolean;
  }) => (
    <section
      data-testid="project-skills-panel"
      data-project-id={projectId}
      data-has-fixed-workspace={String(hasFixedWorkspace)}
    >
      Project Skills Panel
    </section>
  ),
}));

vi.mock('@/features/projects/detail/project-settings-tab', () => ({
  ProjectSettingsTab: ({
    project,
    onProjectUpdated,
  }: {
    project: { id: string; workspaceRoot?: string; pinnedAt?: number };
    onProjectUpdated: (updated: Record<string, unknown>) => void;
  }) => (
    <section
      data-testid="project-settings-tab"
      data-project-id={project.id}
      data-workspace-root={project.workspaceRoot ?? ''}
      data-pinned={String(Boolean(project.pinnedAt))}
    >
      Project Settings Tab
      <button
        type="button"
        data-testid="mock-clear-workspace"
        onClick={() => onProjectUpdated({
          id: project.id,
          name: 'Alpha Project',
          slug: 'alpha-project',
          status: 'active',
          version: 2,
          createdAt: '2026-09-12T00:00:00.000Z',
          updatedAt: '2026-09-12T00:01:00.000Z',
        })}
      >
        Clear optional fields
      </button>
    </section>
  ),
}));

vi.mock('@/features/projects/detail/project-context-card', () => ({
  ProjectContextCard: () => <div data-testid="context-card" />,
}));

vi.mock('@/features/chat/context/page-context-capture-button', () => ({
  PageContextCaptureButton: () => null,
}));

import { ProjectDetailPage } from '../project-detail-page';
import { useLocaleStore } from '@/stores/locale-store';

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{`${loc.pathname}${loc.search}${loc.hash}`}</div>;
}

const sampleProject = {
  id: 'p1',
  name: 'Alpha Project',
  slug: 'alpha-project',
  description: 'Test project',
  status: 'active',
  workspaceRoot: '/tmp/alpha',
  version: 1,
  milestones: [],
  recentUpdates: [],
  createdAt: '2026-09-12T00:00:00.000Z',
  updatedAt: '2026-09-12T00:00:00.000Z',
};

describe('ProjectDetailPage tab architecture', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    Element.prototype.scrollIntoView = vi.fn();
    useLocaleStore.setState({ language: 'zh' });
    mocks.fetchProject.mockResolvedValue({
      ...sampleProject,
      sessionCount: 1,
      recentSessions: [],
    });
    mocks.fetchProjectOperatingView.mockResolvedValue({
      project: sampleProject,
      summary: { activeTaskCount: 1, blockedTaskCount: 0, dueSoonCount: 0, waitingApprovalCount: 0, recentSessionCount: 1 },
      tasks: [],
      blockers: [],
      milestones: [],
      recentResults: [],
      digest: { summary: '', highlights: [], risks: [] },
    });
    mocks.fetchProjectSessions.mockResolvedValue([]);
    mocks.fetchProjectRootFileResource.mockResolvedValue({ fileId: 'f1', name: 'alpha' });
    mocks.fetchProjectActivity.mockResolvedValue({ items: [], total: 0 });
    mocks.fetchGatewayAgents.mockResolvedValue({ agents: [], defaultId: 'main' });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  function renderAt(path: string) {
    return act(async () => {
      root.render(
        <MemoryRouter initialEntries={[path]}>
          <LocationProbe />
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectDetailPage />} />
            <Route path="/projects/:projectId/*" element={<ProjectDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('renders dedicated skills tab alongside separated settings tab inside a single accessible tablist', async () => {
    await renderAt('/projects/p1/overview');
    const tablist = container.querySelector('[role="tablist"]');
    expect(tablist).not.toBeNull();
    const tabs = [...tablist!.querySelectorAll('[role="tab"]')];
    expect(tabs).toHaveLength(8);
    expect(container.querySelector('#project-primary-tab-progress')).toBeNull();
    expect(container.querySelector('#project-primary-tab-skills')).not.toBeNull();
    expect(container.querySelector('#project-primary-tab-settings')).not.toBeNull();
    expect(mocks.fetchProjectActivity).not.toHaveBeenCalled();
  });

  it('clears omitted optional project fields when applyProjectUpdate receives a cleared server response', async () => {
    mocks.fetchProject.mockResolvedValue({
      ...sampleProject,
      pinnedAt: 1_700_000_000_000,
      sessionCount: 1,
      recentSessions: [],
    });
    await renderAt('/projects/p1/settings');
    const settingsTab = await vi.waitFor(async () => {
      await act(async () => { await Promise.resolve(); });
      const el = container.querySelector('[data-testid="project-settings-tab"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(settingsTab.getAttribute('data-workspace-root')).toBe('/tmp/alpha');
    expect(settingsTab.getAttribute('data-pinned')).toBe('true');

    const clearBtn = container.querySelector<HTMLButtonElement>('[data-testid="mock-clear-workspace"]');
    await act(async () => {
      clearBtn!.click();
      await Promise.resolve();
    });

    const refreshed = container.querySelector('[data-testid="project-settings-tab"]');
    expect(refreshed?.getAttribute('data-workspace-root')).toBe('');
    expect(refreshed?.getAttribute('data-pinned')).toBe('false');
  });

  it('redirects legacy /projects/:id/progress to /projects/:id/overview#progress and expands activity', async () => {
    await renderAt('/projects/p1/progress');
    expect(container.querySelector('[data-testid="location-probe"]')?.textContent).toBe('/projects/p1/overview#progress');
    expect(mocks.fetchProjectActivity).toHaveBeenCalledWith('p1', { limit: 100, includeRelated: false });
  });

  it('renders /projects/:id/skills directly as a dedicated tab', async () => {
    await renderAt('/projects/p1/skills');
    expect(container.querySelector('[data-testid="location-probe"]')?.textContent).toBe('/projects/p1/skills');
    const skillsPanel = await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      const el = container.querySelector('[data-testid="project-skills-panel"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(skillsPanel.getAttribute('data-has-fixed-workspace')).toBe('true');
    expect(container.querySelector('[data-testid="project-settings-tab"]')).toBeNull();
  });

  it('redirects legacy /projects/:id/settings#skills bookmark to /projects/:id/skills', async () => {
    await renderAt('/projects/p1/settings#skills');
    expect(container.querySelector('[data-testid="location-probe"]')?.textContent).toBe('/projects/p1/skills');
  });
});
