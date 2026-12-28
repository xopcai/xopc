import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const draftRecords = vi.hoisted(() => new Map<string, string>());
vi.mock('../entry/src/main/ets/service/localSessionStore.ets', () => ({
  localSessionStore: {
    async readComposer(key: string) { return draftRecords.get(key); },
    async writeComposer(key: string, value?: string) {
      if (value === undefined) draftRecords.delete(key);
      else draftRecords.set(key, value);
    },
  },
}));

import {
  SWIPE_REPLY_DIRECTION_RATIO,
  SWIPE_REPLY_EDGE_EXCLUSION_VP,
  SWIPE_REPLY_MAX_OFFSET_VP,
  SWIPE_REPLY_PAN_TAG,
  SWIPE_REPLY_REENTER_VP,
  SWIPE_REPLY_SLOP_VP,
  SWIPE_REPLY_THRESHOLD_VP,
  buildComposerReplyTarget,
  canStartSwipeToReplyPan,
  computeSwipeReplyBadgeOffsetY,
  dampedSwipeReplyOffset,
  findPresentationRowIndexByReplyId,
  isQuotableChatRow,
  normalizeComposerReplyTarget,
  normalizeMessageReplyTo,
  stepSwipeToReply,
  summarizeReplyMedia,
  toOptimisticReplyTo,
  toWireReplyTo,
  truncateReplyPreview,
} from '../entry/src/main/ets/common/swipeToReply.ets';
import { historyRows } from '../entry/src/main/ets/common/chatProtocol.ets';
import { reduceChatStream } from '../entry/src/main/ets/common/chatStream.ets';
import { stripUserMessageForDisplay } from '../entry/src/main/ets/common/chatDisplay.ets';
import { CHAT_REPLY_USER_BUBBLE_MIN_WIDTH_VP, chatUserReplyBubbleWidth } from '../entry/src/main/ets/common/chatBubbleLayout.ets';
import { XopcChatDrafts } from '../entry/src/main/ets/service/chatDrafts.ets';

describe('swipe-to-reply physics & gesture guards', () => {
  it('defines the expected threshold, hysteresis, slop, and cap constants', () => {
    expect(SWIPE_REPLY_SLOP_VP).toBe(10);
    expect(SWIPE_REPLY_DIRECTION_RATIO).toBe(1.25);
    expect(SWIPE_REPLY_EDGE_EXCLUSION_VP).toBe(24);
    expect(SWIPE_REPLY_THRESHOLD_VP).toBe(56);
    expect(SWIPE_REPLY_REENTER_VP).toBe(44);
    expect(SWIPE_REPLY_MAX_OFFSET_VP).toBe(74);
  });

  it('rejects rightward drags, vertical scrolls, and right-edge system back touches', () => {
    expect(canStartSwipeToReplyPan(200, 390, 20, 0)).toBe(false);
    expect(canStartSwipeToReplyPan(200, 390, 0, 0)).toBe(false);
    expect(canStartSwipeToReplyPan(200, 390, -20, 20)).toBe(false);
    expect(canStartSwipeToReplyPan(200, 390, -25, 20)).toBe(false); // ratio === 1.25, requires >
    expect(canStartSwipeToReplyPan(370, 390, -40, 0)).toBe(false); // within 24vp right edge
    expect(canStartSwipeToReplyPan(366, 390, -40, 0)).toBe(false); // exactly 24vp right edge
    expect(canStartSwipeToReplyPan(365, 390, -40, 10)).toBe(true);
    expect(canStartSwipeToReplyPan(180, 390, -30, 15)).toBe(true);
  });

  it('applies linear pre-threshold damping, rubber-band post-threshold damping, max cap, and reduceMotion scaling', () => {
    expect(dampedSwipeReplyOffset(0)).toBe(0);
    expect(dampedSwipeReplyOffset(25)).toBe(0);
    expect(dampedSwipeReplyOffset(-20)).toBeCloseTo(-17, 5);
    expect(dampedSwipeReplyOffset(-56)).toBeCloseTo(-47.6, 5);
    expect(dampedSwipeReplyOffset(-76)).toBeCloseTo(-(47.6 + 20 * 0.22), 5);
    expect(dampedSwipeReplyOffset(-400)).toBe(-74);
    expect(dampedSwipeReplyOffset(-56, true)).toBeCloseTo(-47.6 * 0.35, 5);
    expect(dampedSwipeReplyOffset(-400, true)).toBeCloseTo(-74 * 0.35, 5);
  });

  it('implements idle <-> armed hysteresis with one-shot haptic transitions', () => {
    const s1 = stepSwipeToReply('idle', -30);
    expect(s1.state).toBe('idle');
    expect(s1.shouldTriggerHaptic).toBe(false);
    expect(s1.badgeScale).toBeGreaterThan(0.55);
    expect(s1.badgeScale).toBeLessThan(1.0);

    const s2 = stepSwipeToReply(s1.state, -56);
    expect(s2.state).toBe('armed');
    expect(s2.shouldTriggerHaptic).toBe(true);
    expect(s2.badgeScale).toBe(1.18);
    expect(s2.badgeOpacity).toBe(1);

    // Continued drag past threshold does not re-fire haptic.
    const s3 = stepSwipeToReply(s2.state, -70);
    expect(s3.state).toBe('armed');
    expect(s3.shouldTriggerHaptic).toBe(false);

    // Pulling back slightly into hysteresis deadband [44, 56) stays armed.
    const s4 = stepSwipeToReply(s3.state, -48);
    expect(s4.state).toBe('armed');
    expect(s4.shouldTriggerHaptic).toBe(false);
    const s4Edge = stepSwipeToReply(s4.state, -44);
    expect(s4Edge.state).toBe('armed');

    // Dropping strictly below 44vp disarms back to idle.
    const s5 = stepSwipeToReply(s4Edge.state, -43.5);
    expect(s5.state).toBe('idle');
    expect(s5.shouldTriggerHaptic).toBe(false);

    // Crossing >= 56vp again fires haptic cleanly.
    const s6 = stepSwipeToReply(s5.state, -58);
    expect(s6.state).toBe('armed');
    expect(s6.shouldTriggerHaptic).toBe(true);
  });
});

describe('reply target, protocol, draft, and bubble width contracts', () => {
  beforeEach(() => draftRecords.clear());

  it('builds quotable targets for user and assistant rows and maps wire/optimistic forms', () => {
    expect(isQuotableChatRow({ id: 'live:1', role: 'assistant', text: 'typing', live: true })).toBe(false);
    expect(isQuotableChatRow({ id: 'u1', role: 'user', text: 'oops', sendState: 'failed' })).toBe(false);
    expect(isQuotableChatRow({ id: 'tool1', role: 'tool', text: 'out' })).toBe(false);

    const assistantTarget = buildComposerReplyTarget(
      { id: 'a1', transcriptEntryId: 'entry-a1', role: 'assistant', text: 'Line 1\n\nLine 2' },
      'Line 1\n\nLine 2',
      'Ada',
    );
    expect(assistantTarget).toEqual({
      messageId: 'entry-a1',
      role: 'assistant',
      authorName: 'Ada',
      preview: 'Line 1 Line 2',
    });
    expect(toWireReplyTo(assistantTarget)).toEqual({ messageId: 'entry-a1' });
    expect(toOptimisticReplyTo(assistantTarget)).toEqual({
      messageId: 'entry-a1',
      role: 'assistant',
      authorName: 'Ada',
      preview: 'Line 1 Line 2',
    });

    const userTarget = buildComposerReplyTarget(
      {
        id: 'cm-user-1',
        transcriptEntryId: 'entry-u1',
        role: 'user',
        text: '',
        media: [{ id: 'm1', name: 'pic.png', type: 'image', mimeType: 'image/png', size: 12, uri: 'media://pic' }],
      },
      '',
    );
    expect(userTarget).toEqual({
      messageId: 'entry-u1',
      clientMessageId: 'cm-user-1',
      role: 'user',
      preview: '[Image]',
      mediaSummary: '[Image]',
    });
    expect(toWireReplyTo(userTarget)).toEqual({ messageId: 'entry-u1', clientMessageId: 'cm-user-1' });
  });

  it('summarizes media, truncates long previews, and locates rows by transcriptEntryId, id, or sourceIds', () => {
    expect(summarizeReplyMedia([
      { id: '1', name: 'a.jpg', type: 'image', mimeType: 'image/jpeg', size: 1, uri: '' },
      { id: '2', name: 'b.jpg', type: 'image', mimeType: 'image/jpeg', size: 1, uri: '' },
      { id: '3', name: 'report.pdf', type: 'document', mimeType: 'application/pdf', size: 1, uri: '' },
    ])).toBe('[2 Images] [File: report.pdf]');
    expect(truncateReplyPreview('a'.repeat(160))).toHaveLength(140);
    expect(truncateReplyPreview('a'.repeat(160)).endsWith('…')).toBe(true);

    const rows = [
      { id: 'cm-1', transcriptEntryId: 'entry-1', role: 'user', text: 'first' },
      { id: 'a-merged', transcriptEntryId: 'entry-2', role: 'assistant', text: 'reply', sourceIds: ['a-part-1', 'a-merged'] },
    ];
    expect(findPresentationRowIndexByReplyId(rows, 'entry-1')).toBe(0);
    expect(findPresentationRowIndexByReplyId(rows, 'cm-1')).toBe(0);
    expect(findPresentationRowIndexByReplyId(rows, 'entry-2')).toBe(1);
    expect(findPresentationRowIndexByReplyId(rows, 'a-part-1')).toBe(1);
    expect(findPresentationRowIndexByReplyId(rows, 'missing')).toBe(-1);
  });

  it('parses metadata.replyTo in historyRows and strips quoted_message envelopes from user text', () => {
    const rows = historyRows({
      session: {
        key: 'conv-1',
        messages: [
          {
            id: 'srv-1',
            transcriptEntryId: 'entry-u2',
            role: 'user',
            content: '<quoted_message role="assistant" id="entry-a1" author="Ada">\nThe user is directly replying:\nHello\n</quoted_message>\n\n好',
            metadata: {
              clientMessageId: 'cm-2',
              replyTo: {
                messageId: 'entry-a1',
                role: 'assistant',
                authorName: 'Ada',
                preview: 'Hello',
              },
            },
          },
        ],
      },
      pagination: { hasMore: false },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].text).toBe('好');
    expect(rows[0].transcriptEntryId).toBe('entry-u2');
    expect(rows[0].replyTo).toEqual({
      messageId: 'entry-a1',
      role: 'assistant',
      authorName: 'Ada',
      preview: 'Hello',
    });
    expect(stripUserMessageForDisplay('<quoted_message role="user" id="e1">body</quoted_message>\n\nNext')).toBe('Next');
  });

  it('explicitly preserves and validates replyTo in XopcChatDrafts', async () => {
    const store = new XopcChatDrafts();
    const replyTo = {
      messageId: 'entry-a1',
      role: 'assistant' as const,
      authorName: 'Ada',
      preview: 'Original answer',
    };
    await store.save('g:c', { text: '', refs: [], files: [], replyTo });
    expect(await store.read('g:c')).toEqual({ text: '', refs: [], files: [], replyTo });

    // Malformed replyTo is dropped while preserving valid draft fields.
    draftRecords.set('g:bad', JSON.stringify({
      text: 'still here',
      refs: [],
      files: [],
      replyTo: { role: 'system', preview: 'invalid' },
    }));
    expect(await store.read('g:bad')).toEqual({ text: 'still here', refs: [], files: [] });
    expect(normalizeMessageReplyTo({ messageId: '', role: 'user', preview: 'x' })).toBeUndefined();
    expect(normalizeComposerReplyTarget({ role: 'user', preview: 'x' })).toBeUndefined();
  });

  it('guards quoted user bubble minimum width so short replies never crush the quote card', () => {
    expect(CHAT_REPLY_USER_BUBBLE_MIN_WIDTH_VP).toBeGreaterThanOrEqual(220);
    expect(chatUserReplyBubbleWidth('好', 0)).toBe('220vp');
    expect(chatUserReplyBubbleWidth('好', 2)).toBe('264vp');
    expect(chatUserReplyBubbleWidth('这是一段比较长的引用回复消息内容用来验证正常扩展', 0)).toBe('360vp');
  });

  it('wires ArkUI V2 swipe-to-quote gesture, haptics, focus recovery, reply bar, quote block, and tap-to-jump', () => {
    const chat = readFileSync(new URL('../entry/src/main/ets/view/ChatView.ets', import.meta.url), 'utf8');
    const content = readFileSync(new URL('../entry/src/main/ets/view/ChatMessageContent.ets', import.meta.url), 'utf8');

    expect(chat).not.toContain('.swipeAction(');
    expect(chat).toContain('direction: PanDirection.Left, distance: SWIPE_REPLY_SLOP_VP');
    expect(chat).toContain('.tag(SWIPE_REPLY_PAN_TAG)');
    expect(SWIPE_REPLY_PAN_TAG).toBe('chat-message-swipe-quote');
    expect(chat).toContain('target.getId().startsWith(MARKDOWN_HORIZONTAL_SCROLL_ID_PREFIX)');
    expect(chat).toContain('!target.isEnd()');
    expect(chat).toContain("effectId: 'haptic.effect.sharp'");
    expect(chat).toContain("type: 'time', duration: 12");
    expect(chat).toContain('curve: xopcSnapSpring()');
    expect(chat).toContain('.animation(undefined)');
    expect(chat).toContain(".id('chat-reply-bar')");
    expect(chat).toContain(".id('chat-reply-cancel')");
    expect(chat).toContain("$r('app.string.chat_reply_placeholder')");
    expect(chat).toContain('ScrollAlign.CENTER');
    expect(chat).toContain('this.pauseAutomaticScroll()');
    expect(content).toContain(".id('chat-message-reply-quote-' + this.row.id)");
    expect(content).toContain('this.onJumpToMessage(replyTo.messageId)');
  });

  it('vertically anchors swipe badge near touch Y on tall rows and preserves assistant_message_end transcriptEntryId', () => {
    expect(computeSwipeReplyBadgeOffsetY(80, 15)).toBe(0);
    expect(computeSwipeReplyBadgeOffsetY(600, undefined)).toBe(0);
    expect(computeSwipeReplyBadgeOffsetY(600, 500)).toBe(200);
    expect(computeSwipeReplyBadgeOffsetY(600, 5)).toBe(-272);
    expect(computeSwipeReplyBadgeOffsetY(600, 598)).toBe(272);

    const streaming = reduceChatStream(undefined, 'assistant_delta', { messageId: 'm1', delta: 'Hi there' }, 'run-1');
    const finished = reduceChatStream(
      streaming,
      'assistant_message_end',
      { messageId: 'm1', presentation: 'answer', transcriptEntryId: 'entry-a-live' },
      'run-1',
    );
    expect(finished.transcriptEntryId).toBe('entry-a-live');
  });
});
