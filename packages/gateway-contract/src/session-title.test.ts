import { describe, expect, it } from 'vitest';

import {
  formatReadableProvisionalTitle,
  isOpaquePromptForTitle,
  isRawUnrefinedTitle,
  sanitizeGeneratedSessionTitle,
  sanitizeSessionTitle,
  sessionTitleDisplayWidth,
  shouldGenerateEarlySessionTitle,
  truncateSessionTitle,
} from './session-title.js';

describe('formatReadableProvisionalTitle', () => {
  it('formats slash command + GitHub PR URL cleanly and deduplicates repo tokens', () => {
    expect(
      formatReadableProvisionalTitle(
        '/today-cloud-code-review https://github.com/todayai-labs/today-cloud/pull/13841',
      ),
    ).toBe('Code review: today-cloud PR #13841');
  });

  it('humanizes GitHub issues, commits, and GitLab merge requests', () => {
    expect(
      formatReadableProvisionalTitle('/fix-bug https://github.com/acme/web/issues/42'),
    ).toBe('Fix bug: web Issue #42');
    expect(
      formatReadableProvisionalTitle('Check https://github.com/acme/web/commit/1234567890abcdef'),
    ).toBe('Check web 1234567');
    expect(
      formatReadableProvisionalTitle('/review https://gitlab.com/team/core/-/merge_requests/99'),
    ).toBe('Review: core MR !99');
  });

  it('compacts verbose absolute file paths in user messages', () => {
    expect(
      formatReadableProvisionalTitle('检查 /Users/alice/dev/xopc/src/session/session-title.ts 的问题'),
    ).toBe('检查 session-title.ts 的问题');
  });

  it('preserves /skill:<name> and expanded skill block behavior', () => {
    expect(formatReadableProvisionalTitle('/skill:hatch-pet 做一个水晶风格宠物')).toBe(
      '做一个水晶风格宠物',
    );
    expect(
      formatReadableProvisionalTitle('## Skill: hatch-pet\n\nBody\n\n**Arguments**: 生成蓝色宠物'),
    ).toBe('生成蓝色宠物');
    expect(formatReadableProvisionalTitle('## Skill: hatch-pet\n\nBody')).toBe('hatch-pet');
  });

  it('strips @xopc-ref context tokens from UserTurnDocument strings', () => {
    expect(
      formatReadableProvisionalTitle('帮我总结 @xopc-ref:doc_123 这份文档'),
    ).toBe('帮我总结 这份文档');
  });

  it('truncates long titles concisely by display width without splitting ASCII words', () => {
    const longEn = formatReadableProvisionalTitle(
      'Refactor the authentication middleware architecture across all gateway endpoints',
    );
    expect(longEn).toBeTruthy();
    expect(sessionTitleDisplayWidth(longEn!)).toBeLessThanOrEqual(44);
    expect(longEn!.endsWith('…')).toBe(true);

    const longZh = formatReadableProvisionalTitle(
      '帮我看一下我们现在的会话标题是怎么生成的并且尽可能全面优化所有外部和内部执行场景下的可读性',
    );
    expect(longZh).toBeTruthy();
    expect(sessionTitleDisplayWidth(longZh!)).toBeLessThanOrEqual(44);
    expect(longZh!.endsWith('…')).toBe(true);
  });
});

describe('sanitizeGeneratedSessionTitle & sanitizeSessionTitle', () => {
  it('strips LLM prefixes, markdown, quotes, and trailing punctuation', () => {
    expect(sanitizeGeneratedSessionTitle('Title: **Review today-cloud PR #13841**.')).toBe(
      'Review today-cloud PR #13841',
    );
    expect(sanitizeGeneratedSessionTitle('标题：「PR #13841 沙箱调度评审」。')).toBe(
      'PR #13841 沙箱调度评审',
    );
    expect(sanitizeGeneratedSessionTitle('会话标题：《修复登录超时问题》！')).toBe(
      '修复登录超时问题',
    );
  });

  it('strips leading reasoning tags and rejects unclosed tags', () => {
    expect(sanitizeGeneratedSessionTitle('<think>reasoning</think>\n优化会话标题')).toBe(
      '优化会话标题',
    );
    expect(sanitizeGeneratedSessionTitle('<think>unclosed')).toBe('');
  });

  it('keeps short titles unchanged', () => {
    expect(sanitizeSessionTitle('修复 WebSocket 重连')).toBe('修复 WebSocket 重连');
    expect(truncateSessionTitle('Short title', 44)).toBe('Short title');
  });
});

describe('early & opaque prompt heuristics', () => {
  it('skips trivial greetings for early LLM titling but triggers for slash commands and real requests', () => {
    expect(shouldGenerateEarlySessionTitle('你好')).toBe(false);
    expect(shouldGenerateEarlySessionTitle('hi')).toBe(false);
    expect(shouldGenerateEarlySessionTitle('继续')).toBe(false);
    expect(
      shouldGenerateEarlySessionTitle(
        '/today-cloud-code-review https://github.com/todayai-labs/today-cloud/pull/13841',
      ),
    ).toBe(true);
    expect(shouldGenerateEarlySessionTitle('帮我排查登录接口 500 报错的问题')).toBe(true);
  });

  it('marks slash command + URL prompts as opaque so post-turn refinement can enrich them', () => {
    expect(
      isOpaquePromptForTitle(
        '/today-cloud-code-review https://github.com/todayai-labs/today-cloud/pull/13841',
      ),
    ).toBe(true);
    expect(isOpaquePromptForTitle('https://github.com/todayai-labs/today-cloud/pull/13841')).toBe(
      true,
    );
    expect(isOpaquePromptForTitle('帮我修复登录页面验证码倒计时不重置的问题')).toBe(false);
  });

  it('detects raw unrefined titles', () => {
    expect(isRawUnrefinedTitle('/today-cloud-code-review https://github.com/org/repo/pull/1')).toBe(
      true,
    );
    expect(isRawUnrefinedTitle('https://github.com/org/repo/pull/1')).toBe(true);
    expect(isRawUnrefinedTitle('Refactor auth flow')).toBe(false);
    expect(isRawUnrefinedTitle('PR #13841 代码评审')).toBe(false);
  });
});
