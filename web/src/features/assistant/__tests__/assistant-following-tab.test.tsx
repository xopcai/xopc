// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  assistantFocusRuleCreatePrompt,
  assistantFollowUpCreatePrompt,
  assistantFollowingStarterChips,
  assistantScheduleCreatePrompt,
  resolveAssistantPromptCaretOffset,
} from '@/features/assistant/assistant-chat-handoff';
import { AssistantTaskPanel } from '@/features/assistant/assistant-task-panel';
import { FILL_CHAT_COMPOSER_EVENT, type FillChatComposerDetail } from '@/features/chat/composer/fill-composer-dispatch';
import { fetchJson } from '@/lib/fetch';

vi.mock('@/features/assistant/assistant-avatar', () => ({
  AssistantAvatar: () => <span data-testid="assistant-avatar" />,
}));
vi.mock('@/lib/fetch', () => ({ fetchJson: vi.fn() }));

describe('AssistantTaskPanel 3-tab and chat-first Following flow', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let hasPendingItem: boolean;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    hasPendingItem = false;

    vi.mocked(fetchJson).mockImplementation(async (url) => {
      const target = String(url);
      if (target.includes('/api/assistant/activity')) {
        return { ok: true, payload: { items: [], total: 0, current: [], inboxPendingCount: Number(hasPendingItem) } };
      }
      if (target.includes('/api/proactive/inbox?')) {
        return { ok: true, payload: { items: hasPendingItem ? [{ id: 'pending-1', title: 'Review meeting notes', summary: 'Three follow-up items' }] : [] } };
      }
      if (target.includes('/api/proactive/inbox/pending-1/act')) {
        hasPendingItem = false;
        return { ok: true };
      }
      if (target.includes('/clarification')) {
        return { ok: true, payload: { clarification: null } };
      }
      if (target.includes('/api/sessions/conversation-1/schedules')) {
        return {
          ok: true,
          payload: {
            conversationId: 'conversation-1',
            schedules: [
              {
                id: 'cs-watch-1',
                conversationId: 'conversation-1',
                mode: 'watch',
                status: 'active',
                prompt: 'Fix new PR review comments',
                watchPrompt: 'Watch PR #418 for review comments',
                schedule: { kind: 'interval', everyMs: 15 * 60_000 },
                busyPolicy: 'skip',
                runCount: 2,
                consecutiveFailures: 0,
                nextRunAtMs: Date.now() + 900_000,
                createdAtMs: Date.now() - 3_600_000,
                updatedAtMs: Date.now() - 60_000,
              },
            ],
            drafts: [
              {
                id: 'cs-draft-1',
                conversationId: 'conversation-1',
                mode: 'watch',
                status: 'draft',
                prompt: 'Notify when release tag lands',
                watchPrompt: 'Watch GitHub release tag v2.0',
                schedule: { kind: 'interval', everyMs: 30 * 60_000 },
                busyPolicy: 'skip',
                runCount: 0,
                consecutiveFailures: 0,
                createdAtMs: Date.now() - 60_000,
                updatedAtMs: Date.now() - 60_000,
              },
            ],
            runs: [],
          },
        };
      }
      if (target.includes('/api/automations')) {
        return {
          automations: [
            {
              id: 'sched-1',
              name: 'Daily briefing',
              enabled: true,
              updatedAtMs: 1_700_000_000_000,
              createdAtMs: 1_700_000_000_000,
              trigger: { kind: 'schedule', schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'Asia/Shanghai' } },
              action: { kind: 'agent', instruction: 'Summarize my day' },
              conversationMode: 'new_session',
              delivery: { notificationPolicy: 'attention', destinations: [] },
              state: { nextRunAtMs: Date.now() + 3_600_000 },
            },
            {
              id: 'system-proactivity',
              name: 'Personal AI attention checks',
              enabled: true,
              updatedAtMs: 1_700_000_000_000,
              createdAtMs: 1_700_000_000_000,
              trigger: { kind: 'schedule', schedule: { kind: 'interval', everyMs: 60_000 } },
              action: { kind: 'system', capability: 'proactivity.tick' },
              management: { owner: 'proactivity', editable: [], runnable: false, deletable: false },
              conversationMode: 'new_session',
              delivery: { notificationPolicy: 'none', destinations: [] },
              state: {},
            },
          ],
        };
      }
      if (target.includes('/api/proactivity/following')) {
        return {
          ok: true,
          payload: {
            matters: [],
            oneShot: [],
            recurring: [
              {
                id: 'rec-1',
                subject: 'Release readiness',
                summary: 'Watching build pipeline',
                status: 'active',
                authority: 'user_explicit',
                taskId: null,
                projectId: null,
                nextCheckAt: Date.now() + 1_800_000,
                lastCheckedAt: null,
                lastMeaningfulAt: Date.now(),
                expiresAt: Date.now() + 86_400_000,
                revision: 2,
              },
            ],
            waitingMatterCount: 0,
            inboxPendingCount: 0,
            digestBufferedCount: 0,
            activeCount: 1,
          },
        };
      }
      if (target.includes('/api/proactivity/focus-rules')) {
        return {
          ok: true,
          payload: {
            rules: [
              {
                id: 'rule-1',
                title: 'Production deploys',
                instruction: 'Alert on deploy failures',
                mode: 'watch',
                scope: 'global',
                keywords: ['deploy'],
                sources: [],
                enabled: true,
                revision: 1,
                createdAt: Date.now(),
                updatedAt: Date.now(),
              },
            ],
          },
        };
      }
      if (target.includes('/api/proactivity/autonomy-promotions')) {
        return {
          ok: true,
          payload: {
            items: [
              {
                id: 'promo-1',
                kind: 'calendar_prep',
                title: 'Auto-prep weekly syncs',
                summary: 'You approved 3 times in a row.',
                consecutiveApprovals: 3,
                safetyBoundary: 'Read-only prep notes',
                status: 'pending',
                createdAt: Date.now(),
                updatedAt: Date.now(),
              },
            ],
          },
        };
      }
      return { ok: true, payload: null };
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it('splits Tasks, Following, and Library and uses chat-first creation without modal dialogs', async () => {
    const fills: FillChatComposerDetail[] = [];
    const onFill = (event: Event) => {
      fills.push((event as CustomEvent<FillChatComposerDetail>).detail);
    };
    window.addEventListener(FILL_CHAT_COMPOSER_EVENT, onFill);
    const onNavigate = vi.fn();

    try {
      await act(async () => root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <MemoryRouter initialEntries={['/assistant']}>
            <AssistantTaskPanel scope="conversation-1" zh onNavigate={onNavigate} />
          </MemoryRouter>
        </SWRConfig>,
      ));

      const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
      expect(tabs.map(tab => tab.textContent?.replace(/\d+$/, ''))).toEqual(['任务', '跟进', '资料库']);

      // Tasks tab should NOT show scheduled tasks; clicking "+ 新建任务" fills Ada composer.
      const tasksPanel = container.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])');
      expect(tasksPanel?.textContent).not.toContain('Daily briefing');
      const newTaskBtn = [...tasksPanel!.querySelectorAll<HTMLButtonElement>('button')]
        .find(btn => btn.textContent?.includes('新建任务'));
      expect(newTaskBtn).toBeDefined();
      act(() => newTaskBtn!.click());
      expect(onNavigate).toHaveBeenCalledTimes(1);
      expect(fills.at(-1)).toMatchObject({
        text: '帮我完成一件事：',
        conversationId: 'conversation-1',
        replace: true,
      });

      // Switch to Following tab.
      await act(async () => tabs[1].click());
      const followingPanel = container.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])');
      expect(followingPanel?.textContent).toContain('Watch PR #418 for review comments');
      expect(followingPanel?.textContent).toContain('Watch GitHub release tag v2.0');
      expect(followingPanel?.querySelector('button[aria-label="开启跟进"]')).not.toBeNull();
      expect(followingPanel?.textContent).toContain('Release readiness');
      expect(followingPanel?.textContent).toContain('Daily briefing');
      expect(followingPanel?.textContent).toContain('Production deploys');
      expect(followingPanel?.textContent).toContain('Auto-prep weekly syncs');

      // Clicking unified "+ 新增跟进或定时" fills Ada composer with zero modal dialogs, and links to /tasks/automations.
      const newFollowBtn = [...followingPanel!.querySelectorAll<HTMLButtonElement>('button')]
        .find(btn => btn.textContent?.includes('新增跟进或定时'));
      const manageAllLink = followingPanel!.querySelector<HTMLAnchorElement>('a[href="/tasks/automations"]');
      expect(newFollowBtn).toBeDefined();
      expect(manageAllLink).not.toBeNull();
      expect(newTaskBtn!.className).toBe(newFollowBtn!.className);
      expect(newTaskBtn!.parentElement?.className).toBe(newFollowBtn!.parentElement?.className);
      act(() => newFollowBtn!.click());
      const followFill = fills.at(-1);
      expect(followFill?.text).toBe('帮我持续跟进一下「」，有进展或到时间再提醒我');
      expect(followFill?.caretOffset).toBe('帮我持续跟进一下「'.length);
      expect(document.querySelector('[role="dialog"]')).toBeNull();

      // Clicking "在对话里调整" on schedule fills composer with schedule name context.
      const adjustScheduleButtons = [...followingPanel!.querySelectorAll<HTMLButtonElement>('button[aria-label="在对话里调整"]')];
      expect(adjustScheduleButtons.length).toBeGreaterThanOrEqual(2);
      act(() => adjustScheduleButtons[0].click());
      expect(fills.at(-1)?.text).toContain('Daily briefing');
    } finally {
      window.removeEventListener(FILL_CHAT_COMPOSER_EVENT, onFill);
    }
  });

  it('approves autonomy promotions and toggles focus rules inline', async () => {
    await act(async () => root.render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <MemoryRouter initialEntries={['/assistant']}>
          <AssistantTaskPanel scope="conversation-1" zh={false} />
        </MemoryRouter>
      </SWRConfig>,
    ));

    const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    await act(async () => tabs[1].click());
    const followingPanel = container.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!;

    const approveBtn = [...followingPanel.querySelectorAll<HTMLButtonElement>('button')]
      .find(btn => btn.textContent?.includes('Approve'));
    expect(approveBtn).toBeDefined();
    await act(async () => approveBtn!.click());
    expect(vi.mocked(fetchJson)).toHaveBeenCalledWith(
      expect.stringContaining('/api/proactivity/autonomy-promotions/promo-1/accept'),
      expect.objectContaining({ method: 'POST' }),
    );

    const pauseRuleBtn = followingPanel.querySelector<HTMLButtonElement>('button[aria-label="Pause rule"]');
    expect(pauseRuleBtn).toBeDefined();
    await act(async () => pauseRuleBtn!.click());
    expect(vi.mocked(fetchJson)).toHaveBeenCalledWith(
      expect.stringContaining('/api/proactivity/focus-rules/rule-1'),
      expect.objectContaining({ method: 'PATCH' }),
    );
  });

  it('shows proactive items under Ada task attention and updates the count after handling one', async () => {
    hasPendingItem = true;
    await act(async () => root.render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <MemoryRouter initialEntries={['/assistant']}>
          <AssistantTaskPanel scope="conversation-1" zh={false} />
        </MemoryRouter>
      </SWRConfig>,
    ));
    const panel = container.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!;
    expect(panel.textContent).toContain('Needs your attention');
    expect(panel.textContent).toContain('Review meeting notes');
    expect(container.querySelector('[aria-label="1 need attention"]')).not.toBeNull();
    const handled = [...panel.querySelectorAll('button')].find(button => button.textContent === 'Mark handled');
    await act(async () => handled!.click());
    expect(fetchJson).toHaveBeenCalledWith(expect.stringContaining('/api/proactive/inbox/pending-1/act'), expect.objectContaining({
      method: 'POST',
      body: expect.stringMatching(/^\{"action":"approve","idempotencyKey":"ada-inbox:approve:pending-1:\d+"\}$/),
    }));
    expect(panel.textContent).not.toContain('Review meeting notes');
    expect(container.querySelector('[aria-label="1 need attention"]')).toBeNull();
  });

  it('resolves caret offsets inside empty quotes for assistant handoff prompts', () => {
    const zhFollowUp = assistantFollowUpCreatePrompt(true);
    const zhOffset = resolveAssistantPromptCaretOffset(zhFollowUp);
    expect(zhOffset).toBe('帮我持续跟进一下「'.length);
    expect(zhFollowUp.slice(0, zhOffset) + '测试' + zhFollowUp.slice(zhOffset)).toBe(
      '帮我持续跟进一下「测试」，有进展或到时间再提醒我',
    );

    const enFollowUp = assistantFollowUpCreatePrompt(false);
    const enOffset = resolveAssistantPromptCaretOffset(enFollowUp);
    expect(enOffset).toBe('Keep following up on "'.length);
    expect(enFollowUp.slice(0, enOffset) + 'launch' + enFollowUp.slice(enOffset)).toBe(
      'Keep following up on "launch", and remind me when there is an update or when it is due',
    );

    const zhFocus = assistantFocusRuleCreatePrompt(true);
    expect(resolveAssistantPromptCaretOffset(zhFocus)).toBe('以后重点帮我盯着「'.length);

    const enFocus = assistantFocusRuleCreatePrompt(false);
    expect(resolveAssistantPromptCaretOffset(enFocus)).toBe('Keep a close watch on updates about "'.length);

    const zhChip = assistantFollowingStarterChips(true)[2];
    expect(resolveAssistantPromptCaretOffset(zhChip)).toBe('以后重点帮我关注「'.length);

    expect(resolveAssistantPromptCaretOffset(assistantScheduleCreatePrompt(true))).toBeUndefined();
  });
});
