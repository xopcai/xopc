// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/extensions/extension-provider', () => ({ useUiExtensions: () => [] }));

import { MessageBubble } from '../message-bubble';
import { getActivityTiming } from '../activity-timing';
import { findSelfHealedRetryIds, summarizeToolActivity } from '../assistant-activity-groups';
import { summarizeThinkingForHuman } from '../thinking-summary';
import {
  getPersonalAmbientActivityStatus,
  getPublicToolFailureHint,
  getPublicToolTarget,
  redactPublicText,
} from '../tool-public-target';
import { FetchUrlCard, ReadFileCard } from '@/features/chat/tool-results/tool-result-cards';
import { messages } from '@/i18n/messages';
import { useDevViewStore } from '@/stores/dev-view-store';
import { useLocaleStore } from '@/stores/locale-store';
import type { Message } from '../messages.types';

describe('Muse execution readability helpers', () => {
  it('extracts concise, privacy-safe human targets for common tools', () => {
    expect(getPublicToolTarget({ name: 'read_file', input: { path: '/Users/alice/project/src/config/schema.ts' } }))
      .toBe('schema.ts');
    expect(getPublicToolTarget({ name: 'read_file', input: { path: '/Users/alice/project/src/config/index.ts' } }))
      .toBe('config/index.ts');
    expect(getPublicToolTarget({ name: 'web_search', input: { query: 'Meta Muse 2026 agent UX' } }))
      .toBe('Meta Muse 2026 agent UX');
    expect(getPublicToolTarget({ name: 'web_fetch', input: { url: 'https://www.docs.xopc.ai/models/guide?token=secret123' } }))
      .toBe('docs.xopc.ai/models/guide');
    expect(getPublicToolTarget({ name: 'exec_command', input: { command: 'OPENAI_API_KEY=sk-1234567890abcdef pnpm test' } }))
      .toBe('OPENAI_API_KEY=[redacted] pnpm test');
    expect(getPublicToolTarget({ name: 'xopc_use', input: { mode: 'note', command: 'update', title: '周报草稿' } }))
      .toBe('周报草稿');
    expect(redactPublicText('Authorization: Bearer supersecrettoken12345')).toBe('Authorization: Bearer [redacted]');
  });

  it('produces plain-language failure hints without leaking arbitrary raw error text', () => {
    const labels = messages('zh').chat.toolCard;
    expect(getPublicToolFailureHint({
      type: 'tool_use', id: '1', name: 'exec_command', status: 'error', details: { timedOut: true },
    }, 'zh', labels)).toBe('超时');
    expect(getPublicToolFailureHint({
      type: 'tool_use', id: '2', name: 'exec_command', status: 'error', details: { exitCode: 2 },
    }, 'zh', labels)).toBe('退出码 2');
    expect(getPublicToolFailureHint({
      type: 'tool_use', id: '3', name: 'read_file', status: 'error', details: { errorCode: 'EACCES' },
    }, 'zh', labels)).toContain('权限');
    expect(getPublicToolFailureHint({
      type: 'tool_use', id: '4', name: 'exec_command', status: 'error', result: 'PRIVATE_INTERNAL_ERROR',
    }, 'zh', labels)).toBeNull();
  });

  it('maps active Personal tools to casual Muse Layer-1 ambient statuses', () => {
    expect(getPersonalAmbientActivityStatus([
      { type: 'tool_use', id: 's', name: 'web_search', status: 'running', input: { query: 'weather' } },
    ], 'zh')).toEqual({ emoji: '🔍', label: '正在查资料…' });
    expect(getPersonalAmbientActivityStatus([
      { type: 'tool_use', id: 'c', name: 'computer_use', status: 'running' },
    ], 'en')).toEqual({ emoji: '💻', label: 'Working on your computer…' });
    expect(getPersonalAmbientActivityStatus([
      { type: 'tool_use', id: 'done', name: 'web_search', status: 'done' },
    ], 'zh')).toBeNull();
  });
});

describe('Muse 3-layer progressive disclosure UI', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    useLocaleStore.setState({ language: 'zh' });
    useDevViewStore.setState({ showRawToolData: false });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('shows semantic action summary on L0 toggle and flattens settled steps to 1-click L1 with concrete targets', () => {
    const message: Message = {
      role: 'assistant',
      turnId: 'muse-turn',
      runStatus: 'success',
      startedAt: 1000,
      completedAt: 11000,
      content: [
        { type: 'text', text: '先检查相关配置与网页说明。', segmentId: 'n1', presentation: 'narration' },
        { type: 'tool_use', id: 't1', name: 'read_file', status: 'done', input: { path: 'src/config/schema.ts' }, result: 'line1\nline2' },
        { type: 'tool_use', id: 't2', name: 'web_search', status: 'done', input: { query: 'Meta Muse UX' }, activity: { category: 'web', action: 'search', source: 'internet', sensitivity: 'normal', status: 'completed', count: 5 } },
        { type: 'text', text: '这是最终结论。', segmentId: 'ans', presentation: 'answer' },
      ],
    };

    act(() => root.render(
      <MemoryRouter>
        <MessageBubble message={message} isStreaming={false} progress={null} responseFeedbackEnabled={false} />
      </MemoryRouter>,
    ));

    // L0: Top toggle combines semantic action summary + duration (no naked stopwatch).
    const toggle = container.querySelector<HTMLButtonElement>('[data-assistant-process-toggle]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('读取文件');
    expect(toggle.textContent).toContain('找到 5 条结果');
    expect(toggle.textContent).toContain('已用时 10秒');

    // Click once -> directly reveals flat steps with targets (no redundant nested toggle or duplicate summary group).
    act(() => toggle.click());
    expect(container.querySelectorAll('[data-assistant-work-log] button[aria-expanded]')).toHaveLength(0);
    const targets = [...container.querySelectorAll('[data-step-target]')].map((el) => el.textContent);
    expect(targets).toEqual(['schema.ts', 'Meta Muse UX']);

    // Narration has distinct muted process styling, separate from the final answer.
    const narration = container.querySelector('[data-assistant-narration]');
    expect(narration?.textContent).toContain('先检查相关配置与网页说明。');
    expect(narration?.className).toContain('text-fg-muted');
  });

  it('shows Muse Layer-1 ambient status during Personal tool execution while keeping completed chat clean', () => {
    const runningMessage: Message = {
      role: 'assistant',
      content: [
        { type: 'tool_use', id: 'search', name: 'web_search', status: 'running', input: { query: 'flight prices' } },
      ],
    };

    act(() => root.render(
      <MemoryRouter>
        <MessageBubble personal message={runningMessage} isStreaming progress={null} responseFeedbackEnabled={false} />
      </MemoryRouter>,
    ));

    expect(container.querySelectorAll('.xopc-personal-thinking-dots i')).toHaveLength(3);
    expect(container.querySelector('[data-personal-ambient-status]')?.textContent).toContain('正在查资料…');
  });

  it('fixes FetchUrlCard character unit badge and adds Show all toggle for >12 line previews', () => {
    const cardLabels = messages('zh').chat.toolCard;
    const longBody = Array.from({ length: 18 }, (_, i) => `line-${i + 1}`).join('\n');

    act(() => root.render(
      <div>
        <FetchUrlCard
          block={{
            type: 'tool_use',
            id: 'fetch-1',
            name: 'web_fetch',
            status: 'done',
            input: { url: 'https://docs.xopc.ai/guide' },
            result: JSON.stringify({ details: { extractedLength: 2400 }, content: [{ type: 'text', text: longBody }] }),
          }}
          labels={cardLabels}
        />
        <ReadFileCard
          block={{
            type: 'tool_use',
            id: 'read-1',
            name: 'read_file',
            status: 'done',
            input: { path: 'src/index.ts' },
            result: longBody,
          }}
          labels={cardLabels}
        />
      </div>,
    ));

    // FetchUrlCard shows chars badge (2.4k 字), NOT lines badge (2400 行).
    expect(container.textContent).toContain('2.4k 字');
    expect(container.textContent).not.toContain('2400 行');

    // Expanding ReadFileCard shows first 12 lines with a "Show all (18 lines)" button.
    const readDetails = container.querySelectorAll('details')[1];
    act(() => { readDetails.open = true; });
    expect(readDetails.textContent).not.toContain('line-18');
    const expandBtn = [...readDetails.querySelectorAll('button')].find((b) => b.textContent?.includes('展开全部'))!;
    expect(expandBtn).toBeTruthy();
    act(() => expandBtn.click());
    expect(readDetails.textContent).toContain('line-18');
  });

  it('distills long raw CoT into a scannable Muse/Claude summary with one-click expansion and tracks thinking duration', () => {
    const longThinking = [
      '**定位执行过程折叠问题**',
      '首先需要检查 assistant-process-disclosure 和 assistant-steps-block 之间的嵌套关系，确认为什么用户需要点击五次才能看到具体内容。',
      '',
      '**检查脱敏与主谓宾展示**',
      '普通用户模式下工具标题缺少宾语，因此要补充安全的 basename 和域名预览，同时确保不会泄露凭证和内部路径。',
      '',
      '**验证重构后的阅读层次**',
      '最后需要确认中间播报与正式回答在字号与对比度上清晰分离，让用户第一眼看到结论。',
    ].join('\n');

    const summary = summarizeThinkingForHuman(longThinking);
    expect(summary.isLong).toBe(true);
    expect(summary.headline).toBe('定位执行过程折叠问题');
    expect(summary.points).toEqual(['检查脱敏与主谓宾展示', '验证重构后的阅读层次']);

    expect(getActivityTiming([
      { type: 'thinking', text: longThinking, startedAt: 2000, completedAt: 6500 },
    ])).toEqual({ startedAt: 2000, completedAt: 6500, durationMs: 4500 });

    const message: Message = {
      role: 'assistant',
      turnId: 'think-turn',
      runStatus: 'success',
      startedAt: 2000,
      completedAt: 6500,
      content: [
        { type: 'thinking', text: longThinking, streaming: false, startedAt: 2000, completedAt: 6500 },
        { type: 'text', text: '结论如下。', segmentId: 'ans', presentation: 'answer' },
      ],
    };

    act(() => root.render(
      <MemoryRouter>
        <MessageBubble message={message} isStreaming={false} progress={null} responseFeedbackEnabled={false} />
      </MemoryRouter>,
    ));

    const toggle = container.querySelector<HTMLButtonElement>('[data-assistant-process-toggle]')!;
    act(() => toggle.click());

    expect(container.querySelector('[data-thinking-summarized]')).not.toBeNull();
    expect(container.textContent).toContain('定位执行过程折叠问题');
    expect(container.textContent).not.toContain('确认为什么用户需要点击五次');

    const expandThinking = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('展开完整思考'))!;
    expect(expandThinking).toBeTruthy();
    act(() => expandThinking.click());
    expect(container.textContent).toContain('确认为什么用户需要点击五次');
  });

  it('calms self-healed retries and renders update_plan milestone progress clearly', () => {
    const tools = [
      { type: 'tool_use' as const, id: 'cmd-1', name: 'exec_command', status: 'error' as const, input: { command: 'pnpm test' } },
      { type: 'tool_use' as const, id: 'cmd-2', name: 'exec_command', status: 'done' as const, input: { command: 'pnpm test' } },
      {
        type: 'tool_use' as const,
        id: 'plan-1',
        name: 'update_plan',
        status: 'done' as const,
        input: {
          plan: [
            { step: '排查原因', status: 'completed' },
            { step: '实施修改', status: 'in_progress' },
            { step: '运行测试', status: 'pending' },
          ],
        },
      },
    ];

    expect([...findSelfHealedRetryIds(tools)]).toEqual(['cmd-1']);
    const summaryText = summarizeToolActivity(tools, (t) => (t.name === 'update_plan' ? '已更新执行计划' : '执行命令'), {
      repeated: '{{action}}（{{count}} 次）',
      more: '还有 {{count}} 条记录',
      failed: '{{count}} 项操作未完成',
      separator: '、',
    });
    expect(summaryText).not.toContain('未完成');

    const message: Message = {
      role: 'assistant',
      turnId: 'retry-turn',
      runStatus: 'success',
      startedAt: 1000,
      completedAt: 5000,
      content: [
        ...tools,
        { type: 'text', text: '全部修复完成。', segmentId: 'ans', presentation: 'answer' },
      ],
    };

    act(() => root.render(
      <MemoryRouter>
        <MessageBubble message={message} isStreaming={false} progress={null} responseFeedbackEnabled={false} />
      </MemoryRouter>,
    ));

    const toggle = container.querySelector<HTMLButtonElement>('[data-assistant-process-toggle]')!;
    act(() => toggle.click());

    expect(container.querySelector('[data-activity-status="recovered"]')).not.toBeNull();
    expect(container.textContent).toContain('已自动重试并成功');
    expect(container.textContent).toContain('第 2/3 步 · 实施修改');
  });
});
