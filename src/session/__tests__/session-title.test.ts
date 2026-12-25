import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { completeMock, resolveModelMock } = vi.hoisted(() => ({
  completeMock: vi.fn(),
  resolveModelMock: vi.fn((ref: string) => ({
    provider: ref.split('/')[0] ?? 'openai',
    id: ref.split('/')[1] ?? ref,
    reasoning: ref.includes('reasoner'),
    api: 'openai-completions',
    baseUrl: 'https://example.invalid',
    input: ['text'],
    contextWindow: 128_000,
    maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  })),
}));

vi.mock('../../providers/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../providers/index.js')>();
  return {
    ...actual,
    resolveModel: resolveModelMock,
  };
});

vi.mock('../../providers/model-call.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../providers/model-call.js')>();
  return {
    ...actual,
    completeWithResolvedCredentials: completeMock,
  };
});

import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import type { SessionStore } from '../store.js';
import {
  fallbackTitleFromMessages,
  generateSessionTitleFromMessages,
  maybeApplyExternalSessionTitle,
  maybeGenerateEarlySessionTitle,
  maybeRefineSessionTitleWithLlm,
  maybeSetProvisionalSessionTitle,
  provisionalTitleFromUserText,
  sanitizeGeneratedSessionTitle,
  shouldAutoTitleConversationId,
  shouldRefineSessionTitleWithLlm,
} from '../session-title.ts';

function makeFakeSessionStore(initial?: {
  name?: string;
  customData?: Record<string, unknown>;
  messages?: AgentMessage[];
}) {
  let meta: { name?: string; customData?: Record<string, unknown> } = {
    ...(initial?.name !== undefined ? { name: initial.name } : {}),
    ...(initial?.customData !== undefined ? { customData: { ...initial.customData } } : {}),
  };
  const messages = initial?.messages ?? [];

  const store = {
    getMetadata: vi.fn(async () => ({ ...meta, customData: meta.customData ? { ...meta.customData } : undefined })),
    updateMetadata: vi.fn(async (_id: string, patch: { name?: string; customData?: Record<string, unknown> }) => {
      meta = {
        ...meta,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.customData !== undefined ? { customData: { ...patch.customData } } : {}),
      };
    }),
    load: vi.fn(async () => messages),
    saveMessages: vi.fn(async () => {}),
    setMeta(next: { name?: string; customData?: Record<string, unknown> }) {
      meta = { ...next };
    },
    currentMeta() {
      return meta;
    },
  };
  return store;
}

beforeEach(() => {
  completeMock.mockReset();
  resolveModelMock.mockClear();
});

describe('shouldAutoTitleConversationId', () => {
  it('titles channel conversations but not scheduled or heartbeat conversations', () => {
    for (const sourceChannel of ['webchat', 'telegram', 'weixin']) {
      expect(shouldAutoTitleConversationId(createConversation({ agentId: 'main', sourceChannel }).key)).toBe(true);
    }
    for (const sessionType of ['cron', 'heartbeat'] as const) {
      expect(shouldAutoTitleConversationId(createConversation({ agentId: 'main', sessionType, sourceChannel: sessionType }).key)).toBe(false);
    }
  });

  it('rejects empty key', () => {
    expect(shouldAutoTitleConversationId('')).toBe(false);
    expect(shouldAutoTitleConversationId('   ')).toBe(false);
  });
});

describe('provisionalTitleFromUserText', () => {
  it('uses first line and strips envelope timestamp', () => {
    expect(provisionalTitleFromUserText('[2026-01-15 10:00 UTC] 你好')).toBe('你好');
  });

  it('ignores injected profile context before deriving the title', () => {
    expect(provisionalTitleFromUserText(
      '<user-profile>\nPreferred name: micjoyce\n</user-profile>\n\n[2026-08-30 13:54 GMT+8] 看下note 内容',
    )).toBe('看下note 内容');
  });

  it('uses skill arguments instead of the expanded skill header', () => {
    expect(
      provisionalTitleFromUserText(
        [
          '',
          '## Skill: hatch-pet',
          '',
          'Create animated pets.',
          '',
          '# Hatch Pet',
          '',
          'Use this skill when making sprite sheets.',
          '',
          '**Arguments**: 生成一个蓝色机器人宠物',
        ].join('\n'),
      ),
    ).toBe('生成一个蓝色机器人宠物');
  });

  it('falls back to the skill name when an expanded skill has no arguments', () => {
    expect(
      provisionalTitleFromUserText(
        ['## Skill: hatch-pet', '', 'Create animated pets.', '', '# Hatch Pet'].join('\n'),
      ),
    ).toBe('hatch-pet');
  });

  it('uses raw skill command arguments when the skill was not expanded', () => {
    expect(provisionalTitleFromUserText('/skill:hatch-pet 做一个水晶风格宠物')).toBe(
      '做一个水晶风格宠物',
    );
  });

  it('humanizes slash commands and GitHub PR URLs for concise external agent titles', () => {
    expect(
      provisionalTitleFromUserText(
        '/today-cloud-code-review https://github.com/todayai-labs/today-cloud/pull/13841',
      ),
    ).toBe('Code review: today-cloud PR #13841');
  });

  it('returns null for blank input', () => {
    expect(provisionalTitleFromUserText('   ')).toBeNull();
  });
});

describe('shouldRefineSessionTitleWithLlm', () => {
  it('allows unnamed sessions, provisional titles, and early LLM titles', () => {
    expect(shouldRefineSessionTitleWithLlm({})).toBe(true);
    expect(shouldRefineSessionTitleWithLlm({ name: 'Hi', customData: { titleSource: 'provisional' } })).toBe(
      true,
    );
    expect(shouldRefineSessionTitleWithLlm({ name: 'Review PR #13841', customData: { titleSource: 'llm_early' } })).toBe(
      true,
    );
  });

  it('skips user-locked, clean external, and finalized titles (including legacy named rows without titleSource)', () => {
    expect(shouldRefineSessionTitleWithLlm({ name: 'Locked', customData: { titleSource: 'user' } })).toBe(
      false,
    );
    expect(shouldRefineSessionTitleWithLlm({ name: 'Refined', customData: { titleSource: 'llm' } })).toBe(
      false,
    );
    expect(shouldRefineSessionTitleWithLlm({ name: 'Refactor auth flow', customData: { titleSource: 'external' } })).toBe(
      false,
    );
    expect(shouldRefineSessionTitleWithLlm({ name: 'Legacy title' })).toBe(false);
  });

  it('allows refining raw unrefined external titles and broken reasoning-tag LLM titles', () => {
    expect(
      shouldRefineSessionTitleWithLlm({ name: '<think>', customData: { titleSource: 'llm' } }),
    ).toBe(true);
    expect(
      shouldRefineSessionTitleWithLlm({
        name: '/today-cloud-code-review https://github.com/org/repo/pull/1',
        customData: { titleSource: 'external' },
      }),
    ).toBe(true);
  });
});

describe('sanitizeGeneratedSessionTitle', () => {
  it('removes a complete leading think block', () => {
    expect(
      sanitizeGeneratedSessionTitle('<think>\nI should summarize this chat.\n</think>\n修复会话标题'),
    ).toBe('修复会话标题');
  });

  it('removes consecutive reasoning blocks and title quotes', () => {
    expect(
      sanitizeGeneratedSessionTitle(
        '<analysis>Inspect the request</analysis>\n<reasoning>Choose a title</reasoning>\n"Session title fix"',
      ),
    ).toBe('Session title fix');
  });

  it('rejects unclosed or tag-only reasoning output', () => {
    expect(sanitizeGeneratedSessionTitle('<think>')).toBe('');
    expect(sanitizeGeneratedSessionTitle('<think>\nStill reasoning')).toBe('');
    expect(sanitizeGeneratedSessionTitle('</think>')).toBe('');
  });
});

describe('fallbackTitleFromMessages', () => {
  it('ignores leading envelope timestamp on first user message', () => {
    const title = fallbackTitleFromMessages([
      {
        role: 'user',
        content: [{ type: 'text', text: '[2026-01-15 10:00 UTC] 你好' }],
      },
    ]);
    expect(title).toBe('你好');
  });

  it('uses expanded skill arguments for user-message fallback titles', () => {
    const title = fallbackTitleFromMessages([
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: [
              '## Skill: hatch-pet',
              '',
              'Create animated pets.',
              '',
              '**Arguments**: make a tiny space rover pet',
            ].join('\n'),
          },
        ],
      },
    ]);
    expect(title).toBe('make a tiny space rover pet');
  });

  it('upgrades opaque slash-command + PR URL prompts using a concrete assistant heading when LLM is unavailable', () => {
    const title = fallbackTitleFromMessages([
      {
        role: 'user',
        content: [{ type: 'text', text: '/today-cloud-code-review https://github.com/todayai-labs/today-cloud/pull/13841' }],
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: '## PR #13841 沙箱调度代码评审\n\n本次改动主要涉及 sandbox-scheduler...' }],
      } as AgentMessage,
    ]);
    expect(title).toBe('PR #13841 沙箱调度代码评审');
  });

  it('ignores generic assistant headings and keeps the readable formatted command title', () => {
    const title = fallbackTitleFromMessages([
      {
        role: 'user',
        content: [{ type: 'text', text: '/today-cloud-code-review https://github.com/todayai-labs/today-cloud/pull/13841' }],
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: '## 代码评审\n\n细节如下...' }],
      } as AgentMessage,
    ]);
    expect(title).toBe('Code review: today-cloud PR #13841');
  });
});

describe('LLM title generation lifecycle (early + post-turn + external)', () => {
  it('generates early title for opaque external prompt as llm_early, then refines to llm after turn completes', async () => {
    const conv = createConversation({ agentId: 'main', sourceChannel: 'webchat' }).key;
    const store = makeFakeSessionStore({
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: '/today-cloud-code-review https://github.com/todayai-labs/today-cloud/pull/13841' }],
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: '本次 PR #13841 重构了 sandbox-scheduler 的并发调度逻辑。' }],
        } as AgentMessage,
      ],
    });
    const updates: string[] = [];

    await maybeSetProvisionalSessionTitle(
      store as unknown as SessionStore,
      conv,
      '/today-cloud-code-review https://github.com/todayai-labs/today-cloud/pull/13841',
      (_id, name) => { updates.push(name); },
    );
    expect(store.currentMeta()).toEqual({
      name: 'Code review: today-cloud PR #13841',
      customData: { titleSource: 'provisional' },
    });

    completeMock.mockResolvedValueOnce({
      role: 'assistant',
      content: [{ type: 'text', text: 'Review today-cloud PR #13841' }],
      stopReason: 'stop',
    });
    await maybeGenerateEarlySessionTitle(
      store as unknown as SessionStore,
      conv,
      '/today-cloud-code-review https://github.com/todayai-labs/today-cloud/pull/13841',
      ['openai/gpt-4o-mini'],
      (_id, name) => { updates.push(name); },
    );
    expect(store.currentMeta()).toEqual({
      name: 'Review today-cloud PR #13841',
      customData: { titleSource: 'llm_early' },
    });

    completeMock.mockResolvedValueOnce({
      role: 'assistant',
      content: [{ type: 'text', text: 'PR #13841 沙箱调度评审' }],
      stopReason: 'stop',
    });
    await maybeRefineSessionTitleWithLlm(
      store as unknown as SessionStore,
      conv,
      ['openai/gpt-4o-mini'],
      (_id, name) => { updates.push(name); },
    );
    expect(store.currentMeta()).toEqual({
      name: 'PR #13841 沙箱调度评审',
      customData: { titleSource: 'llm' },
    });
    expect(updates).toEqual([
      'Code review: today-cloud PR #13841',
      'Review today-cloud PR #13841',
      'PR #13841 沙箱调度评审',
    ]);
  });

  it('finalizes early LLM title immediately as llm for self-contained user prompts', async () => {
    const conv = createConversation({ agentId: 'main', sourceChannel: 'webchat' }).key;
    const store = makeFakeSessionStore({
      name: '帮我修复登录页面验证码倒计时不重置的问题',
      customData: { titleSource: 'provisional' },
    });

    completeMock.mockResolvedValueOnce({
      role: 'assistant',
      content: [{ type: 'text', text: '修复登录验证码倒计时重置' }],
      stopReason: 'stop',
    });
    await maybeGenerateEarlySessionTitle(
      store as unknown as SessionStore,
      conv,
      '帮我修复登录页面验证码倒计时不重置的问题',
      ['openai/gpt-4o-mini'],
    );
    expect(store.currentMeta()).toEqual({
      name: '修复登录验证码倒计时重置',
      customData: { titleSource: 'llm' },
    });
    expect(shouldRefineSessionTitleWithLlm(store.currentMeta())).toBe(false);
  });

  it('falls back across model candidates and adapts maxTokens/temperature for reasoning models', async () => {
    completeMock
      .mockRejectedValueOnce(new Error('No API key for provider: anthropic'))
      .mockResolvedValueOnce({
        role: 'assistant',
        content: [{ type: 'text', text: '<think>summarize</think>\nPR #13841 沙箱调度测试' }],
        stopReason: 'stop',
      });

    const title = await generateSessionTitleFromMessages(
      ['anthropic/claude-haiku', 'deepseek/deepseek-reasoner'],
      [
        {
          role: 'user',
          content: [{ type: 'text', text: '/today-cloud-code-review https://github.com/todayai-labs/today-cloud/pull/13841' }],
        },
        {
          role: 'assistant',
          content: [
            {
              type: 'toolCall',
              id: 'call-1',
              name: 'exec_command',
              arguments: { command: 'go test -C /tmp/review-pr-13841/services/sandbox-scheduler' },
            },
          ],
        } as unknown as AgentMessage,
      ],
    );

    expect(title).toBe('PR #13841 沙箱调度测试');
    expect(completeMock).toHaveBeenCalledTimes(2);
    const secondCallOpts = completeMock.mock.calls[1]?.[2] as Record<string, unknown>;
    expect(secondCallOpts.maxTokens).toBe(512);
    expect(secondCallOpts).not.toHaveProperty('temperature');
    const secondPrompt = String(completeMock.mock.calls[1]?.[1]?.messages?.[0]?.content ?? '');
    expect(secondPrompt).toContain('Tool activity:');
    expect(secondPrompt).toContain('sandbox-scheduler');
  });

  it('keeps titleSource provisional instead of llm when LLM fails and fallback title is used', async () => {
    const conv = createConversation({ agentId: 'main', sourceChannel: 'webchat' }).key;
    const store = makeFakeSessionStore({
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: '/today-cloud-code-review https://github.com/todayai-labs/today-cloud/pull/13841' }],
        },
      ],
    });
    completeMock.mockRejectedValueOnce(new Error('network timeout'));

    await maybeRefineSessionTitleWithLlm(
      store as unknown as SessionStore,
      conv,
      ['openai/gpt-4o-mini'],
    );
    expect(store.currentMeta()).toEqual({
      name: 'Code review: today-cloud PR #13841',
      customData: { titleSource: 'provisional' },
    });
  });

  it('humanizes raw external runtime titles and prevents overwriting user-locked or finalized LLM titles', async () => {
    const conv = createConversation({ agentId: 'main', sourceChannel: 'webchat' }).key;
    const store = makeFakeSessionStore({
      name: 'Code review: today-cloud PR #13841',
      customData: { titleSource: 'provisional' },
    });

    await maybeApplyExternalSessionTitle(
      store as unknown as SessionStore,
      conv,
      '/today-cloud-code-review https://github.com/todayai-labs/today-cloud/pull/13841',
    );
    expect(store.currentMeta()).toEqual({
      name: 'Code review: today-cloud PR #13841',
      customData: { titleSource: 'provisional' },
    });

    await maybeApplyExternalSessionTitle(
      store as unknown as SessionStore,
      conv,
      'Refactor sandbox scheduler',
    );
    expect(store.currentMeta()).toEqual({
      name: 'Refactor sandbox scheduler',
      customData: { titleSource: 'external' },
    });

    // User rename locks the title permanently
    store.setMeta({ name: 'My Custom Title', customData: { titleSource: 'user' } });
    await maybeApplyExternalSessionTitle(
      store as unknown as SessionStore,
      conv,
      'Another external title',
    );
    expect(store.currentMeta().name).toBe('My Custom Title');
  });
});
