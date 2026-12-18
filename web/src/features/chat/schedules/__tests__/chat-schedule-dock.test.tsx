// @vitest-environment jsdom
import type { ChatSchedule } from '@xopcai/gateway-contract';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatScheduleDock } from '@/features/chat/schedules/chat-schedule-dock';
import {
  CHAT_SCHEDULE_DOCK_DISMISSED_STORAGE_KEY,
  dismissTerminalSchedules,
  readDismissedTerminalSchedules,
} from '@/features/chat/schedules/chat-schedule-dock-dismissals';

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

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  window.localStorage.clear();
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

  it('persists dismissing a stopped schedule across unmount and remount', async () => {
    const stopped = makeSchedule({
      id: 'cs_done',
      status: 'completed',
      stoppedReason: 'PR #14711 has merged into dev',
      stoppedAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_000_000,
      nextRunAtMs: null,
    });

    renderDock({ schedules: [stopped], drafts: [], language: 'zh' });

    const dismissButton = container.querySelector<HTMLButtonElement>('button[aria-label="收起提示"]')!;
    expect(dismissButton).not.toBeNull();

    act(() => {
      dismissButton.click();
    });

    expect(container.querySelector('[data-chat-schedule-dock]')).toBeNull();
    expect(readDismissedTerminalSchedules()).toEqual({ cs_done: 1_700_000_000_000 });

    // Simulate leaving the conversation and returning later (remount).
    await act(async () => root.unmount());
    container.remove();

    renderDock({ schedules: [stopped], drafts: [], language: 'zh' });
    expect(container.querySelector('[data-chat-schedule-dock]')).toBeNull();

    // Metadata edit on the same terminal stop (updatedAtMs changes, stoppedAtMs unchanged) stays hidden.
    await act(async () => root.unmount());
    container.remove();
    renderDock({
      schedules: [{ ...stopped, updatedAtMs: 1_700_000_005_000 }],
      drafts: [],
      language: 'zh',
    });
    expect(container.querySelector('[data-chat-schedule-dock]')).toBeNull();

    // If re-enabled and stopped again later (new stoppedAtMs), the new stop notice appears.
    await act(async () => root.unmount());
    container.remove();
    renderDock({
      schedules: [{ ...stopped, stoppedAtMs: 1_700_000_100_000, updatedAtMs: 1_700_000_100_000 }],
      drafts: [],
      language: 'zh',
    });
    const reopenedDock = container.querySelector<HTMLElement>('[data-chat-schedule-dock]');
    expect(reopenedDock).not.toBeNull();
    expect(reopenedDock?.textContent).toContain('定时跟进已自动停止');
  });

  it('allows one-click dismissing all ended schedules in the collapsed multi-item bar', async () => {
    const first = makeSchedule({
      id: 'cs_term_1',
      status: 'completed',
      stoppedAtMs: 1_700_000_001_000,
      updatedAtMs: 1_700_000_001_000,
      nextRunAtMs: null,
    });
    const second = makeSchedule({
      id: 'cs_term_2',
      status: 'expired',
      stoppedAtMs: 1_700_000_002_000,
      updatedAtMs: 1_700_000_002_000,
      nextRunAtMs: null,
    });

    renderDock({ schedules: [first, second], drafts: [], language: 'zh' });

    const dock = container.querySelector<HTMLElement>('[data-chat-schedule-dock]')!;
    expect(dock.getAttribute('data-chat-schedule-multi')).toBe('true');
    expect(dock.textContent).toContain('定时跟进已结束');

    const dismissAllButton = dock.querySelector<HTMLButtonElement>('button[aria-label="收起全部已结束提示"]')!;
    expect(dismissAllButton).not.toBeNull();

    act(() => {
      dismissAllButton.click();
    });
    expect(container.querySelector('[data-chat-schedule-dock]')).toBeNull();

    await act(async () => root.unmount());
    container.remove();

    renderDock({ schedules: [first, second], drafts: [], language: 'zh' });
    expect(container.querySelector('[data-chat-schedule-dock]')).toBeNull();
  });

  it('simplifies back to single-row active bar after dismissing a sibling terminal schedule', async () => {
    const active = makeSchedule({ id: 'cs_active', status: 'active' });
    const ended = makeSchedule({
      id: 'cs_ended',
      status: 'completed',
      stoppedAtMs: 1_700_000_003_000,
      updatedAtMs: 1_700_000_003_000,
      nextRunAtMs: null,
    });

    renderDock({ schedules: [active, ended], drafts: [], language: 'zh' });

    const toggle = container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    act(() => {
      toggle.click();
    });

    const dismissEnded = container.querySelector<HTMLButtonElement>('button[aria-label="收起提示"]')!;
    act(() => {
      dismissEnded.click();
    });

    const dock = container.querySelector<HTMLElement>('[data-chat-schedule-dock]')!;
    expect(dock.getAttribute('data-chat-schedule-multi')).toBeNull();
    expect(dock.textContent).toContain('跟进中');

    await act(async () => root.unmount());
    container.remove();

    renderDock({ schedules: [active, ended], drafts: [], language: 'zh' });
    const remountedDock = container.querySelector<HTMLElement>('[data-chat-schedule-dock]')!;
    expect(remountedDock.getAttribute('data-chat-schedule-multi')).toBeNull();
    expect(remountedDock.textContent).toContain('跟进中');
  });

  it('renders a distinct failed label for failed schedules', () => {
    const failed = makeSchedule({
      id: 'cs_fail',
      status: 'failed',
      stoppedReason: 'Watcher failed repeatedly',
      stoppedAtMs: 1_700_000_004_000,
      updatedAtMs: 1_700_000_004_000,
      nextRunAtMs: null,
    });

    renderDock({ schedules: [failed], drafts: [], language: 'zh' });
    const dock = container.querySelector<HTMLElement>('[data-chat-schedule-dock]')!;
    expect(dock.textContent).toContain('定时跟进已失败');
    expect(dock.textContent).toContain('Watcher failed repeatedly');
  });

  it('handles malformed storage data and caps persisted dismissal entries', () => {
    window.localStorage.setItem(CHAT_SCHEDULE_DOCK_DISMISSED_STORAGE_KEY, '{invalid-json');
    expect(readDismissedTerminalSchedules()).toEqual({});

    const many = Array.from({ length: 210 }, (_, idx) => ({
      id: `cs_${idx}`,
      stoppedAtMs: 1_700_000_000_000 + idx,
      updatedAtMs: 1_700_000_000_000 + idx,
    }));
    const saved = dismissTerminalSchedules(many);
    expect(Object.keys(saved)).toHaveLength(200);
    // Oldest entries (0..9) should be pruned while newest (209) are retained.
    expect(saved.cs_0).toBeUndefined();
    expect(saved.cs_9).toBeUndefined();
    expect(saved.cs_10).toBe(1_700_000_000_010);
    expect(saved.cs_209).toBe(1_700_000_000_209);
  });

  it('keeps earlier in-session dismissals hidden when localStorage writes fail', () => {
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    try {
      const first = makeSchedule({
        id: 'cs_fail_1',
        status: 'failed',
        stoppedAtMs: 1_700_000_010_000,
        updatedAtMs: 1_700_000_010_000,
        nextRunAtMs: null,
      });
      const second = makeSchedule({
        id: 'cs_fail_2',
        status: 'failed',
        stoppedAtMs: 1_700_000_020_000,
        updatedAtMs: 1_700_000_020_000,
        nextRunAtMs: null,
      });

      renderDock({ schedules: [first, second], drafts: [], language: 'zh' });
      expect(container.textContent).toContain('定时跟进已失败');

      const toggle = container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
      act(() => {
        toggle.click();
      });

      const firstDismiss = container.querySelectorAll<HTMLButtonElement>('button[aria-label="收起提示"]')[0];
      act(() => {
        firstDismiss.click();
      });
      expect(container.querySelector('[data-chat-schedule-dock]')?.getAttribute('data-chat-schedule-multi')).toBeNull();

      const secondDismiss = container.querySelector<HTMLButtonElement>('button[aria-label="收起提示"]')!;
      act(() => {
        secondDismiss.click();
      });
      expect(container.querySelector('[data-chat-schedule-dock]')).toBeNull();
    } finally {
      setItemSpy.mockRestore();
    }
  });
});
