// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest';

import {
  buildProjectBriefDraft,
  buildUserProfileBriefPrompt,
  buildWorkspaceBriefPrompt,
  extractWelcomeReadinessResponse,
  loadDismissedWelcomeIdeaKeys,
  persistDismissedWelcomeIdeaKey,
  selectWelcomeIdeas,
  WORKSPACE_BRIEF_SKILL_NAME,
  type WelcomeConfigReadiness,
} from '@/features/chat/welcome/welcome-ideas';

function makeReadiness(overrides: Partial<WelcomeConfigReadiness> = {}): WelcomeConfigReadiness {
  return {
    loaded: true,
    hasConnectedTools: false,
    hasChannels: false,
    hasWebSearch: false,
    hasVoice: false,
    hasBrowser: false,
    hasCustomSkills: false,
    hasAutomations: false,
    hasNotes: false,
    hasLocalApps: false,
    hasProjects: false,
    agentCount: 1,
    ...overrides,
  };
}

describe('welcome-ideas', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('extracts authoritative readiness including profile and recent project from /api/chat/welcome-readiness payload', () => {
    const readiness = extractWelcomeReadinessResponse({
      ok: true,
      payload: {
        hasWebSearch: true,
        hasConnectedTools: true,
        hasChannels: true,
        hasVoice: false,
        hasBrowser: true,
        hasCustomSkills: true,
        hasAutomations: true,
        hasNotes: false,
        hasLocalApps: false,
        hasProjects: true,
        hasUserProfile: true,
        recentProject: { id: 'proj-1', name: 'xopc' },
        agentCount: 2,
      },
    });

    expect(readiness).toEqual({
      loaded: true,
      hasWebSearch: true,
      hasConnectedTools: true,
      hasChannels: true,
      hasVoice: false,
      hasBrowser: true,
      hasCustomSkills: true,
      hasAutomations: true,
      hasNotes: false,
      hasLocalApps: false,
      hasProjects: true,
      hasUserProfile: true,
      recentProject: { id: 'proj-1', name: 'xopc' },
      agentCount: 2,
    });
  });

  it('does not guess unverified setup recommendations before readiness loads', () => {
    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'chat',
    });

    expect(items).toHaveLength(3);
    expect(items.every((item) => item.category === 'capability')).toBe(true);
    expect(items.some((item) => item.id.startsWith('setup:'))).toBe(false);
  });

  it('focuses cold-start users without a user profile on building memory understanding first', () => {
    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'chat',
      canPickWorkspace: true,
      readiness: makeReadiness({ hasUserProfile: false }),
    });

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      id: 'context:understand-me',
      dismissKey: 'context:understand-me',
      category: 'context',
      submitMode: 'send',
    });
    expect(items[0].prompt).toContain(`/skill:${WORKSPACE_BRIEF_SKILL_NAME} `);
    expect(items[1]).toMatchObject({
      id: 'context:pick-workspace',
      submitMode: 'pick_workspace',
    });
    expect(items[2].id).toBe('setup:connect-mcp');
  });

  it('prioritizes recent active project and drops generic setup ads for warm users with memory', () => {
    const readiness = makeReadiness({
      hasUserProfile: true,
      hasProjects: true,
      recentProject: { id: 'proj-1', name: 'xopc' },
      hasConnectedTools: false,
      hasChannels: false,
      hasWebSearch: false,
      hasCustomSkills: false,
      hasBrowser: false,
      hasVoice: false,
    });

    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'chat',
      readiness,
    });

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      id: 'context:recent-project:proj-1',
      category: 'context',
      submitMode: 'navigate',
    });
    expect(items[0].navigateTo).toContain('/chat/new?projectId=proj-1');
    expect(items.some((item) => item.category === 'setup')).toBe(false);
  });

  it('still surfaces host-detected external coding runtimes even for warm users', () => {
    const readiness = makeReadiness({
      hasUserProfile: true,
      hasProjects: true,
      recentProject: { id: 'proj-1', name: 'xopc' },
      hasExternalAgents: false,
      detectedExternalRuntimes: ['claude', 'codex'],
    });

    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'home',
      readiness,
    });

    expect(items).toHaveLength(3);
    expect(items[0].id).toBe('context:recent-project:proj-1');
    expect(items[2]).toMatchObject({
      id: 'setup:connect-detected-external-agent',
      category: 'setup',
      icon: 'externalAgent',
      submitMode: 'navigate',
      navigateTo: '/capabilities/agents?tab=external',
    });
    expect(items[2].title).toContain('Claude Code');
    expect(items[2].title).toContain('Codex');
  });

  it('never suggests legacy noisy setup ads (search, skills, browser, voice, customize)', () => {
    const readiness = makeReadiness({
      hasConnectedTools: true,
      hasChannels: true,
      hasWebSearch: false,
      hasCustomSkills: false,
      hasBrowser: false,
      hasVoice: false,
      agentCount: 1,
    });

    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'chat',
      readiness,
    });

    expect(items).toHaveLength(3);
    expect(items.every((item) => item.category === 'capability')).toBe(true);
    expect(items.some((item) => item.id.startsWith('setup:'))).toBe(false);
  });

  it('places an explicit contextual recommendation in slot 1 followed by capability and quiet setup on cold start', () => {
    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'chat',
      readiness: makeReadiness(),
      recommendation: {
        id: 'project-failure',
        title: '解决最近的失败：类型检查失败',
        prompt: '定位并修复类型检查失败',
        reason: 'xopc 项目 · 最近一次失败',
      },
      projectName: 'xopc',
    });

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      id: 'context:project-failure',
      category: 'context',
      subtitle: 'xopc 项目 · 最近一次失败',
      suggestionId: 'project-failure',
      submitMode: 'prefill',
    });
    expect(items[0].dismissKey).toBeUndefined();
    expect(items[1].category).toBe('capability');
    expect(items[2]).toMatchObject({
      id: 'setup:connect-mcp',
      category: 'setup',
      submitMode: 'navigate',
      navigateTo: '/capabilities/connectors',
    });
  });

  it('respects dismissed keys and persists them in localStorage', () => {
    persistDismissedWelcomeIdeaKey('setup:connect-mcp');
    persistDismissedWelcomeIdeaKey('idea:research-note');

    const persisted = loadDismissedWelcomeIdeaKeys();
    expect(persisted).toEqual(['setup:connect-mcp', 'idea:research-note']);

    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'home',
      readiness: makeReadiness(),
      dismissedKeys: new Set(persisted),
    });

    expect(items.map((item) => item.id)).not.toContain('setup:connect-mcp');
    expect(items.map((item) => item.id)).not.toContain('idea:research-note');
    expect(items[2].id).toBe('setup:connect-channel');
    expect(items[2].submitMode).toBe('navigate');
    expect(items[2].navigateTo).toBe('/capabilities/channels');
  });

  it('places pick-workspace quick start in slot 1 when chat can pick a folder without active project or workspace', () => {
    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'chat',
      canPickWorkspace: true,
      readiness: makeReadiness(),
    });

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      id: 'context:pick-workspace',
      dismissKey: 'context:pick-workspace',
      category: 'context',
      icon: 'folder',
      submitMode: 'pick_workspace',
    });
    expect(items[1].category).toBe('capability');
    expect(items[2].category).toBe('setup');
  });

  it('uses workspace-brief skill prompt when an active workspace folder is attached', () => {
    const items = selectWelcomeIdeas({
      language: 'en',
      surface: 'chat',
      workspaceName: 'xopc',
      canPickWorkspace: true,
      useSkillToken: true,
      readiness: makeReadiness(),
    });

    expect(items[0]).toMatchObject({
      id: 'context:workspace-explore:xopc',
      category: 'context',
      icon: 'folder',
      submitMode: 'send',
    });
    expect(items[0].prompt).toContain(`/skill:${WORKSPACE_BRIEF_SKILL_NAME} `);
    expect(items[0].prompt).toContain('"xopc"');
  });

  it('omits /skill token from workspace-brief and user-profile prompts for external runtimes', () => {
    const builtIn = buildWorkspaceBriefPrompt({ folderName: 'demo', language: 'zh', useSkillToken: true });
    const external = buildWorkspaceBriefPrompt({ folderName: 'demo', language: 'zh', useSkillToken: false });
    const profileExternal = buildUserProfileBriefPrompt({ language: 'en', useSkillToken: false });
    const projectBrief = buildProjectBriefDraft({ projectName: 'xopc', workspaceRoot: '/repo', language: 'zh' });

    expect(builtIn.startsWith(`/skill:${WORKSPACE_BRIEF_SKILL_NAME} `)).toBe(true);
    expect(external.startsWith('/skill:')).toBe(false);
    expect(external).toContain('demo');
    expect(profileExternal.startsWith('/skill:')).toBe(false);
    expect(projectBrief).toContain('xopc');
  });

  it('serves 4 cloud-native click-to-send starter cards in cloudMode and excludes local desktop prompts', () => {
    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'chat',
      cloudMode: true,
      canPickWorkspace: true,
      readiness: makeReadiness({ detectedExternalRuntimes: ['claude'] }),
    });

    expect(items).toHaveLength(4);
    expect(items.map((item) => item.id)).toEqual([
      'cloud:day1-concierge',
      'cloud:research-note',
      'cloud:scheduled-brief',
      'cloud:connect-apps',
    ]);
    expect(items.every((item) => item.submitMode === 'send')).toBe(true);
    expect(items.some((item) => item.id.includes('pick-workspace') || item.id.startsWith('setup:'))).toBe(false);
  });
});
