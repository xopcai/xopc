import { describe, expect, it } from 'vitest';

import { renderAssistantReportHtml } from '../reply-report-html.js';

describe('reply-report-html', () => {
  it('renders editorial HTML with TL;DR card, TOC, responsive tables, and deduplicated H1', () => {
    const markdown = [
      '# 本周试点发布风险复盘',
      '',
      '结论：暂缓全量，继续保持 10% 灰度观察 24 小时。',
      '',
      '## 关键指标',
      '',
      '| 指标 | 当前值 | 目标值 |',
      '| --- | --- | --- |',
      '| 崩溃率 | 0.12% | < 0.10% |',
      '',
      '## 阻塞项',
      '',
      '- Android 离线恢复偶发超时',
      '',
      '## 后续动作',
      '',
      '1. 修复离线队列重试',
      '2. 查看 [监控看板](https://status.example.com/release)',
    ].join('\n');

    const rendered = renderAssistantReportHtml({
      title: '本周试点发布风险复盘',
      markdown,
      zh: true,
      status: 'partial',
      revision: 2,
      createdAt: Date.UTC(2026, 10, 30, 4, 0, 0),
    });

    expect(rendered.html).toContain('<!doctype html>');
    expect(rendered.html).toContain('<title>本周试点发布风险复盘</title>');
    expect(rendered.html).toContain('class="badge badge-rev">v2<');
    expect(rendered.html).toContain('class="notice notice-warn"');
    expect(rendered.html).toContain('class="summary-card"');
    expect(rendered.html).toContain('暂缓全量');
    expect(rendered.html).toContain('<details class="toc">');
    expect(rendered.html).toContain('href="#sec-1"');
    expect(rendered.html).toContain('id="sec-1"');
    expect(rendered.html).toContain('<div class="table-wrap"><table>');
    expect(rendered.html).toContain('target="_blank" rel="noopener noreferrer"');
    expect(rendered.html).toContain('@media (prefers-color-scheme: dark)');
    expect(rendered.html).toContain('@media print');
    expect(rendered.html).toContain('.page { padding: 0 0 28px; }');
    expect(rendered.html).toContain('.sheet { border: 0; border-radius: 0; padding: 16px 14px; }');
    // Leading duplicate H1 is stripped so the title is not rendered twice.
    expect(rendered.html.match(/<h1\b/g)).toHaveLength(1);
    expect(rendered.sectionCount).toBe(3);
  });

  it('escapes raw HTML and blocks unsafe link protocols without external assets', () => {
    const rendered = renderAssistantReportHtml({
      title: 'Security <script>alert(1)</script>',
      markdown: [
        '<script>alert("xss")</script>',
        '<img src=x onerror=alert(1)>',
        '[bad](javascript:alert(1))',
        '[local](file:///etc/passwd)',
        '[ok](https://example.com/docs)',
      ].join('\n\n'),
      zh: false,
    });

    expect(rendered.html).not.toContain('<script>');
    expect(rendered.html).not.toContain('<img ');
    expect(rendered.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(rendered.html).not.toContain('href="javascript:');
    expect(rendered.html).not.toContain('href="file:');
    expect(rendered.html).toContain('&lt;script&gt;');
    expect(rendered.html).toContain('href="https://example.com/docs"');
    // Self-contained: no external CSS or script tags.
    expect(rendered.html).not.toMatch(/<(?:script|link)\b[^>]+https?:\/\//i);
  });
});
