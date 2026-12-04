import { describe, expect, it } from 'vitest';

import {
  extractMarkdownH1,
  isGenericReportFileName,
  resolveAssistantReportTitle,
  sanitizeReportTitle,
} from '../reply-report-title.js';

describe('reply-report-title', () => {
  it('prefers the report H1 over taskTitle and objective', () => {
    const resolved = resolveAssistantReportTitle({
      report: '# **本周试点发布**风险复盘\n\n结论：暂缓全量。',
      taskTitle: '帮我查一下发布风险',
      objective: '请帮我总结一下本周发布风险',
      zh: true,
    });
    expect(resolved).toEqual({
      displayTitle: '本周试点发布风险复盘',
      fileName: '本周试点发布风险复盘.html',
    });
  });

  it('falls back to cleaned taskTitle and objective when no H1 exists', () => {
    expect(resolveAssistantReportTitle({
      report: '结论：已核对全部数据。',
      taskTitle: '请帮我整理一下 Q4 客户续费清单！',
      objective: 'ignored',
      zh: true,
    })).toEqual({
      displayTitle: 'Q4 客户续费清单',
      fileName: 'Q4 客户续费清单.html',
    });

    expect(resolveAssistantReportTitle({
      report: 'No heading here.',
      taskTitle: 'report.md',
      objective: 'Please summarize the quarterly cloud spend comparison for Q4.',
      zh: false,
    })).toEqual({
      displayTitle: 'quarterly cloud spend comparison',
      fileName: 'quarterly cloud spend comparison.html',
    });
  });

  it('rejects generic placeholder filenames and uses a readable fallback', () => {
    expect(isGenericReportFileName('full-result.md')).toBe(true);
    expect(isGenericReportFileName('完整结果.md')).toBe(true);
    expect(isGenericReportFileName('index.html')).toBe(true);
    expect(isGenericReportFileName('report.html')).toBe(true);
    expect(isGenericReportFileName('本周试点发布复盘.html')).toBe(false);

    expect(resolveAssistantReportTitle({
      report: 'Plain text without heading.',
      taskTitle: 'full-result',
      objective: '完整结果',
      zh: true,
    })).toEqual({
      displayTitle: '整理报告',
      fileName: '整理报告.html',
    });
  });

  it('strips illegal filename characters and skips fenced code comments', () => {
    expect(extractMarkdownH1('```sh\n# not a heading\n```\n\n# 真正的标题: A/B 测试')).toBe('真正的标题 A B 测试');
    expect(sanitizeReportTitle('Path/With:Bad*Chars?<>|"')).toBe('Path With Bad Chars');
  });
});
