import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  return { request: vi.fn(), connectionRevision: vi.fn(), assertConnection: vi.fn() };
});
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({ gatewaySession: mocks }));

import {
  resolveSessionRowActiveRun,
  resolveSessionRowUnreadCount,
  XopcAssistantViewModel,
} from '../entry/src/main/ets/viewmodel/assistantViewModel.ets';

const record = { agentId: 'assistant-1', conversationId: 'conversation-1', state: 'ready', displayName: 'Ada',
  appearance: 'loopi', errorMessage: null };

describe('Assistant on HarmonyOS', () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.connectionRevision.mockReturnValue(1); });

  it('loads the existing fixed conversation without creating a second one', async () => {
    mocks.request.mockResolvedValue(JSON.stringify({ ok: true, payload: record }));
    const model = new XopcAssistantViewModel();
    await model.refresh();
    expect(await model.openOrCreate()).toEqual(record);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.request).toHaveBeenCalledWith('/api/assistant');
  });

  it('creates once and reuses the returned conversation', async () => {
    mocks.request.mockResolvedValue(JSON.stringify({ ok: true, payload: record }));
    const model = new XopcAssistantViewModel();
    expect(await model.openOrCreate()).toEqual(record);
    expect(await model.openOrCreate()).toEqual(record);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.request).toHaveBeenCalledWith('/api/assistant', 'POST', '{}');
  });

  it('shares a pending creation between rapid taps', async () => {
    let finish!: (value: string) => void;
    mocks.request.mockImplementation(() => new Promise<string>((resolve) => { finish = resolve; }));
    const model = new XopcAssistantViewModel();
    const first = model.openOrCreate();
    const second = model.openOrCreate();
    finish(JSON.stringify({ ok: true, payload: record }));
    expect(await first).toEqual(record);
    expect(await second).toEqual(record);
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it('keeps the badge until the matching, visible transcript can acknowledge a loaded snapshot', async () => {
    const snapshot = { conversationId: record.conversationId, transcriptId: 'transcript-2', lastSeq: 12, unreadCount: 3 };
    const summaryEnvelope = (assistant: typeof snapshot, convUnread = 0) => JSON.stringify({
      ok: true,
      payload: {
        assistant: { ...assistant, hasActiveRun: false },
        conversations: {
          totalUnreadCount: convUnread,
          unreadConversationCount: convUnread > 0 ? 1 : 0,
          activeRunCount: 0,
          byConversation: convUnread > 0
            ? [{ conversationId: 'conv-1', transcriptId: 'tr-c1', lastSeq: 5, unreadCount: convUnread, hasActiveRun: false }]
            : [],
        },
      },
    });
    const readEnvelope = (payload: typeof snapshot) => JSON.stringify({ ok: true, payload });
    mocks.request.mockResolvedValue(summaryEnvelope(snapshot, 2));
    const model = new XopcAssistantViewModel();

    await model.refreshUnread(() => undefined);
    await model.refreshUnread(() => ({ ...snapshot, transcriptId: 'transcript-1' }));
    expect(model.unreadSnapshot?.unreadCount).toBe(3);
    expect(model.conversationsTotalUnread).toBe(2);
    expect(mocks.request.mock.calls).toEqual([['/api/sessions/unread-summary'], ['/api/sessions/unread-summary']]);

    mocks.request.mockResolvedValueOnce(summaryEnvelope(snapshot, 2)).mockResolvedValueOnce(readEnvelope({ ...snapshot, unreadCount: 1 }));
    await model.refreshUnread(() => ({ ...snapshot, lastSeq: 10 }));
    expect(mocks.request).toHaveBeenLastCalledWith('/api/assistant/read', 'POST',
      JSON.stringify({ transcriptId: 'transcript-2', lastSeq: 10 }));
    expect(model.unreadSnapshot?.unreadCount).toBe(1);
  });

  it('updates unread badges immediately on realtime session.unread.updated events', () => {
    const model = new XopcAssistantViewModel();
    model.handleSessionsEvent(
      {
        topic: 'sessions',
        seq: 1,
        event: 'session.unread.updated',
        data: {
          conversationId: 'conv-42',
          domain: 'conversations',
          transcriptId: 'tr-42',
          lastSeq: 9,
          unreadCount: 2,
          totalDomainUnread: 4,
          unreadConversationCount: 2,
          preview: { title: 'Launch', text: 'Build is green' },
          reason: 'assistant_reply',
        },
      },
      () => undefined,
      () => undefined,
    );
    expect(model.conversationsTotalUnread).toBe(4);
    expect(model.unreadItemFor('conv-42')?.unreadCount).toBe(2);

    model.handleSessionsEvent(
      {
        topic: 'sessions',
        seq: 2,
        event: 'session.unread.updated',
        data: {
          conversationId: record.conversationId,
          domain: 'assistant',
          transcriptId: 'tr-assistant',
          lastSeq: 5,
          unreadCount: 1,
          totalDomainUnread: 1,
          unreadConversationCount: 1,
          reason: 'proactive',
        },
      },
      () => undefined,
      () => undefined,
    );
    expect(model.unreadSnapshot?.unreadCount).toBe(1);
  });

  it('clears row unread counts immediately after markAllOrdinaryConversationsRead without list refresh', async () => {
    const model = new XopcAssistantViewModel();
    expect(model.unreadSummaryLoaded).toBe(false);
    expect(resolveSessionRowUnreadCount(undefined, 5, model.unreadSummaryLoaded)).toBe(5);
    expect(resolveSessionRowActiveRun(undefined, true, model.unreadSummaryLoaded)).toBe(true);

    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: {
        assistant: null,
        conversations: {
          totalUnreadCount: 5,
          unreadConversationCount: 2,
          activeRunCount: 1,
          byConversation: [
            { conversationId: 'conv-1', transcriptId: 'tr-1', lastSeq: 8, unreadCount: 3, hasActiveRun: false },
            { conversationId: 'conv-2', transcriptId: 'tr-2', lastSeq: 4, unreadCount: 2, hasActiveRun: true },
          ],
        },
      },
    }));
    await model.refreshUnread(() => undefined);
    expect(model.unreadSummaryLoaded).toBe(true);
    expect(resolveSessionRowUnreadCount(model.unreadItemFor('conv-1'), 3, model.unreadSummaryLoaded)).toBe(3);

    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: {
        assistant: null,
        conversations: {
          totalUnreadCount: 0,
          unreadConversationCount: 0,
          activeRunCount: 1,
          byConversation: [
            { conversationId: 'conv-2', transcriptId: 'tr-2', lastSeq: 4, unreadCount: 0, hasActiveRun: true },
          ],
        },
      },
    }));
    const ok = await model.markAllOrdinaryConversationsRead();
    expect(ok).toBe(true);
    expect(model.conversationsTotalUnread).toBe(0);
    expect(model.unreadSummaryLoaded).toBe(true);
    // conv-1 is absent from the sparse map, yet must resolve to 0 instead of stale list fallback 3.
    expect(model.unreadItemFor('conv-1')).toBeUndefined();
    expect(resolveSessionRowUnreadCount(model.unreadItemFor('conv-1'), 3, model.unreadSummaryLoaded)).toBe(0);
    expect(resolveSessionRowActiveRun(model.unreadItemFor('conv-1'), true, model.unreadSummaryLoaded)).toBe(false);
    // conv-2 remains in the map with active run preserved and unread count cleared.
    expect(resolveSessionRowUnreadCount(model.unreadItemFor('conv-2'), 2, model.unreadSummaryLoaded)).toBe(0);
    expect(resolveSessionRowActiveRun(model.unreadItemFor('conv-2'), false, model.unreadSummaryLoaded)).toBe(true);
  });

  it('rolls back ordinary conversations unread state and returns false on failure', async () => {
    const model = new XopcAssistantViewModel();
    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: {
        assistant: null,
        conversations: {
          totalUnreadCount: 3,
          unreadConversationCount: 1,
          activeRunCount: 0,
          byConversation: [
            { conversationId: 'conv-1', transcriptId: 'tr-1', lastSeq: 5, unreadCount: 3, hasActiveRun: false },
          ],
        },
      },
    }));
    await model.refreshUnread(() => undefined);

    mocks.request.mockRejectedValueOnce(new Error('network_down'));
    const ok = await model.markAllOrdinaryConversationsRead();
    expect(ok).toBe(false);
    expect(model.conversationsTotalUnread).toBe(3);
    expect(model.unreadItemFor('conv-1')?.unreadCount).toBe(3);
  });

  it('marks Ada unread read optimistically while preserving assistantActiveRun', async () => {
    const model = new XopcAssistantViewModel();
    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: {
        assistant: { conversationId: record.conversationId, transcriptId: 'tr-ada-1', lastSeq: 15, unreadCount: 4, hasActiveRun: true },
        conversations: { totalUnreadCount: 2, unreadConversationCount: 1, activeRunCount: 0, byConversation: [] },
      },
    }));
    await model.refreshUnread(() => undefined);
    expect(model.unreadSnapshot?.unreadCount).toBe(4);
    expect(model.assistantActiveRun).toBe(true);

    let finishRead!: (value: string) => void;
    mocks.request.mockImplementationOnce(() => new Promise<string>((resolve) => { finishRead = resolve; }));

    const pending = model.markAssistantAllRead();
    // Optimistically cleared immediately while preserving active run and ordinary conversations unread
    expect(model.unreadSnapshot?.unreadCount).toBe(0);
    expect(model.assistantActiveRun).toBe(true);
    expect(model.conversationsTotalUnread).toBe(2);

    finishRead(JSON.stringify({
      ok: true,
      payload: { conversationId: record.conversationId, transcriptId: 'tr-ada-1', lastSeq: 15, unreadCount: 0 },
    }));
    expect(await pending).toBe(true);
    expect(mocks.request).toHaveBeenLastCalledWith('/api/assistant/read', 'POST',
      JSON.stringify({ transcriptId: 'tr-ada-1', lastSeq: 15 }));
    expect(model.unreadSnapshot?.unreadCount).toBe(0);
    expect(model.assistantActiveRun).toBe(true);
  });

  it('fetches /api/assistant/unread first when unreadSnapshot is missing in markAssistantAllRead', async () => {
    const model = new XopcAssistantViewModel();
    mocks.request
      .mockResolvedValueOnce(JSON.stringify({
        ok: true,
        payload: { conversationId: record.conversationId, transcriptId: 'tr-ada-cold', lastSeq: 7, unreadCount: 2 },
      }))
      .mockResolvedValueOnce(JSON.stringify({
        ok: true,
        payload: { conversationId: record.conversationId, transcriptId: 'tr-ada-cold', lastSeq: 7, unreadCount: 0 },
      }));

    const ok = await model.markAssistantAllRead();
    expect(ok).toBe(true);
    expect(mocks.request.mock.calls).toEqual([
      ['/api/assistant/unread'],
      ['/api/assistant/read', 'POST', JSON.stringify({ transcriptId: 'tr-ada-cold', lastSeq: 7 })],
    ]);
    expect(model.unreadSnapshot?.unreadCount).toBe(0);
  });

  it('rolls back Ada unreadSnapshot on markAssistantAllRead failure while keeping assistantActiveRun', async () => {
    const model = new XopcAssistantViewModel();
    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: {
        assistant: { conversationId: record.conversationId, transcriptId: 'tr-ada-err', lastSeq: 9, unreadCount: 3, hasActiveRun: true },
        conversations: { totalUnreadCount: 0, unreadConversationCount: 0, activeRunCount: 0, byConversation: [] },
      },
    }));
    await model.refreshUnread(() => undefined);

    mocks.request.mockRejectedValueOnce(new Error('timeout'));
    const ok = await model.markAssistantAllRead();
    expect(ok).toBe(false);
    expect(model.unreadSnapshot?.unreadCount).toBe(3);
    expect(model.unreadSnapshot?.transcriptId).toBe('tr-ada-err');
    expect(model.assistantActiveRun).toBe(true);
  });
});
