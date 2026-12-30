import { describe, expect, it, vi } from 'vitest';

import { composeAgentTurnPolicies, createAgentTurnPolicy, toolPolicyIds } from '../agent-turn-policy.js';

function beforeContext(toolName = 'exec_command') {
  return {
    toolCall: { id: 'call-1', name: toolName, arguments: {} },
    args: {},
  } as any;
}

function afterContext(isError: boolean) {
  return { isError } as any;
}

function stopContext(assistantMessages: number) {
  return {
    newMessages: Array.from({ length: assistantMessages }, () => ({ role: 'assistant' })),
  } as any;
}

describe('agent turn policy', () => {
  it('counts gateway and operation budgets independently across aliases', async () => {
    const policy = createAgentTurnPolicy({
      resolveToolLimit: (name, args) => toolPolicyIds(name, args).map(id => ({ id, maxCalls: id === 'xopc_settings' ? 1 : 2 })),
    });
    expect(await policy.beforeToolCall(beforeContext('xopc_settings'))).toBeUndefined();
    expect(await policy.beforeToolCall(beforeContext('xopc_agent'))).toBeUndefined();
    expect(await policy.beforeToolCall(beforeContext('xopc_use'))).toMatchObject({ block: true });
    policy.reset();
    expect(await policy.beforeToolCall(beforeContext('xopc_settings'))).toBeUndefined();
    expect(await policy.beforeToolCall(beforeContext('xopc_settings'))).toMatchObject({ block: true });
    expect(toolPolicyIds('xopc_tool_execute', { toolRef: 'cli:wecom:doc.search' }))
      .toEqual(['xopc_tool_execute', 'cli:wecom:doc.search']);
  });

  it('enforces tool calls across the whole user-visible run and resets explicitly', async () => {
    const authorizeToolCall = vi.fn().mockResolvedValue(undefined);
    const policy = createAgentTurnPolicy({
      resolveToolLimit: () => ({ id: 'exec_command', maxCalls: 2 }),
      authorizeToolCall,
    });

    expect(await policy.beforeToolCall(beforeContext())).toBeUndefined();
    expect(await policy.beforeToolCall(beforeContext())).toBeUndefined();
    await expect(policy.beforeToolCall(beforeContext())).resolves.toMatchObject({
      block: true,
      terminate: true,
      reason: 'exec_command exceeded its per-turn call limit (3/2).',
    });
    expect(authorizeToolCall).toHaveBeenCalledTimes(2);

    policy.reset();
    expect(await policy.beforeToolCall(beforeContext())).toBeUndefined();
  });

  it('stops on cumulative tool failures instead of only the latest tool batch', async () => {
    const policy = createAgentTurnPolicy({ maxToolFailures: 2 });

    await policy.afterToolCall(afterContext(true));
    expect(policy.shouldStopAfterTurn(stopContext(1))).toBe(false);
    await policy.afterToolCall(afterContext(false));
    await policy.afterToolCall(afterContext(true));
    expect(policy.shouldStopAfterTurn(stopContext(2))).toBe(true);
    expect(policy.stopReason?.()).toBe('limit');
    expect(policy.stopMessage?.()).toContain('Maximum tool failures per turn reached (2/2)');
  });

  it('uses assistant rounds as a hard safety fuse and exposes diagnostic stopMessage', () => {
    const policy = createAgentTurnPolicy({ maxTurns: 3 });

    expect(policy.shouldStopAfterTurn(stopContext(1))).toBe(false);
    expect(policy.shouldStopAfterTurn(stopContext(2))).toBe(false);
    // A repair continuation has its own newMessages, but shares the run budget.
    expect(policy.shouldStopAfterTurn(stopContext(1))).toBe(true);
    expect(policy.stopReason?.()).toBe('limit');
    expect(policy.stopMessage?.()).toContain('Maximum turns per run reached (3/3)');

    const composed = composeAgentTurnPolicies(policy);
    expect(composed.stopMessage?.()).toContain('Maximum turns per run reached (3/3)');
  });
});
