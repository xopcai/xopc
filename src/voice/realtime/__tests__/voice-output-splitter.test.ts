import { describe, expect, it } from 'vitest';

import { splitVoiceDualChannelOutput } from '../voice-output-splitter.js';

describe('splitVoiceDualChannelOutput', () => {
  it('keeps short plain answers spoken-only without emitting a screen card', () => {
    const out = splitVoiceDualChannelOutput({
      rawText: '明天北京晴，气温 12 到 22 度。',
    });
    expect(out.screenCard).toBeUndefined();
    expect(out.spokenSummary).toBe('明天北京晴，气温 12 到 22 度。');
    expect(out.referenceText).toBe('明天北京晴，气温 12 到 22 度。');
  });

  it('extracts a code card while keeping spokenSummary free of raw code fences', () => {
    const raw = [
      '## 语音重连示例',
      '我已经写好带退避的重连函数，核心逻辑在下面。',
      '```ts',
      'export async function reconnect(attempt: number) {',
      '  await new Promise(r => setTimeout(r, Math.min(5000, 300 * 2 ** attempt)));',
      '}',
      '```',
    ].join('\n');

    const out = splitVoiceDualChannelOutput({ rawText: raw, taskTitle: '写重连代码' });
    expect(out.screenCard).toBeDefined();
    expect(out.screenCard?.kind).toBe('code');
    expect(out.screenCard?.title).toBe('语音重连示例');
    expect(out.screenCard?.preview).toContain('export async function reconnect');
    expect(out.spokenSummary).toContain('我已经写好带退避的重连函数');
    expect(out.spokenSummary).not.toContain('```');
    expect(out.spokenSummary).not.toContain('setTimeout');
  });

  it('extracts a table card and preserves compact reference facts for follow-up questions', () => {
    const raw = [
      '### Q4 交付指标',
      '整体交付周期缩短了 28%，主要提速来自并行回归。',
      '',
      '| 阶段 | 耗时 | 变化 |',
      '| --- | --- | --- |',
      '| 编码 | 2.1 天 | -15% |',
      '| 回归测试 | 0.8 天 | -45% |',
    ].join('\n');

    const out = splitVoiceDualChannelOutput({ rawText: raw });
    expect(out.screenCard?.kind).toBe('table');
    expect(out.screenCard?.title).toBe('Q4 交付指标');
    expect(out.spokenSummary).toContain('整体交付周期缩短了 28%');
    expect(out.spokenSummary).not.toContain('|');
    expect(out.referenceFacts).toContain('编码');
    expect(out.referenceFacts).toContain('回归测试');
  });

  it('extracts a link card with openUri and strips raw URLs from spokenSummary', () => {
    const raw = [
      '找到两篇最新资料，核心结论是全双工打断延迟已压到 150ms 以内。',
      '1. [OpenAI Realtime 架构](https://example.com/openai-realtime)',
      '2. [Gemini Live 评测](https://example.com/gemini-live)',
    ].join('\n');

    const out = splitVoiceDualChannelOutput({ rawText: raw, taskTitle: '语音竞品资料' });
    expect(out.screenCard?.kind).toBe('link');
    expect(out.screenCard?.openUri).toBe('https://example.com/openai-realtime');
    expect(out.spokenSummary).not.toContain('https://');
  });

  it('respects explicit artifact hints even when the prose answer is short', () => {
    const out = splitVoiceDualChannelOutput({
      rawText: '周报已经导出完成。',
      explicitArtifact: {
        kind: 'file',
        title: 'Q4-Weekly-Report.md',
        openUri: 'xopc://open?kind=file&id=report-1',
      },
    });
    expect(out.screenCard).toEqual({
      kind: 'file',
      title: 'Q4-Weekly-Report.md',
      preview: '周报已经导出完成。',
      openUri: 'xopc://open?kind=file&id=report-1',
    });
    expect(out.spokenSummary).toBe('周报已经导出完成。');
  });

  it('caps long spoken summaries within conversational length budget', () => {
    const longProse = Array.from({ length: 12 }, (_, i) => `第 ${i + 1} 条分析指出该模块在高并发下会出现明显排队延迟。`).join(' ');
    const out = splitVoiceDualChannelOutput({ rawText: longProse, taskTitle: '性能分析' });
    expect(out.screenCard?.kind).toBe('summary');
    expect(out.spokenSummary.length).toBeLessThanOrEqual(155);
    expect(out.referenceFacts).toBeDefined();
  });

  it('splits Chinese sentences cleanly without spaces and strips unclosed trailing code fences', () => {
    const raw = [
      '第一句给出核心结论。第二句说明影响范围。第三句补充下一步建议。第四句属于冗余细节不应念出来。',
      '```ts',
      'const truncated = true; // unclosed fence from truncated output',
    ].join('\n');
    const out = splitVoiceDualChannelOutput({ rawText: raw, taskTitle: '诊断' });
    expect(out.screenCard?.kind).toBe('code');
    expect(out.spokenSummary).toBe('第一句给出核心结论。第二句说明影响范围。第三句补充下一步建议。');
    expect(out.spokenSummary).not.toContain('truncated');
    expect(out.spokenSummary).not.toContain('第四句');
  });
});
