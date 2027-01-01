import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';

const request = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined, Computed: () => undefined });
  return vi.fn();
});
const connectionRevision = vi.hoisted(() => vi.fn(() => 1));

vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({
  gatewaySession: { request, connectionRevision, assertConnection: (revision: number) => {
    if (revision !== connectionRevision()) throw new Error('OPERATION_CANCELLED');
  } },
}));

import {
  assistantAddFocusRulePrompt,
  assistantAdjustFollowUpPrompt,
  assistantAdjustSchedulePrompt,
  assistantFollowingStarterPrompts,
  assistantNewFollowUpPrompt,
  assistantNewSchedulePrompt,
  assistantNewTaskPrompt,
  assistantPromptNeedsAttention,
  assistantTaskStarterPrompts,
  resolveAssistantPromptCaretOffset,
  countFollowingBadge,
  parseAutonomyPromotionsPage,
  parseFocusRulesPage,
  parseProactiveFollowingSnapshot,
} from '../entry/src/main/ets/model/assistantOverview';
import { XopcAssistantChatActivityViewModel } from '../entry/src/main/ets/viewmodel/assistantChatActivityViewModel';
import { XopcAssistantOverviewViewModel } from '../entry/src/main/ets/viewmodel/assistantOverviewViewModel';

beforeEach(() => {
  request.mockReset();
  connectionRevision.mockReturnValue(1);
});

it('uses the current assistant task snapshot for the chat header and refreshes it only while active', async () => {
  const model = new XopcAssistantChatActivityViewModel();
  const task = (id: string, status: string) => ({ id, title: id, status, presentation: { status }, updatedAt: 1 });
  const approval = { ...task('approval', 'waiting_user'), prompt: { id: 'shared' } };
  const working = [task('queued', 'queued'), task('run', 'running')];
  const inactive = [task('done', 'completed'), task('failed', 'failed'), task('cancelled', 'cancelled')];
  vi.useFakeTimers();
  try {
    request.mockResolvedValueOnce(JSON.stringify({ payload: { current: [approval, ...working, ...inactive],
      items: [task('history', 'completed')], total: 1 } }));
    model.observe('assistant-chat', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledExactlyOnceWith('/api/assistant/activity?view=work&limit=1&offset=0');
    expect(model.attention).toEqual([approval]);
    expect(assistantPromptNeedsAttention('shared', model.attention)).toBe(false);
    expect(assistantPromptNeedsAttention('direct', model.attention)).toBe(true);
    expect(model.working).toEqual(working);

    request.mockResolvedValueOnce(JSON.stringify({ payload: { current: [task('run', 'running')], items: [], total: 0 } }));
    await vi.advanceTimersByTimeAsync(10000);
    expect(model.working).toEqual([task('run', 'running')]);
    expect(model.attention).toEqual([]);

    // Identical snapshots keep the existing array reference to avoid header churn on return.
    const unchangedSnapshot = model.working[0];
    request.mockResolvedValueOnce(JSON.stringify({ payload: { current: [task('run', 'running')], items: [], total: 0 } }));
    await vi.advanceTimersByTimeAsync(10000);
    expect(model.working[0]).toBe(unchangedSnapshot);

    model.observe('assistant-chat', false);
    await vi.advanceTimersByTimeAsync(20000);
    expect(request).toHaveBeenCalledTimes(3);
  } finally {
    model.stop();
    vi.useRealTimers();
  }
});

it('drops a stale response when the Assistant scope is replaced', async () => {
  const model = new XopcAssistantChatActivityViewModel();
  let resolvePrevious: (snapshot: string) => void = () => {};
  request.mockImplementationOnce(() => new Promise<string>(resolve => { resolvePrevious = resolve; }));
  request.mockResolvedValueOnce(JSON.stringify({ payload: { current: [], items: [], total: 0 } }));
  vi.useFakeTimers();
  try {
    model.observe('first-chat', true);
    connectionRevision.mockReturnValue(2);
    model.observe('replacement-chat', true);
    resolvePrevious(JSON.stringify({ payload: { current: [{ id: 'stale', status: 'running', presentation: { status: 'running' }, updatedAt: 1 }],
      items: [], total: 0 } }));
    await vi.advanceTimersByTimeAsync(0);
    expect(model.working).toEqual([]);
  } finally {
    model.stop();
    vi.useRealTimers();
  }
});

it('uses the Assistant work feed and counts a shared clarification only once', async () => {
  const model = new XopcAssistantOverviewViewModel();
  const now = Date.now();
  const waiting = { id: 'waiting', title: 'Review', status: 'waiting_user', presentation: { status: 'waiting_user' },
    prompt: { id: 'prompt' }, updatedAt: now };
  const running = { id: 'running', title: 'Running', status: 'running', presentation: { status: 'running' }, updatedAt: now };
  const failed = { id: 'failed', title: 'Ended', status: 'failed', presentation: { status: 'failed' }, updatedAt: now };
  request.mockResolvedValueOnce(JSON.stringify({ payload: { current: [waiting, running, failed], items: [failed], total: 2 } }));
  request.mockResolvedValueOnce(JSON.stringify({ payload: { clarification: { id: 'prompt', status: 'open', question: 'Review' } } }));
  await model.work();
  await model.loadPrompt('assistant/chat');
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    '/api/assistant/activity?view=work&limit=10&offset=0',
    '/api/sessions/assistant%2Fchat/clarification',
  ]);
  expect(model.attentionCount).toBe(1);
  expect(model.active.map(item => item.id)).toEqual(['running']);
  expect(model.runningCount).toBe(1);
  expect(model.groups.flatMap(group => group.items).map(item => item.id)).toEqual(['failed']);
  request.mockResolvedValueOnce(JSON.stringify({
    payload: { current: [], items: [{ id: 'earlier', updatedAt: 1 }], total: 2 },
  }));
  await model.work(true);
  expect(request).toHaveBeenLastCalledWith('/api/assistant/activity?view=work&limit=10&offset=1');
  expect(model.groups.flatMap(group => group.items).map(item => item.id)).toEqual(['failed', 'earlier']);
  expect(model.moreWork).toBe(false);
});

it('uses unified automations (filtering system tasks) and deliveries feeds', async () => {
  const model = new XopcAssistantOverviewViewModel();
  request.mockResolvedValueOnce(JSON.stringify({
    automations: [
      { id: 'later', action: { kind: 'agent' }, state: { nextRunAtMs: 2 } },
      { id: 'sooner', action: { kind: 'agent' }, state: { nextRunAtMs: 1 } },
      { id: 'system-proactivity', action: { kind: 'system' }, management: { owner: 'proactivity', editable: [], runnable: false, deletable: false }, state: {} },
    ],
  }));
  await model.loadSchedules();
  expect(request).toHaveBeenLastCalledWith('/api/automations');
  expect(model.schedules.map(item => item.id)).toEqual(['sooner', 'later']);
  request.mockResolvedValueOnce(JSON.stringify({ payload: { items: [{ id: 'one' }], nextOffset: 15 } }));
  request.mockResolvedValueOnce(JSON.stringify({ payload: { items: [{ id: 'one' }, { id: 'two' }], nextOffset: null } }));
  await model.loadDeliveries();
  await model.loadDeliveries(true);
  expect(request).toHaveBeenLastCalledWith('/api/assistant/activity?view=deliverables&limit=15&offset=15');
  expect(model.deliveries.map(item => item.id)).toEqual(['one', 'two']);
  expect(model.nextDeliveryOffset).toBeNull();
});

it('keeps displayed deliveries and retries the page that failed', async () => {
  const model = new XopcAssistantOverviewViewModel();
  request.mockResolvedValueOnce(JSON.stringify({ payload: { items: [{ id: 'one' }], nextOffset: 15 } }));
  await model.loadDeliveries();

  request.mockRejectedValueOnce(new Error('Refresh failed'));
  await model.loadDeliveries();
  expect(model.deliveries.map(item => item.id)).toEqual(['one']);
  request.mockResolvedValueOnce(JSON.stringify({ payload: { items: [{ id: 'new' }], nextOffset: 15 } }));
  await model.retryDeliveries();
  expect(request).toHaveBeenLastCalledWith('/api/assistant/activity?view=deliverables&limit=15&offset=0');

  request.mockRejectedValueOnce(new Error('Next page failed'));
  await model.loadDeliveries(true);
  expect(model.deliveries.map(item => item.id)).toEqual(['new']);
  request.mockResolvedValueOnce(JSON.stringify({ payload: { items: [{ id: 'next' }], nextOffset: null } }));
  await model.retryDeliveries();
  expect(request).toHaveBeenLastCalledWith('/api/assistant/activity?view=deliverables&limit=15&offset=15');
  expect(model.deliveries.map(item => item.id)).toEqual(['new', 'next']);
});

it('parses following snapshot, autonomy promotions, focus rules, and badge counts', () => {
  const snapshot = parseProactiveFollowingSnapshot({
    matters: [
      { id: 'm1', title: 'Vendor reply', lastSummary: 'Waiting on quote', status: 'waiting_user', nextCheckAt: 1700000000000 },
      { id: 'm2', title: 'Build monitor', lastSummary: 'All green', status: 'paused', nextCheckAt: null },
    ],
    oneShot: [
      { followUpId: 'o1', status: 'active', subject: 'Check invoice', taskTitle: 'Invoice review', checkAt: 1700000005000 },
    ],
    recurring: [
      { id: 'r1', subject: 'PR review queue', status: 'active', revision: 3 },
      { id: 'r2', subject: 'Paused feed', status: 'paused', revision: 2 },
    ],
    waitingMatterCount: undefined as unknown as number,
    inboxPendingCount: 2,
    digestBufferedCount: 1,
    activeCount: undefined as unknown as number,
  });
  expect(snapshot.waitingMatterCount).toBe(1);
  expect(snapshot.activeCount).toBe(3);

  const promotions = parseAutonomyPromotionsPage({
    items: [
      {
        id: 'p1',
        title: 'Auto-triage release notes',
        summary: 'Summarize weekly changelog automatically',
        safetyBoundary: 'Read-only analysis',
        consecutiveApprovals: 4,
        status: 'pending',
      },
    ],
  });
  expect(promotions).toHaveLength(1);
  expect(promotions[0].consecutiveApprovals).toBe(4);

  const rules = parseFocusRulesPage({
    rules: [
      { id: 'f1', title: 'Production alerts', instruction: 'Notify immediately', mode: 'watch', enabled: true, revision: 2 },
      { id: 'f2', title: 'Promo emails', instruction: 'Stay silent', mode: 'mute', enabled: true, revision: 1 },
      { id: 'f3', title: 'AI papers', instruction: 'Include in daily digest', mode: 'briefing_topic', enabled: false, revision: 5 },
      { id: 'f4', title: 'Fallback', instruction: 'Default mode', mode: 'unknown' as 'watch', enabled: true, revision: 1 },
    ],
  });
  expect(rules.map(rule => rule.mode)).toEqual(['watch', 'mute', 'briefing_topic', 'watch']);

  const badge = countFollowingBadge(snapshot, promotions, [
    { id: 's1', name: 'Morning', enabled: true, trigger: { kind: 'schedule' }, action: { kind: 'agent' } },
    { id: 's2', name: 'Paused', enabled: false, trigger: { kind: 'schedule' }, action: { kind: 'agent' } },
  ]);
  expect(badge).toBe(3 + 1 + 1);

  expect(() => parseProactiveFollowingSnapshot(undefined)).toThrow('INVALID_PROACTIVE_FOLLOWING');
  expect(() => parseAutonomyPromotionsPage(undefined)).toThrow('INVALID_AUTONOMY_PROMOTIONS');
  expect(() => parseFocusRulesPage(undefined)).toThrow('INVALID_FOCUS_RULES');
});

it('builds exact chat-first creation and adjustment prompts in zh and en', () => {
  expect(assistantNewTaskPrompt('zh-CN')).toBe('帮我完成一件事：');
  expect(assistantNewTaskPrompt('en-US')).toBe('Help me get this done: ');

  expect(assistantNewFollowUpPrompt('zh-CN')).toBe('帮我持续跟进一下「」，有进展或到时间再提醒我');
  expect(assistantNewFollowUpPrompt('en-US')).toBe('Keep following up on "", and remind me when there is an update or when it is due');

  expect(assistantNewSchedulePrompt('zh-CN')).toBe('帮我设一个自动化：每');
  expect(assistantNewSchedulePrompt('en-US')).toBe('Set up an automation for me: every ');

  expect(assistantAdjustFollowUpPrompt('发布窗口', 'zh-CN')).toBe('关于「发布窗口」的跟进，我想调整为：');
  expect(assistantAdjustFollowUpPrompt('Launch window', 'en-US')).toBe('For the follow-up "Launch window", please update it to: ');

  expect(assistantAdjustSchedulePrompt('每日简报', 'zh-CN')).toBe('关于自动化「每日简报」，我想调整为：');
  expect(assistantAdjustSchedulePrompt('Daily digest', 'en-US')).toBe('For the automation "Daily digest", please update it to: ');

  expect(assistantAddFocusRulePrompt('zh-CN')).toBe('以后重点帮我盯着「」相关的动态');
  expect(assistantAddFocusRulePrompt('en-US')).toBe('Keep a close watch on updates about "" for me');

  expect(resolveAssistantPromptCaretOffset(assistantNewFollowUpPrompt('zh-CN'))).toBe('帮我持续跟进一下「'.length);
  expect(resolveAssistantPromptCaretOffset(assistantNewFollowUpPrompt('en-US'))).toBe('Keep following up on "'.length);
  expect(resolveAssistantPromptCaretOffset(assistantAddFocusRulePrompt('zh-CN'))).toBe('以后重点帮我盯着「'.length);
  expect(resolveAssistantPromptCaretOffset(assistantAddFocusRulePrompt('en-US'))).toBe('Keep a close watch on updates about "'.length);
  expect(resolveAssistantPromptCaretOffset(assistantNewSchedulePrompt('zh-CN'))).toBeUndefined();

  expect(assistantTaskStarterPrompts('zh-CN')).toHaveLength(2);
  expect(assistantTaskStarterPrompts('en-US')).toHaveLength(2);
  expect(assistantFollowingStarterPrompts('zh-CN')).toHaveLength(3);
  expect(assistantFollowingStarterPrompts('en-US')).toHaveLength(3);
});

it('loads and mutates following, autonomy promotions, schedules, and focus rules', async () => {
  const model = new XopcAssistantOverviewViewModel();

  request.mockResolvedValueOnce(JSON.stringify({
    payload: {
      matters: [{ id: 'm1', title: 'Contract review', lastSummary: 'Pending legal', status: 'active', nextCheckAt: 1000 }],
      oneShot: [{ followUpId: 'o1', status: 'active', subject: 'Ping Bob', taskTitle: 'Follow up Bob', checkAt: 2000 }],
      recurring: [{ id: 'r1', subject: 'Weekly KPI', status: 'active', revision: 4 }],
      waitingMatterCount: 0,
      inboxPendingCount: 0,
      digestBufferedCount: 0,
      activeCount: 3,
    },
  }));
  request.mockResolvedValueOnce(JSON.stringify({
    payload: {
      items: [{
        id: 'promo-1',
        title: 'Auto digest',
        summary: 'Send daily digest',
        safetyBoundary: 'Read only',
        consecutiveApprovals: 3,
        status: 'pending',
      }],
    },
  }));
  request.mockResolvedValueOnce(JSON.stringify({
    automations: [{ id: 'sched-1', name: 'Morning brief', enabled: true, updatedAtMs: 55, trigger: { kind: 'schedule' }, action: { kind: 'agent' } }],
  }));
  request.mockResolvedValueOnce(JSON.stringify({
    payload: {
      rules: [{ id: 'rule-1', title: 'Security', instruction: 'Watch CVEs', mode: 'watch', enabled: true, revision: 2 }],
    },
  }));

  await Promise.all([model.loadFollowing(), model.loadPromotions(), model.loadSchedules(), model.loadFocusRules()]);
  expect(model.followingBadgeCount).toBe(5);
  expect(model.followingTabEmpty).toBe(false);

  // Accept promotion and reload focus rules.
  request.mockResolvedValueOnce(JSON.stringify({ ok: true }));
  request.mockResolvedValueOnce(JSON.stringify({
    payload: {
      rules: [
        { id: 'rule-1', title: 'Security', instruction: 'Watch CVEs', mode: 'watch', enabled: true, revision: 2 },
        { id: 'rule-2', title: 'Auto digest', instruction: 'Send daily digest', mode: 'briefing_topic', enabled: true, revision: 1 },
      ],
    },
  }));
  expect(await model.acceptPromotion('promo-1')).toBe(true);
  expect(request).toHaveBeenCalledWith('/api/proactivity/autonomy-promotions/promo-1/accept', 'POST', '{}');
  expect(model.promotions).toHaveLength(0);

  // Pause recurring attention and refresh following.
  request.mockResolvedValueOnce(JSON.stringify({ ok: true }));
  request.mockResolvedValueOnce(JSON.stringify({
    payload: {
      matters: [],
      oneShot: [],
      recurring: [{ id: 'r1', subject: 'Weekly KPI', status: 'paused', revision: 5 }],
      waitingMatterCount: 0,
      inboxPendingCount: 0,
      digestBufferedCount: 0,
      activeCount: 0,
    },
  }));
  expect(await model.toggleRecurringAttention(model.recurringFollowUps[0])).toBe(true);
  expect(request).toHaveBeenCalledWith('/api/proactivity/attention/r1', 'PATCH', JSON.stringify({ revision: 4, status: 'paused' }));
  expect(model.recurringFollowUps[0].status).toBe('paused');

  // Stop recurring attention.
  request.mockResolvedValueOnce(JSON.stringify({ ok: true }));
  request.mockResolvedValueOnce(JSON.stringify({
    payload: { matters: [], oneShot: [], recurring: [], waitingMatterCount: 0, inboxPendingCount: 0, digestBufferedCount: 0, activeCount: 0 },
  }));
  expect(await model.stopRecurringAttention(model.recurringFollowUps[0])).toBe(true);
  expect(request).toHaveBeenCalledWith('/api/proactivity/attention/r1', 'PATCH', JSON.stringify({ revision: 5, status: 'completed' }));
  expect(model.recurringFollowUps).toHaveLength(0);

  // Toggle schedule enabled and run now.
  request.mockResolvedValueOnce(JSON.stringify({
    automation: { id: 'sched-1', name: 'Morning brief', enabled: false, updatedAtMs: 56, trigger: { kind: 'schedule' }, action: { kind: 'agent' } },
  }));
  expect(await model.toggleScheduleEnabled(model.schedules[0])).toBe(true);
  expect(request).toHaveBeenCalledWith('/api/automations/sched-1/pause', 'POST', JSON.stringify({ expectedRevision: 55 }));
  expect(model.schedules[0].enabled).toBe(false);

  request.mockResolvedValueOnce(JSON.stringify({ ok: true }));
  request.mockResolvedValueOnce(JSON.stringify({
    automations: [{ id: 'sched-1', name: 'Morning brief', enabled: false, updatedAtMs: 56, trigger: { kind: 'schedule' }, action: { kind: 'agent' } }],
  }));
  expect(await model.runScheduleNow(model.schedules[0])).toBe(true);
  expect(request).toHaveBeenCalledWith('/api/automations/sched-1/run', 'POST', '{}');

  // Toggle focus rule enabled and delete focus rule.
  request.mockResolvedValueOnce(JSON.stringify({
    payload: { id: 'rule-1', title: 'Security', instruction: 'Watch CVEs', mode: 'watch', enabled: false, revision: 3 },
  }));
  expect(await model.toggleFocusRuleEnabled(model.focusRules[0])).toBe(true);
  expect(request).toHaveBeenCalledWith('/api/proactivity/focus-rules/rule-1', 'PATCH', JSON.stringify({ enabled: false, expectedRevision: 2 }));
  expect(model.focusRules[0].enabled).toBe(false);

  request.mockResolvedValueOnce(JSON.stringify({ ok: true }));
  expect(await model.deleteFocusRule(model.focusRules[0])).toBe(true);
  expect(request).toHaveBeenCalledWith('/api/proactivity/focus-rules/rule-1', 'DELETE');
  expect(model.focusRules.map(rule => rule.id)).toEqual(['rule-2']);
});

it('consolidates following failures when no content loaded and retries failed feeds', async () => {
  const model = new XopcAssistantOverviewViewModel();

  request.mockRejectedValueOnce(new Error('Following failed'));
  request.mockRejectedValueOnce(new Error('Promotions failed'));
  request.mockResolvedValueOnce(JSON.stringify({ automations: [] }));
  request.mockRejectedValueOnce(new Error('Focus rules failed'));

  await Promise.all([model.loadFollowing(), model.loadPromotions(), model.loadSchedules(), model.loadFocusRules()]);
  expect(model.hasFollowingContent).toBe(false);
  expect(model.hasFollowingError).toBe(true);
  expect(model.followingTabInitialLoading).toBe(false);
  expect(model.followingTabEmpty).toBe(false);
  expect(model.followingTabAllFailed).toBe(true);

  request.mockReset();
  request.mockResolvedValueOnce(JSON.stringify({
    payload: { matters: [], oneShot: [], recurring: [], waitingMatterCount: 0, inboxPendingCount: 0, digestBufferedCount: 0, activeCount: 0 },
  }));
  request.mockResolvedValueOnce(JSON.stringify({ payload: { items: [] } }));
  request.mockResolvedValueOnce(JSON.stringify({ payload: { rules: [] } }));

  model.retryFollowingAll();
  expect(model.followingTabInitialLoading).toBe(true);
  await vi.waitFor(() => {
    expect(model.followingTabInitialLoading).toBe(false);
  });
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    '/api/proactivity/following',
    '/api/proactivity/autonomy-promotions?status=pending',
    '/api/proactivity/focus-rules',
  ]);
  expect(model.followingTabAllFailed).toBe(false);
  expect(model.followingTabEmpty).toBe(true);
});

it('uses 3 top-aligned tabs in AssistantOverview with chat-first creation and clean error states', () => {
  const overview = readFileSync(new URL('../entry/src/main/ets/view/AssistantOverview.ets', import.meta.url), 'utf8');
  const home = readFileSync(new URL('../entry/src/main/ets/view/HomeView.ets', import.meta.url), 'utf8');

  expect(overview).toContain("testId: 'assistant-overview-tasks-tab'");
  expect(overview).toContain("testId: 'assistant-overview-following-tab'");
  expect(overview).toContain("testId: 'assistant-overview-library-tab'");
  expect(overview).toContain("Scroll() { this.tasks() }.width('100%').height('100%').align(Alignment.TopStart)");
  expect(overview).toContain("Scroll() { this.following() }.width('100%').height('100%').align(Alignment.TopStart)");
  expect(overview).toContain("Scroll() { this.library() }.width('100%').height('100%').align(Alignment.TopStart)");
  expect(overview).toContain("id('assistant-overview-following-error')");
  expect(overview).toContain("id('assistant-overview-following-retry')");
  expect(overview).toContain('XopcInlineBanner');
  expect(overview).not.toContain('automation-setup');
  expect(overview).not.toContain('XopcAutomationIdeas');
  expect(home).toContain('onDraftInChat: (prompt: string): void => { this.draftInAdaChat(prompt); }');
});
