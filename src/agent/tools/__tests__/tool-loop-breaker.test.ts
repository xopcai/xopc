import { Type } from '@sinclair/typebox';
import { describe, expect, it, vi } from 'vitest';
import type { AgentTool } from '@earendil-works/pi-agent-core';

import { executeToolWithProtection } from '../executor.js';
import { ToolLoopCircuitOpenError, withToolLoopBreaker } from '../tool-loop-breaker.js';

function createFailingTool(name = 'web_fetch', failTimes = 10): {
  tool: AgentTool<any, any>;
  executeMock: ReturnType<typeof vi.fn>;
} {
  let calls = 0;
  const executeMock = vi.fn(async (_id: string, params: { url: string }) => {
    calls += 1;
    if (calls <= failTimes) {
      throw new Error(`HTTP 500 for ${params.url}`);
    }
    return { content: [{ type: 'text' as const, text: 'ok' }], details: {} };
  });
  const tool: AgentTool<any, any> = {
    name,
    label: name,
    description: 'test tool',
    parameters: Type.Object({ url: Type.String() }),
    execute: executeMock,
  };
  return { tool, executeMock };
}

describe('ToolLoopBreaker (L1 circuit breaker)', () => {
  it('injects reflection hint on 3rd identical failure and hard-blocks 4th attempt before execution', async () => {
    const { tool, executeMock } = createFailingTool('web_fetch', 10);

    await withToolLoopBreaker(async () => {
      await expect(executeToolWithProtection(tool, 'c1', { url: 'https://a.test' })).rejects.toThrow('HTTP 500');
      await expect(executeToolWithProtection(tool, 'c2', { url: 'https://a.test' })).rejects.toThrow('HTTP 500');

      // 3rd identical failure includes explicit reflection hint
      await expect(executeToolWithProtection(tool, 'c3', { url: 'https://a.test' })).rejects.toThrow(/\[Loop Guard\]/);
      expect(executeMock).toHaveBeenCalledTimes(3);

      // 4th identical attempt is hard-blocked BEFORE invoking tool.execute
      await expect(executeToolWithProtection(tool, 'c4', { url: 'https://a.test' })).rejects.toBeInstanceOf(
        ToolLoopCircuitOpenError,
      );
      expect(executeMock).toHaveBeenCalledTimes(3);

      // Different arguments are still allowed
      await expect(executeToolWithProtection(tool, 'c5', { url: 'https://b.test' })).rejects.toThrow('HTTP 500');
      expect(executeMock).toHaveBeenCalledTimes(4);
    });
  });

  it('resets failure streak after a successful call', async () => {
    const { tool } = createFailingTool('exec_command', 2);

    await withToolLoopBreaker(async () => {
      await expect(executeToolWithProtection(tool, 'c1', { url: 'x' })).rejects.toThrow('HTTP 500');
      await expect(executeToolWithProtection(tool, 'c2', { url: 'x' })).rejects.toThrow('HTTP 500');
      // 3rd call succeeds and resets the streak
      const res = await executeToolWithProtection(tool, 'c3', { url: 'x' });
      expect(res.content[0]).toEqual({ type: 'text', text: 'ok' });
    });
  });

  it('hard-blocks after repeated same-tool failures even with varying arguments', async () => {
    const { tool, executeMock } = createFailingTool('browser', 20);

    await withToolLoopBreaker(async () => {
      for (let i = 1; i <= 6; i += 1) {
        await expect(executeToolWithProtection(tool, `c${i}`, { url: `https://p${i}.test` })).rejects.toThrow('HTTP 500');
      }
      expect(executeMock).toHaveBeenCalledTimes(6);

      // 7th attempt with yet another URL is blocked before calling the tool
      await expect(executeToolWithProtection(tool, 'c7', { url: 'https://p7.test' })).rejects.toBeInstanceOf(
        ToolLoopCircuitOpenError,
      );
      expect(executeMock).toHaveBeenCalledTimes(6);
    });
  });

  it('preserves custom error properties on 3rd failure and does not count credit_budget_exhausted as a tool loop', async () => {
    const customTool: AgentTool<any, any> = {
      name: 'api_call',
      label: 'api_call',
      description: 'test',
      parameters: Type.Object({ mode: Type.String() }),
      execute: async (_id, params: { mode: string }) => {
        if (params.mode === 'budget') {
          throw new Error('credit_budget_exhausted: Task Credit budget exhausted');
        }
        throw Object.assign(new Error('Upstream failed'), { status: 502, code: 'bad_gateway' });
      },
    };

    await withToolLoopBreaker(async () => {
      // Billing halt errors should never trip the tool loop breaker
      for (let i = 0; i < 4; i += 1) {
        await expect(executeToolWithProtection(customTool, `b${i}`, { mode: 'budget' })).rejects.toThrow(
          'credit_budget_exhausted',
        );
      }

      await expect(executeToolWithProtection(customTool, 'e1', { mode: 'err' })).rejects.toThrow('Upstream failed');
      await expect(executeToolWithProtection(customTool, 'e2', { mode: 'err' })).rejects.toThrow('Upstream failed');
      try {
        await executeToolWithProtection(customTool, 'e3', { mode: 'err' });
        expect.unreachable('expected error');
      } catch (err) {
        expect((err as Error).message).toContain('[Loop Guard]');
        expect((err as { status?: number }).status).toBe(502);
        expect((err as { code?: string }).code).toBe('bad_gateway');
      }
    });
  });
});
