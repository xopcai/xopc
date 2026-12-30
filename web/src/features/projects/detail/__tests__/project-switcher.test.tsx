// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/projects/api', () => ({
  createProject: vi.fn(),
  fetchProjects: vi.fn().mockResolvedValue({ ok: true, items: [], total: 0 }),
}));

import type { ProjectWithDetails } from '@/features/projects/api';
import { messages } from '@/i18n/messages';

import { ProjectSwitcher } from '../project-switcher';

function makeProject(overrides: Partial<ProjectWithDetails> = {}): ProjectWithDetails {
  return {
    id: 'proj-1',
    name: 'xopc',
    slug: 'xopc',
    status: 'active',
    executionMode: 'local_checkout',
    successCriteria: [],
    scope: {},
    nonGoals: [],
    health: 'unknown',
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    sessionCount: 0,
    recentSessions: [],
    milestones: [],
    recentUpdates: [],
    ...overrides,
  };
}

describe('ProjectSwitcher', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  function renderSwitcher(project: ProjectWithDetails) {
    const msg = messages('zh');
    return act(async () => {
      root.render(
        <MemoryRouter>
          <ProjectSwitcher
            currentProject={project}
            pm={msg.projectDetailPage}
            projectsText={msg.projectsPage}
            wd={msg.chat.workingDirectory}
          />
        </MemoryRouter>,
      );
    });
  }

  it('shows configured workspaceRoot instead of default workspace label when description and brief are empty', async () => {
    await renderSwitcher(makeProject({
      workspaceRoot: '/Users/micjoyce/develop/github/xopc',
      workspaceMode: 'fixed',
      effectiveWorkspaceRoot: '/Users/micjoyce/develop/github/xopc',
    }));

    expect(container.textContent).toContain('/Users/micjoyce/develop/github/xopc');
    expect(container.textContent).not.toContain('智能体默认工作区');
  });

  it('shows default workspace label when description, brief, and workspaceRoot are empty', async () => {
    await renderSwitcher(makeProject({
      workspaceMode: 'followAgent',
      effectiveWorkspaceRoot: '/Users/micjoyce/.xopc/workspace/main',
    }));

    expect(container.textContent).toContain('智能体默认工作区');
  });

  it('prefers description and brief over workspaceRoot when present', async () => {
    await renderSwitcher(makeProject({
      description: 'Personal AI assistant',
      brief: 'Brief summary',
      workspaceRoot: '/Users/micjoyce/develop/github/xopc',
    }));

    expect(container.textContent).toContain('Personal AI assistant');
    expect(container.textContent).not.toContain('/Users/micjoyce/develop/github/xopc');
  });
});
