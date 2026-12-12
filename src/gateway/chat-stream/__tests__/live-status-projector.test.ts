import { describe, expect, it } from 'vitest';

import { LiveStatusProjector } from '../live-status-projector.js';

describe('LiveStatusProjector', () => {
  it('projects GitHub repository analysis context with concise ambient copy for Ada', () => {
    const projector = new LiveStatusProjector({
      userText: 'https://github.com/xopcai/xopc 分析下这个仓库',
    });

    const opener = projector.onRunStart();
    expect(opener.locale).toBe('zh');
    expect(opener.phase).toBe('analyzing');
    expect(opener.text).toBe('正在分析代码仓库 xopcai/xopc');
    expect(opener.ambientText).toBe('正在分析代码仓库');
    expect(opener.carouselHints?.length).toBeGreaterThan(1);

    const fetchStatus = projector.onToolStart('c1', 'web_fetch', {
      url: 'https://github.com/xopcai/xopc',
    });
    expect(fetchStatus?.text).toBe('正在分析代码仓库 xopcai/xopc');
    expect(fetchStatus?.ambientText).toBe('正在分析代码仓库');

    const postTool = projector.onToolEnd('c1', false);
    expect(postTool?.text).toBe('正在整合 xopcai/xopc 分析结果');
    expect(postTool?.ambientText).toBe('正在整理分析结果');
  });

  it('silently absorbs internal discovery tools without interrupting meaningful status', () => {
    const projector = new LiveStatusProjector({ userText: '分析一下架构' });
    projector.onRunStart();
    expect(projector.onToolStart('t1', 'tool_search', { query: 'grep' })).toBeUndefined();
    expect(projector.onToolStart('t2', 'tool_manual', { tool: 'xopc_use' })).toBeUndefined();
    expect(projector.onToolStart('t3', 'skill_view', { name: 'design' })).toBeUndefined();
    expect(projector.onToolEnd('t1', false)).toBeUndefined();
  });

  it('classifies command intent without leaking raw shell commands or secrets', () => {
    const projector = new LiveStatusProjector({ userText: '帮我跑一下测试' });
    const testStatus = projector.onToolStart('cmd1', 'exec_command', {
      command: 'API_KEY=sk-secret123456 pnpm vitest run src/foo.test.ts',
    });
    expect(testStatus?.phase).toBe('verifying');
    expect(testStatus?.text).toBe('正在运行自动化测试');
    expect(testStatus?.ambientText).toBe('正在验证修改结果');
    expect(JSON.stringify(testStatus)).not.toMatch(/API_KEY|sk-secret|vitest/);

    projector.onToolEnd('cmd1', false);
    const buildStatus = projector.onToolStart('cmd2', 'exec_command', {
      command: 'pnpm run typecheck && pnpm run build',
    });
    expect(buildStatus?.text).toBe('正在构建并检查代码');
  });

  it('protects sensitive file names while surfacing safe code/doc filenames', () => {
    const projector = new LiveStatusProjector({ userText: '看一下代码' });

    const safeCode = projector.onToolStart('r1', 'read_file', { path: 'apps/mobile-harmony/entry/src/main/ets/view/ChatView.ets' });
    expect(safeCode?.text).toBe('正在查阅 ChatView.ets 源码');
    expect(safeCode?.ambientText).toBe('正在查阅相关代码');
    projector.onToolEnd('r1', false, 1_000);

    const sensitive = projector.onToolStart('r2', 'read_file', { path: '/Users/alice/.env.local' });
    expect(sensitive?.text).toBe('正在查阅相关文件内容');
    expect(JSON.stringify(sensitive)).not.toMatch(/\.env|alice/);
    projector.onToolEnd('r2', false, 2_400);

    const secretPath = projector.onToolStart('r3', 'read_file', { path: 'secret-path' });
    expect(secretPath?.text).toBe('正在查阅相关文件内容');
    expect(JSON.stringify(secretPath)).not.toContain('secret-path');
  });

  it('aggregates parallel tools cleanly', () => {
    const projector = new LiveStatusProjector({ userText: '对比这几个文件' });
    projector.onToolStart('r1', 'read_file', { path: 'src/a.ts' });
    const parallel = projector.onToolStart('r2', 'read_file', { path: 'src/b.ts' });
    expect(parallel?.text).toBe('正在同步查阅 2 份文件');
    expect(parallel?.ambientText).toBe('正在查看多份资料');

    const remaining = projector.onToolEnd('r1', false);
    expect(remaining?.text).toBe('正在查阅 b.ts 源码');
  });

  it('coalesces rapid repeated command statuses while keeping later progress visible', () => {
    const projector = new LiveStatusProjector({ locale: 'en' });
    const args = { command: 'pwd' };
    expect(projector.onToolStart('c1', 'exec_command', args)).toBeDefined();
    const firstEnd = projector.onToolEnd('c1', false, 1_000);
    expect(firstEnd?.text).toBe('Reviewing execution results');

    expect(projector.onToolStart('c2', 'exec_command', args)).toBeDefined();
    expect(projector.onToolEnd('c2', false, 1_100)).toBeUndefined();
    expect(projector.onToolStart('c3', 'exec_command', args)).toBeUndefined();
    const laterEnd = projector.onToolEnd('c3', false, 2_300);
    expect(laterEnd?.text).toBe(firstEnd?.text);
    expect(laterEnd!.seq).toBeGreaterThan(firstEnd!.seq);
  });

  it('formats MCP tools and English sessions naturally', () => {
    const projector = new LiveStatusProjector({ userText: 'Check open pull requests on GitHub' });
    const opener = projector.onRunStart();
    expect(opener.locale).toBe('en');
    expect(opener.text).toBe('Analyzing code and architecture');

    const mcp = projector.onToolStart('m1', 'mcp__github__list_pull_requests', {});
    expect(mcp?.text).toBe('Fetching data from GitHub');
    expect(mcp?.ambientText).toBe('Checking GitHub');
    expect(mcp?.text).not.toContain('mcp__');
  });

  it('projects active plan steps and locale-matched thinking headings safely', () => {
    const projector = new LiveStatusProjector({ userText: '帮我调研一下方案' });
    projector.onRunStart();

    const plan = projector.onPlanUpdated([
      { title: '1. 梳理移动端现状', status: 'completed' },
      { title: '2. 设计底部语义走马灯方案', status: 'in_progress' },
    ]);
    expect(plan?.text).toBe('正在设计底部语义走马灯方案');

    // English CoT heading/paragraph in a Chinese session is inferred into a natural Chinese milestone
    const inferred = projector.onThinkingDelta('Now let me compare the trade-offs between approaches carefully.\n', 10_000);
    expect(inferred?.text).toBe('正在权衡分析方案');
    expect(inferred?.ambientText).toBe('正在梳理方案');

    // Chinese heading is extracted and prefixed cleanly after cooldown
    const heading = projector.onThinkingDelta('**对比三端动效实现**\n', 13_000);
    expect(heading?.text).toBe('正在对比三端动效实现');
    expect(heading?.ambientText).toBe('正在对比三端动效实现');
  });

  it('classifies pure-text user intents and newly covered built-in tools including sandbox_*', () => {
    const debugProjector = new LiveStatusProjector({ userText: '帮我排查一下为什么只看到 thinking 报错了' });
    const opener = debugProjector.onRunStart();
    expect(opener.text).toBe('正在定位问题原因');
    expect(opener.ambientText).toBe('正在排查问题原因');
    expect(opener.ambientHints?.length).toBeGreaterThan(1);

    expect(debugProjector.onToolStart('s1', 'sandbox_read_file', { path: 'src/app.ts' })?.text).toBe('正在查阅 app.ts 源码');
    debugProjector.onToolEnd('s1', false);

    expect(debugProjector.onToolStart('i1', 'inbox', {})?.ambientText).toBe('正在查看新消息');
    debugProjector.onToolEnd('i1', false);

    expect(debugProjector.onToolStart('f1', 'follow_up', {})?.text).toBe('正在查看跟进事项');
    debugProjector.onToolEnd('f1', false);

    expect(debugProjector.onToolStart('r1', 'session_recall', {})?.ambientText).toBe('正在回顾之前的对话');
    debugProjector.onToolEnd('r1', false);

    const responding = debugProjector.onResponseStart();
    expect(responding?.phase).toBe('responding');
    expect(responding?.text).toBe('正在整理回复');
  });
});
