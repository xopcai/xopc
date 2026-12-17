// @vitest-environment jsdom
import type { ChatSchedule } from '@xopcai/gateway-contract';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatScheduleDock } from '@/features/chat/schedules/chat-schedule-dock';

vi.mock('@/features/chat/composer/composer-notifications', () => ({
  showComposerNotification: vi.fn(),
}));
vi.mock('@/features/chat/schedules/chat-schedule-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/chat/schedules/chat-schedule-api')>();
  return {
    ...actual,
    activateChatScheduleDraft: vi.fn(),
    cancelChatScheduleDraft: vi.fn(),
    triggerChatScheduleNow: vi.fn(),
    updateChatSchedule: vi.fn(),
  };
});

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  vi.clearAllMocks();
});

function makeSchedule(overrides: Partial<ChatSchedule> = {}): ChatSchedule {
  const now = Date.now();
  return {
    id: 'cs_1',
    conversationId: 'conv-1',
    transcriptId: 'tx-1',
    mode: 'watch',
    status: 'active',
    prompt: 'Check PR #1',
    watchPrompt: 'Watch PR #1 comments',
    schedule: { kind: 'interval', everyMs: 3 * 60_000 },
    busyPolicy: 'skip',
    runCount: 0,
    skipCount: 0,
    consecutiveFailures: 0,
    maxConsecutiveFailures: 3,
    nextRunAtMs: now + 3 * 60_000,
    createdAtMs: now,
    updatedAtMs: now,
    ...overrides,
  };
}

function renderDock(props: { schedules: ChatSchedule[]; drafts?: ChatSchedule[]; language?: 'en' | 'zh' }) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <ChatScheduleDock
        conversationId="conv-1"
        schedules={props.schedules}
        drafts={props.drafts ?? []}
        runs={[]}
        language={props.language ?? 'zh'}
      />,
    );
  });
}

describe('ChatScheduleDock', () => {
  it('collapses multiple follow-up schedules into a single summary bar and expands inline on click', () => {
    const first = makeSchedule({ id: 'cs_1', watchPrompt: '盯着 PR #101 评论' });
    const second = makeSchedule({ id: 'cs_2', watchPrompt: '盯着 CI 构建状态' });
    const draft = makeSchedule({ id: 'cs_3', status: 'draft', watchPrompt: '盯着发布流水线', nextRunAtMs: null });

    renderDock({ schedules: [first, second], drafts: [draft], language: 'zh' });

    const dock = container.querySelector<HTMLElement>('[data-chat-schedule-dock]')!;
    expect(dock.getAttribute('data-chat-schedule-multi')).toBe('true');
    // Collapsed by default: shows summary bar without listing individual prompts yet.
    expect(dock.textContent).toContain('跟进中');
    expect(dock.textContent).toContain('2 项');
    expect(dock.textContent).toContain('1 项待开启');
    expect(dock.textContent).not.toContain('盯着 PR #101 评论');
    expect(dock.textContent).not.toContain('盯着 CI 构建状态');

    // Clicking the collapsed summary row expands all items inline.
    const toggle = dock.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    act(() => {
      toggle.click();
    });
    expect(dock.querySelector('button[aria-expanded="true"]')).not.toBeNull();
    expect(dock.textContent).toContain('盯着 PR #101 评论');
    expect(dock.textContent).toContain('盯着 CI 构建状态');
    expect(dock.textContent).toContain('盯着发布流水线');
  });

  it('keeps the direct single-row bar when only one active schedule exists', () => {
    renderDock({ schedules: [makeSchedule({ id: 'cs_only' })], drafts: [], language: 'zh' });

    const dock = container.querySelector<HTMLElement>('[data-chat-schedule-dock]')!;
    expect(dock.getAttribute('data-chat-schedule-multi')).toBeNull();
    expect(dock.textContent).toContain('跟进中');
    expect(dock.textContent).toContain('立即检查');
    expect(dock.textContent).toContain('暂停');
  });
});
