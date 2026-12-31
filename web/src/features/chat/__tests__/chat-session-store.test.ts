import { describe, expect, it, beforeEach } from 'vitest';

import type { Message } from '@/features/chat/messages/messages.types';
import { messageRowKey } from '@/features/chat/messages/thinking-blocks';
import { setOptimisticUserMessageDelivery } from '@/features/chat/messages/optimistic-user-message';
import { defaultSessionMeta } from '@/features/chat/session/chat-session-defaults';
import { sessionWireToUiMessages } from '@/features/chat/messages/agent-messages';
import { knownPartRenderKey } from '@/features/chat/rendering/part-identity';
import {
  getChatSessionSnapshot,
  isSessionAgentRunActive,
  isSessionSliceLive,
  shouldShowHistoryLoading,
  useChatSessionStore,
} from '@/features/chat/session/chat-session-store';

const conversationId = 'agent:main:webchat:default:direct:abc';

const userMsg: Message = {
  role: 'user',
  content: [{ type: 'text', text: 'hi' }],
  timestamp: 1,
};

const idleSlice = {
  ...defaultSessionMeta(),
  historyStatus: 'ready' as const,
  messages: [userMsg],
  hasMore: false,
  streamingMsg: null,
  progress: null,
  taskPlan: null,
  sending: false,
  streaming: false,
};

describe('useChatSessionStore', () => {
  it('releases old pages only at a reloadable boundary and restores the raw cursor', () => {
    const store = useChatSessionStore.getState();
    const rows = Array.from({ length: 500 }, (_, i) => ({ ...userMsg, timestamp: i + 1 }));
    store.mergeCommittedFromServer(conversationId, rows.slice(-50), true, undefined, undefined, '938');
    store.prependHistoryMessages(conversationId, rows.slice(0, -50), false);
    const slice = () => useChatSessionStore.getState().sessions[conversationId];
    store.setSessionFlags(conversationId, { streaming: true });
    store.compactHistoryAtBottom(conversationId);
    expect(slice().messages).toHaveLength(500);
    expect(slice().tailPage).toBeDefined();
    expect(slice().messages.findIndex(row => row.renderKey === slice().tailPage?.key)).toBe(450);
    store.setSessionFlags(conversationId, { streaming: false });
    store.compactHistoryAtBottom(conversationId);
    expect(slice().messages).toHaveLength(50);
    expect(slice().beforeCursor).toBe('938');
    expect(slice().hasMore).toBe(true);
    store.prependHistoryMessages(conversationId, rows.slice(0, -50), false);
    expect(slice().messages.map(m => m.timestamp)).toEqual(rows.map(m => m.timestamp));
  });

  it('bounds idle history while protecting active runs, retries and drafts', () => {
    const store = useChatSessionStore.getState();
    store.initSessionSnapshot('live', { ...idleSlice, streaming: true });
    store.initSessionSnapshot('retry', { ...idleSlice, messages: [{ ...userMsg, deliveryStatus: 'failed' }] });
    store.initSessionSnapshot('draft', { ...idleSlice, localDraft: true });
    for (let i = 0; i < 12; i++) {
      store.setFocusedConversationId('chat-' + i);
      store.initSessionSnapshot('chat-' + i, idleSlice);
    }
    const sessions = useChatSessionStore.getState().sessions;
    expect(Object.keys(sessions).sort()).toEqual(['chat-10', 'chat-11', 'chat-7', 'chat-8', 'chat-9', 'draft', 'live', 'retry']);
  });

  it('evicts large idle payloads even with few rows while retaining pending submissions', () => {
    const store = useChatSessionStore.getState();
    store.initSessionSnapshot('accepted', { ...idleSlice, messages: [{ ...userMsg, deliveryStatus: 'accepted' }] });
    store.initSessionSnapshot('heavy', { ...idleSlice, messages: [
      { ...userMsg, content: [{ type: 'text', text: 'x'.repeat(2_000_001) }] },
    ] });
    store.setFocusedConversationId('other');
    expect(Object.keys(useChatSessionStore.getState().sessions)).toEqual(['accepted']);
  });

  it('compacts oversized idle sessions back to their tail page instead of evicting them cold', () => {
    const store = useChatSessionStore.getState();
    const rows = Array.from({ length: 500 }, (_, i) => ({ ...userMsg, timestamp: i + 1 }));
    store.setFocusedConversationId(conversationId);
    store.mergeCommittedFromServer(conversationId, rows.slice(-50), true, undefined, undefined, '938');
    store.prependHistoryMessages(conversationId, rows.slice(0, -50), false);
    expect(useChatSessionStore.getState().sessions[conversationId].messages).toHaveLength(500);

    store.setFocusedConversationId('other');
    const retained = useChatSessionStore.getState().sessions[conversationId];
    expect(retained).toBeDefined();
    expect(retained.historyStatus).toBe('ready');
    expect(retained.messages).toHaveLength(50);
    expect(retained.beforeCursor).toBe('938');
    expect(retained.hasMore).toBe(true);
  });

  it('preserves raw paging and same-time messages through a live prepend, replay and completion', () => {
    const store = useChatSessionStore.getState();
    store.mergeCommittedFromServer(conversationId, [userMsg], true, undefined, undefined, '88');
    store.appendStreamingText(conversationId, '甲😀乙', 'live', 0);
    store.prependHistoryMessages(conversationId, [
      { ...userMsg, content: [{ type: 'text', text: 'earlier' }] },
      { ...userMsg, transcriptEntryId: 'x' },
    ], true, '51');
    store.appendStreamingText(conversationId, '😀乙丙', 'live', 1);
    const slice = () => useChatSessionStore.getState().sessions[conversationId];
    const bookmark = slice().tailPage;
    expect(bookmark?.cursor).toBe('88');
    store.finalizeStreamingTurn(conversationId, slice().streamingMsg!);
    expect(slice().beforeCursor).toBe('51');
    expect(slice().tailPage).toEqual(bookmark);
    store.prependHistoryMessages(conversationId, [
      { ...userMsg, transcriptEntryId: 'y' }, { ...userMsg, transcriptEntryId: 'x' },
    ], false);
    expect(slice().messages.map(m => m.transcriptEntryId)).toEqual(['y', undefined, 'x', undefined, undefined]);
    expect(slice().messages.at(-1)?.content[0]).toMatchObject({ text: '甲😀乙丙' });
  });

  it('keeps stream continuation immutable and ignores duplicate offsets', () => {
    const store = useChatSessionStore.getState();
    store.initSessionSnapshot(conversationId, idleSlice);
    store.appendStreamingText(conversationId, 'abc', 'answer', 0);
    const bubble = () => useChatSessionStore.getState().sessions[conversationId].streamingMsg!;
    const first = bubble();
    store.appendStreamingText(conversationId, 'abc', 'answer', 0);
    expect(bubble()).toBe(first);
    store.appendStreamingText(conversationId, 'def', 'answer', 3);
    expect(first.content[0]).toMatchObject({ text: 'abc' });
    expect(bubble().content[0]).toMatchObject({ text: 'abcdef' });
    expect(knownPartRenderKey(bubble().content[0])).toBe(knownPartRenderKey(first.content[0]));
  });

  it('reuses retained row objects through prepends and a tail refresh', () => {
    useChatSessionStore.setState({ sessions: {} });
    const store = useChatSessionStore.getState();
    const history = Array.from({ length: 2000 }, (_, index): Message => ({
      role: index % 2 ? 'assistant' : 'user', timestamp: index + 1,
      content: [{ type: 'text', text: String(index) }],
    }));
    store.setCommittedSnapshot(conversationId, { messages: history, hasMore: true });
    const before = useChatSessionStore.getState().sessions[conversationId].messages;
    store.prependHistoryMessages(conversationId, [{ ...userMsg, timestamp: 0 }], false);
    store.mergeCommittedFromServer(conversationId, history.slice(-50), true);
    const after = useChatSessionStore.getState().sessions[conversationId].messages;
    expect(after.length).toBe(2001);
    expect(before.slice(0, -50).every((row, index) => after[index + 1] === row)).toBe(true);
    expect(after.at(-1)?.renderKey).toBe(before.at(-1)?.renderKey);
  });

  it('preserves live text identities when history adds an earlier activity item', () => {
    useChatSessionStore.setState({ sessions: {} });
    const store = useChatSessionStore.getState();
    store.initSessionSnapshot(conversationId, idleSlice);
    store.mutateSessionStreaming(conversationId, message => {
      message.turnId = 'turn';
      message.content.push({ type: 'text', text: 'Checking.', segmentId: 'live-opening', presentation: 'narration' },
        { type: 'text', text: '| Result |\\n| --- |\\n| Done |', segmentId: 'live-final', presentation: 'answer' });
    });
    const live = getChatSessionSnapshot(conversationId)!.streamingMsg!;
    const finalKey = knownPartRenderKey(live.content[1]);
    store.finalizeStreamingTurn(conversationId, live);
    const history = sessionWireToUiMessages([
      { role: 'assistant', id: 'stored-first', turnId: 'turn', content: [
        { type: 'text', text: 'Checking.' }, { type: 'toolCall', id: 'read', name: 'read_file' },
      ] },
      { role: 'assistant', id: 'stored-last', turnId: 'turn', content: [{ type: 'text', text: '| Result |\\n| --- |\\n| Done |' }] },
    ]);
    store.setCommittedSnapshot(conversationId, { messages: [userMsg, ...history], hasMore: false });
    const final = getChatSessionSnapshot(conversationId)!.messages[1].content.at(-1)!;
    expect(knownPartRenderKey(final)).toBe(finalKey);
    expect(final).toMatchObject({ segmentId: 'live-final', presentation: 'answer' });
  });
  beforeEach(() => {
    useChatSessionStore.setState({
      focusedConversationId: null,
      initLoading: true,
      loadingHistory: new Set(),
      shellError: null,
      sessions: {},
    });
  });

  it('does not notify subscribers when model metadata is unchanged', () => {
    const store = useChatSessionStore.getState();
    store.initSessionSnapshot(conversationId, { ...idleSlice, model: 'test/one', thinkingLevel: 'high' });
    const before = useChatSessionStore.getState();
    store.patchSessionMeta(conversationId, { model: 'test/one', thinkingLevel: 'high' });
    expect(useChatSessionStore.getState()).toBe(before);
  });

  it('initSessionSnapshot and getSessionSnapshot round-trip clones', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      sending: true,
    });

    const snap = getChatSessionSnapshot(conversationId);
    expect(snap?.messages[0]?.content[0]).toEqual({ type: 'text', text: 'hi' });
    expect(snap?.sending).toBe(true);
    snap!.messages[0].content[0] = { type: 'text', text: 'mutated' };
    expect(getChatSessionSnapshot(conversationId)?.messages[0]?.content[0]).toEqual({
      type: 'text',
      text: 'hi',
    });
  });

  it('patchSessionMeta updates name without touching messages', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, idleSlice);
    useChatSessionStore.getState().patchSessionMeta(conversationId, { name: 'My chat' });
    const snap = getChatSessionSnapshot(conversationId);
    expect(snap?.name).toBe('My chat');
    expect(snap?.messages).toHaveLength(1);
  });

  it('tracks history knowledge per session instead of with a global loading key', () => {
    useChatSessionStore.getState().setSessionHistoryStatus(conversationId, 'loading');
    expect(getChatSessionSnapshot(conversationId)?.historyStatus).toBe('loading');

    useChatSessionStore.getState().setCommittedSnapshot(conversationId, {
      messages: [],
      hasMore: false,
    });
    expect(getChatSessionSnapshot(conversationId)?.historyStatus).toBe('ready');
  });

  it('only shows history loading when there is no ready cached transcript', () => {
    expect(shouldShowHistoryLoading(undefined)).toBe(true);
    expect(shouldShowHistoryLoading('unknown')).toBe(true);
    expect(shouldShowHistoryLoading('loading')).toBe(true);
    expect(shouldShowHistoryLoading('ready')).toBe(false);
  });

  it('mutateSessionStreaming updates bubble and streaming flag', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      sending: true,
    });

    useChatSessionStore.getState().mutateSessionStreaming(conversationId, (msg) => {
      msg.content.push({ type: 'text', text: 'hello' });
    });

    const snap = getChatSessionSnapshot(conversationId);
    expect(snap?.streaming).toBe(true);
    expect(snap?.streamingMsg?.content.some((c) => c.type === 'text' && c.text === 'hello')).toBe(true);
  });

  it('keeps one assistant row from send acknowledgement through the first stream event', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      sending: true,
      streamingMsg: { role: 'assistant', content: [], renderKey: 'pending-response', pendingResponseStatus: 'sending' },
    });
    useChatSessionStore.getState().setPendingResponseStatus(conversationId, 'waiting');
    expect(getChatSessionSnapshot(conversationId)?.streamingMsg?.pendingResponseStatus).toBe('waiting');

    useChatSessionStore.getState().setSessionFlags(conversationId, { sending: false });
    useChatSessionStore.getState().clearStreamingState(conversationId, { preservePendingResponse: true });
    expect(getChatSessionSnapshot(conversationId)?.streamingMsg?.pendingResponseStatus).toBe('waiting');

    useChatSessionStore.getState().mutateSessionStreaming(conversationId, (message) => {
      message.content.push({ type: 'thinking', text: '', streaming: true });
    });
    const live = getChatSessionSnapshot(conversationId)?.streamingMsg;
    expect(live?.renderKey).toBe('pending-response');
    expect(live?.pendingResponseStatus).toBeUndefined();
    expect(live?.content[0]?.type).toBe('thinking');

    useChatSessionStore.getState().clearStreamingState(conversationId);
    expect(getChatSessionSnapshot(conversationId)?.streamingMsg).toBeNull();
  });

  it('appendAttachmentToCurrentAssistant updates the streaming assistant without creating a new bubble', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      sending: true,
      streaming: true,
      streamingMsg: {
        role: 'assistant',
        content: [{ type: 'text', text: 'done' }],
        timestamp: 2,
      },
    });

    useChatSessionStore.getState().appendAttachmentToCurrentAssistant(conversationId, {
      name: 'reply.mp3',
      mimeType: 'audio/mpeg',
      type: 'voice',
      uri: 'media://tts/reply.mp3',
    });

    const snap = getChatSessionSnapshot(conversationId);
    expect(snap?.messages).toHaveLength(1);
    expect(snap?.streamingMsg?.attachments).toEqual([
      expect.objectContaining({ uri: 'media://tts/reply.mp3', type: 'voice' }),
    ]);
  });

  it('appendAttachmentToCurrentAssistant merges late TTS audio into the last committed assistant', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      messages: [
        userMsg,
        { role: 'assistant', content: [{ type: 'text', text: 'done' }], timestamp: 2 },
      ],
    });

    useChatSessionStore.getState().appendAttachmentToCurrentAssistant(conversationId, {
      name: 'reply.mp3',
      mimeType: 'audio/mpeg',
      type: 'voice',
      uri: 'media://tts/reply.mp3',
    });
    useChatSessionStore.getState().appendAttachmentToCurrentAssistant(conversationId, {
      name: 'reply.mp3',
      mimeType: 'audio/mpeg',
      type: 'voice',
      uri: 'media://tts/reply.mp3',
    });

    const snap = getChatSessionSnapshot(conversationId);
    expect(snap?.messages).toHaveLength(2);
    expect(snap?.messages[1]?.attachments).toEqual([
      expect.objectContaining({ uri: 'media://tts/reply.mp3', type: 'voice' }),
    ]);
  });

  it('keeps optimistic Note refs when a partial realtime user row replaces it', () => {
    const optimistic: Message = {
      role: 'user',
      content: [{ type: 'text', text: 'analyze it' }],
      contextRefs: [{
        kind: 'note',
        sourceId: 'note-1',
        version: '42',
        title: 'Launch plan',
      }],
      timestamp: 10,
    };
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      messages: [optimistic],
      sending: true,
    });

    useChatSessionStore.getState().appendUserMessageIfMissing(conversationId, {
      role: 'user',
      content: [{ type: 'text', text: 'analyze it' }],
      timestamp: 11,
    });

    expect(getChatSessionSnapshot(conversationId)?.messages).toHaveLength(1);
    expect(getChatSessionSnapshot(conversationId)?.messages[0]?.contextRefs).toEqual(optimistic.contextRefs);
  });

  it('keeps user attachments and folder refs when a committed snapshot omits display metadata', () => {
    const optimistic: Message = {
      role: 'user',
      turnId: 'turn-1',
      content: [{ type: 'text', text: 'inspect this folder' }],
      attachments: [{ name: 'diagram.png', mimeType: 'image/png', type: 'image' }],
      contextRefs: [{
        kind: 'file',
        fileKind: 'directory',
        sourceId: 'apps/mobile-ios',
        version: '42',
        title: 'mobile-ios',
      }],
      timestamp: 10,
    };
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      messages: [optimistic],
    });

    useChatSessionStore.getState().setCommittedSnapshot(conversationId, {
      messages: [{
        role: 'user',
        turnId: 'turn-1',
        content: [{ type: 'text', text: 'inspect this folder' }],
        timestamp: 11,
      }],
      hasMore: false,
    });

    const message = getChatSessionSnapshot(conversationId)?.messages[0];
    expect(message?.attachments).toEqual(optimistic.attachments);
    expect(message?.contextRefs).toEqual(optimistic.contextRefs);
  });

  it('setCommittedSnapshot preserves live slice messages', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      sending: true,
      streaming: true,
    });

    useChatSessionStore.getState().setCommittedSnapshot(conversationId, {
      messages: [{ role: 'user', content: [{ type: 'text', text: 'stale' }], timestamp: 2 }],
      hasMore: true,
    });

    const snap = getChatSessionSnapshot(conversationId);
    expect(snap?.messages[0]?.content[0]).toEqual({ type: 'text', text: 'hi' });
    expect(snap?.hasMore).toBe(true);
    expect(snap?.streaming).toBe(true);
  });

  it('keeps a failed optimistic user message across an idle server refresh', () => {
    const failed: Message = {
      role: 'user',
      content: [{ type: 'text', text: 'retry me' }],
      deliveryStatus: 'failed',
      clientSubmissionId: 'local-failed',
      timestamp: 10,
    };
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      messages: [userMsg, failed],
    });

    useChatSessionStore.getState().mergeCommittedFromServer(conversationId, [userMsg], false);

    expect(getChatSessionSnapshot(conversationId)?.messages).toEqual([
      expect.objectContaining({ content: userMsg.content }),
      expect.objectContaining({ clientSubmissionId: 'local-failed', deliveryStatus: 'failed' }),
    ]);
  });

  it('drops a failed optimistic row once the server contains its canonical message', () => {
    const failed: Message = {
      role: 'user',
      content: [{ type: 'text', text: 'accepted after timeout' }],
      deliveryStatus: 'failed',
      clientSubmissionId: 'local-failed',
      timestamp: 10,
    };
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      messages: [userMsg, failed],
    });

    useChatSessionStore.getState().mergeCommittedFromServer(conversationId, [
      userMsg,
      { role: 'user', turnId: 'run-1', content: failed.content, timestamp: 11 },
    ], false);

    const messages = getChatSessionSnapshot(conversationId)?.messages ?? [];
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({ turnId: 'run-1' });
    expect(messages[1]).not.toHaveProperty('deliveryStatus');
  });

  it('does not confuse a repeated failed message with an older canonical turn', () => {
    const repeated: Message = {
      role: 'user',
      content: [{ type: 'text', text: 'same text' }],
      timestamp: 10,
    };
    const failed: Message = {
      ...repeated,
      deliveryStatus: 'failed',
      clientSubmissionId: 'local-failed',
      timestamp: 20,
    };
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      messages: [repeated, failed],
    });

    useChatSessionStore.getState().mergeCommittedFromServer(conversationId, [repeated], false);

    expect(getChatSessionSnapshot(conversationId)?.messages).toHaveLength(2);
    expect(getChatSessionSnapshot(conversationId)?.messages[1]).toMatchObject({
      clientSubmissionId: 'local-failed',
      deliveryStatus: 'failed',
    });
  });

  it('reuses unchanged message rows during a background transcript refresh', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, idleSlice);
    const beforeMessages = useChatSessionStore.getState().sessions[conversationId].messages;

    useChatSessionStore.getState().setCommittedSnapshot(conversationId, {
      messages: [{ ...userMsg, content: userMsg.content.map((block) => ({ ...block })) }],
      hasMore: false,
    });

    const afterMessages = useChatSessionStore.getState().sessions[conversationId].messages;
    expect(afterMessages).toBe(beforeMessages);
    expect(afterMessages[0]).toBe(beforeMessages[0]);
  });

  it('keeps the user DOM identity through acknowledgement and history hydration', () => {
    const store = useChatSessionStore.getState();
    store.initSessionSnapshot(conversationId, {
      ...idleSlice, sending: true,
      messages: [{ ...userMsg, clientSubmissionId: 'submission', deliveryStatus: 'sending' }],
    });
    const renderKey = getChatSessionSnapshot(conversationId)?.messages[0].renderKey;
    store.appendUserMessageIfMissing(conversationId, { ...userMsg, timestamp: 2, turnId: 'run' });
    expect(getChatSessionSnapshot(conversationId)?.messages[0]).toMatchObject({ renderKey, clientSubmissionId: 'submission' });
    store.clearStreamingState(conversationId);
    store.mergeCommittedFromServer(conversationId, [{ ...userMsg, timestamp: 3, turnId: 'run' }], false);
    expect(getChatSessionSnapshot(conversationId)?.messages[0]).toMatchObject({ renderKey, clientSubmissionId: 'submission' });
  });

  it('installs a completed reply over its waiting bubble without replacing a different live turn', () => {
    const store = useChatSessionStore.getState();
    const bubble: Message = { role: 'assistant', content: [], timestamp: 4,
      pendingResponseStatus: 'waiting', renderKey: 'waiting-reply' };
    const answer: Message = { role: 'assistant', turnId: 'finished', timestamp: 5,
      content: [{ type: 'text', text: 'Saved reply' }] };
    store.initSessionSnapshot(conversationId, { ...idleSlice, messages: [userMsg], sending: true, streamingMsg: bubble });
    store.mergeCommittedFromServer(conversationId, [userMsg, answer], false);
    expect(getChatSessionSnapshot(conversationId)?.streamingMsg?.renderKey).toBe('waiting-reply');
    expect(getChatSessionSnapshot(conversationId)?.messages).toHaveLength(1);
    store.mergeCommittedFromServer(conversationId, [userMsg, answer], false, 'finished');
    expect(getChatSessionSnapshot(conversationId)).toMatchObject({ sending: false, streamingMsg: null,
      messages: [expect.objectContaining({ role: 'user' }), expect.objectContaining({ turnId: 'finished', renderKey: 'waiting-reply' })] });

    store.initSessionSnapshot(conversationId, { ...idleSlice, messages: [userMsg], streaming: true,
      streamingMsg: { ...bubble, turnId: 'successor' } });
    store.mergeCommittedFromServer(conversationId, [userMsg, answer], false, 'finished');
    expect(getChatSessionSnapshot(conversationId)?.streamingMsg?.turnId).toBe('successor');
    expect(getChatSessionSnapshot(conversationId)?.messages).toHaveLength(1);
  });

  it('keeps expanded history when a background refresh returns only the latest page', () => {
    const store = useChatSessionStore.getState();
    const tail: Message = { role: 'user', turnId: 'tail', content: [{ type: 'text', text: 'latest' }], timestamp: 3 };
    store.initSessionSnapshot(conversationId, { ...idleSlice, messages: [userMsg, tail], hasMore: false });
    const before = useChatSessionStore.getState().sessions[conversationId].messages;
    store.mergeCommittedFromServer(conversationId, [tail], true);
    expect(getChatSessionSnapshot(conversationId)?.messages).toHaveLength(2);
    expect(useChatSessionStore.getState().sessions[conversationId].messages[0]).toBe(before[0]);
    expect(useChatSessionStore.getState().sessions[conversationId].messages[1]).toBe(before[1]);
    expect(getChatSessionSnapshot(conversationId)?.hasMore).toBe(false);
  });

  it('keeps accepted input visible until its canonical row arrives after a cancelled run', () => {
    const store = useChatSessionStore.getState();
    const [accepted] = setOptimisticUserMessageDelivery([
      { ...userMsg, timestamp: 10, turnId: 'new-run', deliveryStatus: 'sending', clientSubmissionId: 'new-input' },
    ], 'new-input', 'accepted');
    store.initSessionSnapshot(conversationId, { ...idleSlice, messages: [userMsg, accepted] });
    store.mergeCommittedFromServer(conversationId, [userMsg], false);
    expect(getChatSessionSnapshot(conversationId)?.messages).toHaveLength(2);
    store.mergeCommittedFromServer(conversationId, [userMsg, { ...userMsg, timestamp: 11, turnId: 'new-run' }], false);
    expect(getChatSessionSnapshot(conversationId)?.messages).toHaveLength(2);
    expect(getChatSessionSnapshot(conversationId)?.messages[1].deliveryStatus).toBeUndefined();
  });

  it('does not replace an earlier canonical user turn when identical text is sent again', () => {
    const store = useChatSessionStore.getState();
    store.initSessionSnapshot(conversationId, { ...idleSlice, messages: [{ ...userMsg, turnId: 'old-run' }], sending: true });
    store.appendUserMessageIfMissing(conversationId, { ...userMsg, turnId: 'new-run', timestamp: 2 });
    expect(getChatSessionSnapshot(conversationId)?.messages.map(message => message.turnId)).toEqual(['old-run', 'new-run']);
  });

  it('allows an explicit reset to clear pending input and expanded history', () => {
    const store = useChatSessionStore.getState();
    store.initSessionSnapshot(conversationId, {
      ...idleSlice, messages: [userMsg, { ...userMsg, timestamp: 2, deliveryStatus: 'accepted', clientSubmissionId: 'input' }],
    });
    store.setCommittedSnapshot(conversationId, { messages: [], hasMore: false });
    expect(getChatSessionSnapshot(conversationId)?.messages).toEqual([]);
  });

  it('finalizeStreamingTurn clears streaming state and updates messages', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      hasMore: true,
      streamingMsg: { role: 'assistant', content: [{ type: 'text', text: 'done' }], timestamp: 2 },
      sending: true,
      streaming: true,
    });
    useChatSessionStore.getState().setSessionTaskPlan(conversationId, {
      planId: `${conversationId}:todo`,
      revision: 10,
      source: 'todo',
      scope: 'session',
      items: [{ id: 'last', title: 'Last task', status: 'in_progress' }],
    });

    const historicalRow = useChatSessionStore.getState().sessions[conversationId].messages[0];
    useChatSessionStore.getState().finalizeStreamingTurn(conversationId, {
      role: 'assistant',
      content: [{ type: 'text', text: 'done' }],
      timestamp: 2,
    });

    const snap = getChatSessionSnapshot(conversationId);
    expect(snap?.messages).toHaveLength(2);
    expect(snap?.hasMore).toBe(true);
    expect(snap?.taskPlan).toBeNull();
    expect(isSessionSliceLive(snap)).toBe(false);
    expect(useChatSessionStore.getState().sessions[conversationId].messages[0]).toBe(historicalRow);
  });

  it('merges adjacent assistant rows across backend continuation runs', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      messages: [{
        role: 'assistant', turnId: 'run-1', content: [{ type: 'text', text: 'first' }], timestamp: 1,
      }],
      streamingMsg: {
        role: 'assistant', turnId: 'run-2', content: [{ type: 'text', text: 'second' }], timestamp: 2,
      },
      sending: true,
      streaming: true,
    });

    useChatSessionStore.getState().finalizeStreamingTurn(conversationId, {
      role: 'assistant', turnId: 'run-2', content: [{ type: 'text', text: 'second' }], timestamp: 2,
    });

    const messages = getChatSessionSnapshot(conversationId)?.messages;
    expect(messages).toHaveLength(1);
    expect(messages?.[0]).toMatchObject({
      role: 'assistant',
      turnId: 'run-1',
      content: [{ type: 'text', text: 'first' }, { type: 'text', text: 'second' }],
    });
  });

  it('separates a committed task update from the previous assistant run', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      messages: [{ role: 'assistant', turnId: 'user-run',
        content: [{ type: 'text', text: 'I am here.' }] }],
      streamingMsg: { role: 'assistant', turnId: 'task-run', startsNewBubble: true,
        content: [{ type: 'text', text: 'The task is complete.' }] },
      sending: true, streaming: true,
    });
    useChatSessionStore.getState().finalizeStreamingTurn(conversationId, {
      role: 'assistant', turnId: 'task-run', startsNewBubble: true,
      content: [{ type: 'text', text: 'The task is complete.' }],
    });
    expect(getChatSessionSnapshot(conversationId)?.messages).toHaveLength(2);
  });

  it('keeps a task trigger between previous and new assistant turns', () => {
    const trigger = { entryId: 'entry-1', taskId: 'task-1', taskTitle: 'Check prices', kind: 'result' as const };
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      messages: [
        { role: 'assistant', turnId: 'user-run', content: [{ type: 'text', text: 'Earlier reply' }] },
        { role: 'task', turnId: 'task-run', content: [], taskTrigger: trigger },
      ],
      streamingMsg: { role: 'assistant', turnId: 'task-run', startsNewBubble: true,
        content: [{ type: 'text', text: 'I checked it.' }] },
      sending: true, streaming: true,
    });
    useChatSessionStore.getState().finalizeStreamingTurn(conversationId, {
      role: 'assistant', turnId: 'task-run', startsNewBubble: true,
      content: [{ type: 'text', text: 'I checked it.' }],
    });
    expect(getChatSessionSnapshot(conversationId)?.messages.map((message) => message.role))
      .toEqual(['assistant', 'task', 'assistant']);
  });

  it('keeps assistant replies separate when a user row defines a new bubble boundary', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      messages: [
        { role: 'assistant', turnId: 'run-1', content: [{ type: 'text', text: 'first' }], timestamp: 1 },
        { role: 'user', turnId: 'run-2', content: [{ type: 'text', text: 'follow up' }], timestamp: 2 },
      ],
      streamingMsg: {
        role: 'assistant', turnId: 'run-2', content: [{ type: 'text', text: 'second' }], timestamp: 3,
      },
      sending: true,
      streaming: true,
    });

    useChatSessionStore.getState().finalizeStreamingTurn(conversationId, {
      role: 'assistant', turnId: 'run-2', content: [{ type: 'text', text: 'second' }], timestamp: 3,
    });

    expect(getChatSessionSnapshot(conversationId)?.messages.map((message) => message.role))
      .toEqual(['assistant', 'user', 'assistant']);
  });

  it('keeps the newest canonical task plan revision', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      sending: true,
      streaming: true,
    });
    const setTaskPlan = useChatSessionStore.getState().setSessionTaskPlan;
    setTaskPlan(conversationId, {
      planId: `${conversationId}:todo`,
      revision: 20,
      source: 'todo',
      scope: 'session',
      items: [{ id: 'last', title: 'Last task', status: 'completed' }],
    });
    setTaskPlan(conversationId, {
      planId: `${conversationId}:todo`,
      revision: 19,
      source: 'todo',
      scope: 'session',
      items: [{ id: 'last', title: 'Last task', status: 'in_progress' }],
    });

    expect(getChatSessionSnapshot(conversationId)?.taskPlan).toMatchObject({
      revision: 20,
      items: [{ id: 'last', status: 'completed' }],
    });
  });

  it('preserves authoritative terminal status and elapsed time through an equivalent history refresh', () => {
    const store = useChatSessionStore.getState();
    store.initSessionSnapshot(conversationId, idleSlice);
    store.mutateSessionStreaming(conversationId, message => {
      message.turnId = 'finished';
      message.startedAt = 1000;
      message.completedAt = 12000;
      message.runStatus = 'success';
      message.content.push({ type: 'text', text: 'Final answer', segmentId: 'live', presentation: 'answer' });
    });
    store.finalizeStreamingTurn(conversationId, getChatSessionSnapshot(conversationId)!.streamingMsg!);
    const history = sessionWireToUiMessages([{ role: 'assistant', turnId: 'finished', id: 'stored', content: 'Final answer' }]);
    store.setCommittedSnapshot(conversationId, { messages: [userMsg, ...history], hasMore: false });
    expect(getChatSessionSnapshot(conversationId)!.messages[1]).toMatchObject({
      runStatus: 'success', startedAt: 1000, completedAt: 12000,
    });
  });

  it('keeps elapsed time when history normalizes tool output but preserves the final answer', () => {
    const store = useChatSessionStore.getState();
    store.initSessionSnapshot(conversationId, idleSlice);
    store.mutateSessionStreaming(conversationId, message => {
      message.turnId = 'finished';
      message.startedAt = 1000;
      message.completedAt = 12000;
      message.runStatus = 'success';
      message.content.push({ type: 'tool_use', id: 't', name: 'read_file', status: 'done', result: { content: [{ type: 'text', text: 'ok' }] } },
        { type: 'text', text: 'Final answer', segmentId: 'live', presentation: 'answer' });
    });
    store.finalizeStreamingTurn(conversationId, getChatSessionSnapshot(conversationId)!.streamingMsg!);
    const history = sessionWireToUiMessages([
      { role: 'assistant', turnId: 'finished', id: 'tool', content: [{ type: 'toolCall', id: 't', name: 'read_file' }] },
      { role: 'toolResult', toolCallId: 't', content: 'ok' },
      { role: 'assistant', turnId: 'finished', id: 'stored', content: 'Final answer' },
    ]);
    store.setCommittedSnapshot(conversationId, { messages: [userMsg, ...history], hasMore: false });
    expect(getChatSessionSnapshot(conversationId)!.messages[1]).toMatchObject({
      runStatus: 'success', startedAt: 1000, completedAt: 12000,
    });
  });

  it('keeps the live row identity when the persisted snapshot has a different timestamp', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      sending: true,
    });
    useChatSessionStore.getState().mutateSessionStreaming(
      conversationId,
      (message) => message.content.push({ type: 'text', text: 'final answer' }),
      100,
    );

    const liveMessage = getChatSessionSnapshot(conversationId)?.streamingMsg;
    expect(liveMessage?.progressiveRender).toBe(true);
    expect(liveMessage?.renderKey).toBeTruthy();
    if (!liveMessage) throw new Error('expected a live assistant message');

    useChatSessionStore.getState().finalizeStreamingTurn(conversationId, liveMessage);
    const localFinal = getChatSessionSnapshot(conversationId)?.messages[1];
    if (!localFinal) throw new Error('expected a finalized assistant message');
    if (!localFinal.renderKey) throw new Error('expected a stable assistant render key');
    const rowKey = messageRowKey(localFinal, 1);
    useChatSessionStore.getState().completeProgressiveRender(conversationId, localFinal.renderKey);
    const completedFinal = getChatSessionSnapshot(conversationId)?.messages[1];
    expect(completedFinal?.progressiveRender).toBeUndefined();
    expect(completedFinal?.renderKey).toBe(localFinal.renderKey);

    useChatSessionStore.getState().setCommittedSnapshot(conversationId, {
      messages: [
        userMsg,
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'final answer' }],
          timestamp: 999,
        },
      ],
      hasMore: false,
    });

    const persistedFinal = getChatSessionSnapshot(conversationId)?.messages[1];
    if (!persistedFinal) throw new Error('expected a persisted assistant message');
    expect(persistedFinal.timestamp).toBe(999);
    expect(persistedFinal.renderKey).toBe(localFinal.renderKey);
    expect(persistedFinal.progressiveRender).toBeUndefined();
    expect(messageRowKey(persistedFinal, 1)).toBe(rowKey);
  });

  it('clearStreamingState removes leftover pendingSteer placeholders', () => {
    const store = useChatSessionStore.getState();
    store.initSessionSnapshot(conversationId, {
      ...idleSlice,
      streaming: true,
      messages: [
        userMsg,
        { role: 'user', content: [{ type: 'text', text: 'Late steer' }], timestamp: 2, clientMessageId: 'steer-1', pendingSteer: true },
      ],
    });
    store.clearStreamingState(conversationId);
    expect(getChatSessionSnapshot(conversationId)?.streaming).toBe(false);
    expect(getChatSessionSnapshot(conversationId)?.messages.some((row) => row.pendingSteer)).toBe(false);
  });

  it('clearSession removes slice', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, idleSlice);
    useChatSessionStore.getState().clearSession(conversationId);
    expect(getChatSessionSnapshot(conversationId)).toBeUndefined();
  });

  it('isSessionSliceLive detects in-flight turns', () => {
    expect(isSessionSliceLive(undefined)).toBe(false);
    expect(isSessionSliceLive(idleSlice)).toBe(false);
    expect(isSessionSliceLive({ ...idleSlice, sending: true })).toBe(true);
  });

  it('marks ready sessions stale and clears historyStale on authoritative server snapshot commit', () => {
    const otherId = 'agent:main:webchat:default:direct:other-stale';
    const store = useChatSessionStore.getState();
    store.setFocusedConversationId(conversationId);
    store.initSessionSnapshot(conversationId, { ...idleSlice, messages: [userMsg] });
    store.initSessionSnapshot(otherId, { ...idleSlice, messages: [userMsg] });

    store.markNonFocusedSessionsStale();
    expect(getChatSessionSnapshot(conversationId)?.historyStale).toBeFalsy();
    expect(getChatSessionSnapshot(otherId)?.historyStale).toBe(true);

    store.markSessionHistoryStale(conversationId);
    expect(getChatSessionSnapshot(conversationId)?.historyStale).toBe(true);

    store.mergeCommittedFromServer(otherId, [userMsg, { role: 'assistant', content: [{ type: 'text', text: 'Reply' }], timestamp: 2 }], false);
    expect(getChatSessionSnapshot(otherId)?.historyStale).toBe(false);

    store.setCommittedSnapshot(conversationId, { messages: [userMsg], hasMore: false });
    expect(getChatSessionSnapshot(conversationId)?.historyStale).toBe(false);
  });

  it('recovers completedRunId from server snapshot when streaming bubble lacks turnId and pendingResponseStatus', () => {
    const store = useChatSessionStore.getState();
    store.initSessionSnapshot(conversationId, {
      ...idleSlice,
      messages: [userMsg],
      sending: true,
      streaming: false,
      streamingMsg: {
        role: 'assistant',
        content: [],
        timestamp: 2,
        renderKey: 'assistant-stream:bubble-1',
        textSurface: 'conversation',
      },
    });

    store.mergeCommittedFromServer(
      conversationId,
      [
        userMsg,
        { role: 'assistant', content: [{ type: 'text', text: 'Committed reply' }], turnId: 'run-completed-1', timestamp: 3 },
      ],
      false,
      'run-completed-1',
    );

    const updated = getChatSessionSnapshot(conversationId);
    expect(updated?.streamingMsg).toBeNull();
    expect(updated?.sending).toBe(false);
    expect(updated?.streaming).toBe(false);
    expect(updated?.messages).toHaveLength(2);
    expect(updated?.messages[1]).toMatchObject({
      role: 'assistant',
      turnId: 'run-completed-1',
      renderKey: 'assistant-stream:bubble-1',
    });
  });
});

describe('isSessionAgentRunActive', () => {
  beforeEach(() => {
    useChatSessionStore.setState({ sessions: {} });
  });

  it('returns true for live store slice', () => {
    useChatSessionStore.getState().initSessionSnapshot(conversationId, {
      ...idleSlice,
      sending: true,
    });
    expect(isSessionAgentRunActive(conversationId)).toBe(true);
  });
});

describe('chatRunManager', () => {
  it('exposes singleton per-session senders', async () => {
    const { chatRunManager } = await import('@/features/chat/session/chat-run-manager');
    const a = chatRunManager;
    const { chatRunManager: b } = await import('@/features/chat/session/chat-run-manager');
    expect(a).toBe(b);
    expect(a.senderFor(conversationId)).toBe(a.senderFor(conversationId));
    expect(a.senderFor(`${conversationId}:other`)).not.toBe(a.senderFor(conversationId));
  });
});
