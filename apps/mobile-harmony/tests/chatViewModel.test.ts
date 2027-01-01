import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  return { profile: vi.fn(() => ({ gatewayId: 'gateway', deviceId: 'device' })), queued: vi.fn(), enqueue: vi.fn(), deliverQueued: vi.fn(), failQueued: vi.fn(), history: vi.fn(), list: vi.fn(), activeRun: vi.fn(), send: vi.fn(), uuid: vi.fn(),
    replaceLatest: vi.fn(), nextTurnSuggestion: vi.fn(),
    create: vi.fn(), draft: vi.fn(), pendingInput: vi.fn(), reconcile: vi.fn(),
    subscribe: vi.fn(), unsubscribe: vi.fn(), reconnect: vi.fn(), start: vi.fn(),
    currentTransportState: vi.fn(() => ({ phase: 'connected', generation: 1, networkStatus: 'online', attempt: 0 })),
    notifyCredentialsChanged: vi.fn(),
    cachedHistory: vi.fn(), rememberHistory: vi.fn() };
});
vi.mock('../entry/src/main/ets/repository/chatRepository.ets', () => ({ XopcChatRepository: class {
  queued = mocks.queued; enqueue = mocks.enqueue; deliverQueued = mocks.deliverQueued; failQueued = mocks.failQueued;
  recoverableSend(error: Error) { return error.message === 'HTTP_503'; }
  history = mocks.history; list = mocks.list; activeRun = mocks.activeRun; send = mocks.send; uuid = mocks.uuid;
  replaceLatest = mocks.replaceLatest; nextTurnSuggestion = mocks.nextTurnSuggestion;
  create = mocks.create; draft = mocks.draft; pendingInput = mocks.pendingInput; reconcile = mocks.reconcile;
  cachedHistory = mocks.cachedHistory; rememberHistory = mocks.rememberHistory;
} }));
vi.mock('../entry/src/main/ets/service/realtimeClient.ets', () => ({ realtimeClient: {
  subscribe: mocks.subscribe, unsubscribe: mocks.unsubscribe, reconnect: mocks.reconnect,
  start: mocks.start,
  currentTransportState: mocks.currentTransportState,
  notifyCredentialsChanged: mocks.notifyCredentialsChanged,
} }));
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({ gatewaySession: {
  currentProfile: mocks.profile,
} }));
import { XopcChatViewModel } from '../entry/src/main/ets/viewmodel/chatViewModel.ets';
import { realtimeClient } from '../entry/src/main/ets/service/realtimeClient.ets';
import { chatPresentationRows } from '../entry/src/main/ets/common/chatPresentation.ets';
import { chatA2uiSurfaces } from '../entry/src/main/ets/common/chatA2ui.ets';

const page = (id: string, text: string, before = '') => ({
  session: { key: id, name: id, transcriptId: id + '-transcript', messages: [{ role: 'assistant', content: text }] },
  pagination: { hasMore: !!before, nextBeforeCursor: before },
});
describe('chat history isolation', () => {
  it('reads once and only refreshes on notification', async () => {
    vi.useFakeTimers();
    const chat = new XopcChatViewModel();
    chat.selectedId = 'one'; chat.transcriptId = 't'; chat.connection = 'connected';
    const suggestion = { id: 'slow', conversationId: 'one', transcriptId: 't', agentId: 'main',
      locale: 'en', prompt: 'Follow up', expiresAt: Date.now() + 60_000 };
    mocks.nextTurnSuggestion.mockReset().mockResolvedValue({ status: 'none' });
    try {
      chat.observeNextTurnSuggestion('en');
      await vi.advanceTimersByTimeAsync(8000);
      expect(mocks.nextTurnSuggestion).toHaveBeenCalledTimes(1);
      mocks.nextTurnSuggestion.mockResolvedValueOnce({ status: 'ready', suggestion });
      chat.observeNextTurnSuggestion('en');
      await vi.advanceTimersByTimeAsync(1200);
      expect(chat.nextTurnSuggestion?.id).toBe('slow');
      chat.observeNextTurnSuggestion('en');
      await vi.advanceTimersByTimeAsync(100);
      chat.observeNextTurnSuggestion('');
      const calls = mocks.nextTurnSuggestion.mock.calls.length;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(mocks.nextTurnSuggestion).toHaveBeenCalledTimes(calls);
      expect(chat.nextTurnSuggestion).toBeUndefined();
    } finally { chat.dispose(); vi.useRealTimers(); }
  });

  it('accepts a suggestion as text without sending', async () => {
    const chat = new XopcChatViewModel();
    chat.selectedId = 'one'; chat.transcriptId = 't'; chat.connection = 'connected';
    const suggestion = { id: 'suggestion', conversationId: 'one', transcriptId: 't', agentId: 'main',
      locale: 'en', prompt: 'Follow up', expiresAt: Date.now() + 30_000 };
    mocks.nextTurnSuggestion.mockResolvedValue({ status: 'ready', suggestion });
    try {
      chat.observeNextTurnSuggestion('en'); await Promise.resolve();
      expect(chat.acceptNextTurnSuggestion('suggestion')).toBe('Follow up');
      expect(mocks.send).not.toHaveBeenCalled();
    } finally { chat.dispose(); }
  });

  it('discards a late suggestion when the transcript changes for the same conversation', async () => {
    const chat = new XopcChatViewModel();
    chat.selectedId = 'one'; chat.transcriptId = 'old'; chat.connection = 'connected';
    const suggestion = { id: 'stale', conversationId: 'one', transcriptId: 'old', agentId: 'main',
      locale: 'en', prompt: 'Old next turn', expiresAt: Date.now() + 30_000 };
    let finish!: (response: { status: string; suggestion: typeof suggestion }) => void;
    mocks.nextTurnSuggestion.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    try {
      chat.observeNextTurnSuggestion('en');
      chat.transcriptId = 'new';
      finish({ status: 'ready', suggestion }); await Promise.resolve();
      expect(chat.nextTurnSuggestion).toBeUndefined();
      expect(chat.acceptNextTurnSuggestion('stale')).toBe('');
    } finally { chat.dispose(); }
  });

  it('invalidates music jobs as soon as the current run finishes the generation tool', () => {
    const chat = new XopcChatViewModel();
    chat.selectedId = 'one'; chat.runId = 'run'; chat.loading = true; chat.activate(); chat.loading = false;
    const finishTool = (conversationId: string, toolName: string, status: string): void => {
      realtimeClient.onEvent({ topic: 'run:run', seq: 1, event: 'tool_end',
        data: { conversationId, runId: 'run', payload: { toolCallId: 'tool', toolName, status } } });
    };
    try {
      finishTool('other', 'music_generation', 'success');
      finishTool('one', 'music_generation', 'error');
      finishTool('one', 'video_draft', 'success');
      expect(chat.musicJobsRevision).toBe(0);
      finishTool('one', 'music_generation', 'success');
      expect(chat.musicJobsRevision).toBe(1);
      expect(chat.runId).toBe('run');
    } finally { chat.dispose(); }
  });

  it.each(['success', 'cancelled', 'suspended'])('keeps the terminal status when sessions reports %s first', status => {
    const chat = new XopcChatViewModel();
    chat.selectedId = 'one'; chat.runId = 'run'; chat.loading = true; chat.activate(); chat.loading = false;
    try {
      realtimeClient.onEvent({ topic: 'sessions', seq: 1, event: 'run.completed',
        data: { conversationId: 'one', runId: 'run', status } });
      expect(chat.runId).toBe('');
      expect(chat.settledRunStatus).toBe(status);
    } finally { chat.dispose(); }
  });

  it('commits continuous deltas on a fixed deadline and flushes before terminal history reconciliation', async () => {
    vi.useFakeTimers();
    const chat = new XopcChatViewModel();
    chat.selectedId = 'one'; chat.runId = 'run'; chat.loading = true; chat.activate(); chat.loading = false;
    mocks.history.mockRejectedValue(new Error('offline'));
    let received = 0;
    const delta = () => {
      realtimeClient.onEvent({ topic: 'run:run', seq: received + 1, event: 'assistant_delta',
        data: { conversationId: 'one', runId: 'run', payload: { messageId: 'm', delta: '字', offset: received++ } } });
    };
    try {
      delta(); expect(chat.streaming).toBe('字');
      const first = chat.liveRow;
      delta(); expect(chat.liveRow).toBe(first);
      for (let index = 0; index < 4; index++) { vi.advanceTimersByTime(8); delta(); }
      expect(chat.streaming.length).toBeGreaterThan(1);
      expect(chat.streaming.length).toBeLessThan(received);
      realtimeClient.onEvent({ topic: 'run:run', seq: 99, event: 'run_end', data: { conversationId: 'one', runId: 'run', payload: {} } });
      expect(chat.liveRow?.text.length).toBe(received);
      await Promise.resolve();
      expect(chat.liveRow?.text.length).toBe(received);
    } finally { chat.dispose(); vi.useRealTimers(); }
  });
  it('prefetches only one older page silently and consumes it without another request', async () => {
    const chat = new XopcChatViewModel(); chat.connection = 'connected';
    mocks.history.mockResolvedValueOnce(page('one', 'latest', 'cursor'));
    await chat.open('one');
    let resolve!: (result: ReturnType<typeof page>) => void;
    mocks.history.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const visible = chat.rows;
    chat.prefetchOlder(); chat.prefetchOlder();
    expect(mocks.history).toHaveBeenCalledTimes(2); expect(chat.rows).toBe(visible); expect(chat.loading).toBe(false);
    const anchor = vi.fn(); const loading = chat.loadHistory(true, anchor);
    expect(anchor).not.toHaveBeenCalled();
    resolve(page('one', 'older')); await loading;
    expect(anchor).toHaveBeenCalledOnce(); expect(mocks.history).toHaveBeenCalledTimes(2);
    expect(chat.rows.map(row => row.text).join(' ')).toContain('older'); chat.dispose();
  });

  it('keeps speculative failures silent and retries when the page is actually requested', async () => {
    const chat = new XopcChatViewModel(); chat.connection = 'connected';
    mocks.history.mockResolvedValueOnce(page('one', 'latest', 'cursor')); await chat.open('one');
    mocks.history.mockRejectedValueOnce(new Error('NETWORK')); chat.prefetchOlder();
    await Promise.resolve(); expect(chat.error).toBe('');
    mocks.history.mockResolvedValueOnce(page('one', 'older')); await chat.loadHistory(true);
    expect(mocks.history).toHaveBeenCalledTimes(3); expect(chat.error).toBe(''); chat.dispose();
  });
  it('restores a persisted ambiguous request with its original retry identity', async () => {
    mocks.pendingInput.mockResolvedValue({ kind: 'append', clientMessageId: 'persisted', expectedTranscriptId: 't', delivery: 'steer',
      input: { content: 'saved', attachments: [{ type: 'audio', name: 'voice.m4a', mimeType: 'audio/mp4', size: 2, data: 'YQ==', durationSeconds: 2 }] } });
    mocks.history.mockResolvedValue({ session: { key: 'one', transcriptId: 't', messages: [] }, pagination: { hasMore: false } });
    const chat = new XopcChatViewModel(); chat.connection = 'connected'; await chat.open('one');
    expect(chat.rows).toMatchObject([{ id: 'persisted', text: 'saved', sendState: 'failed' }]);
    mocks.send.mockResolvedValue('run'); await chat.retrySend('persisted');
    expect(mocks.send).toHaveBeenCalledWith('one', 'saved', 'persisted', 't',
      [expect.objectContaining({ duration: 2, data: 'YQ==' })], [], '');
    expect(mocks.uuid).not.toHaveBeenCalled(); expect(chat.rows).toHaveLength(1); chat.dispose();
  });

  it('does not move a failed bubble below newer messages when history confirms those messages', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    mocks.uuid.mockReturnValueOnce('failed').mockReturnValueOnce('new');
    mocks.send.mockRejectedValueOnce(new Error('NETWORK')).mockResolvedValueOnce('run');
    await chat.send('first'); await chat.send('second');
    mocks.history.mockResolvedValue({ session: { key: 'one', transcriptId: 't', messages: [
      { id: 'server', role: 'user', content: 'second', metadata: { clientMessageId: 'new' } },
    ] }, pagination: { hasMore: false } });
    await chat.loadHistory(false);
    expect(chat.rows.map(row => row.id)).toEqual(['failed', 'new']);
    expect(chat.rows[0].sendState).toBe('failed'); chat.dispose();
  });
  it('enqueues before HTTP completion and preserves the bubble through failed history refreshes', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    mocks.uuid.mockReturnValue('optimistic');
    let reject!: (error: Error) => void;
    mocks.send.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    const enqueued = vi.fn(); const pending = chat.send('hello', [], [], enqueued);
    expect(enqueued).toHaveBeenCalledOnce();
    expect(chat.rows).toMatchObject([{ id: 'optimistic', text: 'hello', sendState: 'sending' }]);
    mocks.history.mockResolvedValue({ session: { key: 'one', transcriptId: 't', messages: [] }, pagination: { hasMore: false } });
    await chat.loadHistory(false);
    expect(chat.rows[0].sendState).toBe('sending');
    reject(new Error('NETWORK')); expect(await pending).toBe(false);
    expect(chat.rows[0].sendState).toBe('failed');
    expect(chat.error).toBe('NETWORK');
    await chat.loadHistory(false); expect(chat.rows).toHaveLength(1);
    expect(chat.rows[0].sendState).toBe('failed');
    chat.dispose();
  });
  it('reconciles an optimistic steering input with its transcript row', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected'; chat.runId = 'current-run';
    mocks.uuid.mockReturnValue('follow-up');
    let accept!: (runId: string) => void;
    mocks.send.mockImplementationOnce(() => new Promise(resolve => { accept = resolve; }));
    const sending = chat.send('next question');
    expect(chat.rows).toMatchObject([{ id: 'follow-up', sendState: 'sending' }]);
    mocks.history.mockResolvedValue({ session: { key: 'one', transcriptId: 't', messages: [] }, pagination: { hasMore: false } });
    await chat.loadHistory(false); expect(chat.rows).toHaveLength(1);
    accept('current-run'); expect(await sending).toBe(true); expect(chat.rows).toMatchObject([{ id: 'follow-up', sendState: 'sent' }]);
    mocks.history.mockResolvedValue({ session: { key: 'one', transcriptId: 't', messages: [
      { id: 'server-follow-up', role: 'user', content: 'next question', metadata: { clientMessageId: 'follow-up' } },
    ] }, pagination: { hasMore: false } });
    await chat.loadHistory(false); expect(chat.rows.map(row => row.id)).toEqual(['follow-up']); chat.dispose();
  });
  it('shows a retryable message if steering fails', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected'; chat.runId = 'current-run';
    mocks.uuid.mockReturnValue('failed-follow-up'); mocks.send.mockRejectedValue(new Error('NETWORK'));
    expect(await chat.send('next question')).toBe(false);
    expect(chat.rows).toMatchObject([{ id: 'failed-follow-up', sendState: 'failed' }]); chat.dispose();
  });

  it('retries the original payload in place after newer messages and deduplicates repeated taps', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    mocks.uuid.mockReturnValueOnce('failed').mockReturnValueOnce('new');
    mocks.send.mockRejectedValueOnce(new Error('NETWORK')).mockResolvedValueOnce('run');
    const file = { type: 'image', name: 'photo.png', mimeType: 'image/png', size: 1, data: 'YQ==' };
    const refs = [{ kind: 'note', sourceId: 'note', expectedVersion: 'v1' }];
    await chat.send('first', [file], refs);
    await chat.send('second');
    let resolve!: (run: string) => void;
    mocks.send.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const retry = chat.retrySend('failed');
    expect(await chat.retrySend('failed')).toBe(false);
    expect(chat.rows.map(row => row.id)).toEqual(['failed', 'new']);
    expect(chat.rows[0].sendState).toBe('sending');
    expect(mocks.send.mock.calls[2]).toEqual(mocks.send.mock.calls[0]);
    resolve('run'); expect(await retry).toBe(true);
    expect(chat.rows).toHaveLength(2); expect(chat.rows[0].sendState).toBe('sent');
    expect(mocks.uuid).toHaveBeenCalledTimes(2); chat.dispose();
  });

  it('does not mark a confirmed history message failed when its HTTP acknowledgement is lost', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    mocks.uuid.mockReturnValue('input-1');
    let reject!: (error: Error) => void;
    mocks.send.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    const pending = chat.send('hello');
    mocks.history.mockResolvedValue(sentPage(true)); await chat.loadHistory(false);
    reject(new Error('TIMEOUT')); expect(await pending).toBe(true);
    expect(chat.rows).toHaveLength(1); expect(chat.rows[0].sendState).toBeUndefined();
    expect(await chat.retrySend('input-1')).toBe(false); chat.dispose();
  });
  it('keeps the execution slot on a direct final history response and later refreshes', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    mocks.uuid.mockReturnValue('input-activity'); mocks.send.mockResolvedValue('run');
    await chat.send('hello');
    const result = { session: { key: 'one', transcriptId: 't', messages: [
      { id: 'user-row', role: 'user', content: 'hello', metadata: { clientMessageId: 'input-activity' } },
      { id: 'assistant-row', role: 'assistant', content: 'done' },
    ] }, pagination: { hasMore: false } };
    mocks.history.mockResolvedValue(result); await chat.loadHistory(false);
    expect(chat.rows[1]).toMatchObject({ id: 'assistant-row', executionActivity: true });
    await chat.loadHistory(false);
    expect(chat.rows[1].executionActivity).toBe(true); chat.dispose();
  });

  it('keeps failed messages when switching conversations and isolates retry targets', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    mocks.uuid.mockReturnValue('failed'); mocks.send.mockRejectedValue(new Error('NETWORK'));
    await chat.send('first');
    mocks.history.mockImplementation(async id => ({ session: { key: id, messages: [] }, pagination: { hasMore: false } }));
    await chat.open('two'); expect(chat.rows).toEqual([]);
    expect(await chat.retrySend('failed')).toBe(false);
    await chat.open('one'); expect(chat.rows).toMatchObject([{ id: 'failed', sendState: 'failed' }]);
    chat.dispose();
  });

  it('creates an immediately retryable bubble offline and a distinct bubble for identical new input', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'offline';
    mocks.uuid.mockReturnValueOnce('a').mockReturnValueOnce('b');
    const enqueued = vi.fn(); await chat.send('hello', [], [], enqueued);
    await chat.send('hello');
    expect(enqueued).toHaveBeenCalledOnce(); expect(mocks.send).not.toHaveBeenCalled();
    expect(chat.rows.map(row => [row.id, row.sendState])).toEqual([['a', 'failed'], ['b', 'failed']]);
    chat.dispose();
  });
  const sentPage = (confirmed: boolean, transcriptId = 't') => ({ session: { key: 'one', transcriptId,
    messages: confirmed ? [{ id: 'server-row', role: 'user', content: 'hello', metadata: { clientMessageId: 'input-1' } }] : [] },
    pagination: { hasMore: false } });
  it('retains an accepted message until history confirms it, even without an active run yet', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    mocks.uuid.mockReturnValue('input-1'); mocks.send.mockResolvedValue(''); mocks.history.mockResolvedValue(sentPage(false));
    expect(await chat.send('hello')).toBe(true);
    expect(chat.rows.map(row => row.id)).toEqual(['input-1']);
    await chat.loadHistory(false); expect(chat.rows.map(row => row.id)).toEqual(['input-1']);
    mocks.history.mockResolvedValue(sentPage(true)); await chat.loadHistory(false);
    expect(chat.rows.map(row => row.id)).toEqual(['input-1']); expect(chat.rows[0].text).toBe('hello');
    await chat.loadHistory(false); expect(chat.rows).toHaveLength(1); chat.dispose();
  });
  it('ignores a pre-acceptance history response that arrives after sending', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    let finish!: (value: ReturnType<typeof sentPage>) => void;
    mocks.history.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const stale = chat.loadHistory(false);
    mocks.uuid.mockReturnValue('input-1'); mocks.send.mockResolvedValue('run'); await chat.send('hello');
    finish(sentPage(false)); await stale;
    expect(chat.rows.map(row => row.id)).toEqual(['input-1']); expect(chat.runId).toBe('run'); chat.dispose();
  });
  it('does not duplicate a message when history confirms it before the send response', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    let finish!: (value: string) => void;
    mocks.uuid.mockReturnValue('input-1'); mocks.send.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const sending = chat.send('hello');
    mocks.history.mockResolvedValue(sentPage(true)); await chat.loadHistory(false);
    finish('run'); await sending;
    expect(chat.rows.map(row => row.id)).toEqual(['input-1']); chat.dispose();
  });
  it('clears pending presentation rows on transcript reset and conversation switch', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    mocks.history.mockResolvedValue(sentPage(false)); await chat.loadHistory(false);
    mocks.uuid.mockReturnValue('input-1'); mocks.send.mockResolvedValue('run'); await chat.send('hello');
    mocks.history.mockResolvedValue(sentPage(false, 'reset')); await chat.loadHistory(false); expect(chat.rows).toEqual([]);
    await chat.send('hello');
    mocks.history.mockResolvedValue({ ...sentPage(false), session: { key: 'two', transcriptId: 'two-t', messages: [] } });
    await chat.open('two'); expect(chat.rows).toEqual([]); chat.dispose();
  });
  it('retains accepted attachments and references while history is behind or unavailable', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    mocks.uuid.mockReturnValue('input-1'); mocks.send.mockResolvedValue('run');
    const refs = [{ kind: 'note', sourceId: 'note', title: 'Notes' }];
    await chat.send('hello', [{ type: 'image', name: 'a.png', mimeType: 'image/png', size: 1, data: 'YQ==' }], refs);
    mocks.history.mockRejectedValueOnce(new Error('OFFLINE')); await chat.loadHistory(false);
    mocks.history.mockResolvedValue(sentPage(false)); await chat.loadHistory(false);
    expect(chat.rows[0].refs).toEqual(refs); expect(chat.rows[0].media?.[0].uri).toBe('data:image/png;base64,YQ==');
    chat.dispose();
  });
  it('releases loading after receipt lookup failure and allows history retry', async () => {
    mocks.reconcile.mockRejectedValueOnce(new Error('OFFLINE'));
    mocks.cachedHistory.mockResolvedValue(page('one', 'saved'));
    const chat = new XopcChatViewModel();
    await chat.open('one');
    expect(chat.loading).toBe(false);
    expect(chat.error).toBe('OFFLINE');
    mocks.history.mockResolvedValue(page('one', 'fresh'));
    mocks.activeRun.mockResolvedValue({ active: false });
    await chat.retryHistory();
    expect(chat.rows[0].text).toBe('fresh');
    chat.dispose();
  });
  it('seeds saved history while offline and replaces it with an authoritative response', async () => {
    mocks.cachedHistory.mockResolvedValue(page('one', 'saved')); mocks.history.mockRejectedValueOnce(new Error('OFFLINE'));
    const chat = new XopcChatViewModel(); await chat.open('one');
    expect(chat.rows[0].text).toBe('saved'); expect(chat.cachedHistory).toBe(true);
    chat.connection = 'connected'; expect(await chat.send('unsafe cached send')).toBe(false);
    mocks.history.mockResolvedValueOnce(page('one', 'fresh')); await chat.retryHistory();
    expect(chat.rows[0].text).toBe('fresh'); expect(chat.cachedHistory).toBe(false); chat.dispose();
  });
  it('never lets a delayed cache overwrite the network or another conversation', async () => {
    let resolve!: (value: ReturnType<typeof page>) => void;
    mocks.cachedHistory.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    mocks.history.mockResolvedValueOnce(page('one', 'fresh'));
    const chat = new XopcChatViewModel(); await chat.open('one'); resolve(page('one', 'stale')); await Promise.resolve();
    expect(chat.rows[0].text).toBe('fresh'); expect(chat.cachedHistory).toBe(false);
    mocks.cachedHistory.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    mocks.history.mockRejectedValueOnce(new Error('OFFLINE')); await chat.open('two');
    mocks.history.mockResolvedValueOnce(page('three', 'current')); await chat.open('three'); resolve(page('two', 'wrong')); await Promise.resolve();
    expect(chat.rows[0].text).toBe('current'); chat.dispose();
  });
  it.each(['reset', 'gap'])('does not stitch retained pages across a transcript %s', async reason => {
    const history = (ids: string[], transcriptId = 't') => ({ session: { key: 'one', transcriptId, messages: ids.map(id => ({ id, role: 'user', content: id })) }, pagination: { hasMore: true, nextBeforeCursor: ids[0] } });
    mocks.history.mockResolvedValueOnce(history(['3', '4']));
    const chat = new XopcChatViewModel(); await chat.open('one');
    mocks.history.mockResolvedValueOnce(history(['1', '2'])); await chat.loadHistory(true);
    mocks.history.mockResolvedValueOnce(history(reason === 'reset' ? ['3', '4'] : ['8', '9'], reason === 'reset' ? 'new' : 't'));
    await chat.loadHistory(false);
    expect(chat.rows.map(row => row.id)).toEqual(reason === 'reset' ? ['3', '4'] : ['8', '9']);
    chat.dispose();
  });
  it('retains loaded older pages and cursor when the latest page overlaps', async () => {
    const history = (ids: string[], cursor: string) => ({ session: { key: 'one', transcriptId: 't', messages: ids.map(id => ({ id, role: 'user', content: id })) }, pagination: { hasMore: !!cursor, nextBeforeCursor: cursor } });
    mocks.history.mockResolvedValueOnce(history(['3', '4'], 'older'));
    const chat = new XopcChatViewModel(); await chat.open('one');
    mocks.history.mockResolvedValueOnce(history(['1', '2', '3'], 'oldest')); await chat.loadHistory(true);
    mocks.history.mockResolvedValueOnce(history(['3', '4', '5'], 'head-cursor')); await chat.loadHistory(false);
    expect(chat.rows.map(row => row.id)).toEqual(['1', '2', '3', '4', '5']);
    mocks.history.mockResolvedValueOnce(history(['0'], '')); await chat.loadHistory(true);
    expect(mocks.history).toHaveBeenLastCalledWith('one', 'oldest', 't');
    expect(chat.rows.map(row => row.id)).toEqual(['0', '1', '2', '3', '4', '5']); chat.dispose();
  });
  beforeEach(() => { vi.resetAllMocks(); mocks.queued.mockResolvedValue([]); mocks.draft.mockResolvedValue(undefined); mocks.reconcile.mockResolvedValue(undefined);
    mocks.activeRun.mockResolvedValue({ active: false }); mocks.rememberHistory.mockResolvedValue(undefined);
    mocks.currentTransportState.mockReturnValue({ phase: 'connected', generation: 1, networkStatus: 'online', attempt: 0 }); });
  it('never enqueues an interrupted send under a newly selected gateway', async () => {
    const chat = new XopcChatViewModel();
    chat.selectedId = 'one'; chat.transcriptId = 't'; chat.connection = 'connected';
    mocks.uuid.mockReturnValueOnce('local');
    mocks.send.mockImplementationOnce(async () => {
      mocks.profile.mockReturnValue({ gatewayId: 'other', deviceId: 'device' });
      throw new Error('HTTP_503');
    });
    try {
      expect(await chat.send('hello')).toBe(false);
      expect(mocks.enqueue).not.toHaveBeenCalled();
    } finally { chat.dispose(); }
  });

  it('retries a failed history sync while the transport remains connected', async () => {
    vi.useFakeTimers();
    const chat = new XopcChatViewModel();
    try {
      mocks.history.mockRejectedValueOnce(new Error('HTTP_503')).mockResolvedValue(page('one', 'restored'));
      chat.activate();
      await chat.open('one');
      expect(chat.connectionError).toBe('HTTP_503');
      await vi.advanceTimersByTimeAsync(2000);
      expect(mocks.history).toHaveBeenCalledTimes(2);
      expect(chat.connectionError).toBe('');
      expect(chat.subscriptionSyncState).toBe('live');
      await vi.advanceTimersByTimeAsync(20000);
      expect(mocks.history).toHaveBeenCalledTimes(2);
    } finally { chat.dispose(); vi.useRealTimers(); }
  });
  it('queues a new chat before its first network request and pins task messages to their own session', async () => {
    const chat = new XopcChatViewModel();
    chat.connection = 'network_offline';
    chat.selectedId = 'draft'; chat.localDraft = true;
    mocks.uuid.mockReturnValueOnce('first').mockReturnValueOnce('follow').mockReturnValueOnce('task-input');
    try {
      expect(await chat.send('first')).toBe(true);
      expect(await chat.send('second')).toBe(true);
      expect(mocks.enqueue.mock.calls.slice(0, 2).map(([item]) => [item.id, item.startsConversation]))
        .toEqual([['first', true], ['follow', true]]);
      chat.localDraft = false;
      chat.selectedId = 'task-chat'; chat.taskId = 'task-id'; chat.transcriptId = 'task-t';
      expect(await chat.send('continue')).toBe(true);
      expect(mocks.enqueue).toHaveBeenLastCalledWith(expect.objectContaining({
        conversationId: 'task-chat', taskId: 'task-id', transcriptId: 'task-t', startsConversation: false,
      }));
      expect(chat.canQueue('/reset')).toBe(false);
      expect(mocks.send).not.toHaveBeenCalled();
    } finally { chat.dispose(); }
  });
  it('persists two offline sends and automatically resumes FIFO after a restart and a transient failure', async () => {
    vi.useFakeTimers();
    const rows: Array<{ id: string }> = [];
    mocks.queued.mockImplementation(async () => [...rows]);
    mocks.enqueue.mockImplementation(async item => { rows.push(item); });
    mocks.uuid.mockReturnValueOnce('first').mockReturnValueOnce('second');
    mocks.history.mockResolvedValue(page('one', 'history'));
    const chat = new XopcChatViewModel();
    const restored = new XopcChatViewModel();
    try {
      chat.activate();
      await chat.open('one');
      realtimeClient.onTransportState({ phase: 'offline', generation: 1, networkStatus: 'offline', attempt: 0 });
      expect(await chat.send('same')).toBe(true);
      expect(await chat.send('same')).toBe(true);
      expect(chat.rows.slice(-2).map(row => row.sendState)).toEqual(['queued', 'queued']);
      expect(mocks.send).not.toHaveBeenCalled();
      chat.dispose();
      mocks.currentTransportState.mockReturnValue({ phase: 'offline', generation: 1, networkStatus: 'offline', attempt: 0 });
      restored.activate();
      await restored.open('one');
      expect(restored.rows.slice(-2).map(row => row.id)).toEqual(['first', 'second']);
      mocks.deliverQueued.mockRejectedValueOnce(new Error('HTTP_503')).mockImplementation(async item => {
        expect(rows.shift()?.id).toBe(item.id);
        return '';
      });
      realtimeClient.onTransportState({ phase: 'connected', generation: 2, networkStatus: 'online', attempt: 0 });
      await vi.advanceTimersByTimeAsync(2000);
      expect(mocks.deliverQueued.mock.calls.map(([item]) => item.id)).toEqual(['first', 'first', 'second']);
      expect(rows).toHaveLength(0);
    } finally { restored.dispose(); vi.useRealTimers(); }
  });
  it('keeps short interruptions quiet and offers a retry only for a sustained outage', () => {
    vi.useFakeTimers();
    const chat = new XopcChatViewModel(); chat.activate();
    try {
      realtimeClient.onTransportState({ phase: 'offline', generation: 1, networkStatus: 'offline', attempt: 0 });
      vi.advanceTimersByTime(700);
      realtimeClient.onTransportState({ phase: 'backoff', generation: 1, networkStatus: 'online', attempt: 1 });
      vi.advanceTimersByTime(700);
      expect(chat.connectionNotice).toBe('');
      realtimeClient.onTransportState({ phase: 'connected', generation: 2, networkStatus: 'online', attempt: 0 });
      vi.advanceTimersByTime(8000);
      expect(chat.connectionNotice).toBe('');

      realtimeClient.onTransportState({ phase: 'backoff', generation: 2, networkStatus: 'online', attempt: 1 });
      vi.advanceTimersByTime(3000);
      expect(chat.connectionNotice).toBe('progress');
      vi.advanceTimersByTime(9000);
      expect(chat.connectionNotice).toBe('retry');
      realtimeClient.onTransportState({ phase: 'offline', generation: 2, networkStatus: 'offline', attempt: 1 });
      realtimeClient.onTransportState({ phase: 'backoff', generation: 2, networkStatus: 'online', attempt: 2 });
      expect(chat.connectionNotice).toBe('progress');
      vi.advanceTimersByTime(12000);
      chat.reconnect();
      expect(mocks.reconnect).toHaveBeenCalledOnce();
      expect(chat.connectionNotice).toBe('progress');
      realtimeClient.onTransportState({ phase: 'connected', generation: 3, networkStatus: 'online', attempt: 0 });
      expect(chat.connectionNotice).toBe('');
    } finally { chat.dispose(); vi.useRealTimers(); }
  });
  it('resyncs saved history when realtime recovers before the interrupted history request settles', async () => {
    let failHistory!: (error: Error) => void;
    mocks.cachedHistory.mockResolvedValue(page('one', 'saved'));
    mocks.history.mockImplementationOnce(() => new Promise((_resolve, reject) => { failHistory = reject; }));
    mocks.history.mockResolvedValue(page('one', 'fresh'));
    const chat = new XopcChatViewModel(); chat.activate();
    try {
      realtimeClient.onTransportState({ phase: 'backoff', generation: 1, networkStatus: 'online', attempt: 1 });
      const opening = chat.open('one');
      await vi.waitFor(() => expect(mocks.history).toHaveBeenCalledOnce());
      expect(chat.rows[0].text).toBe('saved');
      realtimeClient.onTransportState({ phase: 'connected', generation: 2, networkStatus: 'online', attempt: 0 });
      failHistory(new Error('NETWORK_TIMEOUT'));
      await opening;
      await vi.waitFor(() => expect(chat.rows[0].text).toBe('fresh'));
      expect(mocks.history).toHaveBeenCalledTimes(2);
      expect(chat.cachedHistory).toBe(false);
      expect(chat.error).toBe('');
      expect(mocks.send).not.toHaveBeenCalled();
    } finally { chat.dispose(); }
  });
  it('opens a requested conversation and switches run subscriptions', async () => {
    mocks.history.mockImplementation(async (id) => page(id, id));
    mocks.activeRun.mockImplementation(async (id) => ({ active: true, runId: id + '-run' }));
    const chat = new XopcChatViewModel(); chat.start('first');
    await vi.waitFor(() => expect(chat.runId).toBe('first-run'));
    await chat.open('second');
    expect(chat.selectedId).toBe('second'); expect(chat.rows[0].text).toBe('second');
    expect(mocks.unsubscribe).toHaveBeenCalledWith('run:first-run');
    expect(mocks.subscribe).toHaveBeenCalledWith('run:second-run');
    expect(mocks.create).not.toHaveBeenCalled();
    chat.dispose();
  });
  it('does not start a second recovery when an opening conversation becomes active', async () => {
    let finishReconcile!: () => void;
    mocks.reconcile.mockImplementationOnce(() => new Promise<void>(resolve => { finishReconcile = resolve; }));
    mocks.history.mockResolvedValue(page('selected', 'ready'));
    const chat = new XopcChatViewModel();
    const opening = chat.open('selected');
    await vi.waitFor(() => expect(mocks.reconcile).toHaveBeenCalledWith('selected'));
    chat.activate();
    await Promise.resolve();
    expect(mocks.history).not.toHaveBeenCalled();
    finishReconcile();
    await opening;
    expect(mocks.history).toHaveBeenCalledTimes(1);
    chat.dispose();
  });
  it('clears the previous agent and project while the next history loads', async () => {
    let finish!: (value: unknown) => void;
    mocks.history.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const chat = new XopcChatViewModel(); chat.agentId = 'old-agent'; chat.projectId = 'old-project';
    const pending = chat.open('next');
    expect(chat.agentId).toBe(''); expect(chat.projectId).toBe('');
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    finish(page('next', 'next')); await pending; chat.dispose();
  });
  it('preserves the selected draft agent when reconciliation materializes before history loads', async () => {
    mocks.draft.mockResolvedValueOnce({ conversationId: 'draft', createdAt: '2026-09-27T00:00:00.000Z', creation: {
      agentId: 'reviewer', projectId: null, execution: null, temporary: false, model: 'provider/model', thinkingLevel: 'off',
    } }).mockResolvedValueOnce(undefined);
    mocks.history.mockResolvedValue(page('draft', 'ready'));
    const chat = new XopcChatViewModel(); await chat.open('draft');
    expect(chat.agentId).toBe('reviewer'); expect(chat.rows[0].text).toBe('ready'); chat.dispose();
  });
  it('preserves the empty local draft surface through a realtime history refresh', async () => {
    mocks.draft.mockResolvedValue({ conversationId: 'draft', createdAt: '2026-09-27T00:00:00.000Z', creation: {
      agentId: 'reviewer', projectId: null, execution: null, temporary: false, model: '', thinkingLevel: 'off',
    } });
    mocks.history.mockResolvedValue({ localDraft: true,
      session: { key: 'draft', agentId: 'reviewer', messages: [] }, pagination: { hasMore: false } });
    const chat = new XopcChatViewModel();
    await chat.open('draft');
    await chat.retryHistory();
    expect(chat.localDraft).toBe(true);
    expect(chat.rows).toEqual([]);
    mocks.history.mockResolvedValue(page('draft', 'ready'));
    await chat.retryHistory();
    expect(chat.localDraft).toBe(false);
    chat.dispose();
  });
  it('carries an explicit agent switch into the new local conversation', async () => {
    mocks.create.mockResolvedValue('draft');
    mocks.draft.mockResolvedValue({ conversationId: 'draft', createdAt: '2026-09-27T00:00:00.000Z', creation: {
      agentId: 'reviewer', projectId: 'project-a', execution: null, temporary: false, model: '', thinkingLevel: 'off',
    } });
    const chat = new XopcChatViewModel(); chat.projectId = 'project-a'; await chat.create('reviewer');
    expect(mocks.create).toHaveBeenCalledWith('project-a', 'reviewer', undefined);
    expect(chat.selectedId).toBe('draft'); expect(chat.agentId).toBe('reviewer'); chat.dispose();
  });
  it('opens one local draft while offline history is pending and ignores the late history', async () => {
    let finish!: (value: unknown) => void;
    mocks.history.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const chat = new XopcChatViewModel();
    chat.connection = 'network_offline';
    const loading = chat.open('old');
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    mocks.create.mockResolvedValueOnce('draft');
    mocks.draft.mockResolvedValue({ conversationId: 'draft', creation: { agentId: 'writer' } });
    await Promise.all([chat.create('writer'), chat.create('writer')]);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(chat.selectedId).toBe('draft');
    expect(chat.localDraft).toBe(true);
    finish(page('old', 'late'));
    await loading;
    expect(chat.selectedId).toBe('draft');
    expect(chat.rows).toEqual([]);
    chat.dispose();
  });

  it('does not let a late create clear the loading state of a selected conversation', async () => {
    let finishCreate!: (id: string) => void;
    let finishHistory!: (value: unknown) => void;
    mocks.create.mockImplementation(() => new Promise<string>(resolve => { finishCreate = resolve; }));
    mocks.history.mockImplementation(() => new Promise(resolve => { finishHistory = resolve; }));
    const chat = new XopcChatViewModel(); const creating = chat.create();
    const opening = chat.open('chosen'); finishCreate('late-created'); await creating;
    expect(chat.selectedId).toBe('chosen'); expect(chat.loading).toBe(true);
    await vi.waitFor(() => expect(finishHistory).toBeTypeOf('function'));
    finishHistory(page('chosen', 'chosen')); await opening;
    expect(chat.loading).toBe(false); chat.dispose();
  });
  it('ignores a slow previous conversation when a new conversation is opened', async () => {
    let finish!: (value: unknown) => void;
    mocks.history.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const chat = new XopcChatViewModel(); const old = chat.open('old');
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    mocks.history.mockResolvedValueOnce(page('new', 'new history'));
    await chat.open('new'); finish(page('old', 'old history')); await old;
    expect(chat.selectedId).toBe('new'); expect(chat.rows[0].text).toBe('new history');
    expect(chat.title).toBe('new'); expect(chat.loading).toBe(false);
  });
  it('deduplicates older-page requests and ignores stale pages after a new snapshot', async () => {
    const chat = new XopcChatViewModel(); mocks.history.mockResolvedValueOnce(page('one', 'initial', 'cursor'));
    await chat.open('one');
    let finish!: (value: unknown) => void;
    mocks.history.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const older = chat.loadHistory(true); await chat.loadHistory(true);
    expect(mocks.history).toHaveBeenCalledTimes(2);
    mocks.history.mockResolvedValueOnce(page('one', 'fresh'));
    await chat.loadHistory(false); finish(page('one', 'outdated older')); await older;
    expect(chat.rows.map((row) => row.text)).toEqual(['fresh']); expect(chat.hasOlder).toBe(false);
  });
  it('does not apply a response after the view is disposed', async () => {
    let finish!: (value: unknown) => void;
    mocks.history.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const chat = new XopcChatViewModel(); const loading = chat.open('one');
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    chat.dispose();
    finish(page('one', 'late')); await loading; expect(chat.rows).toEqual([]);
  });
  it('retries an attachment-only ambiguous send with the same message identity', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    mocks.uuid.mockReturnValue('input-1'); mocks.send.mockRejectedValueOnce(new Error('NETWORK')).mockResolvedValueOnce('run-1');
    const attachment = { type: 'document', name: 'a.txt', mimeType: 'text/plain', size: 1, data: 'YQ==' };
    expect(await chat.send('', [attachment])).toBe(false);
    expect(await chat.retrySend('input-1')).toBe(true);
    expect(mocks.uuid).toHaveBeenCalledOnce();
    expect(mocks.send.mock.calls.map((call) => call[2])).toEqual(['input-1', 'input-1']);
    expect(mocks.send.mock.calls[1][4]).toEqual([attachment]); expect(chat.rows[0].text).toBe('');
    expect(chat.rows[0].media?.[0]).toMatchObject({ name: 'a.txt', uri: 'data:text/plain;base64,YQ==' });
  });
  it('uses a new input identity after changing an attachment', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    mocks.uuid.mockReturnValueOnce('input-1').mockReturnValueOnce('input-2'); mocks.send.mockRejectedValue(new Error('NETWORK'));
    const attachment = { type: 'document', name: 'a.txt', mimeType: 'text/plain', size: 1, data: 'YQ==' };
    await chat.send('same text', [attachment]); await chat.send('same text', [{ ...attachment, data: 'Yg==' }]);
    expect(mocks.send.mock.calls.map((call) => call[2])).toEqual(['input-1', 'input-2']);
  });
  it('reports a confirmed missing conversation and keeps offline failures available for retry', async () => {
    const unavailable = vi.fn();
    mocks.history.mockRejectedValueOnce(new Error('NETWORK'))
      .mockRejectedValueOnce(Object.assign(new Error('HTTP_404'), { status: 404 }));
    const chat = new XopcChatViewModel(); chat.start('missing', unavailable);
    await vi.waitFor(() => expect(chat.error).toBe('NETWORK'));
    expect(unavailable).not.toHaveBeenCalled();
    await chat.retryHistory();
    expect(unavailable).toHaveBeenCalledExactlyOnceWith('missing');
    expect(mocks.create).not.toHaveBeenCalled(); chat.dispose();
  });
  it('preserves root selection and hands realtime ownership back after detail', async () => {
    mocks.history.mockImplementation(async (id) => page(id, id));
    mocks.activeRun.mockImplementation(async (id) => ({ active: true, runId: id + '-run' }));
    const root = new XopcChatViewModel(); root.start('main');
    await vi.waitFor(() => expect(root.runId).toBe('main-run'));
    const detail = new XopcChatViewModel(); detail.start('detail');
    await vi.waitFor(() => expect(detail.runId).toBe('detail-run'));
    expect(root.selectedId).toBe('main'); expect(mocks.unsubscribe).toHaveBeenCalledWith('run:main-run');
    detail.dispose(); root.activate();
    await vi.waitFor(() => expect(mocks.subscribe.mock.calls.at(-1)).toEqual(['run:main-run']));
    expect(root.rows[0].text).toBe('main'); root.dispose();
  });
  it('does not take realtime ownership when mounting a hidden chat', async () => {
    mocks.history.mockImplementation(async (id) => page(id, id));
    mocks.activeRun.mockImplementation(async (id) => ({ active: true, runId: id + '-run' }));
    const visible = new XopcChatViewModel();
    visible.start('visible');
    await vi.waitFor(() => expect(visible.runId).toBe('visible-run'));
    const hidden = new XopcChatViewModel();
    hidden.start('hidden', undefined, false);
    await vi.waitFor(() => expect(hidden.loading).toBe(false));

    expect(mocks.unsubscribe).not.toHaveBeenCalledWith('run:visible-run');
    expect(mocks.subscribe).not.toHaveBeenCalledWith('run:hidden-run');

    hidden.activate();
    await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledWith('run:hidden-run'));
    expect(mocks.unsubscribe).toHaveBeenCalledWith('run:visible-run');
    hidden.dispose();
    visible.dispose();
  });
  it('does not apply a late create after disposal', async () => {
    let finish!: (value: string) => void;
    mocks.create.mockImplementation(() => new Promise<string>((resolve) => { finish = resolve; }));
    const chat = new XopcChatViewModel(); const creating = chat.create(); chat.dispose(); finish('late'); await creating;
    expect(chat.selectedId).toBe(''); expect(mocks.history).not.toHaveBeenCalled();
  });
  it('steers while running without resetting the live response', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected'; chat.runId = 'run'; chat.streaming = 'in progress';
    mocks.uuid.mockReturnValue('queued'); mocks.send.mockResolvedValue('run');
    expect(await chat.send('next turn')).toBe(true); expect(chat.streaming).toBe('in progress');
    expect(chat.rows).toMatchObject([{ id: 'queued', sendState: 'sent' }]);
  });
  it('keeps distinct send identities and forwards references', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    mocks.uuid.mockReturnValueOnce('a').mockReturnValueOnce('b').mockReturnValueOnce('c'); mocks.send.mockRejectedValue(new Error('network'));
    await chat.send('text'); await chat.send('text');
    const refs = [{ kind: 'note', sourceId: 'n', expectedVersion: '1' }]; await chat.send('text', [], refs);
    expect(mocks.send.mock.calls.map(call => call[2])).toEqual(['a', 'b', 'c']); expect(mocks.send.mock.calls[2][5]).toEqual(refs);
  });
  it('sends a reference-only message', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    mocks.uuid.mockReturnValue('reference'); mocks.send.mockResolvedValue('run');
    expect(await chat.send('', [], [{ kind: 'task', sourceId: 't', expectedVersion: '2' }])).toBe(true);
    expect(chat.rows[0].refs).toEqual([{ kind: 'task', sourceId: 't', expectedVersion: '2' }]);
  });
  it('replaces the latest turn and reloads authoritative history', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    mocks.replaceLatest.mockResolvedValue('replacement-run');
    mocks.history.mockResolvedValue({ session: { key: 'one', transcriptId: 't', messages: [
      { id: 'replacement', role: 'user', turnId: 'replacement-run', content: 'revised' },
    ] }, pagination: { hasMore: false } });
    expect(await chat.replaceLatest('old-turn', 'revised')).toBe(true);
    expect(mocks.replaceLatest).toHaveBeenCalledWith('one', 'old-turn', 'revised', [], []);
    expect(chat.rows).toMatchObject([{ text: 'revised', turnId: 'replacement-run' }]);
    expect(chat.runId).toBe('replacement-run'); chat.dispose();
  });
  it('shows an uploaded image immediately without adding its filename to message text', async () => {
    const chat = new XopcChatViewModel(); chat.selectedId = 'one'; chat.connection = 'connected';
    mocks.uuid.mockReturnValue('image-input'); mocks.send.mockResolvedValue('run');
    await chat.send('Look at this', [{ type: 'image', name: 'photo.png', mimeType: 'image/png', size: 1, data: 'YQ==' }]);
    expect(chat.rows[0]).toMatchObject({ text: 'Look at this', media: [{ type: 'image', uri: 'data:image/png;base64,YQ==' }] });
    chat.dispose();
  });
  it('does not erase streaming text when the queue changes on the same active run', async () => {
    const chat = new XopcChatViewModel(); chat.activate(); chat.selectedId = 'one'; chat.runId = 'run'; chat.streaming = 'live text';
    realtimeClient.onEvent({ topic: 'gateway', seq: 1, event: 'session.input-state', data: { conversationId: 'one', activeRunId: 'run', inputs: [] } });
    expect(chat.auxiliaryRevision).toBe(1); expect(chat.streaming).toBe('live text'); expect(mocks.history).not.toHaveBeenCalled(); chat.dispose();
  });
  it('does not switch a new send into history polling on its initial user boundary', () => {
    const chat = new XopcChatViewModel(); chat.activate(); chat.selectedId = 'one'; chat.runId = 'run';
    const event = (type: string, payload: object) => realtimeClient.onEvent({ topic: 'run:run', seq: 1, event: type,
      data: { conversationId: 'one', runId: 'run', payload } });
    event('run_start', {}); event('user_message', {});
    event('assistant_delta', { messageId: 'answer', delta: 'Hello', offset: 0 });
    expect(chat.liveRow?.text).toBe('Hello'); expect(mocks.history).not.toHaveBeenCalled(); chat.dispose();
  });
  it('retains terminal rich output when history refresh fails and replaces it after a successful retry', async () => {
    const chat = new XopcChatViewModel(); chat.activate(); chat.selectedId = 'one'; chat.runId = 'run';
    const event = (name: string, payload: object) => realtimeClient.onEvent({ topic: 'run:run', seq: 1, event: name,
      data: { conversationId: 'one', runId: 'run', payload } });
    event('thinking_delta', { delta: 'plan' }); event('assistant_delta', { delta: 'answer' });
    mocks.history.mockRejectedValueOnce(new Error('OFFLINE'));
    event('run_end', { status: 'cancelled' });
    await vi.waitFor(() => expect(chat.error).toBe('OFFLINE'));
    expect(chat.liveRow?.live).toBe(false); expect(chat.liveRow?.runStatus).toBe('cancelled');
    expect(chat.liveRow?.text).toBe('answer'); expect(chat.liveRow?.blocks?.[0].presentation).toBe('pending');
    mocks.history.mockResolvedValueOnce(page('one', 'answer')); await chat.loadHistory(false);
    expect(chat.liveRow).toBeUndefined(); expect(chat.rows[0].text).toBe('answer');
    expect(chat.rows[0].executionActivity).toBe(true); chat.dispose();
  });
  it('keeps cancellation visible across authoritative history refreshes with no final answer', async () => {
    const chat = new XopcChatViewModel(); chat.activate(); chat.selectedId = 'one'; chat.runId = 'run';
    mocks.history.mockResolvedValue({ session: { key: 'one', messages: [{ id: 'stage', role: 'assistant', turnId: 'run',
      content: [{ type: 'text', text: '正在安装京东', presentation: 'narration' }],
    }] }, pagination: { hasMore: false } });
    const event = (name: string, payload: object) => realtimeClient.onEvent({ topic: 'run:run', seq: 1, event: name,
      data: { conversationId: 'one', runId: 'run', payload } });
    event('assistant_delta', { messageId: 'stage', delta: '正在安装京东', offset: 0 });
    event('assistant_message_end', { messageId: 'stage', presentation: 'narration' });
    event('run_end', { status: 'cancelled' });
    await vi.waitFor(() => expect(chat.rows[0]?.runStatus).toBe('cancelled'));
    expect(chat.liveRow).toBeUndefined();
    await chat.loadHistory(false);
    expect(chat.rows[0].runStatus).toBe('cancelled');
    expect(chat.rows[0].blocks?.[0].presentation).toBe('narration');
    chat.dispose();
  });
  it('preserves the full streamed answer until a stale and a partial completion snapshot catch up', async () => {
    vi.useFakeTimers();
    const chat = new XopcChatViewModel();
    try {
      chat.activate(); chat.selectedId = 'one'; chat.runId = 'run';
      const snapshot = (id: string, turnId: string, content: string) => ({ session: {
        key: 'one', transcriptId: 't', messages: [{ id, role: 'assistant', turnId, content }],
      }, pagination: { hasMore: false } });
      const full = '已完成\n\n| 项目 | 数量 |\n| --- | --- |\n| A | 12 |\n\n最后一段';
      mocks.history.mockResolvedValueOnce(snapshot('old', 'old-run', '上一条回复'))
        .mockResolvedValueOnce(snapshot('saved', 'run', '已完成'))
        .mockResolvedValueOnce(snapshot('saved', 'run', full));
      const emit = (event: string, payload: object) => realtimeClient.onEvent({ topic: 'run:run', seq: 1, event,
        data: { conversationId: 'one', runId: 'run', payload } });
      emit('assistant_delta', { messageId: 'live-answer', delta: full, offset: 0 });
      emit('assistant_message_end', { messageId: 'live-answer', presentation: 'answer' });
      emit('run_end', { status: 'success' });

      await vi.advanceTimersByTimeAsync(0);
      expect(chat.rows[0].executionActivity).toBeUndefined();
      expect(chat.liveRow?.text).toBe(full);
      await vi.advanceTimersByTimeAsync(250);
      expect(chat.liveRow?.text).toBe(full);
      expect(chatPresentationRows(chat.rows, chat.liveRow, chat.runId).map(row => row.text)).toEqual([full]);
      await vi.advanceTimersByTimeAsync(500);
      expect(chat.liveRow).toBeUndefined();
      expect(chat.rows).toMatchObject([{ text: full, executionActivity: true, runStatus: 'success' }]);
      expect(mocks.history).toHaveBeenCalledTimes(3);
      expect(mocks.rememberHistory).toHaveBeenCalledExactlyOnceWith('one', snapshot('saved', 'run', full));
    } finally { chat.dispose(); vi.useRealTimers(); }
  });
  it('recovers ordered rich history on a gap without appending replayed deltas twice', async () => {
    vi.useFakeTimers();
    const chat = new XopcChatViewModel();
    try {
      chat.activate(); chat.selectedId = 'one'; chat.runId = 'run';
      const recovered = { session: { key: 'one', messages: [{ id: 'assistant', role: 'assistant', content: [
        { type: 'thinking', thinking: 'Inspect' }, { type: 'toolCall', id: 'call', name: 'read' }, { type: 'text', text: 'Answer' }] },
        { role: 'toolResult', toolCallId: 'call', content: 'Tool output' }] }, pagination: { hasMore: false } };
      mocks.history.mockResolvedValue(recovered); mocks.activeRun.mockResolvedValue({ active: true, runId: 'run' });
      realtimeClient.onGap('run:run'); await vi.advanceTimersByTimeAsync(0);
      expect(chat.rows[0].blocks?.map(block => block.kind)).toEqual(['thinking', 'tool', 'text']);
      expect(chat.rows[0].toolCalls?.[0].result).toBe('Tool output');
      for (let seq = 1; seq <= 3; seq++) realtimeClient.onEvent({ topic: 'run:run', seq, event: 'assistant_delta',
        data: { conversationId: 'one', runId: 'run', payload: { messageId: 'assistant', delta: 'Answer' } } });
      await vi.advanceTimersByTimeAsync(750);
      expect(mocks.history).toHaveBeenCalledTimes(2); expect(chat.rows[0].text).toBe('Answer'); expect(chat.liveRow).toBeUndefined();
    } finally { chat.dispose(); vi.useRealTimers(); }
  });
  it.each(['run_end', 'reconnect'])('keeps the music card attached through %s and a history snapshot without the receipt', async end => {
    vi.useFakeTimers();
    const chat = new XopcChatViewModel();
    try {
      chat.activate(); chat.selectedId = 'one'; chat.runId = 'run';
      const emit = (event: string, payload: object) => realtimeClient.onEvent({ topic: 'run:run', seq: 1, event,
        data: { conversationId: 'one', runId: 'run', payload } });
      const savedReply = { id: 'answer', role: 'assistant', turnId: 'run', content: 'Song queued' };
      const snapshot = (reply: typeof savedReply) => ({
        session: { key: 'one', transcriptId: 't', messages: [reply] }, pagination: { hasMore: false },
      });
      mocks.activeRun.mockResolvedValue({ active: true, runId: 'run' });
      mocks.history.mockResolvedValue(snapshot(savedReply));
      if (end === 'run_end') {
        emit('assistant_delta', { messageId: 'answer', offset: 0, delta: 'Song queued' });
        emit('assistant_message_end', { messageId: 'answer', presentation: 'answer' });
      }
      realtimeClient.onGap('run:run');
      await vi.advanceTimersByTimeAsync(0);

      emit('tool_end', { messageId: 'answer', toolCallId: 'create', toolName: 'music_generation',
        status: 'success', generatedMediaId: 'song' });
      const presented = () => chatPresentationRows(chat.rows, chat.liveRow || chat.liveActivityRow, chat.runId);
      expect(presented()).toMatchObject([{ id: 'answer', generatedMediaIds: ['song'] }]);
      if (end === 'run_end') emit('run_end', { status: 'success' });
      else {
        mocks.activeRun.mockResolvedValue({ active: false });
        realtimeClient.onTransportState({ phase: 'connected', generation: 2, networkStatus: 'online', attempt: 0 });
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(chat.liveRow?.generatedMediaIds).toEqual(['song']);
      expect(presented()).toMatchObject([{ id: 'answer', generatedMediaIds: ['song'] }]);

      mocks.history.mockResolvedValue(snapshot(Object.assign({}, savedReply, { generatedMediaIds: ['song'] })));
      await vi.advanceTimersByTimeAsync(250);
      expect(chat.liveRow).toBeUndefined();
      expect(presented()).toMatchObject([{ id: 'answer', generatedMediaIds: ['song'] }]);
    } finally { chat.dispose(); vi.useRealTimers(); }
  });
  it.each([false, true])('keeps the same generic A2UI card through completion and reopening (snapshot=%s)', async snapshotMode => {
    vi.useFakeTimers();
    const chat = new XopcChatViewModel();
    const reopened = new XopcChatViewModel();
    try {
      chat.activate(); chat.selectedId = 'one'; chat.runId = 'run';
      const surfaceId = 'native-card';
      const messagesV09 = [{ version: 'v0.9', createSurface: { surfaceId, catalogId: 'https://example.com/basic' } },
        { version: 'v0.9', updateComponents: { surfaceId, components: [{ id: 'root', component: 'Text', text: 'A2UI' }] } }];
      const deliveries = [{ version: 1, operation: 'create', presentation: {
        kind: 'a2ui_surface', surfaceId, title: 'Native card', fallbackMarkdown: 'Read the card', messagesV09,
      } }];
      const snapshot = (saved: boolean) => ({
        session: { key: 'one', transcriptId: 't', messages: [
          ...(saved ? [
            { id: 'call', role: 'assistant', turnId: 'run', content: '', toolCalls: [{ id: 'emit', name: 'emit_a2ui_surface' }] },
            { id: 'tool', role: 'toolResult', turnId: 'run', content: '', toolCallId: 'emit', deliveries },
          ] : []),
          { id: 'answer', role: 'assistant', turnId: 'run', content: 'Answer' },
        ] },
        pagination: { hasMore: false },
      });
      mocks.activeRun.mockResolvedValue({ active: true, runId: 'run' });
      mocks.history.mockResolvedValue(snapshot(false));
      if (snapshotMode) {
        realtimeClient.onGap('run:run');
        await vi.advanceTimersByTimeAsync(0);
      }
      const emit = (event: string, payload: object) => realtimeClient.onEvent({ topic: 'run:run', seq: 1, event,
        data: { conversationId: 'one', runId: 'run', payload } });
      const present = (vm: XopcChatViewModel) => chatPresentationRows(vm.rows, vm.liveRow || vm.liveActivityRow, vm.runId)
        .flatMap(chatA2uiSurfaces);
      emit('ui_surface', { surfaceId, kind: 'a2ui_surface', operation: 'open', revision: 1, messagesV09 });
      expect(present(chat)).toMatchObject([{ surfaceId, messages: messagesV09 }]);
      emit('tool_end', { deliveries });
      expect(present(chat)).toMatchObject([{ surfaceId, fallbackMarkdown: 'Read the card' }]);
      emit('ui_surface', { surfaceId, kind: 'a2ui_surface', operation: 'status', revision: 2, status: 'submitted' });
      emit('run_end', { status: 'success' });
      await vi.advanceTimersByTimeAsync(0);
      expect(present(chat)).toMatchObject([{ surfaceId, update: { revision: 2, status: 'submitted' } }]);

      mocks.history.mockResolvedValue(snapshot(true));
      await vi.advanceTimersByTimeAsync(250);
      expect(chat.liveRow).toBeUndefined();
      expect(present(chat)).toMatchObject([{ surfaceId, messages: messagesV09 }]);
      mocks.activeRun.mockResolvedValue({ active: false });
      reopened.selectedId = 'one';
      await reopened.loadHistory(false);
      expect(present(reopened)).toMatchObject([{ surfaceId, messages: messagesV09 }]);
    } finally { chat.dispose(); reopened.dispose(); vi.useRealTimers(); }
  });

  it('keeps the partial rich projection visible when reconnect history is unavailable', async () => {
    const chat = new XopcChatViewModel(); chat.activate(); chat.selectedId = 'one'; chat.runId = 'run';
    realtimeClient.onEvent({ topic: 'run:run', seq: 1, event: 'assistant_delta',
      data: { conversationId: 'one', runId: 'run', payload: { delta: 'Partial answer' } } });
    mocks.history.mockRejectedValueOnce(new Error('OFFLINE')); mocks.activeRun.mockResolvedValue({ active: true, runId: 'run' });
    realtimeClient.onTransportState({ phase: 'connected', generation: 2, networkStatus: 'online', attempt: 0 });
    await vi.waitFor(() => expect(chat.error).toBe('OFFLINE'));
    expect(chat.liveRow?.text).toBe('Partial answer'); expect(chat.runId).toBe('run'); chat.dispose();
  });
  it('resumes the same live reply after a successful reconnect instead of dropping future deltas', async () => {
    const chat = new XopcChatViewModel(); chat.activate(); chat.selectedId = 'one'; chat.runId = 'run';
    const delta = (seq: number, text: string, offset: number) => realtimeClient.onEvent({ topic: 'run:run', seq,
      event: 'assistant_delta', data: { conversationId: 'one', runId: 'run', payload: { messageId: 'answer', delta: text, offset } } });
    delta(1, 'Hello', 0);
    mocks.history.mockResolvedValue({ session: { key: 'one', messages: [{ id: 'user', role: 'user', content: 'question' }] }, pagination: { hasMore: false } });
    mocks.activeRun.mockResolvedValue({ active: true, runId: 'run' });
    realtimeClient.onTransportState({ phase: 'connected', generation: 2, networkStatus: 'online', attempt: 0 });
    await vi.waitFor(() => expect(mocks.activeRun).toHaveBeenCalled());
    expect(chat.liveRow?.text).toBe('Hello');
    delta(1, 'Hello', 0); delta(2, ' world', 5);
    await vi.waitFor(() => expect(chat.liveRow?.text).toBe('Hello world')); expect(chat.streaming).toBe('Hello world'); chat.dispose();
  });
  it('recovers a run completed in the background even without a connected event', async () => {
    const chat = new XopcChatViewModel(); chat.activate(); chat.selectedId = 'one'; chat.runId = 'run';
    realtimeClient.onEvent({ topic: 'run:run', seq: 1, event: 'assistant_delta',
      data: { conversationId: 'one', runId: 'run', payload: { delta: 'Partial' } } });
    chat.pause(); mocks.history.mockResolvedValue(page('one', 'Complete')); mocks.activeRun.mockResolvedValue({ active: false });
    chat.resume(); await vi.waitFor(() => expect(chat.runId).toBe(''));
    await vi.waitFor(() => expect(chat.liveRow).toBeUndefined());
    expect(chat.rows[0].text).toBe('Complete'); chat.dispose();
  });
  it('continues streaming after reconnect history fails', async () => {
    const chat = new XopcChatViewModel(); chat.activate(); chat.selectedId = 'one'; chat.runId = 'run';
    const delta = (text: string, offset: number) => realtimeClient.onEvent({ topic: 'run:run', seq: 1,
      event: 'assistant_delta', data: { conversationId: 'one', runId: 'run', payload: { messageId: 'answer', delta: text, offset } } });
    delta('Hello', 0); mocks.history.mockRejectedValue(new Error('OFFLINE'));
    mocks.activeRun.mockResolvedValue({ active: true, runId: 'run' });
    chat.pause(); chat.resume(); await vi.waitFor(() => expect(chat.error).toBe('OFFLINE'));
    delta(' again', 5); await vi.waitFor(() => expect(chat.liveRow?.text).toBe('Hello again')); chat.dispose();
  });
  it('does not resurrect a run that ends during foreground reconciliation', async () => {
    const chat = new XopcChatViewModel(); chat.activate(); chat.selectedId = 'one'; chat.runId = 'run';
    let finish!: (value: object) => void;
    mocks.history.mockResolvedValue(page('one', 'Done'));
    mocks.activeRun.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    chat.resume(); await vi.waitFor(() => expect(mocks.activeRun).toHaveBeenCalled());
    realtimeClient.onEvent({ topic: 'run:run', seq: 2, event: 'run_end', data: { conversationId: 'one', runId: 'run', payload: {} } });
    finish({ active: true, runId: 'run' }); await Promise.resolve(); await Promise.resolve();
    expect(chat.runId).toBe(''); chat.dispose();
  });

  it('tracks subscriptionSyncState independently from transport connection and falls back to cached or empty on sync errors', async () => {
    mocks.cachedHistory.mockResolvedValueOnce(page('one', 'cached reply'));
    mocks.history.mockRejectedValueOnce(new Error('HTTP_503'));
    const chat = new XopcChatViewModel();
    chat.activate();
    realtimeClient.onTransportState({ phase: 'connected', generation: 2, networkStatus: 'online', attempt: 0 });
    expect(chat.connection).toBe('connected');
    await chat.open('one');
    expect(chat.connection).toBe('connected');
    expect(chat.cachedHistory).toBe(true);
    expect(chat.subscriptionSyncState).toBe('cached');

    // Subscription error on healthy transport leaves connection === 'connected'
    realtimeClient.onSubscriptionState({
      topic: 'sessions', syncState: 'empty', afterSeq: 0, ownerGen: 1, hasData: false, error: 'FORBIDDEN_TOPIC',
    });
    expect(chat.connection).toBe('connected');
    expect(chat.subscriptionSyncState).toBe('cached');
    expect(chat.error).toBe('FORBIDDEN_TOPIC');

    // Authoritative recovery moves subscriptionSyncState to 'live'
    mocks.history.mockResolvedValueOnce(page('one', 'live reply'));
    await chat.retryHistory();
    expect(chat.subscriptionSyncState).toBe('live');

    // Sync failure with no data falls back to 'empty'
    mocks.cachedHistory.mockResolvedValueOnce(undefined);
    mocks.history.mockRejectedValueOnce(new Error('OFFLINE'));
    await chat.open('two');
    expect(chat.connection).toBe('connected');
    expect(chat.subscriptionSyncState).toBe('empty');
    chat.dispose();
  });

  it('returns false from event handler on mismatched runId/selectedId or stream gap and true when applied', () => {
    const chat = new XopcChatViewModel();
    chat.activate();
    chat.selectedId = 'one';
    chat.runId = 'run-1';
    try {
      expect(realtimeClient.onEvent({
        topic: 'run:other', seq: 1, event: 'assistant_delta',
        data: { conversationId: 'one', runId: 'other', payload: { messageId: 'm1', delta: 'hi', offset: 0 } },
      })).toBe(false);

      expect(realtimeClient.onEvent({
        topic: 'run:run-1', seq: 2, event: 'assistant_delta',
        data: { conversationId: 'two', runId: 'run-1', payload: { messageId: 'm1', delta: 'hi', offset: 0 } },
      })).toBe(false);

      expect(realtimeClient.onEvent({
        topic: 'run:run-1', seq: 3, event: 'assistant_delta',
        data: { conversationId: 'one', runId: 'run-1', payload: { messageId: 'm1', delta: 'hi', offset: 0 } },
      })).toBe(true);

      mocks.history.mockRejectedValue(new Error('OFFLINE'));
      expect(realtimeClient.onEvent({
        topic: 'run:run-1', seq: 4, event: 'assistant_delta',
        data: { conversationId: 'one', runId: 'run-1', payload: { messageId: 'm1', delta: 'gap', offset: 99 } },
      })).toBe(false);
    } finally {
      chat.dispose();
    }
  });

  it('keeps realtime blocked during passive resume and notifies credentials changed on authenticated loadHistory success', async () => {
    mocks.currentTransportState.mockReturnValue({
      phase: 'blocked', blockedReason: 'authentication', generation: 1, networkStatus: 'online', attempt: 0,
    });
    const chat = new XopcChatViewModel();
    chat.selectedId = 'one';
    chat.connection = 'unauthorized';
    mocks.history.mockResolvedValue({
      localDraft: true,
      session: { key: 'one', transcriptId: 't1', messages: [] },
      pagination: { hasMore: false },
    });

    try {
      chat.resume();
      expect(mocks.start).not.toHaveBeenCalled();

      await chat.loadHistory(false);
      expect(mocks.notifyCredentialsChanged).not.toHaveBeenCalled();

      mocks.history.mockResolvedValueOnce(page('one', 'authed reply'));
      await chat.loadHistory(false);
      expect(mocks.notifyCredentialsChanged).toHaveBeenCalledOnce();
    } finally {
      chat.dispose();
    }
  });

  it('reuses cached history with syncToken and applies unchanged and delta updates without losing older cursor', async () => {
    const cached = {
      session: {
        key: 'one',
        transcriptId: 't1',
        name: 'Long chat',
        messages: [{ id: 'row-20', role: 'user', content: 'cached question' }],
      },
      pagination: {
        hasMore: true,
        nextBeforeCursor: '20',
        revision: 20,
        syncMode: 'snapshot',
        syncToken: 'v1:t1:20:20:500:0-0',
      },
    };
    mocks.cachedHistory.mockResolvedValueOnce(cached);
    mocks.history.mockResolvedValueOnce({
      session: { key: 'one', transcriptId: 't1', name: 'Long chat', messages: [] },
      pagination: { hasMore: false, revision: 20, syncMode: 'unchanged', syncToken: 'v1:t1:20:20:500:0-0' },
    });
    const chat = new XopcChatViewModel();
    try {
      await chat.open('one');
      expect(mocks.history).toHaveBeenLastCalledWith('one', '', '', 'v1:t1:20:20:500:0-0');
      expect(chat.cachedHistory).toBe(false);
      expect(chat.hasOlder).toBe(true);
      expect(chat.rows.map((r) => r.text)).toEqual(['cached question']);
      const rowsBeforeUnchanged = chat.rows;
      mocks.history.mockResolvedValueOnce({
        session: { key: 'one', transcriptId: 't1', name: 'Long chat', messages: [] },
        pagination: { hasMore: false, revision: 20, syncMode: 'unchanged', syncToken: 'v1:t1:20:20:500:0-0' },
      });
      await chat.loadHistory(false);
      expect(chat.rows).toBe(rowsBeforeUnchanged);

      // Now receive a delta with only the new assistant reply.
      const deltaReply = {
        session: {
          key: 'one',
          transcriptId: 't1',
          name: 'Long chat',
          messages: [{ id: 'row-21', role: 'assistant', content: 'delta answer' }],
        },
        pagination: { hasMore: false, revision: 21, syncMode: 'delta', syncToken: 'v1:t1:21:21:620:0-0' },
      };
      mocks.history.mockResolvedValueOnce(deltaReply);
      await chat.loadHistory(false);
      expect(mocks.history).toHaveBeenLastCalledWith('one', '', '', 'v1:t1:20:20:500:0-0');
      expect(chat.hasOlder).toBe(true);
      expect(chat.rows.map((r) => r.text)).toEqual(['cached question', 'delta answer']);
      expect(mocks.rememberHistory).toHaveBeenLastCalledWith(
        'one',
        expect.objectContaining({
          session: expect.objectContaining({
            messages: [
              { id: 'row-20', role: 'user', content: 'cached question' },
              { id: 'row-21', role: 'assistant', content: 'delta answer' },
            ],
          }),
          pagination: expect.objectContaining({
            hasMore: true,
            nextBeforeCursor: '20',
            syncToken: 'v1:t1:21:21:620:0-0',
          }),
        }),
        deltaReply,
      );
    } finally {
      chat.dispose();
    }
  });

  it('does not re-render a saved previous reply below a newly sent message while send is in flight', async () => {
    const chat = new XopcChatViewModel();
    chat.selectedId = 'one';
    chat.transcriptId = 't1';
    chat.connection = 'connected';
    chat.rows = [
      { id: 'u1', role: 'user', text: 'First question' },
      { id: 'row-2', role: 'assistant', text: 'First answer', turnId: 'r1' },
    ];
    chat.liveRow = {
      id: 'live:r1',
      role: 'assistant',
      text: 'First answer\n',
      turnId: 'r1',
      live: false,
      blocks: [{ id: 'text', kind: 'text', text: 'First answer\n', presentation: 'answer' }],
    };
    mocks.uuid.mockReturnValueOnce('u2');
    let resolveSend!: (runId: string) => void;
    mocks.send.mockReturnValueOnce(new Promise<string>((resolve) => { resolveSend = resolve; }));

    try {
      const pending = chat.send('Second question');
      const presented = chatPresentationRows(chat.rows.slice(0, -1), undefined, '')
        .concat(chatPresentationRows(chat.rows.slice(-1), chat.liveRow || chat.liveActivityRow, chat.runId));
      expect(chat.liveRow).toBeUndefined();
      expect(presented.map((r) => `${r.role}:${r.text.trim()}`)).toEqual([
        'user:First question',
        'assistant:First answer',
        'user:Second question',
      ]);
      resolveSend('r2');
      expect(await pending).toBe(true);
    } finally {
      chat.dispose();
    }
  });

  it('keeps an unsaved previous reply above a newly sent message while send is in flight', async () => {
    const chat = new XopcChatViewModel();
    chat.selectedId = 'one';
    chat.transcriptId = 't1';
    chat.connection = 'connected';
    chat.rows = [{ id: 'u1', role: 'user', text: 'First question' }];
    chat.liveRow = {
      id: 'live:r1',
      role: 'assistant',
      text: 'First answer',
      turnId: 'r1',
      live: false,
      blocks: [{ id: 'text', kind: 'text', text: 'First answer', presentation: 'answer' }],
    };
    mocks.uuid.mockReturnValueOnce('u2');
    let resolveSend!: (runId: string) => void;
    mocks.send.mockReturnValueOnce(new Promise<string>((resolve) => { resolveSend = resolve; }));

    try {
      const pending = chat.send('Second question');
      const presented = chatPresentationRows(chat.rows.slice(0, -1), undefined, '')
        .concat(chatPresentationRows(chat.rows.slice(-1), chat.liveRow || chat.liveActivityRow, chat.runId));
      expect(chat.liveRow).toBeUndefined();
      expect(presented.map((r) => `${r.role}:${r.text.trim()}`)).toEqual([
        'user:First question',
        'assistant:First answer',
        'user:Second question',
      ]);
      resolveSend('r2');
      expect(await pending).toBe(true);
    } finally {
      chat.dispose();
    }
  });

  it('freezes pre-steer live reply above steered user message, keeps pending live status, and serializes rapid sends', async () => {
    const chat = new XopcChatViewModel();
    chat.selectedId = 'one';
    chat.transcriptId = 't1';
    chat.connection = 'connected';
    chat.runId = 'r1';
    chat.rows = [{ id: 'u1', role: 'user', text: 'Check today' }];
    chat.liveRow = {
      id: 'live:r1',
      role: 'assistant',
      text: 'Checking ',
      turnId: 'r1',
      live: true,
      blocks: [{ id: 'a0', segmentId: 'a0', kind: 'text', text: 'Checking ', presentation: 'answer' }],
    };
    mocks.uuid.mockReturnValueOnce('u2').mockReturnValueOnce('u3');
    const sentOrder: string[] = [];
    let releaseFirst!: () => void;
    mocks.send
      .mockImplementationOnce(async (_conv: string, content: string) => {
        sentOrder.push(content);
        await new Promise<void>((resolve) => { releaseFirst = resolve; });
        return 'r1';
      })
      .mockImplementationOnce(async (_conv: string, content: string) => {
        sentOrder.push(content);
        return 'r1';
      });

    try {
      const p1 = chat.send('Check tomorrow');
      const p2 = chat.send('Direct flights only');

      expect(chat.liveRow?.live).toBe(true);
      expect(chat.rows.map((r) => `${r.role}:${r.text.trim()}`)).toEqual([
        'user:Check today',
        'assistant:Checking',
        'user:Check tomorrow',
        'user:Direct flights only',
      ]);
      await Promise.resolve();
      expect(sentOrder).toEqual(['Check tomorrow']);

      releaseFirst();
      expect(await p1).toBe(true);
      expect(await p2).toBe(true);
      expect(sentOrder).toEqual(['Check tomorrow', 'Direct flights only']);
    } finally {
      chat.dispose();
    }
  });

  it('inserts attachment-only and rich steered user_message stream events with media', () => {
    const chat = new XopcChatViewModel();
    chat.activate();
    chat.selectedId = 'one';
    chat.runId = 'run-steer-media';
    const emit = (type: string, payload: object) => realtimeClient.onEvent({
      topic: 'run:run-steer-media',
      seq: 1,
      event: type,
      data: { conversationId: 'one', runId: 'run-steer-media', payload },
    });

    try {
      emit('assistant_delta', { messageId: 'a1', delta: 'Working on it...', offset: 0 });
      emit('user_message', {
        message: {
          role: 'user',
          turnId: 'run-steer-media',
          content: '',
          attachments: [
            { id: 'att-1', type: 'image', name: 'design.png', mimeType: 'image/png', size: 2048, uri: 'xopc-media:att-1.png' },
            { id: 'att-2', type: 'file', name: 'spec.pdf', mimeType: 'application/pdf', size: 4096, uri: 'xopc-media:att-2.pdf' },
          ],
          metadata: { steered: true, clientMessageId: 'cm-steer-att-only' },
          timestamp: 1_730_000_001_000,
        },
      });
      emit('user_message', {
        message: {
          role: 'user',
          turnId: 'run-steer-media',
          content: 'Also check this log',
          attachments: [
            { id: 'att-3', type: 'file', name: 'app.log', mimeType: 'text/plain', size: 512, uri: 'xopc-media:att-3.log' },
          ],
          metadata: { steered: true, clientMessageId: 'cm-steer-text-file' },
          timestamp: 1_730_000_002_000,
        },
      });

      const steeredRows = chat.rows.filter((r) => r.role === 'user');
      expect(steeredRows).toHaveLength(2);
      expect(steeredRows[0]).toMatchObject({
        id: 'cm-steer-att-only',
        text: '',
        media: [
          { name: 'design.png', type: 'image', uri: 'xopc-media:att-1.png' },
          { name: 'spec.pdf', uri: 'xopc-media:att-2.pdf' },
        ],
      });
      expect(steeredRows[1]).toMatchObject({
        id: 'cm-steer-text-file',
        text: 'Also check this log',
        media: [{ name: 'app.log', uri: 'xopc-media:att-3.log' }],
      });
    } finally {
      chat.dispose();
    }
  });

  it('sends quoted replies with optimistic replyTo, rejects empty-text-only quotes, and preserves realtime replyTo', async () => {
    const chat = new XopcChatViewModel();
    chat.selectedId = 'conv-reply';
    chat.transcriptId = 'tr-1';
    chat.connection = 'connected';
    mocks.uuid.mockReturnValue('cm-reply-1');
    mocks.send.mockReset().mockResolvedValue('run-reply');
    const target = {
      messageId: 'entry-a1',
      role: 'assistant' as const,
      authorName: 'Ada',
      preview: 'Original message',
    };
    try {
      // Empty-text-only-quote remains unsendable.
      expect(await chat.send('   ', [], [], () => {}, target)).toBe(false);
      expect(mocks.send).not.toHaveBeenCalled();

      // Non-empty reply attaches optimistic replyTo and passes wire replyTo.
      expect(await chat.send('好', [], [], () => {}, target)).toBe(true);
      expect(chat.rows[0].replyTo).toEqual({
        messageId: 'entry-a1',
        role: 'assistant',
        authorName: 'Ada',
        preview: 'Original message',
      });
      expect(mocks.send).toHaveBeenCalledWith(
        'conv-reply',
        '好',
        'cm-reply-1',
        'tr-1',
        [],
        [],
        '',
        undefined,
        { messageId: 'entry-a1' },
      );

      // Realtime user_message carries replyTo metadata.
      chat.runId = 'run-reply';
      chat.loading = true;
      chat.activate();
      chat.loading = false;
      realtimeClient.onEvent({
        topic: 'run:run-reply',
        seq: 1,
        event: 'user_message',
        data: {
          conversationId: 'conv-reply',
          runId: 'run-reply',
          payload: {
            message: {
              role: 'user',
              content: 'Follow-up quote',
              metadata: {
                clientMessageId: 'cm-reply-2',
                replyTo: {
                  messageId: 'entry-u1',
                  role: 'user',
                  preview: 'Earlier user message',
                },
              },
              timestamp: 1_730_000_003_000,
            },
          },
        },
      });
      const realtimeRow = chat.rows.find((row) => row.id === 'cm-reply-2');
      expect(realtimeRow?.replyTo).toEqual({
        messageId: 'entry-u1',
        role: 'user',
        preview: 'Earlier user message',
      });
    } finally {
      chat.dispose();
    }
  });
});
