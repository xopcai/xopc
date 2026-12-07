// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest';

import {
  extractWelcomeConfigReadiness,
  loadDismissedWelcomeIdeaKeys,
  persistDismissedWelcomeIdeaKey,
  selectWelcomeIdeas,
  type WelcomeConfigReadiness,
} from '@/features/chat/welcome/welcome-ideas';

describe('welcome-ideas', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('extracts capability readiness from /api/config payload', () => {
    const readiness = extractWelcomeConfigReadiness({
      ok: true,
      payload: {
        config: {
          mcp: { servers: { github: { url: 'https://mcp.example.com' } } },
          channels: {
            telegram: { enabled: true, configured: true },
            weixin: { enabled: false, configured: false },
          },
          tools: {
            web: {
              search: {
                providers: [{ type: 'tavily', apiKey: '••••', url: '', disabled: false }],
              },
            },
          },
          tts: { enabled: true },
          agents: { list: [{ id: 'main' }, { id: 'coder' }] },
        },
      },
    });

    expect(readiness).toEqual({
      loaded: true,
      hasMcpServers: true,
      hasChannels: true,
      hasWebSearch: true,
      hasVoice: true,
      agentCount: 2,
    });
  });

  it('selects 2 capability ideas and 1 guided setup idea on an empty chat', () => {
    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'chat',
    });

    expect(items).toHaveLength(3);
    expect(items[0].category).toBe('capability');
    expect(items[0].submitMode).toBe('prefill');
    expect(items[1].category).toBe('capability');
    expect(items[2].category).toBe('setup');
    expect(items[2].submitMode).toBe('send');
    expect(items[2].id).toBe('setup:connect-mcp');
  });

  it('places an explicit contextual recommendation in slot 1 followed by capability and setup', () => {
    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'chat',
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
  });

  it('uses project overview or workspace exploration in slot 1 when chat has scope without blockers', () => {
    const projectItems = selectWelcomeIdeas({
      language: 'en',
      surface: 'chat',
      projectName: 'today-cloud',
    });
    expect(projectItems[0].title).toContain('today-cloud');
    expect(projectItems[0].category).toBe('context');

    const workspaceItems = selectWelcomeIdeas({
      language: 'en',
      surface: 'chat',
      workspaceName: 'today-cloud',
    });
    expect(workspaceItems[0].title).toContain('today-cloud');
    expect(workspaceItems[0].category).toBe('context');
  });

  it('rotates setup recommendations based on config readiness', () => {
    const withMcp: WelcomeConfigReadiness = {
      loaded: true,
      hasMcpServers: true,
      hasChannels: false,
      hasWebSearch: false,
      hasVoice: false,
      agentCount: 1,
    };
    expect(selectWelcomeIdeas({ language: 'zh', surface: 'home', readiness: withMcp })[2].id).toBe(
      'setup:connect-channel',
    );

    const withMcpAndChannel: WelcomeConfigReadiness = {
      ...withMcp,
      hasChannels: true,
    };
    expect(selectWelcomeIdeas({ language: 'zh', surface: 'home', readiness: withMcpAndChannel })[2].id).toBe(
      'setup:web-search',
    );

    const allConfigured: WelcomeConfigReadiness = {
      loaded: true,
      hasMcpServers: true,
      hasChannels: true,
      hasWebSearch: true,
      hasVoice: true,
      agentCount: 2,
    };
    expect(selectWelcomeIdeas({ language: 'zh', surface: 'home', readiness: allConfigured })[2].id).toBe(
      'setup:discover-skills',
    );
  });

  it('respects dismissed keys and persists them in localStorage', () => {
    persistDismissedWelcomeIdeaKey('setup:connect-mcp');
    persistDismissedWelcomeIdeaKey('idea:research-note');

    const persisted = loadDismissedWelcomeIdeaKeys();
    expect(persisted).toEqual(['setup:connect-mcp', 'idea:research-note']);

    const items = selectWelcomeIdeas({
      language: 'zh',
      surface: 'home',
      dismissedKeys: new Set(persisted),
    });

    expect(items.map((item) => item.id)).not.toContain('setup:connect-mcp');
    expect(items.map((item) => item.id)).not.toContain('idea:research-note');
    expect(items[2].id).toBe('setup:connect-channel');
  });
});
