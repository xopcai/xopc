// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Project } from '@/features/projects/api';
import { useGatewayStore } from '@/stores/gateway-store';

const mocks = vi.hoisted(() => ({
  drafts: new Map<string, any>(),
  patchSessionProject: vi.fn(),
  patchSessionAgent: vi.fn(),
  fetchChatAgents: vi.fn(),
  fetchConfiguredModelsCached: vi.fn(),
  fetchGatewayAgentEffectiveConfig: vi.fn(),
  fetchAgentRuntimeModelsCached: vi.fn(),
  apiFetch: vi.fn(),
}));

vi.mock('../local-session-drafts', () => ({
  readLocalSessionDraft: vi.fn(async (id: string) => {
    const draft = mocks.drafts.get(id);
    return draft ? structuredClone(draft) : undefined;
  }),
  saveLocalSessionDraft: vi.fn(async (draft: any) => {
    mocks.drafts.set(draft.conversationId, structuredClone(draft));
  }),
  readPendingSessionCommand: vi.fn(async () => undefined),
  confirmSessionCommand: vi.fn(async () => {}),
  rememberSessionTranscript: vi.fn(async () => {}),
  draftAgentConfig: (draft: any) => ({
    localDraft: true,
    model: draft.creation.model,
    thinkingLevel: draft.creation.thinkingLevel,
    ...(draft.creation.serviceTier ? { serviceTier: draft.creation.serviceTier } : {}),
    fixedModel: false,
    activityDetail: { default: 'on', override: null, effective: 'on', source: 'default' },
    effectiveWorkspacePath: draft.creation.workingDirectory ?? '',
    workingDirectoryLocked: Boolean(draft.creation.projectId),
    workspaceSource: draft.creation.projectId ? 'project' : draft.creation.workingDirectory ? 'session_override' : 'agent_default_root',
    userContextMode: draft.creation.temporary ? 'temporary' : 'enabled',
  }),
}));

vi.mock('@/features/sessions/session-api', () => ({
  listSessions: vi.fn(async () => ({ items: [], hasMore: false })),
  patchSessionProject: (...args: unknown[]) => mocks.patchSessionProject(...args),
  patchSessionAgent: (...args: unknown[]) => mocks.patchSessionAgent(...args),
}));

vi.mock('@/features/chat/agent-selection/chat-agents-api', () => ({
  fetchChatAgents: () => mocks.fetchChatAgents(),
}));

vi.mock('../../api/registry-api', () => ({
  fetchConfiguredModelsCached: () => mocks.fetchConfiguredModelsCached(),
  fetchAgentRuntimeModelsCached: (...args: unknown[]) => mocks.fetchAgentRuntimeModelsCached(...args),
}));

vi.mock('@/features/settings/agents-admin-api', () => ({
  fetchGatewayAgentEffectiveConfig: (...args: unknown[]) => mocks.fetchGatewayAgentEffectiveConfig(...args),
}));

vi.mock('@/lib/fetch', () => ({
  apiFetch: (...args: unknown[]) => mocks.apiFetch(...args),
}));

import { SessionManager } from '../session-manager';

describe('SessionManager in-place empty session project & agent updates', () => {
  const events: Array<CustomEvent> = [];
  const listener = (event: Event) => {
    events.push(event as CustomEvent);
  };

  beforeEach(() => {
    mocks.drafts.clear();
    events.length = 0;
    vi.clearAllMocks();
    localStorage.clear();
    useGatewayStore.setState({ conversationId: 'gw-1', baseUrl: 'http://localhost' });
    window.addEventListener('session-updated', listener);
    mocks.fetchChatAgents.mockResolvedValue({
      defaultId: 'main',
      items: [
        { id: 'main', name: 'Main' },
        { id: 'reviewer', name: 'Reviewer' },
        { id: 'codex', name: 'Codex', execution: 'codex' },
      ],
    });
    mocks.fetchConfiguredModelsCached.mockResolvedValue([
      { id: 'anthropic/claude-sonnet-4-5', thinking: { mode: 'levels', initialValue: 'medium' } },
      { id: 'openai/gpt-5', thinking: { mode: 'levels', initialValue: 'low' } },
    ]);
    mocks.fetchGatewayAgentEffectiveConfig.mockImplementation(async (agentId: string) => ({
      config: {
        models: {
          chat: {
            primary: agentId === 'reviewer' ? 'openai/gpt-5' : 'anthropic/claude-sonnet-4-5',
          },
        },
      },
    }));
    mocks.fetchAgentRuntimeModelsCached.mockResolvedValue({
      defaultModel: 'gpt-5.4-codex',
      models: [{ id: 'gpt-5.4-codex', thinking: { mode: 'levels', initialValue: 'medium' } }],
    });
  });

  afterEach(() => {
    window.removeEventListener('session-updated', listener);
  });

  it('updates a local draft project in place, sets execution mode for workspace projects, and clears workingDirectory', async () => {
    const manager = new SessionManager();
    mocks.drafts.set('draft-1', {
      conversationId: 'draft-1',
      createdAt: '2026-12-16T00:00:00.000Z',
      creation: {
        agentId: 'main',
        projectId: null,
        execution: null,
        temporary: false,
        workingDirectory: '/tmp/manual',
        model: 'anthropic/claude-sonnet-4-5',
        thinkingLevel: 'medium',
      },
    });
    const project = {
      id: 'proj-code',
      name: 'Code Repo',
      workspaceRoot: '/repos/code',
    } as Project;

    const result = await manager.updateEmptySessionProject('draft-1', project);

    expect(result.kind).toBe('draft');
    expect(result.projectId).toBe('proj-code');
    expect(result.config.workspaceSource).toBe('project');
    expect(mocks.drafts.get('draft-1').creation).toMatchObject({
      projectId: 'proj-code',
      execution: { mode: 'local_checkout' },
    });
    expect(mocks.drafts.get('draft-1').creation.workingDirectory).toBeUndefined();
    expect(mocks.patchSessionProject).not.toHaveBeenCalled();
    expect(events.at(-1)?.detail).toEqual({
      key: 'draft-1',
      projectId: 'proj-code',
      project,
    });
  });

  it('updates a local draft agent in place and resolves the new agent model', async () => {
    const manager = new SessionManager();
    mocks.drafts.set('draft-2', {
      conversationId: 'draft-2',
      createdAt: '2026-12-16T00:00:00.000Z',
      creation: {
        agentId: 'main',
        projectId: 'proj-1',
        execution: null,
        temporary: false,
        model: 'anthropic/claude-sonnet-4-5',
        thinkingLevel: 'medium',
        serviceTier: 'fast',
      },
    });

    const result = await manager.updateEmptySessionAgent('draft-2', 'reviewer');

    expect(result.kind).toBe('draft');
    expect(result.agentId).toBe('reviewer');
    expect(result.config.model).toBe('openai/gpt-5');
    expect(result.config.thinkingLevel).toBe('low');
    expect(mocks.drafts.get('draft-2').creation).toMatchObject({
      agentId: 'reviewer',
      projectId: 'proj-1',
      model: 'openai/gpt-5',
      thinkingLevel: 'low',
    });
    expect(mocks.drafts.get('draft-2').creation.serviceTier).toBeUndefined();
    expect(mocks.patchSessionAgent).not.toHaveBeenCalled();
    expect(events.at(-1)?.detail).toEqual({
      key: 'draft-2',
      agentId: 'reviewer',
    });
  });

  it('calls PATCH APIs for a persisted empty session when updating project or agent', async () => {
    const manager = new SessionManager();
    mocks.patchSessionProject.mockResolvedValue({ key: 'persisted-1', projectId: 'proj-2' });
    mocks.patchSessionAgent.mockResolvedValue({ key: 'persisted-1', agentId: 'reviewer' });
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        payload: {
          model: 'openai/gpt-5',
          thinkingLevel: 'low',
          configVersion: 2,
          fixedModel: true,
          activityDetail: { default: 'on', override: null, effective: 'on', source: 'default' },
          effectiveWorkspacePath: '/workspace',
          workingDirectoryLocked: false,
          workspaceSource: 'agent_default_root',
          userContextMode: 'enabled',
        },
      }),
    });

    const project = { id: 'proj-2', name: 'Notes Project' } as Project;
    const projectResult = await manager.updateEmptySessionProject('persisted-1', project);
    expect(projectResult.kind).toBe('persisted');
    expect(mocks.patchSessionProject).toHaveBeenCalledWith('persisted-1', 'proj-2', project);

    const agentResult = await manager.updateEmptySessionAgent('persisted-1', 'reviewer');
    expect(agentResult.kind).toBe('persisted');
    expect(mocks.patchSessionAgent).toHaveBeenCalledWith('persisted-1', 'reviewer');
    expect(agentResult.config.model).toBe('openai/gpt-5');
  });

  it('heals a built-in draft with a leaked external model id and ignores stale cross-agent draft patches', async () => {
    const manager = new SessionManager();
    mocks.drafts.set('draft-3', {
      conversationId: 'draft-3',
      createdAt: '2026-12-16T00:00:00.000Z',
      creation: {
        agentId: 'reviewer',
        projectId: null,
        execution: null,
        temporary: false,
        model: 'gemini-4-neon',
        thinkingLevel: 'medium',
      },
    });

    const healed = await manager.loadSessionAgentConfig('draft-3');
    expect(healed.model).toBe('openai/gpt-5');
    expect(mocks.drafts.get('draft-3').creation.model).toBe('openai/gpt-5');

    const ignored = await manager.patchSessionAgentConfig('draft-3', {
      model: 'gemini-4-neon',
      expectedAgentId: 'antigravity',
    });
    expect(ignored.model).toBe('openai/gpt-5');
    expect(mocks.drafts.get('draft-3').creation.model).toBe('openai/gpt-5');
  });
});
