import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  cleanVoiceCallArtifactTitle,
  formatVoiceCallDuration,
  isOpaqueTaskIdentifier,
  parseVoiceCallSummary,
  voiceCallApprovalDecisionLabel,
  voiceCallSummaryHeaderText,
  voiceCallTaskDisplayTitle,
  voiceCallTaskStatusLabel,
} from '../entry/src/main/ets/common/voiceCallSummary';
import { historyRows } from '../entry/src/main/ets/common/chatProtocol';
import { chatPresentationRows, chatNeedsWideBubble } from '../entry/src/main/ets/common/chatPresentation';
import { chatHasAssistantCardContent, chatPlainAssistantBubbleText } from '../entry/src/main/ets/common/chatBubbleLayout';
import { chatMessageNeedsPreview } from '../entry/src/main/ets/common/chatMessagePreview';
import { mergeAssistantRows } from '../entry/src/main/ets/common/chatRichContent';

describe('Harmony structured voice call summary parsing and presentation', () => {
  it('parses valid voiceCallSummary metadata and sanitizes opaque identifiers', () => {
    const parsed = parseVoiceCallSummary({
      callId: 'call-42',
      durationMs: 154_000,
      language: 'zh',
      tasks: [
        { taskId: '550e8400-e29b-41d4-a716-446655440000', title: '整理季度复盘文档', status: 'running', tools: ['web_search'] },
        { taskId: '550e8400-e29b-41d4-a716-446655440001', title: '550e8400-e29b-41d4-a716-446655440001', status: 'completed' },
        { taskId: 'task-raw-1', title: 'xopc_tasks_create', status: 'suspended' },
        { taskId: 'task-bad-status', title: 'Invalid', status: 'unknown' },
      ],
      approvals: [
        { requestId: 'req-1', title: '发送外部邮件', decision: 'approved', riskLevel: 'high' },
        { requestId: 'req-2', title: 'Invalid decision', decision: 'maybe' },
      ],
      artifacts: [
        { artifactId: 'art-1', kind: 'summary', title: '## 会议纪要摘要' },
      ],
      attachmentsCount: 2,
    });

    expect(parsed).toEqual({
      callId: 'call-42',
      durationMs: 154_000,
      language: 'zh',
      tasks: [
        { taskId: '550e8400-e29b-41d4-a716-446655440000', title: '整理季度复盘文档', status: 'running', tools: ['web_search'] },
        { taskId: '550e8400-e29b-41d4-a716-446655440001', status: 'completed' },
        { taskId: 'task-raw-1', status: 'suspended' },
      ],
      approvals: [
        { requestId: 'req-1', title: '发送外部邮件', decision: 'approved', riskLevel: 'high' },
      ],
      artifacts: [
        { artifactId: 'art-1', kind: 'summary', title: '## 会议纪要摘要' },
      ],
      attachmentsCount: 2,
    });
  });

  it('returns undefined for missing or malformed voiceCallSummary payloads', () => {
    expect(parseVoiceCallSummary(undefined)).toBeUndefined();
    expect(parseVoiceCallSummary(null)).toBeUndefined();
    expect(parseVoiceCallSummary({ callId: '', durationMs: 1000 })).toBeUndefined();
    expect(parseVoiceCallSummary({ callId: 'call-1', durationMs: -5 })).toBeUndefined();
    expect(parseVoiceCallSummary({ callId: 'call-1' })).toBeUndefined();
  });

  it('formats durations and headers in zh and en without leaking raw IDs', () => {
    expect(formatVoiceCallDuration(154_000, true)).toBe('2分34秒');
    expect(formatVoiceCallDuration(154_000, false)).toBe('2m 34s');
    expect(formatVoiceCallDuration(120_000, true)).toBe('2分钟');
    expect(formatVoiceCallDuration(120_000, false)).toBe('2m');
    expect(formatVoiceCallDuration(45_000, true)).toBe('45秒');
    expect(formatVoiceCallDuration(45_000, false)).toBe('45s');
    expect(formatVoiceCallDuration(3_900_000, true)).toBe('1小时5分');
    expect(formatVoiceCallDuration(3_900_000, false)).toBe('1h 5m');

    const summary = parseVoiceCallSummary({
      callId: 'call-9',
      durationMs: 154_000,
      tasks: [{ taskId: '550e8400-e29b-41d4-a716-446655440000', status: 'running' }],
      approvals: [],
      artifacts: [],
      attachmentsCount: 0,
    })!;
    expect(voiceCallSummaryHeaderText(summary, 'zh-CN')).toBe('语音通话 · 2分34秒');
    expect(voiceCallSummaryHeaderText(summary, 'en-US')).toBe('Voice call · 2m 34s');

    expect(isOpaqueTaskIdentifier('550e8400-e29b-41d4-a716-446655440000', 't1')).toBe(true);
    expect(isOpaqueTaskIdentifier('xopc_tasks_create', 't1')).toBe(true);
    expect(isOpaqueTaskIdentifier('web_search', 't1')).toBe(true);
    expect(isOpaqueTaskIdentifier('梳理上线清单', 't1')).toBe(false);

    expect(voiceCallTaskDisplayTitle({ taskId: '550e8400-e29b-41d4-a716-446655440000', status: 'running' }, 0, 1, true))
      .toBe('后台任务');
    expect(voiceCallTaskDisplayTitle({ taskId: '550e8400-e29b-41d4-a716-446655440000', status: 'running' }, 1, 2, false))
      .toBe('Background task 2');
    expect(voiceCallTaskDisplayTitle({ taskId: 't1', title: '核对账单', status: 'completed' }, 0, 1, true))
      .toBe('核对账单');

    expect(voiceCallTaskStatusLabel('running', true)).toBe('后台处理中');
    expect(voiceCallTaskStatusLabel('suspended', false)).toBe('Needs input');
    expect(voiceCallApprovalDecisionLabel('approved', true)).toBe('已同意');
    expect(cleanVoiceCallArtifactTitle('## 总结文档')).toBe('总结文档');
  });

  it('extracts voiceCallSummary in historyRows, preserves card layout, and falls back to markdown when absent', () => {
    const rows = historyRows({
      session: {
        key: 'conv-1',
        messages: [
          {
            id: 'msg-summary',
            role: 'assistant',
            content: 'Fallback markdown summary',
            metadata: {
              voiceCallSummary: {
                callId: 'call-100',
                durationMs: 154_000,
                language: 'zh',
                tasks: [{ taskId: 'task-abc', title: '准备发布说明', status: 'running' }],
                approvals: [],
                artifacts: [],
                attachmentsCount: 1,
              },
            },
          },
          {
            id: 'msg-plain',
            role: 'assistant',
            content: 'Plain markdown voice note without structured metadata',
          },
        ],
      },
      pagination: { hasMore: false },
    });

    expect(rows).toHaveLength(2);
    expect(rows[0].voiceCallSummary?.callId).toBe('call-100');
    expect(rows[0].voiceCallSummary?.tasks[0]).toEqual({ taskId: 'task-abc', title: '准备发布说明', status: 'running' });
    expect(rows[1].voiceCallSummary).toBeUndefined();
    expect(rows[1].text).toBe('Plain markdown voice note without structured metadata');

    // Never merged into adjacent assistant message
    const merged = mergeAssistantRows(rows);
    expect(merged).toHaveLength(2);
    expect(merged[0].voiceCallSummary?.callId).toBe('call-100');

    // Preserved in presentation rows, full card width, and never truncated into preview
    const presented = chatPresentationRows(rows, undefined, '');
    expect(presented).toHaveLength(2);
    expect(presented[0].voiceCallSummary?.callId).toBe('call-100');
    expect(chatNeedsWideBubble(presented[0])).toBe(true);
    expect(chatHasAssistantCardContent(presented[0], true)).toBe(true);
    expect(chatPlainAssistantBubbleText(presented[0])).toBe('');
    expect(chatMessageNeedsPreview(presented[0])).toBe(false);
  });

  it('wires XopcVoiceCallSummaryCard into ChatMessageContent with task-chat navigation', () => {
    const contentView = readFileSync(new URL('../entry/src/main/ets/view/ChatMessageContent.ets', import.meta.url), 'utf8');
    const cardView = readFileSync(new URL('../entry/src/main/ets/view/VoiceCallSummaryCard.ets', import.meta.url), 'utf8');
    expect(contentView).toContain('if (this.row.voiceCallSummary)');
    expect(contentView).toContain('XopcVoiceCallSummaryCard({');
    expect(contentView).toContain("this.onNavigate({ page: 'task-chat', itemId: taskId })");
    expect(cardView).toContain('voiceCallSummaryHeaderText(');
    expect(cardView).toContain('voiceCallTaskDisplayTitle(');
    expect(cardView).toContain("id('voice-call-summary-task-' + task.taskId)");
  });
});
