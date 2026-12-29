import { Type } from '@sinclair/typebox';
import { describe, expect, it, vi } from 'vitest';
import type { AgentTool } from '@earendil-works/pi-agent-core';

import { executeToolWithProtection } from '../executor.js';
import {
  isNormalizedToolResultError,
  recordToolLoopResultFailure,
  ToolLoopCircuitOpenError,
  withToolLoopBreaker,
} from '../tool-loop-breaker.js';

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
        expect((err as Error).message).toContain('Received arguments:');
        expect((err as Error).message).toContain('"mode":"err"');
        expect((err as { status?: number }).status).toBe(502);
        expect((err as { code?: string }).code).toBe('bad_gateway');
      }
    });
  });

  it('tracks non-throwing structured error results and echoes redacted received arguments', async () => {
    const executeMock = vi.fn(async (_id: string, _params: { cmd: string; apiKey: string }) => ({
      content: [{ type: 'text' as const, text: 'Command exited with status 1: missing flag' }],
      details: { ok: false, exitCode: 1 },
    }));
    const tool: AgentTool<any, any> = {
      name: 'exec_command',
      label: 'exec_command',
      description: 'shell',
      parameters: Type.Object({ cmd: Type.String(), apiKey: Type.String() }),
      execute: executeMock,
    };

    await withToolLoopBreaker(async () => {
      const r1 = await executeToolWithProtection(tool, 'r1', { cmd: 'ls --bad', apiKey: 'sk-secret-123' });
      expect(r1.content).toHaveLength(1);
      const r2 = await executeToolWithProtection(tool, 'r2', { cmd: 'ls --bad', apiKey: 'sk-secret-123' });
      expect(r2.content).toHaveLength(1);

      // 3rd identical structured failure appends [Loop Guard] echoing exact received args with secret redacted
      const r3 = await executeToolWithProtection(tool, 'r3', { cmd: 'ls --bad', apiKey: 'sk-secret-123' });
      const joined = r3.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
      expect(joined).toContain('[Loop Guard]');
      expect(joined).toContain('"cmd":"ls --bad"');
      expect(joined).toContain('"apiKey":"[redacted]"');
      expect(joined).not.toContain('sk-secret-123');

      // 4th identical attempt is hard-blocked before execution
      await expect(
        executeToolWithProtection(tool, 'r4', { cmd: 'ls --bad', apiKey: 'sk-secret-123' }),
      ).rejects.toBeInstanceOf(ToolLoopCircuitOpenError);
      expect(executeMock).toHaveBeenCalledTimes(3);
    });
  });

  it('resets identical-failure streak when error message changes for the same arguments', async () => {
    let attempt = 0;
    const tool: AgentTool<any, any> = {
      name: 'web_fetch',
      label: 'web_fetch',
      description: 'fetch',
      parameters: Type.Object({ url: Type.String() }),
      execute: async () => {
        attempt += 1;
        if (attempt <= 2) throw new Error('HTTP 502 Bad Gateway');
        throw new Error('HTTP 404 Not Found');
      },
    };

    await withToolLoopBreaker(async () => {
      await expect(executeToolWithProtection(tool, 'm1', { url: 'https://x.test' })).rejects.toThrow('502');
      await expect(executeToolWithProtection(tool, 'm2', { url: 'https://x.test' })).rejects.toThrow('502');
      // Different error resets identical streak to 1 instead of triggering warning
      await expect(executeToolWithProtection(tool, 'm3', { url: 'https://x.test' })).rejects.not.toThrow(/\[Loop Guard\]/);
    });
  });

  it('does not treat browser assistance/approval waiting results as errors and does not self-reset circuit on circuit_open errors', async () => {
    expect(isNormalizedToolResultError({ details: { status: 'waiting' } })).toBe(false);
    expect(isNormalizedToolResultError({ details: { kind: 'browser_assistance_required', ok: false } })).toBe(false);
    expect(isNormalizedToolResultError({ details: { kind: 'browser_approval_waiting', ok: false } })).toBe(false);
    expect(isNormalizedToolResultError({ details: { ok: false, exitCode: 1 } })).toBe(true);

    const { tool, executeMock } = createFailingTool('web_fetch', 10);
    await withToolLoopBreaker(async () => {
      await expect(executeToolWithProtection(tool, 'c1', { url: 'https://dup.test' })).rejects.toThrow('HTTP 500');
      await expect(executeToolWithProtection(tool, 'c2', { url: 'https://dup.test' })).rejects.toThrow('HTTP 500');
      await expect(executeToolWithProtection(tool, 'c3', { url: 'https://dup.test' })).rejects.toThrow(/\[Loop Guard\]/);
      await expect(executeToolWithProtection(tool, 'c4', { url: 'https://dup.test' })).rejects.toBeInstanceOf(
        ToolLoopCircuitOpenError,
      );

      // Simulate afterToolCall receiving the circuit-open error for c4 (or another call): must NOT reset streak to 1
      recordToolLoopResultFailure(
        'web_fetch',
        { url: 'https://dup.test' },
        'tool_loop_circuit_open: Tool "web_fetch" failed 3 consecutive times',
        'c4',
      );
      recordToolLoopResultFailure(
        'web_fetch',
        { url: 'https://dup.test' },
        'tool_loop_circuit_open: Tool "web_fetch" failed 3 consecutive times',
        'c4-other',
      );

      // 5th identical attempt must remain hard-blocked without executing the tool
      await expect(executeToolWithProtection(tool, 'c5', { url: 'https://dup.test' })).rejects.toBeInstanceOf(
        ToolLoopCircuitOpenError,
      );
      expect(executeMock).toHaveBeenCalledTimes(3);
    });
  });
});
