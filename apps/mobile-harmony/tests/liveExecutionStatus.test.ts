import { describe, expect, it } from 'vitest';

import { chatExecutionDrawerRows, chatLiveDisplayLines, reduceChatLiveActivity } from '../entry/src/main/ets/common/chatLiveActivity.ets';
import { reduceChatStream } from '../entry/src/main/ets/common/chatStream.ets';
import type { XopcChatRow } from '../entry/src/main/ets/model/chat.ets';

describe('Harmony live execution status projection', () => {
  it('keeps calm copy for Ada and specific copy for work agents with marquee hints', () => {
    let row: XopcChatRow = reduceChatStream(undefined, 'run_start', {
      liveStatus: {
        seq: 1,
        phase: 'analyzing',
        source: 'opener',
        text: '正在分析代码仓库 xopcai/xopc',
        ambientText: '正在分析代码仓库',
        carouselHints: ['正在分析代码仓库 xopcai/xopc', '正在梳理项目结构'],
        ambientHints: ['正在分析代码仓库', '正在梳理核心内容'],
        locale: 'zh',
      },
    }, 'run-1');

    expect(chatLiveDisplayLines(row, true, '正在思考')).toEqual(['正在分析代码仓库', '正在梳理核心内容']);
    expect(chatLiveDisplayLines(row, false, '正在思考')).toEqual(['正在分析代码仓库 xopcai/xopc', '正在梳理项目结构']);

    // Subsequent text delta must preserve liveStatus
    row = reduceChatStream(row, 'assistant_delta', { messageId: 'm1', delta: 'Hi' }, 'run-1');
    expect(row.liveStatus?.text).toBe('正在分析代码仓库 xopcai/xopc');

    // Out-of-order lower seq must not overwrite newer liveStatus
    reduceChatLiveActivity(row, 'progress', {
      liveStatus: { seq: 0, phase: 'thinking', source: 'thinking', text: '旧状态', ambientText: '旧状态', locale: 'zh' },
    });
    expect(row.liveStatus?.text).toBe('正在分析代码仓库 xopcai/xopc');
  });

  it('builds a unified chronological timeline combining milestones and grouped tool steps', () => {
    let row = reduceChatStream(undefined, 'run_start', {
      liveStatus: { seq: 1, phase: 'analyzing', source: 'opener', text: '正在分析代码与架构', ambientText: '正在分析代码架构', locale: 'zh' },
    }, 'run-2');
    row = reduceChatStream(row, 'progress', {
      stage: 'thinking',
      liveStatus: { seq: 2, phase: 'thinking', source: 'thinking', text: '正在梳理移动端现状', ambientText: '正在梳理思路', locale: 'zh' },
    }, 'run-2');
    row = reduceChatStream(row, 'tool_start', {
      toolCallId: 'd1', toolName: 'tool_search', activity: { internal: true },
    }, 'run-2');
    row = reduceChatStream(row, 'tool_end', {
      toolCallId: 'd1', status: 'success', activity: { internal: true },
    }, 'run-2');
    row = reduceChatStream(row, 'tool_start', {
      toolCallId: 'c1', toolName: 'exec_command', activity: { label: '检索代码库实现', ambientLabel: '查找相关内容' },
    }, 'run-2');
    row = reduceChatStream(row, 'tool_end', {
      toolCallId: 'c1', status: 'error', activity: { detail: '退出码 1', durationMs: 300 },
    }, 'run-2');
    row = reduceChatStream(row, 'tool_start', {
      toolCallId: 'c2', toolName: 'exec_command', activity: { label: '检索代码库实现', ambientLabel: '查找相关内容' },
    }, 'run-2');
    row = reduceChatStream(row, 'tool_end', {
      toolCallId: 'c2', status: 'success', activity: { durationMs: 900 },
    }, 'run-2');
    row = reduceChatStream(row, 'tool_start', {
      toolCallId: 'c3', toolName: 'exec_command', activity: { label: '运行自动化测试' },
    }, 'run-2');
    row = reduceChatStream(row, 'progress', {
      stage: 'tool_update', toolCallId: 'c3', activity: { label: '运行自动化测试', target: 'pnpm test' },
    }, 'run-2');
    row = reduceChatStream(row, 'tool_end', {
      toolCallId: 'c3', status: 'error', activity: { detail: '已超时', durationMs: 1500 },
    }, 'run-2');
    row = reduceChatStream(row, 'progress', {
      stage: 'narrator',
      liveStatus: { seq: 3, phase: 'verifying', source: 'narrator', text: '正在核对关键细节', ambientText: '正在核对细节', locale: 'zh' },
    }, 'run-2');

    expect(chatExecutionDrawerRows(row, false)).toEqual([
      { id: 'ms:2', kind: 'milestone', title: '梳理移动端现状', target: undefined, count: 1, meta: undefined, status: 'completed' },
      { id: 'c1', kind: 'tool', title: '检索代码库实现', target: undefined, count: 2, meta: '1.2s', status: 'completed' },
      { id: 'c3', kind: 'tool', title: '运行自动化测试', target: 'pnpm test', count: 1, meta: '已超时 · 1.5s', status: 'failed' },
      { id: 'ms:3', kind: 'milestone', title: '正在核对关键细节', target: undefined, count: 1, meta: undefined, status: 'running' },
    ]);
    expect(chatExecutionDrawerRows(row, true)).toEqual([
      { id: 'ms:2', kind: 'milestone', title: '梳理思路', target: undefined, count: 1, meta: undefined, status: 'completed' },
      { id: 'c1', kind: 'tool', title: '查找相关内容', target: undefined, count: 2, meta: undefined, status: 'completed' },
      { id: 'c3', kind: 'tool', title: '运行自动化测试', target: undefined, count: 1, meta: undefined, status: 'failed' },
      { id: 'ms:3', kind: 'milestone', title: '正在核对细节', target: undefined, count: 1, meta: undefined, status: 'running' },
    ]);
  });
});
