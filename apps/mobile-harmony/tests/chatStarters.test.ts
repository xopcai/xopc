import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const prefs = new Map<string, string>();
  return {
    prefs,
    request: vi.fn(),
    currentProfile: vi.fn(() => ({ gatewayId: 'gw-1', deviceId: 'dev-1' })),
    readPreference: vi.fn((key: string) => prefs.get(key) ?? ''),
    writePreference: vi.fn((key: string, value: string) => { prefs.set(key, value); }),
  };
});

vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({
  gatewaySession: {
    request: mocks.request,
    currentProfile: mocks.currentProfile,
  },
}));

vi.mock('../entry/src/main/ets/service/settings.ets', () => ({
  appSettings: {
    readPreference: mocks.readPreference,
    writePreference: mocks.writePreference,
  },
}));

import {
  buildChatStartersPath,
  filterVisibleStarterCards,
  formatCitationObservedAt,
  formatStarterGreeting,
  normalizeStarterLocale,
  parseChatStartersResponse,
  parseDismissedStarterIds,
  serializeDismissedStarterIds,
  splitSummaryWithCitations,
} from '../entry/src/main/ets/common/chatStartersProtocol.ets';
import { XopcChatStartersService } from '../entry/src/main/ets/service/chatStartersService.ets';
import type { XopcStarterCard, XopcStarterCitation } from '../entry/src/main/ets/model/chatStarters.ets';

function makeEnvelope(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    ok: true,
    payload: {
      greeting: { callName: 'Michael', timezone: 'Asia/Shanghai' },
      scope: { kind: 'global' },
      cards: [
        {
          id: 'proactive-1',
          source: 'proactive_inbox',
          iconKind: 'code_change',
          title: 'PR #42 waiting for review',
          teaser: 'Two checks passed on mobile-harmony',
          summary: 'The HarmonyOS starter branch PR #42 has green CI and needs final sign-off before release.',
          citations: [
            {
              anchorText: 'PR #42',
              sourceType: 'github',
              sourceLabel: 'GitHub · xopc#42',
              excerpt: 'CI workflow passed 14 minutes ago.',
              observedAt: 1797088000000,
              href: '/projects/proj-xopc',
            },
          ],
          ctaLabel: 'Review PR #42',
          prefillPrompt: 'Please walk me through PR #42 and highlight any risky diffs.',
          contextBinding: { projectId: 'proj-xopc', projectName: 'XOPC', evidenceCount: 1 },
          backgroundAction: {
            kind: 'approve_proactive_item',
            targetId: 'item-target-1',
            expectedRevision: 3,
            label: 'Approve in background',
          },
          feedbackTarget: {
            kind: 'proactive_item',
            targetId: 'item-target-1',
            expectedRevision: 3,
          },
          expiresAt: 1797095200000,
        },
      ],
      isColdStart: false,
      generatedAt: 1797088000000,
      ...overrides,
    },
  });
}

describe('chatStartersProtocol', () => {
  it('builds localized global and project-scoped paths with clamped limits', () => {
    expect(normalizeStarterLocale('zh-CN')).toBe('zh');
    expect(normalizeStarterLocale('en-US')).toBe('en');
    expect(buildChatStartersPath('zh-CN')).toBe('/api/chat/starters?locale=zh&limit=5');
    expect(buildChatStartersPath('en-US', 'proj/alpha 1', 3)).toBe(
      '/api/chat/starters?locale=en&projectId=proj%2Falpha%201&limit=3',
    );
    expect(buildChatStartersPath('zh', '', 4, 'task-42')).toBe(
      '/api/chat/starters?locale=zh&taskId=task-42&limit=4',
    );
    expect(buildChatStartersPath('zh', '', 99)).toBe('/api/chat/starters?locale=zh&limit=5');
    expect(buildChatStartersPath('zh-CN', 'proj-xopc', 5, '', true)).toBe('/api/chat/starters/refresh?locale=zh&projectId=proj-xopc&limit=5');
  });

  it('parses task scope, task_context cards, and navigateHref', () => {
    const parsed = parseChatStartersResponse(makeEnvelope({
      scope: { kind: 'task', taskId: 'task-42', taskTitle: 'Ship release' },
      cards: [
        {
          id: 'readiness:connect-tools',
          source: 'welcome_readiness',
          iconKind: 'integration',
          title: 'Connect tools',
          teaser: 'Unlock leads',
          summary: 'No MCP services configured yet.',
          citations: [],
          ctaLabel: 'Open connections',
          prefillPrompt: 'Help me connect tools.',
          navigateHref: '/capabilities/connections',
        },
        {
          id: 'task-review:task-42',
          source: 'task_context',
          iconKind: 'research',
          title: 'Review deliverables',
          teaser: 'Check criteria',
          summary: 'Task Ship release is ready for review.',
          citations: [],
          ctaLabel: 'Start review',
          prefillPrompt: 'Review Ship release.',
        },
      ],
    }));
    expect(parsed.scope).toEqual({ kind: 'task', taskId: 'task-42', taskTitle: 'Ship release' });
    expect(parsed.cards).toHaveLength(2);
    expect(parsed.cards[0].navigateHref).toBe('/capabilities/connections');
    expect(parsed.cards[1].source).toBe('task_context');
  });

  it('parses the gateway response envelope strictly and caps/deduplicates cards', () => {
    const parsed = parseChatStartersResponse(makeEnvelope());
    expect(parsed.greeting).toEqual({ callName: 'Michael', timezone: 'Asia/Shanghai' });
    expect(parsed.scope).toEqual({ kind: 'global' });
    expect(parsed.isColdStart).toBe(false);
    expect(parsed.cards).toHaveLength(1);
    expect(parsed.cards[0].id).toBe('proactive-1');
    expect(parsed.cards[0].citations[0].href).toBe('/projects/proj-xopc');
    expect(parsed.cards[0].backgroundAction?.kind).toBe('approve_proactive_item');
    expect(parsed.cards[0].feedbackTarget?.expectedRevision).toBe(3);

    const manyCards = Array.from({ length: 7 }, (_, i) => ({
      id: i === 1 ? 'card-0' : `card-${i}`,
      source: 'pulse_digest',
      iconKind: 'digest',
      title: `Card ${i}`,
      teaser: 'Teaser',
      summary: 'Summary text',
      citations: [],
      ctaLabel: 'Open',
      prefillPrompt: 'Tell me more',
    }));
    const bounded = parseChatStartersResponse(makeEnvelope({ cards: manyCards }));
    expect(bounded.cards).toHaveLength(5);
    expect(bounded.cards.map((c) => c.id)).toEqual(['card-0', 'card-2', 'card-3', 'card-4', 'card-5']);

    expect(() => parseChatStartersResponse('{"ok":false}')).toThrow('INVALID_CHAT_STARTERS');
    expect(() => parseChatStartersResponse('not-json')).toThrow('INVALID_CHAT_STARTERS');
  });

  it('filters expired cards, dismissed readiness ideas, and mismatched project scope', () => {
    const now = 1797090000000;
    const cards: XopcStarterCard[] = [
      {
        id: 'expired',
        source: 'pulse_digest',
        iconKind: 'risk',
        title: 'Expired',
        teaser: 'Old',
        summary: 'Old',
        citations: [],
        ctaLabel: 'Go',
        prefillPrompt: 'Go',
        expiresAt: now - 1,
      },
      {
        id: 'readiness-1',
        source: 'welcome_readiness',
        iconKind: 'setup',
        title: 'Connect calendar',
        teaser: 'Sync schedule',
        summary: 'Sync schedule',
        citations: [],
        ctaLabel: 'Setup',
        prefillPrompt: 'Help me connect calendar',
        feedbackTarget: { kind: 'readiness_idea', targetId: 'idea-cal' },
      },
      {
        id: 'proj-a',
        source: 'project_context',
        iconKind: 'project',
        title: 'Project A blocker',
        teaser: 'Needs review',
        summary: 'Needs review',
        citations: [],
        ctaLabel: 'Inspect',
        prefillPrompt: 'Inspect A',
        contextBinding: { projectId: 'project-a', projectName: 'Alpha', evidenceCount: 2 },
        expiresAt: now + 60_000,
      },
      {
        id: 'proj-b',
        source: 'project_context',
        iconKind: 'project',
        title: 'Project B blocker',
        teaser: 'Needs review',
        summary: 'Needs review',
        citations: [],
        ctaLabel: 'Inspect',
        prefillPrompt: 'Inspect B',
        contextBinding: { projectId: 'project-b', projectName: 'Beta', evidenceCount: 1 },
      },
    ];

    const globalVisible = filterVisibleStarterCards(cards, new Set(['idea-cal']), now);
    expect(globalVisible.map((c) => c.id)).toEqual(['proj-a', 'proj-b']);

    const projectAVisible = filterVisibleStarterCards(cards, new Set(), now, 'project-a');
    expect(projectAVisible.map((c) => c.id)).toEqual(['proj-a']);
  });

  it('formats personalized time-of-day greetings in zh and en using timezone', () => {
    // 2026-12-12T12:30:00Z -> 20:30 in Asia/Shanghai (evening)
    const eveningUtc = Date.UTC(2026, 11, 12, 12, 30, 0);
    expect(formatStarterGreeting({ callName: 'Michael', timezone: 'Asia/Shanghai' }, 'zh-CN', eveningUtc)).toEqual({
      headline: 'Michael，晚上好',
      subtitle: '今晚想推进什么？',
    });
    expect(formatStarterGreeting({ callName: 'Michael', timezone: 'Asia/Shanghai' }, 'en-US', eveningUtc)).toEqual({
      headline: 'Good evening, Michael',
      subtitle: 'What would you like to move forward?',
    });

    // 2026-12-12T01:00:00Z -> 09:00 in Asia/Shanghai (morning)
    const morningUtc = Date.UTC(2026, 11, 12, 1, 0, 0);
    expect(formatStarterGreeting({ callName: 'Michael', timezone: 'Asia/Shanghai' }, 'zh', morningUtc, 'XOPC')).toEqual({
      headline: 'Michael，早上好',
      subtitle: '在「XOPC」中想推进什么？',
    });
    expect(formatStarterGreeting(undefined, 'en', morningUtc, 'XOPC')).toEqual({
      headline: expect.stringMatching(/^Good (morning|afternoon|evening)$/),
      subtitle: 'What would you like to move forward in XOPC?',
    });
  });

  it('splits summary text into clickable citation anchors and collects unmatched citations', () => {
    const citations: XopcStarterCitation[] = [
      {
        anchorText: 'PR #42',
        sourceType: 'github',
        sourceLabel: 'GitHub',
        excerpt: 'Green checks',
      },
      {
        anchorText: 'release checklist',
        sourceType: 'file',
        sourceLabel: 'Docs',
        excerpt: 'Item 3 pending',
      },
      {
        anchorText: 'missing anchor',
        sourceType: 'mail',
        sourceLabel: 'Inbox',
        excerpt: 'Follow up email',
      },
    ];
    const split = splitSummaryWithCitations(
      'Review PR #42 and verify the Release Checklist before shipping.',
      citations,
    );
    expect(split.segments.map((s) => ({ text: s.text, cited: Boolean(s.citation) }))).toEqual([
      { text: 'Review ', cited: false },
      { text: 'PR #42', cited: true },
      { text: ' and verify the ', cited: false },
      { text: 'Release Checklist', cited: true },
      { text: ' before shipping.', cited: false },
    ]);
    expect(split.unmatchedCitations.map((c) => c.sourceLabel)).toEqual(['Inbox']);
  });

  it('round-trips dismissed starter IDs and formats citation timestamps', () => {
    const serialized = serializeDismissedStarterIds(['a', 'b', 'a', '  ']);
    expect(parseDismissedStarterIds(serialized)).toEqual(['a', 'b']);

    const now = 1797088000000;
    expect(formatCitationObservedAt(now - 5 * 60_000, 'zh-CN', now)).toBe('5 分钟前');
    expect(formatCitationObservedAt(now - 5 * 60_000, 'en-US', now)).toBe('5m ago');
    expect(formatCitationObservedAt(now - 2 * 3600_000, 'en-US', now)).toBe('2h ago');
  });
});

describe('XopcChatStartersService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prefs.clear();
  });

  it('caches responses for SWR and dispatches feedback & background actions', async ({ onTestFinished }) => {
    const now = 1797088000000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    onTestFinished(() => { clock.mockRestore(); });
    const service = new XopcChatStartersService();
    mocks.request.mockResolvedValueOnce(makeEnvelope());

    const loaded = await service.load('zh-CN', 'proj-xopc');
    expect(mocks.request).toHaveBeenCalledWith(
      '/api/chat/starters?locale=zh&projectId=proj-xopc&limit=5',
      'GET',
    );
    expect(loaded.cards).toHaveLength(1);
    expect(service.cached('zh-CN', 'proj-xopc', now)?.cards).toHaveLength(1);

    mocks.request.mockResolvedValueOnce('{"ok":true}');
    await service.submitFeedback(loaded.cards[0], 'discussed', 'zh-CN', 'proj-xopc');
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/chat/starters/feedback', 'POST',
      JSON.stringify({ cardId: loaded.cards[0].id, action: 'discussed', expectedRevision: 3 }),
    );
    expect(service.cached('zh-CN', 'proj-xopc', now)?.cards).toHaveLength(0);

    const proactiveCard: XopcStarterCard = {
      id: 'inbox-1',
      source: 'proactive_inbox',
      iconKind: 'mail',
      title: 'Client reply',
      teaser: 'Draft ready',
      summary: 'Draft ready',
      citations: [],
      ctaLabel: 'Review',
      prefillPrompt: 'Review draft',
      feedbackTarget: { kind: 'proactive_item', targetId: 'item-9' },
      backgroundAction: { kind: 'approve_proactive_item', targetId: 'item-9', label: 'Approve' },
    };
    mocks.request.mockResolvedValueOnce('{"ok":true}');
    await service.submitFeedback(proactiveCard, 'less_like_this');
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/chat/starters/feedback', 'POST', JSON.stringify({ cardId: 'inbox-1', action: 'less_like_this' }),
    );

    mocks.request.mockResolvedValueOnce('{"ok":true}');
    await service.runBackgroundAction(proactiveCard);
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/proactive/inbox/item-9/act',
      'POST',
      expect.stringContaining('"action":"approve"'),
      expect.any(String),
    );

    const matterCard: XopcStarterCard = {
      id: 'matter-1',
      source: 'follow_up_matter',
      iconKind: 'calendar',
      title: 'Q4 review',
      teaser: 'Follow up',
      summary: 'Follow up',
      citations: [],
      ctaLabel: 'Open',
      prefillPrompt: 'Check Q4 review',
      feedbackTarget: { kind: 'follow_up_matter', targetId: 'm-7', expectedRevision: 4 },
    };
    for (const action of ['snoozed', 'already_done', 'discussed'] as const) {
      const before = mocks.request.mock.calls.length;
      mocks.request.mockResolvedValueOnce('{"ok":true}');
      await service.submitFeedback(matterCard, action);
      expect(mocks.request.mock.calls.slice(before)).toEqual([
        ['/api/chat/starters/feedback', 'POST', JSON.stringify({ cardId: matterCard.id, action, expectedRevision: 4 })],
      ]);
    }

    // Readiness idea local persistence
    const readinessCard: XopcStarterCard = {
      id: 'ready-1',
      source: 'welcome_readiness',
      iconKind: 'setup',
      title: 'Add project',
      teaser: 'Start workspace',
      summary: 'Start workspace',
      citations: [],
      ctaLabel: 'Setup',
      prefillPrompt: 'Help me add a project',
      feedbackTarget: { kind: 'readiness_idea', targetId: 'idea-proj' },
    };
    await service.submitFeedback(readinessCard, 'already_done');
    expect(service.dismissedIds().has('idea-proj')).toBe(true);
    expect(mocks.writePreference).toHaveBeenCalled();
  });
});

describe('HarmonyOS starter deck strings & UI compliance', () => {
  it('defines all chat_starter_* strings in both base and zh_CN resources', () => {
    const base = JSON.parse(
      readFileSync(new URL('../entry/src/main/resources/base/element/string.json', import.meta.url), 'utf8'),
    ) as { string: Array<{ name: string; value: string }> };
    const zh = JSON.parse(
      readFileSync(new URL('../entry/src/main/resources/zh_CN/element/string.json', import.meta.url), 'utf8'),
    ) as { string: Array<{ name: string; value: string }> };
    const baseKeys = new Set(base.string.map((entry) => entry.name));
    const zhKeys = new Set(zh.string.map((entry) => entry.name));
    const requiredKeys = [
      'chat_starter_deck_title',
      'chat_starter_deck_project_title',
      'chat_starter_hard_stop',
      'chat_starter_refresh',
      'chat_starter_refreshing',
      'chat_starter_menu_done',
      'chat_starter_menu_snooze',
      'chat_starter_menu_less',
      'chat_starter_evidence_title',
      'chat_starter_evidence_open',
      'chat_starter_feedback_done',
      'chat_starter_feedback_snoozed',
      'chat_starter_feedback_less',
      'chat_starter_background_started',
      'chat_starter_action_failed',
      'chat_starter_context_sources',
      'chat_starter_context_project_sources',
      'chat_starter_more_actions',
      'chat_starter_expand_hint',
    ];
    for (const key of requiredKeys) {
      expect(baseKeys.has(key), `missing ${key} in base/element/string.json`).toBe(true);
      expect(zhKeys.has(key), `missing ${key} in zh_CN/element/string.json`).toBe(true);
    }
  });

  it('wires ChatStarterDeck with Calm Intelligence primitives', () => {
    const deck = readFileSync(new URL('../entry/src/main/ets/view/ChatStarterDeck.ets', import.meta.url), 'utf8');
    const chat = readFileSync(new URL('../entry/src/main/ets/view/ChatView.ets', import.meta.url), 'utf8');
    const dialogActions = readFileSync(new URL('../entry/src/main/ets/common/dialogActions.ets', import.meta.url), 'utf8');
    expect(deck).toContain('xopcSheetOptions(');
    expect(deck).toContain('xopcContextMenuOptions(');
    expect(deck).toContain('XopcSheetHeader(');
    expect(deck).toContain('xopcMoreIcon()');
    expect(deck).toContain('xopcCloseIcon()');
    expect(dialogActions).toContain('hapticFeedbackMode: HapticFeedbackMode.ENABLED');
    expect(deck).toContain('xopcClickEffect()');
    expect(deck).not.toMatch(/['"]#[0-9a-fA-F]{6,8}['"]/);
    expect(deck).not.toContain('this.colors.scrim');
    expect(deck).toContain('.backgroundColor(this.colors.chat.canvas)');
    expect(deck.match(/\.constraintSize\(\{ minHeight: this\.deckViewportHeight \}\)/g)).toHaveLength(2);
    expect(deck.match(/\.justifyContent\(FlexAlign\.Center\)/g)).toHaveLength(2);
    expect(deck.match(/\.transition\(this\.stageTransition\(\)\)/g)).toHaveLength(2);
    expect(chat).toContain('.transition(this.starterOverlayTransition())');
  });
});
