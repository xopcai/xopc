import { describe, expect, it } from 'vitest';
import type { AfterToolCallContext, AgentTurnContext, BeforeToolCallContext } from '@earendil-works/pi-agent-core';

import {
  createForegroundExplorePolicy,
  isCountedForegroundExploreTool,
} from '../foreground-explore-policy.js';

function beforeCtx(id: string, toolName: string, args: Record<string, unknown> = {}): BeforeToolCallContext {
  return {
    toolCall: { type: 'toolCall', id, name: toolName, arguments: args },
    args,
    context: {} as BeforeToolCallContext['context'],
  };
}

function afterCtx(id: string, toolName: string, args: Record<string, unknown> = {}): AfterToolCallContext {
  return {
    toolCall: { type: 'toolCall', id, name: toolName, arguments: args },
    args,
    result: { content: [{ type: 'text', text: 'ok' }], details: {} },
    isError: false,
    context: {} as AfterToolCallContext['context'],
  };
}

function turnCtx(toolCount = 1): AgentTurnContext {
  return {
    toolResults: Array.from({ length: toolCount }, () => ({}) as AgentTurnContext['toolResults'][number]),
  } as AgentTurnContext;
}

describe('ForegroundExplorePolicy', () => {
  it('exempts fast local read-only tools and interactive browser handoff/close', () => {
    expect(isCountedForegroundExploreTool('read_file', { path: 'a.ts' })).toBe(false);
    expect(isCountedForegroundExploreTool('grep', { pattern: 'foo' })).toBe(false);
    expect(isCountedForegroundExploreTool('memory_search', { query: 'pref' })).toBe(false);
    expect(isCountedForegroundExploreTool('delegate_task', { command: 'submit' })).toBe(false);
    expect(isCountedForegroundExploreTool('clarify', {})).toBe(false);
    expect(isCountedForegroundExploreTool('browser_use', { action: 'request_user' })).toBe(false);
    expect(isCountedForegroundExploreTool('browser_use', { action: 'close' })).toBe(false);
    expect(isCountedForegroundExploreTool('browser_use', { action: 'click', browserTarget: 'chrome' }, { exemptInteractiveBrowser: true })).toBe(false);

    expect(isCountedForegroundExploreTool('web_search', { query: 'test' })).toBe(true);
    expect(isCountedForegroundExploreTool('exec_command', { command: 'npm test' })).toBe(true);
    expect(isCountedForegroundExploreTool('xopc_tool_execute', { toolRef: 'jira.search' })).toBe(true);
    expect(isCountedForegroundExploreTool('mcp__github__search_code', {})).toBe(true);
    expect(isCountedForegroundExploreTool('browser_use', { action: 'navigate' })).toBe(true);
  });

  it('nudges after softExploreTurns and blocks slow exploration after hardExploreTurns while still allowing local reads & delegate_task', async () => {
    let clock = 1_000;
    const policy = createForegroundExplorePolicy({
      preferZh: false,
      softExploreTurns: 2,
      hardExploreTurns: 5,
      hardExploreDurationMs: 28_000,
      now: () => clock,
    });

    // Fast local reads do not increment explore turns.
    for (let i = 0; i < 6; i += 1) {
      expect(await policy.beforeToolCall(beforeCtx(`r-${i}`, 'read_file', { path: 'a.ts' }))).toBeUndefined();
      await policy.afterToolCall(afterCtx(`r-${i}`, 'read_file', { path: 'a.ts' }));
      policy.shouldStopAfterTurn(turnCtx(1));
    }
    expect(policy.snapshot().exploreTurns).toBe(0);

    // 2 slow exploration turns trigger one-time soft nudge.
    for (let t = 1; t <= 2; t += 1) {
      expect(await policy.beforeToolCall(beforeCtx(`w-${t}`, 'web_search', { query: `q${t}` }))).toBeUndefined();
      clock += 1_000;
      await policy.afterToolCall(afterCtx(`w-${t}`, 'web_search', { query: `q${t}` }));
      policy.shouldStopAfterTurn(turnCtx(1));
    }
    expect(policy.takeContinuationMessage?.()).toContain('delegate_task(command="submit")');
    expect(policy.takeContinuationMessage?.()).toBeUndefined();

    // Reach 5 turns hard cap.
    for (let t = 3; t <= 5; t += 1) {
      expect(await policy.beforeToolCall(beforeCtx(`w-${t}`, 'web_fetch', { url: 'https://example.com' }))).toBeUndefined();
      clock += 500;
      await policy.afterToolCall(afterCtx(`w-${t}`, 'web_fetch', { url: 'https://example.com' }));
      policy.shouldStopAfterTurn(turnCtx(1));
    }

    const blocked = await policy.beforeToolCall(beforeCtx('w-6', 'web_search', { query: 'more' }));
    expect(blocked?.block).toBe(true);
    expect(blocked?.reason).toContain('delegate_task(command="submit")');
    expect(policy.snapshot().hardCapReason).toBe('turns');

    // Local fast reads, clarify, delegate_task(submit), and browser close remain allowed.
    expect(await policy.beforeToolCall(beforeCtx('l-1', 'read_file', { path: 'x.md' }))).toBeUndefined();
    expect(await policy.beforeToolCall(beforeCtx('d-1', 'delegate_task', { command: 'submit' }))).toBeUndefined();
    expect(await policy.beforeToolCall(beforeCtx('c-1', 'clarify', {}))).toBeUndefined();
    expect(await policy.beforeToolCall(beforeCtx('b-1', 'browser_use', { action: 'close' }))).toBeUndefined();
  });

  it('triggers hard cap when cumulative slow exploration duration exceeds 28s', async () => {
    let clock = 10_000;
    const policy = createForegroundExplorePolicy({
      preferZh: true,
      hardExploreDurationMs: 28_000,
      now: () => clock,
    });

    expect(await policy.beforeToolCall(beforeCtx('e-1', 'exec_command', { command: 'curl ...' }))).toBeUndefined();
    clock += 29_000;
    await policy.afterToolCall(afterCtx('e-1', 'exec_command', { command: 'curl ...' }));

    const blocked = await policy.beforeToolCall(beforeCtx('e-2', 'web_search', { query: 'next' }));
    expect(blocked?.block).toBe(true);
    expect(blocked?.reason).toContain('前台耗时探索已达上限');
    expect(policy.snapshot().hardCapReason).toBe('duration');
  });

  it('counts data_batch containing web operations, exempts local-only data_batch, and ignores downstream-blocked calls', async () => {
    expect(isCountedForegroundExploreTool('data_batch', {
      operations: [{ kind: 'file_read', path: 'README.md' }],
    })).toBe(false);
    expect(isCountedForegroundExploreTool('data_batch', {
      operations: [{ kind: 'web_search', query: 'xopc' }],
    })).toBe(true);

    const policy = createForegroundExplorePolicy({ hardExploreTurns: 2 });
    // Simulate downstream policy blocking web_search (afterToolCall never fires).
    expect(await policy.beforeToolCall(beforeCtx('blocked-1', 'web_search', { query: 'q1' }))).toBeUndefined();
    policy.shouldStopAfterTurn(turnCtx(0));
    expect(policy.snapshot().exploreTurns).toBe(0);
  });
});
