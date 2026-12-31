import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { historyRows } from '../entry/src/main/ets/common/chatProtocol';
import {
  buildSideChatReadingSnapshot,
  canPromoteSideChat,
  formatQuoteForMainChat,
  formatSideChatRemaining,
  hasSideChatDraft,
  hasSideChatMessages,
  isSideChatDisplayableRow,
  isSideChatEmpty,
  isSideChatExpiringSoon,
  parseSideChatHttpError,
  projectSideChatRows,
  pruneSideChatReadings,
  SIDE_CHAT_READING_MAX_ITEMS,
  SIDE_CHAT_READING_MAX_MESSAGES,
  sideChatPillTitle,
  sortSideChatsForCollar,
  toClarificationModel,
} from '../entry/src/main/ets/common/sideChatState';
import type { XopcChatRow } from '../entry/src/main/ets/model/chat';
import type { XopcSideChatReadingSnapshot, XopcSideChatView } from '../entry/src/main/ets/model/sideChat';

function makeView(overrides: Partial<XopcSideChatView> = {}): XopcSideChatView {
  return {
    id: 'sc-1',
    parentConversationId: 'parent-1',
    clientInstanceId: 'mobile-harmony-1',
    status: 'idle',
    createdAt: '2026-12-10T10:00:00.000Z',
    lastActiveAt: '2026-12-10T10:00:00.000Z',
    lastSeenAt: '2026-12-10T10:00:00.000Z',
    expiresAt: '2026-12-10T16:00:00.000Z',
    messageCount: 0,
    context: {
      parentConversationId: 'parent-1',
      parentTranscriptId: 't-1',
      parentMessageCount: 4,
      createdAt: '2026-12-10T10:00:00.000Z',
      selections: [],
      contentHash: 'hash',
    },
    config: {
      agentId: 'main',
      modelRef: 'openai/gpt-5',
      thinkingLevel: 'high',
    },
    ...overrides,
  };
}

describe('HarmonyOS sideChatState helpers', () => {
  it('derives concise pill titles from preview, selection, or fallback ordinal', () => {
    expect(sideChatPillTitle(makeView({ preview: '对比 WebVoyager 和 Mind2Web 评测集' }), true, 1, 10)).toBe('对比 WebVoy…');
    expect(sideChatPillTitle(makeView({
      context: {
        ...makeView().context,
        selections: [{ id: 's1', type: 'text', text: 'Online-Mind2Web needs HF_TOKEN' }],
      },
    }), true, 1, 12)).toBe('Online-Mind…');
    expect(sideChatPillTitle(makeView(), true, 1)).toBe('侧边对话');
    expect(sideChatPillTitle(makeView(), true, 2)).toBe('侧边对话 2');
    expect(sideChatPillTitle(makeView(), false, 2)).toBe('Side chat 2');
  });

  it('sorts collar pills by attention -> running -> unread -> most recent', () => {
    const idleOld = makeView({ id: 'idle-old', lastActiveAt: '2026-12-10T10:00:00.000Z' });
    const idleNew = makeView({ id: 'idle-new', lastActiveAt: '2026-12-10T12:00:00.000Z' });
    const unread = makeView({ id: 'unread', lastActiveAt: '2026-12-10T09:00:00.000Z' });
    const running = makeView({ id: 'running', status: 'running', runId: 'r1', lastActiveAt: '2026-12-10T08:00:00.000Z' });
    const waiting = makeView({ id: 'waiting', status: 'waiting-approval', lastActiveAt: '2026-12-10T07:00:00.000Z' });

    const sorted = sortSideChatsForCollar([idleOld, idleNew, unread, running, waiting], new Set(['unread']));
    expect(sorted.map((item) => item.id)).toEqual(['waiting', 'running', 'unread', 'idle-new', 'idle-old']);
  });

  it('detects 5-minute expiry warning window using server clock offset and pauses while running', () => {
    const baseMs = Date.parse('2026-12-10T16:00:00.000Z');
    const idle = makeView({ expiresAt: '2026-12-10T16:00:00.000Z' });
    expect(isSideChatExpiringSoon(idle, baseMs - 6 * 60_000, 0)).toBe(false);
    expect(isSideChatExpiringSoon(idle, baseMs - 4 * 60_000, 0)).toBe(true);
    // Server clock is 2 minutes ahead -> remaining becomes 4 min -> warning triggers
    expect(isSideChatExpiringSoon(idle, baseMs - 6 * 60_000, 2 * 60_000)).toBe(true);

    const running = makeView({ status: 'running', expiresAt: null });
    expect(isSideChatExpiringSoon(running, baseMs, 0)).toBe(false);
    expect(formatSideChatRemaining(Number.POSITIVE_INFINITY, true)).toContain('运行中');
    expect(formatSideChatRemaining(4 * 60_000, true)).toBe('约 4 分钟后结束');
    expect(formatSideChatRemaining(2 * 60 * 60_000 + 15 * 60_000, false)).toBe('Ends in ~2h 15m');
  });

  it('bounds reading snapshots to 20 messages and 5 entries without evicting protected id when possible', () => {
    const rows: XopcChatRow[] = Array.from({ length: 25 }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `Message ${i}`,
    }));
    const snap = buildSideChatReadingSnapshot('sc-1', rows, 1000);
    expect(snap.rows).toHaveLength(SIDE_CHAT_READING_MAX_MESSAGES);
    expect(snap.truncated).toBe(true);
    expect(snap.rows[0].id).toBe('m-5');

    const map = new Map<string, XopcSideChatReadingSnapshot>();
    for (let i = 0; i < SIDE_CHAT_READING_MAX_ITEMS + 2; i++) {
      map.set(`sc-${i}`, buildSideChatReadingSnapshot(`sc-${i}`, [{ id: '1', role: 'user', text: 'hi' }], i * 100));
    }
    pruneSideChatReadings(map, 'sc-0');
    expect(map.size).toBe(SIDE_CHAT_READING_MAX_ITEMS);
    expect(map.has('sc-0')).toBe(false); // strictly respects max count of 5
  });

  it('parses HTTP error codes, detects empty side chats, maps clarifications, and quotes to main chat', () => {
    expect(parseSideChatHttpError(429, JSON.stringify({ code: 'LIMIT_REACHED', error: 'max 5' }), 'fallback')).toEqual({
      status: 429,
      code: 'LIMIT_REACHED',
      reason: undefined,
      message: 'max 5',
    });
    expect(parseSideChatHttpError(410, JSON.stringify({ code: 'EXPIRED', reason: 'waiting' }), 'fallback')).toEqual({
      status: 410,
      code: 'EXPIRED',
      reason: 'waiting',
      message: 'fallback',
    });

    expect(isSideChatEmpty(makeView(), [], { text: '  ', attachments: [] })).toBe(true);
    expect(isSideChatEmpty(makeView(), [], { text: 'hello', attachments: [] })).toBe(false);
    expect(isSideChatEmpty(makeView({ status: 'running' }), [], { text: '', attachments: [] })).toBe(false);

    const clarify = toClarificationModel('sc-1', {
      requestId: 'req-1',
      kind: 'approval',
      question: 'Run npm test?',
    });
    expect(clarify).toMatchObject({ id: 'req-1', conversationId: 'sc-1', kind: 'approval', question: 'Run npm test?' });

    expect(formatQuoteForMainChat('line1\nline2', '')).toBe('> line1\n> line2\n\n');
    expect(formatQuoteForMainChat('answer', 'existing')).toBe('existing\n\n> answer\n\n');
  });

  it('presents SideChat sheets only from the active chat owner and shares composer and bubble components with main chat', () => {
    const viewDir = join(__dirname, '../entry/src/main/ets/view');
    const chatView = readFileSync(join(viewDir, 'ChatView.ets'), 'utf8');
    const sideChatSheet = readFileSync(join(viewDir, 'SideChatSheet.ets'), 'utf8');
    const composerShared = readFileSync(join(viewDir, 'ChatComposerShared.ets'), 'utf8');

    // Prevent multiple mounted XopcChatView instances (e.g. Ada + Conversations tabs) from opening duplicate sheets.
    expect(chatView).not.toContain('.bindSheet($$this.sideChats.sheetOpen');
    expect(chatView).not.toContain('.bindSheet($$this.sideChats.quotaSheetOpen');
    expect(chatView).toContain('.bindSheet(this.sideChatSheetVisible, this.sideChatSheetBuilder');
    expect(chatView).toContain('keyboardAvoidMode: SheetKeyboardAvoidMode.RESIZE_ONLY');
    expect(chatView).toContain('.bindSheet(this.sideChatQuotaVisible, this.sideChatQuotaSheetBuilder');
    expect(chatView).toContain('if (_rev < 0 || !this.activePage || !this.canOpenSideChat) return false;');

    // Both main chat and side chat share XopcChatComposerShell, XopcChatDraftAttachmentStrip, XopcChatComposerSendButton, and XopcChatComposerStopButton.
    for (const source of [chatView, sideChatSheet]) {
      expect(source).toContain('XopcChatComposerShell({');
      expect(source).toContain('XopcChatDraftAttachmentStrip({');
      expect(source).toContain('XopcChatComposerSendButton({');
      expect(source).toContain('XopcChatComposerStopButton({');
      expect(source).toContain('chatHasAssistantCardContent(');
      expect(source).toContain('chatAssistantBubbleWidth(');
    }
    expect(sideChatSheet).toContain("shellId: 'side-chat-composer-shell'");
    expect(sideChatSheet).toContain('chatStandardUserBubbleWidth(');
    expect(sideChatSheet).toContain('.width(this.userBubbleWidth(row))');
    expect(sideChatSheet).toContain('XopcChatStepsView({');
    expect(sideChatSheet).toContain('XopcChatMessageContent({');
    expect(sideChatSheet).toContain('XopcClarificationCard({');
    expect(sideChatSheet).toContain(".layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Off)");
    expect(sideChatSheet).toContain('borderRadius(this.colors.corner(20))');
    expect(sideChatSheet).toContain('borderRadius(this.colors.corner(18))');

    // Shared composer primitives preserve the calm pill shell and circular send button.
    expect(composerShared).toContain('borderRadius(this.colors.corner(XOPC_RADIUS_COMPOSER))');
    expect(composerShared).toContain('minHeight: this.enforceCompactMinHeight && !this.expanded ? ROOT_DOCK_CONTROL_HEIGHT_VP : 0');
    expect(composerShared).toContain('backgroundColor(this.colors.chat.action)');
  });

  it('merges multi-tool assistant steps and drops empty/tool-only bubbles from side chat history', () => {
    const rows = historyRows({
      session: {
        key: 'sc-1',
        messages: [
          { id: 'u1', role: 'user', content: '这个大概要跑多久' },
          { id: 'a1', role: 'assistant', turnId: 'run-1', content: [{ type: 'toolCall', id: 'tc1', name: 'read_file', args: { path: 'a.log' } }] },
          { id: 'tr1', role: 'toolResult', toolCallId: 'tc1', content: 'ok' },
          { id: 'a2', role: 'assistant', turnId: 'run-1', content: [{ type: 'thinking', thinking: 'estimating' }, { type: 'toolCall', id: 'tc2', name: 'read_file', args: { path: 'b.log' } }] },
          { id: 'tr2', role: 'toolResult', toolCallId: 'tc2', content: 'ok' },
          { id: 'a3', role: 'assistant', turnId: 'run-1', content: [{ type: 'text', text: '大约需要 3 - 4.5 小时' }] },
          { id: 'orphan-tool', role: 'toolResult', toolCallId: 'missing', content: 'orphan' },
          { id: 'empty-turn', role: 'assistant', turnId: 'run-2', content: [{ type: 'thinking', thinking: 'silent' }] },
        ],
      },
      pagination: { hasMore: false },
    }, 'side:sc-1');

    const projected = projectSideChatRows(rows);
    expect(projected).toHaveLength(2);
    expect(projected[0].role).toBe('user');
    expect(projected[0].text).toBe('这个大概要跑多久');
    expect(projected[1].role).toBe('assistant');
    expect(projected[1].text).toContain('大约需要 3 - 4.5 小时');
    expect(isSideChatDisplayableRow({ id: 'live-1', role: 'assistant', text: '', live: true })).toBe(true);
    expect(isSideChatDisplayableRow({ id: 'empty-1', role: 'assistant', text: '', blocks: [{ id: 't1', kind: 'tool', text: '' }] })).toBe(false);
  });

  it('evaluates promote readiness, unsent drafts, and wires direct save-as-chat UI on HarmonyOS', () => {
    const emptyIdle = makeView({ id: 'empty', status: 'idle', messageCount: 0 });
    const busyWithMsgs = makeView({ id: 'busy', status: 'running', runId: 'run-1', messageCount: 2 });
    const waitingWithMsgs = makeView({ id: 'waiting', status: 'waiting-input', messageCount: 2 });
    const ready = makeView({ id: 'ready', status: 'idle', messageCount: 2 });

    expect(hasSideChatMessages(emptyIdle, [])).toBe(false);
    expect(canPromoteSideChat(emptyIdle, [], false, false)).toBe(false);
    expect(hasSideChatMessages(busyWithMsgs, [])).toBe(true);
    expect(canPromoteSideChat(busyWithMsgs, [], false, false)).toBe(false);
    expect(canPromoteSideChat(waitingWithMsgs, [], false, false)).toBe(false);
    expect(canPromoteSideChat(ready, [], false, false)).toBe(true);
    expect(canPromoteSideChat(ready, [], false, false, true)).toBe(false);
    expect(canPromoteSideChat(ready, [], false, true)).toBe(false);
    expect(canPromoteSideChat(ready, [], true, false)).toBe(false);
    expect(hasSideChatDraft({ text: '  ', attachments: [] })).toBe(false);
    expect(hasSideChatDraft({ text: 'unsent', attachments: [] })).toBe(true);

    const viewDir = join(__dirname, '../entry/src/main/ets/view');
    const sideChatSheet = readFileSync(join(viewDir, 'SideChatSheet.ets'), 'utf8');
    const settingsSheet = readFileSync(join(viewDir, 'SideChatSettingsSheet.ets'), 'utf8');
    expect(sideChatSheet).toContain("id('side-chat-save-pill')");
    expect(sideChatSheet).toContain('side_chat_save_draft_title');
    expect(sideChatSheet).toContain('side_chat_save_busy');
    expect(settingsSheet).toContain("id('side-chat-settings-save')");
    expect(settingsSheet).toContain('side_chat_save_busy');
    expect(settingsSheet).toContain('side_chat_save_draft_title');
  });
});
