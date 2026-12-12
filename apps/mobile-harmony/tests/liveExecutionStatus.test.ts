import { describe, expect, it } from 'vitest';

import { chatLiveDisplayLines, reduceChatLiveActivity } from '../entry/src/main/ets/common/chatLiveActivity.ets';
import { reduceChatStream } from '../entry/src/main/ets/common/chatStream.ets';
import type { XopcChatRow } from '../entry/src/main/ets/model/chat.ets';

describe('Harmony live execution status projection', () => {
  it('keeps calm copy for Ada and specific copy for work agents with marquee hints', () => {
    let row: XopcChatRow = reduceChatStream(undefined, 'run_start', {
      liveStatus: {
        seq: 1,
        phase: 'analyzing',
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
      liveStatus: { seq: 0, phase: 'thinking', text: '旧状态', ambientText: '旧状态', locale: 'zh' },
    });
    expect(row.liveStatus?.text).toBe('正在分析代码仓库 xopcai/xopc');
  });

  it('falls back cleanly when connected to an older gateway without liveStatus', () => {
    const row: XopcChatRow = { id: 'live:r2', role: 'assistant', text: '', live: true };
    expect(chatLiveDisplayLines(row, true, '正在思考…')).toEqual(['正在思考']);
  });
});
