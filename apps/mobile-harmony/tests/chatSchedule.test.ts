import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chatDeliveries } from '../entry/src/main/ets/common/chatRichContent.ets';
import {
  buildCronRule,
  buildIntervalRule,
  formatScheduleCadence,
  formatScheduleStatusLabel,
  formatScheduleTimeShort,
  formatSkipReason,
  formatWatcherStateSummary,
  insertScheduleSkillToken,
  isScheduleTerminalStatus,
  parseScheduleProposalFromPresentation,
  stripSkillWireTokensForPreview,
} from '../entry/src/main/ets/common/chatScheduleHelpers.ets';
import type { XopcChatRow, XopcProductDelivery, XopcProductPresentation } from '../entry/src/main/ets/model/chat.ets';

describe('chatScheduleHelpers', () => {
  it('formats interval and cron cadences for zh and en', () => {
    expect(formatScheduleCadence(buildIntervalRule(15 * 60_000), 'zh-CN')).toBe('每 15 分钟');
    expect(formatScheduleCadence(buildIntervalRule(15 * 60_000), 'en')).toBe('Every 15m');
    expect(formatScheduleCadence(buildIntervalRule(120 * 60_000), 'zh')).toBe('每 2 小时');
    expect(formatScheduleCadence(buildIntervalRule(120 * 60_000), 'en-US')).toBe('Every 2h');
    expect(formatScheduleCadence(buildCronRule('*/10 * * * *', 'Asia/Shanghai'), 'zh')).toBe('Cron (*/10 * * * *)');
    expect(formatScheduleCadence(buildCronRule('0 9 * * 1-5'), 'en')).toBe('Cron (0 9 * * 1-5)');
  });

  it('formats schedule timestamps for same-day and cross-day dates', () => {
    const base = new Date(2026, 11, 2, 10, 0, 0).getTime();
    const sameDay = new Date(2026, 11, 2, 21, 37, 0).getTime();
    const nextDay = new Date(2026, 11, 3, 8, 5, 0).getTime();
    expect(formatScheduleTimeShort(sameDay, 'zh', base)).toBe('21:37');
    expect(formatScheduleTimeShort(sameDay, 'en', base)).toBe('21:37');
    expect(formatScheduleTimeShort(nextDay, 'zh', base)).toBe('12/3 08:05');
    expect(formatScheduleTimeShort(nextDay, 'en', base)).toBe('12/3 08:05');
    expect(formatScheduleTimeShort(null, 'zh', base)).toBe('—');
    expect(formatScheduleTimeShort(undefined, 'en', base)).toBe('—');
  });

  it('formats all busy skip reasons in zh and en', () => {
    expect(formatSkipReason('active_run', 'zh')).toBe('对话正在执行中');
    expect(formatSkipReason('active_run', 'en')).toBe('Chat is currently running');
    expect(formatSkipReason('queued_inputs', 'zh')).toBe('队列中有待处理消息');
    expect(formatSkipReason('awaiting_clarification', 'en')).toBe('Waiting for user clarification');
    expect(formatSkipReason('awaiting_secret', 'zh')).toBe('等待用户输入密钥');
    expect(formatSkipReason('session_blocked', 'en')).toBe('Session is currently busy');
    expect(formatSkipReason(undefined, 'en')).toBe('Session busy');
  });

  it('summarizes JSON and plain-text watcher state safely', () => {
    const jsonState = JSON.stringify({
      lastHash: 'abc123',
      seenIds: ['a', 'b', 'c'],
      nested: { skip: true },
      empty: '',
      price: 99.5,
    });
    expect(formatWatcherStateSummary(jsonState)).toBe('lastHash: abc123 · seenIds: 3 · price: 99.5');
    expect(formatWatcherStateSummary('Checking PR #42')).toBe('Checking PR #42');
    expect(formatWatcherStateSummary('   ')).toBe('');
    expect(formatWatcherStateSummary('{invalid json')).toBe('{invalid json');
  });

  it('parses valid chat_schedule_proposal presentations and rejects incomplete ones', () => {
    const presentation: XopcProductPresentation = {
      kind: 'chat_schedule_proposal',
      scheduleId: 'sched_1',
      conversationId: 'conv_1',
      mode: 'watch',
      prompt: 'Summarize new PR comments',
      watchPrompt: 'Check /skill:github for new comments',
      watcherAgentId: 'research',
      watcherModel: 'openai/gpt-4.1-mini',
      schedule: { kind: 'interval', everyMs: 900_000 },
      stopCondition: 'When PR is merged',
      maxRuns: 20,
      expiresInHours: 24,
      missingDetails: ['Confirm repository name'],
      hasBaseline: true,
    };
    const parsed = parseScheduleProposalFromPresentation(presentation);
    expect(parsed).toEqual({
      scheduleId: 'sched_1',
      conversationId: 'conv_1',
      mode: 'watch',
      prompt: 'Summarize new PR comments',
      watchPrompt: 'Check /skill:github for new comments',
      watcherAgentId: 'research',
      watcherModel: 'openai/gpt-4.1-mini',
      schedule: { kind: 'interval', everyMs: 900_000, anchorMs: undefined },
      stopCondition: 'When PR is merged',
      maxRuns: 20,
      expiresInHours: 24,
      missingDetails: ['Confirm repository name'],
      hasBaseline: true,
    });

    expect(parseScheduleProposalFromPresentation({ kind: 'table', items: [] })).toBeUndefined();
    expect(parseScheduleProposalFromPresentation({ kind: 'chat_schedule_proposal', scheduleId: '' })).toBeUndefined();
  });

  it('inserts /skill:<name> tokens cleanly and strips wire tokens for preview', () => {
    const replaced = insertScheduleSkillToken('Check /git', 10, 'github-pr');
    expect(replaced).toEqual({ text: 'Check /skill:github-pr ', cursor: 23 });

    const appended = insertScheduleSkillToken('Check updates', 13, 'web-search');
    expect(appended).toEqual({ text: 'Check updates /skill:web-search ', cursor: 32 });

    const labels = new Map<string, string>([['github-pr', 'GitHub PR']]);
    expect(stripSkillWireTokensForPreview('Check /skill:github-pr for new items', labels)).toBe('Check 【GitHub PR】 for new items');
    expect(stripSkillWireTokensForPreview('Use /skill:web_search now')).toBe('Use 【Web Search】 now');
  });

  it('classifies terminal schedule statuses and labels', () => {
    expect(isScheduleTerminalStatus('active')).toBe(false);
    expect(isScheduleTerminalStatus('paused')).toBe(false);
    expect(isScheduleTerminalStatus('draft')).toBe(false);
    expect(isScheduleTerminalStatus('completed')).toBe(true);
    expect(isScheduleTerminalStatus('expired')).toBe(true);
    expect(isScheduleTerminalStatus('failed')).toBe(true);
    expect(isScheduleTerminalStatus('cancelled')).toBe(true);
    expect(formatScheduleStatusLabel('active', 'watch', 'zh')).toBe('跟进中');
    expect(formatScheduleStatusLabel('draft', 'watch', 'zh')).toBe('待开启跟进');
    expect(formatScheduleStatusLabel('paused', 'watch', 'zh')).toBe('跟进已暂停');
    expect(formatScheduleStatusLabel('paused', 'direct', 'zh')).toBe('已暂停');
    expect(formatScheduleStatusLabel('active', 'direct', 'en')).toBe('Scheduled');
  });
});

describe('chatRichContent chat_schedule_proposal extraction', () => {
  const proposalDelivery: XopcProductDelivery = {
    version: 2,
    operation: 'created',
    presentation: {
      kind: 'chat_schedule_proposal',
      scheduleId: 'sched_proposal_1',
      conversationId: 'conv_abc',
      mode: 'watch',
      prompt: 'Alert me when the build turns green',
      watchPrompt: 'Check CI status',
      schedule: { kind: 'interval', everyMs: 600_000 },
      hasBaseline: true,
    },
  };

  it('passes through chat_schedule_proposal from row.deliveries without requiring primary', () => {
    const row: XopcChatRow = {
      id: 'msg_1',
      role: 'assistant',
      text: 'I drafted a sidecar watch for you.',
      deliveries: [proposalDelivery],
    };
    const extracted = chatDeliveries(row);
    expect(extracted).toHaveLength(1);
    expect(extracted[0].presentation?.kind).toBe('chat_schedule_proposal');
    expect(extracted[0].presentation?.scheduleId).toBe('sched_proposal_1');
  });

  it('extracts chat_schedule_proposal from xopc-product-delivery: tool output marker', () => {
    const encoded = encodeURIComponent(JSON.stringify(proposalDelivery));
    const row: XopcChatRow = {
      id: 'msg_2',
      role: 'assistant',
      text: 'Draft ready.',
      toolCalls: [
        {
          id: 'tc_1',
          name: 'chat_schedule_propose',
          status: 'done',
          result: JSON.stringify({
            content: [{ type: 'text', text: 'Proposed schedule. xopc-product-delivery:' + encoded }],
          }),
        },
      ],
    };
    const extracted = chatDeliveries(row);
    expect(extracted).toHaveLength(1);
    expect(extracted[0].presentation?.kind).toBe('chat_schedule_proposal');
    expect(extracted[0].presentation?.conversationId).toBe('conv_abc');
  });
});

describe('chat schedule Harmony wiring and i18n parity', () => {
  it('maintains exact EN and ZH parity for all chat_schedule_* resources', () => {
    const baseJson = JSON.parse(
      readFileSync(new URL('../entry/src/main/resources/base/element/string.json', import.meta.url), 'utf8'),
    ) as { string: Array<{ name: string; value: string }> };
    const zhJson = JSON.parse(
      readFileSync(new URL('../entry/src/main/resources/zh_CN/element/string.json', import.meta.url), 'utf8'),
    ) as { string: Array<{ name: string; value: string }> };
    const baseKeys = baseJson.string.map((s) => s.name).filter((n) => n.startsWith('chat_schedule_')).sort();
    const zhKeys = zhJson.string.map((s) => s.name).filter((n) => n.startsWith('chat_schedule_')).sort();
    expect(baseKeys.length).toBeGreaterThan(40);
    expect(zhKeys).toEqual(baseKeys);
  });

  it('wires realtime session.schedule.updated, sheet host, dock, and deep-link start in ChatView', () => {
    const chatVm = readFileSync(new URL('../entry/src/main/ets/viewmodel/chatViewModel.ets', import.meta.url), 'utf8');
    const chatView = readFileSync(new URL('../entry/src/main/ets/view/ChatView.ets', import.meta.url), 'utf8');
    expect(chatVm).toContain("event.event === 'session.schedule.updated'");
    expect(chatView).toContain('XopcChatScheduleDock({');
    expect(chatView).toContain('XopcChatScheduleSheet({');
    expect(chatView).toContain("this.scheduleVm.start(this.requestedId)");
    expect(chatView).toContain("this.scheduleVm.start(this.chat.selectedId)");
    expect(chatView).toContain("void this.scheduleVm.refresh()");
    expect(chatView).toContain("xopcSheetOptions('large'");
  });
});
