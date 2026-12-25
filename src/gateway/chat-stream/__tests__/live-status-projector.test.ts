import { describe, expect, it } from 'vitest';
import { resolveToolActivity } from '@xopcai/gateway-contract';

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

  it('classifies external agent tools (Claude, Codex, ACP/AGY) and built-in xopc MCP tools accurately', () => {
    expect(resolveToolActivity('search_files', 'running')).toMatchObject({ category: 'code', action: 'search' });
    expect(resolveToolActivity('list_directory', 'running')).toMatchObject({ category: 'file', action: 'list' });
    expect(resolveToolActivity('NotebookRead', 'running')).toMatchObject({ category: 'file', action: 'read' });

    const projector = new LiveStatusProjector({ userText: '帮我分析一下当前项目' });
    projector.onRunStart();

    // Claude internal discovery tool is silently absorbed
    expect(projector.onToolStart('ts1', 'ToolSearch', { query: 'grep' })).toBeUndefined();

    // Claude Grep -> search_files
    const grepStatus = projector.onToolStart('c1', 'search_files', { pattern: 'LiveStatus' });
    expect(grepStatus?.phase).toBe('searching');
    expect(grepStatus?.text).toBe('正在检索代码库中的相关实现');
    projector.onToolEnd('c1', false, 1_000);

    // ACP/AGY list_directory
    const lsStatus = projector.onToolStart('c2', 'list_directory', { path: 'src' });
    expect(lsStatus?.phase).toBe('reading');
    expect(lsStatus?.text).toBe('正在梳理项目目录结构');
    projector.onToolEnd('c2', false, 2_500);

    // Claude subagent delegation (Agent / Task)
    const subagentStatus = projector.onToolStart('c3', 'Agent', { prompt: 'inspect tests' });
    expect(subagentStatus?.phase).toBe('delegating');
    expect(subagentStatus?.text).toBe('正在委派专项处理任务');
    projector.onToolEnd('c3', false, 4_000);

    // Built-in xopc MCP tools across Claude (`mcp__xopc__*`), Codex (`xopc__*`), and direct `xopc.*`
    const noteCreate = projector.onToolStart('m1', 'mcp__xopc__xopc_notes_create', { title: 'Spec' });
    expect(noteCreate?.phase).toBe('editing');
    expect(noteCreate?.text).toBe('正在整理并保存笔记');
    expect(noteCreate?.text).not.toContain('Xopc');
    projector.onToolEnd('m1', false, 5_500);

    const taskList = projector.onToolStart('m2', 'xopc__xopc_tasks_list', {});
    expect(taskList?.phase).toBe('reading');
    expect(taskList?.text).toBe('正在查看任务进展');
    projector.onToolEnd('m2', false, 7_000);

    const browserRead = projector.onToolStart('m3', 'xopc.browser.read', { url: 'https://example.com' });
    expect(browserRead?.phase).toBe('browsing');
    expect(browserRead?.text).toBe('正在浏览网页内容');
    projector.onToolEnd('m3', false, 8_500);

    const profileRead = projector.onToolStart('m4', 'xopc__xopc_user_context_profile', {});
    expect(profileRead?.phase).toBe('reading');
    expect(profileRead?.text).toBe('正在检索相关背景与记忆');
  });

  it('refreshes liveStatus when tool args arrive incrementally via onToolUpdate', () => {
    const projector = new LiveStatusProjector({ userText: '修一下单测并改代码' });
    projector.onRunStart();

    const initialPatch = projector.onToolStart('p1', 'apply_patch', {});
    expect(initialPatch?.text).toBe('正在修改并整理文件');

    const enrichedPatch = projector.onToolUpdate('p1', 'apply_patch', { path: 'src/app.ts' });
    expect(enrichedPatch?.phase).toBe('editing');
    expect(enrichedPatch?.text).toBe('正在更新 app.ts');

    // Unchanged update does not emit duplicate status
    expect(projector.onToolUpdate('p1', 'apply_patch', { path: 'src/app.ts' })).toBeUndefined();
    projector.onToolEnd('p1', false, 2_000);

    const initialCmd = projector.onToolStart('cmd1', 'exec_command', {});
    expect(initialCmd?.text).toBe('正在执行分析与处理任务');

    const enrichedCmd = projector.onToolUpdate('cmd1', 'exec_command', { cmd: 'pnpm vitest run' });
    expect(enrichedCmd?.phase).toBe('verifying');
    expect(enrichedCmd?.text).toBe('正在运行自动化测试');
  });

  it('projects redacted per-tool step labels, targets, internal flags, durations, and failure details', () => {
    const projector = new LiveStatusProjector({ userText: '帮我查一下代码并跑测试' });
    projector.onRunStart();

    // Clean command gets human-readable intent label + safe command target
    projector.onToolStart('c1', 'exec_command', { cmd: 'git diff --stat' }, 1_000);
    const gitStart = projector.projectToolActivity('c1', 'exec_command', { cmd: 'git diff --stat' }, 'running');
    expect(gitStart.label).toBe('查看代码变更记录');
    expect(gitStart.ambientLabel).toBe('查看最近的改动');
    expect(gitStart.target).toBe('git diff --stat');
    expect(gitStart.internal).toBeUndefined();

    // Completion preserves label/target and records duration + failure detail
    const gitEnd = projector.projectToolActivity('c1', 'exec_command', undefined, 'failed', {
      result: { details: { exitCode: 2 } },
      nowMs: 2_350,
    });
    expect(gitEnd.label).toBe('查看代码变更记录');
    expect(gitEnd.target).toBe('git diff --stat');
    expect(gitEnd.detail).toBe('退出码 2');
    expect(gitEnd.durationMs).toBe(1_350);
    projector.onToolEnd('c1', true, 2_350);

    // Command with credentials never leaks target
    const secretCmd = projector.projectToolActivity('c2', 'exec_command', {
      command: 'API_KEY=sk-secret123456789 pnpm vitest run',
    }, 'running');
    expect(secretCmd.label).toBe('运行自动化测试');
    expect(secretCmd.target).toBeUndefined();
    expect(JSON.stringify(secretCmd)).not.toMatch(/API_KEY|sk-secret|vitest/);

    // Safe file read separates label and filename target
    const readFile = projector.projectToolActivity('r1', 'read_file', {
      path: '/Users/alice/repo/src/App.tsx',
    }, 'running');
    expect(readFile.label).toBe('查阅源码');
    expect(readFile.ambientLabel).toBe('查阅相关代码');
    expect(readFile.target).toBe('App.tsx');

    // Internal discovery tools are flagged internal so drawers hide them
    const discovery = projector.projectToolActivity('d1', 'tool_search', { query: 'grep' }, 'running');
    expect(discovery.internal).toBe(true);
    expect(discovery.label).toBeUndefined();
  });

  it('tags liveStatus emissions with their origin source for unified mobile execution timelines', () => {
    const projector = new LiveStatusProjector({ userText: '排查一下性能瓶颈' });
    expect(projector.onRunStart().source).toBe('opener');
    expect(projector.onThinkingDelta('## 分析核心调用链路\n', 3_000)?.source).toBe('thinking');
    expect(projector.onPlanUpdated([{ title: '1. 定位慢查询', status: 'in_progress' }])?.source).toBe('plan');
    expect(projector.onNarratedStatus({ text: '正在对比查询计划', ambientText: '正在核对细节' })?.source).toBe('narrator');
    expect(projector.onToolStart('t1', 'read_file', { path: 'src/db.ts' }, 4_000)?.source).toBe('tool');
    expect(projector.onToolEnd('t1', false, 5_000)?.source).toBe('transition');
    expect(projector.onProgress('model_retry')?.source).toBe('retry');
    expect(projector.onResponseStart()?.source).toBe('responding');
  });
});
