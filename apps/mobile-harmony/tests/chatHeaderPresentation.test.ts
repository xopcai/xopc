import { describe, expect, it } from 'vitest';
import {
  chatContextStrip,
  chatHeaderIdentity,
  chatModelSubtitle,
  chatModelSubtitleParts,
  shortModelName,
  shouldShowRuntimeBadge,
} from '../entry/src/main/ets/common/chatHeaderPresentation.ets';

describe('chat header presentation (Plan A)', () => {
  it('formats model subtitle with thinking effort and fast mode', () => {
    expect(chatModelSubtitle('Claude Sonnet 4.5', 'levels', 'high', true, 'zh')).toBe('Claude Sonnet 4.5 · 高 ⚡');
    expect(chatModelSubtitle('GPT-5', 'levels', 'off', false, 'en')).toBe('GPT-5');
    expect(chatModelSubtitle('GPT-5', 'toggle', 'medium', false, 'en')).toBe('GPT-5 · Med');
    expect(chatModelSubtitle('', 'levels', 'high', true, 'zh')).toBe('');
  });

  it('omits context strip for casual chats and surfaces project, task, delegated tasks, and worktree', () => {
    expect(chatContextStrip(undefined, '', 'zh')).toBeUndefined();
    expect(
      chatContextStrip(
        {
          conversationId: 'c1',
          work: {},
          sources: [],
          sourcesHasMore: false,
          environment: { kind: 'local_checkout', rootPath: '/tmp', available: true, branch: 'main' },
          unavailableSections: [],
        },
        '',
        'zh',
      ),
    ).toBeUndefined();

    const projectTask = chatContextStrip(
      {
        conversationId: 'c2',
        work: {
          project: { id: 'p1', title: 'xopc' },
          task: { id: 't1', title: '优化顶栏', phase: 'review' },
        },
        sources: [],
        sourcesHasMore: false,
        environment: { kind: 'managed_worktree', rootPath: '/tmp', available: true, branch: 'feat/header' },
        unavailableSections: [],
      },
      '',
      'zh',
    );
    expect(projectTask).toEqual({
      hasProject: true,
      projectTitle: 'xopc',
      taskText: '优化顶栏 · 待验收',
      environmentTag: '',
      needsAttention: true,
      isTaskActive: false,
      summaryText: 'xopc · 优化顶栏 · 待验收',
    });

    const delegated = chatContextStrip(
      {
        conversationId: 'c3',
        work: {
          project: { id: 'p1', title: 'xopc' },
          delegatedTaskCount: 2,
          delegatedTasks: [
            { id: 't1', title: 'A', phase: 'active', runStatus: 'running' },
            { id: 't2', title: 'B', phase: 'review' },
          ],
        },
        sources: [],
        sourcesHasMore: false,
        unavailableSections: [],
      },
      '',
      'zh',
    );
    expect(delegated?.taskText).toBe('2 项任务 · 1 待处理');
    expect(delegated?.needsAttention).toBe(true);
    expect(delegated?.isTaskActive).toBe(true);

    const worktree = chatContextStrip(
      {
        conversationId: 'c4',
        work: { project: { id: 'p1', title: 'xopc' } },
        sources: [],
        sourcesHasMore: false,
        environment: { kind: 'managed_worktree', rootPath: '/tmp', available: true, branch: 'feat/mobile' },
        unavailableSections: [],
      },
      '',
      'en',
    );
    expect(worktree?.environmentTag).toBe('Worktree · feat/mobile');
    expect(worktree?.summaryText).toBe('xopc · Worktree · feat/mobile');
  });

  it('deduplicates runtime badge when already present in agent name', () => {
    expect(shouldShowRuntimeBadge('Claude Code', 'Claude')).toBe(false);
    expect(shouldShowRuntimeBadge('前端专家', 'Claude')).toBe(true);
    expect(shouldShowRuntimeBadge('主助理', '')).toBe(false);
  });

  it('shortens model names for the compact ordinary chat header', () => {
    expect(shortModelName('Claude Sonnet 4.6')).toBe('Sonnet 4.6');
    expect(shortModelName('Claude Opus 4.5 (20250514)')).toBe('Opus 4.5');
    expect(shortModelName('Claude 3.7 Sonnet (Thinking)')).toBe('Sonnet 3.7');
    expect(shortModelName('Anthropic: Claude Sonnet 4.5')).toBe('Sonnet 4.5');
    expect(shortModelName('anthropic/claude-sonnet-4-6-20260514')).toBe('sonnet-4-6');
    expect(shortModelName('openrouter/anthropic/claude-3.5-sonnet:free')).toBe('sonnet-3.5');
    expect(shortModelName('GPT-5.4')).toBe('GPT-5.4');
    expect(shortModelName('OpenAI GPT-5.4 Mini (Preview)')).toBe('GPT-5.4 Mini');
    expect(shortModelName('openai/gpt-5.4-2025-04-14')).toBe('gpt-5.4');
    expect(shortModelName('Google Gemini 2.5 Pro Preview')).toBe('Gemini 2.5 Pro');
    expect(shortModelName('google/gemini-2.5-pro-preview-06-05')).toBe('gemini-2.5-pro');
    expect(shortModelName('xAI Grok 4')).toBe('Grok 4');
    expect(shortModelName('MiniMax M2.5')).toBe('MiniMax M2.5');
    expect(shortModelName('标准')).toBe('标准');
    expect(shortModelName('Standard')).toBe('Standard');
    expect(shortModelName('   ')).toBe('');
  });

  it('splits model subtitle parts and resolves ordinary chat header identity with title and model subtitle', () => {
    const parts = chatModelSubtitleParts('Claude Sonnet 4.6', 'levels', 'medium', true, 'zh');
    expect(parts).toEqual({ name: 'Claude Sonnet 4.6', suffix: '· 中 ⚡', fullText: 'Claude Sonnet 4.6 · 中 ⚡' });

    const fastOnly = chatModelSubtitleParts('GPT-5.4', 'levels', 'off', true, 'zh');
    expect(fastOnly).toEqual({ name: 'GPT-5.4', suffix: '⚡', fullText: 'GPT-5.4 ⚡' });

    const defaultTitled = chatHeaderIdentity('重构移动端导航方案', false, 'main', 'main', '主助理', '', parts, 'zh');
    expect(defaultTitled.primaryText).toBe('重构移动端导航方案');
    expect(defaultTitled.secondaryText).toBe('Sonnet 4.6 · 中 ⚡');
    expect(defaultTitled.modelName).toBe('Sonnet 4.6');
    expect(defaultTitled.accessibilitySummary).toBe('重构移动端导航方案，Sonnet 4.6 · 中 ⚡');

    const expertTitled = chatHeaderIdentity('重构移动端导航方案', false, 'architect', 'main', '架构专家', 'Claude', parts, 'zh');
    expect(expertTitled.primaryText).toBe('重构移动端导航方案');
    expect(expertTitled.secondaryText).toBe('架构专家 · Sonnet 4.6 · 中 ⚡');
    expect(expertTitled.modelName).toBe('Sonnet 4.6');
    expect(expertTitled.accessibilitySummary).toBe('重构移动端导航方案，架构专家 · Sonnet 4.6 · 中 ⚡');

    const draft = chatHeaderIdentity('新对话', true, 'architect', 'main', '架构专家', 'Claude', parts, 'zh');
    expect(draft.primaryText).toBe('架构专家');
    expect(draft.secondaryText).toBe('Sonnet 4.6 · 中 ⚡');
    expect(draft.modelName).toBe('Sonnet 4.6');
    expect(draft.accessibilitySummary).toBe('架构专家，Sonnet 4.6 · 中 ⚡');

    const fallbackZh = chatHeaderIdentity('', true, 'main', 'main', '主助理', '', undefined, 'zh');
    expect(fallbackZh.primaryText).toBe('新对话');
    expect(fallbackZh.secondaryText).toBe('默认模型');
    expect(fallbackZh.modelName).toBe('');

    const fallbackEn = chatHeaderIdentity('', true, 'main', 'main', 'Main', '', undefined, 'en');
    expect(fallbackEn.primaryText).toBe('New chat');
    expect(fallbackEn.secondaryText).toBe('Default model');
    expect(fallbackEn.modelName).toBe('');
  });
});
