import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchChatAgentsMock, fetchAgentRuntimeModelsCachedMock, getChatSkillsCachedMock } = vi.hoisted(() => ({
  fetchChatAgentsMock: vi.fn(),
  fetchAgentRuntimeModelsCachedMock: vi.fn(),
  getChatSkillsCachedMock: vi.fn(),
}));

vi.mock('@/features/chat/agent-selection/chat-agents-api', () => ({
  fetchChatAgents: fetchChatAgentsMock,
}));

vi.mock('@/features/chat/api/registry-api', () => ({
  fetchAgentRuntimeModelsCached: fetchAgentRuntimeModelsCachedMock,
}));

vi.mock('@/features/chat/palette/command-palette-api', () => ({
  getChatSkillsCached: getChatSkillsCachedMock,
}));

import { atMentionProviders, type AtMentionSkillItem } from '@/features/chat/palette/at-mention-api';

describe('@-mention skill provider for external vs built-in agents', () => {
  const skillProvider = atMentionProviders.find((p) => p.kind === 'skill')!;

  beforeEach(() => {
    fetchChatAgentsMock.mockReset();
    fetchAgentRuntimeModelsCachedMock.mockReset();
    getChatSkillsCachedMock.mockReset();
  });

  it('uses external runtime commands with leading /<name> insertText for external agents', async () => {
    fetchChatAgentsMock.mockResolvedValue({
      defaultId: 'main',
      items: [
        { id: 'main', name: 'Main' },
        { id: 'antigravity', name: 'Antigravity', execution: 'agy' },
      ],
    });
    fetchAgentRuntimeModelsCachedMock.mockResolvedValue({
      runtimeKind: 'agy',
      runtimeLabel: 'Antigravity',
      status: 'ready',
      defaultModel: 'gemini-4-neon',
      models: [],
      commands: [
        { name: 'dingtalk-doc', description: 'DingTalk docs skill', source: 'command' },
        { name: 'goal', description: 'Run until finished', source: 'command' },
      ],
    });

    const results = (await skillProvider.search('ding', {
      conversationId: 'conv-1',
      currentAgentId: 'Antigravity',
      language: 'zh',
      selectedContextKeys: new Set(),
      recentPaths: new Set(),
    })) as AtMentionSkillItem[];

    expect(getChatSkillsCachedMock).not.toHaveBeenCalled();
    expect(fetchAgentRuntimeModelsCachedMock).toHaveBeenCalledWith('antigravity');
    expect(results).toEqual([
      {
        id: 'ext-skill:antigravity:dingtalk-doc',
        kind: 'skill',
        name: 'dingtalk-doc',
        description: 'DingTalk docs skill',
        canonicalName: 'dingtalk-doc',
        insertText: '/dingtalk-doc ',
      },
    ]);
  });

  it('keeps built-in xopc skill catalog (without external insertText) for native agents', async () => {
    fetchChatAgentsMock.mockResolvedValue({
      defaultId: 'main',
      items: [{ id: 'main', name: 'Main' }],
    });
    getChatSkillsCachedMock.mockResolvedValue({
      skills: [
        {
          name: 'meeting-note',
          description: 'Summarize meeting notes',
          enabled: true,
          availableForCurrentAgent: true,
          unavailableReason: null,
        },
      ],
    });

    const results = (await skillProvider.search('meeting', {
      conversationId: 'conv-2',
      currentAgentId: 'main',
      language: 'en',
      selectedContextKeys: new Set(),
      recentPaths: new Set(),
    })) as AtMentionSkillItem[];

    expect(fetchAgentRuntimeModelsCachedMock).not.toHaveBeenCalled();
    expect(getChatSkillsCachedMock).toHaveBeenCalledWith('main', 'conv-2');
    expect(results).toEqual([
      {
        id: 'skill:meeting-note',
        kind: 'skill',
        name: 'meeting-note',
        description: 'Summarize meeting notes',
        canonicalName: 'meeting-note',
      },
    ]);
    expect(results[0]?.insertText).toBeUndefined();
  });
});
