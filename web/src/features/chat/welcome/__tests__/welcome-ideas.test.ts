// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest';

import {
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

  it('extracts authoritative readiness from /api/chat/welcome-readiness payload', () => {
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

  it('never recommends web search setup when web search is already configured (e.g. XOPC Cloud)', () => {
    const readiness = makeReadiness({
      hasConnectedTools: true,
      hasChannels: true,
      hasWebSearch: true,
    });

    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'chat',
      readiness,
    });

    expect(items).toHaveLength(3);
    expect(items.map((item) => item.id)).not.toContain('setup:web-search');
    expect(items[2].id).toBe('setup:discover-skills');
    expect(items[2].submitMode).toBe('navigate');
    expect(items[2].navigateTo).toBe('/capabilities/skills');
  });

  it('prioritizes unexplored capabilities ahead of already-used ones', () => {
    const readiness = makeReadiness({
      hasConnectedTools: true,
      hasChannels: true,
      hasWebSearch: true,
      hasNotes: true,
      hasAutomations: true,
      hasLocalApps: false,
      hasProjects: false,
    });

    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'chat',
      readiness,
    });

    expect(items.map((item) => item.id)).toEqual([
      'idea:interactive-app',
      'idea:start-project',
      'setup:discover-skills',
    ]);
  });

  it('omits setup ideas altogether once every guided setup area is already configured', () => {
    const allReady = makeReadiness({
      hasConnectedTools: true,
      hasChannels: true,
      hasWebSearch: true,
      hasCustomSkills: true,
      hasBrowser: true,
      hasVoice: true,
      agentCount: 2,
    });

    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'home',
      readiness: allReady,
    });

    expect(items).toHaveLength(3);
    expect(items.every((item) => item.category === 'capability')).toBe(true);
  });

  it('places an explicit contextual recommendation in slot 1 followed by capability and setup', () => {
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
    expect(items[2].category).toBe('setup');
    expect(items[2].id).toBe('setup:connect-mcp');
    expect(items[2].submitMode).toBe('navigate');
    expect(items[2].navigateTo).toBe('/capabilities/connectors');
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

  it('prioritizes detected unconnected host external runtimes ahead of generic setup items', () => {
    const readiness = makeReadiness({
      hasExternalAgents: false,
      detectedExternalRuntimes: ['claude', 'codex'],
    });

    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'home',
      readiness,
    });

    expect(items).toHaveLength(3);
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

  it('suggests connecting external coding agents when all earlier setup items are configured and none are connected', () => {
    const readiness = makeReadiness({
      hasConnectedTools: true,
      hasChannels: true,
      hasWebSearch: true,
      hasCustomSkills: true,
      hasBrowser: true,
      hasVoice: true,
      agentCount: 2,
      hasExternalAgents: false,
      detectedExternalRuntimes: [],
    });

    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'chat',
      readiness,
    });

    expect(items[2]).toMatchObject({
      id: 'setup:connect-external-agent',
      category: 'setup',
      icon: 'externalAgent',
      navigateTo: '/capabilities/agents?tab=external',
    });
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

  it('omits /skill token from workspace-brief prompt for external runtimes', () => {
    const builtIn = buildWorkspaceBriefPrompt({ folderName: 'demo', language: 'zh', useSkillToken: true });
    const external = buildWorkspaceBriefPrompt({ folderName: 'demo', language: 'zh', useSkillToken: false });

    expect(builtIn.startsWith(`/skill:${WORKSPACE_BRIEF_SKILL_NAME} `)).toBe(true);
    expect(external.startsWith('/skill:')).toBe(false);
    expect(external).toContain('demo');
  });
});
