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
}));

vi.mock('@/features/projects/api', () => ({
  fetchProject: mocks.fetchProject,
  fetchProjectOperatingView: mocks.fetchProjectOperatingView,
  fetchProjectSessions: mocks.fetchProjectSessions,
  fetchProjectRootFileResource: mocks.fetchProjectRootFileResource,
  fetchProjectActivity: mocks.fetchProjectActivity,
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
  ProjectSkillsPanel: ({ projectId }: { projectId: string }) => (
    <section data-testid="project-skills-panel" data-project-id={projectId}>
      Project Skills Panel
    </section>
  ),
}));

vi.mock('@/features/projects/detail/project-settings-environment-section', () => ({
  ProjectSettingsEnvironmentSection: () => <div data-testid="env-section" />,
}));

vi.mock('@/features/projects/detail/project-settings-context-files', () => ({
  ProjectSettingsContextFiles: () => <div data-testid="context-files" />,
}));

vi.mock('@/features/projects/project-context-card', () => ({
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
  description: 'Test project',
  status: 'active',
  priority: 'medium',
  pinned: false,
  workspacePath: '/tmp/alpha',
  milestones: [],
  recentUpdates: [],
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
};

describe('ProjectDetailPage tab consolidation', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    Element.prototype.scrollIntoView = vi.fn();
    useLocaleStore.setState({ language: 'zh' });
    mocks.fetchProject.mockResolvedValue({
      ...sampleProject,
      counts: { sessions: 1, automations: 1, notes: 1, tasks: 1, openTasks: 1 },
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
    mocks.fetchProjectRootFileResource.mockResolvedValue({ exists: false, content: '' });
    mocks.fetchProjectActivity.mockResolvedValue({ items: [], total: 0 });
    mocks.fetchGatewayAgents.mockResolvedValue({ items: [], defaultId: 'main' });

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

  it('renders 7 primary tabs without separate progress or skills tabs', async () => {
    await renderAt('/projects/p1/overview');
    const tabs = [...container.querySelectorAll('[role="tab"]')];
    expect(tabs).toHaveLength(7);
    expect(container.querySelector('#project-primary-tab-progress')).toBeNull();
    expect(container.querySelector('#project-primary-tab-skills')).toBeNull();
    // Collapsed activity card in overview should not eagerly fetch activity
    expect(mocks.fetchProjectActivity).not.toHaveBeenCalled();
  });

  it('redirects legacy /projects/:id/progress to /projects/:id/overview#progress and expands activity', async () => {
    await renderAt('/projects/p1/progress');
    expect(container.querySelector('[data-testid="location-probe"]')?.textContent).toBe('/projects/p1/overview#progress');
    expect(mocks.fetchProjectActivity).toHaveBeenCalledWith('p1', { limit: 100, includeRelated: false });
  });

  it('redirects legacy /projects/:id/skills to /projects/:id/settings#skills and renders skills outside settings form', async () => {
    await renderAt('/projects/p1/skills');
    expect(container.querySelector('[data-testid="location-probe"]')?.textContent).toBe('/projects/p1/settings#skills');
    const skillsPanel = await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      const el = container.querySelector('[data-testid="project-skills-panel"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(skillsPanel.closest('form')).toBeNull();
  });
});
