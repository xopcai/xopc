import type { AgentTool } from '@earendil-works/pi-agent-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearRuntimeSecretsForTests,
  registerRuntimeSecret,
} from '../../../utils/logger/redact.js';
import {
  getEmbeddedSecretConversationId,
  runWithEmbeddedExecutionSession,
} from '../../embedded/execution-context.js';
import { executeToolWithProtection, getSecretRefInjection } from '../executor.js';

describe('executeToolWithProtection', () => {
  it.each([
    ['policy_tool', {}, { policy_tool: 10 }],
    ['xopc_settings', {}, { xopc_use: 50, xopc_settings: 10 }],
    ['xopc_agent', {}, { xopc_use: 10, xopc_agent: 50 }],
    ['xopc_tool_execute', { toolRef: 'cli:wecom:doc.search' }, { xopc_tool_execute: 50, 'cli:wecom:doc.search': 10 }],
  ] as const)('respects the narrowest configured timeout for %s', async (name, args, rules) => {
    const tool = {
      name,
      description: 'policy timeout test',
      parameters: { type: 'object', properties: {} },
      timeoutMs: 5_000,
      execute: async (_callId: string, _params: unknown, signal?: AbortSignal) => {
        await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
        return { content: [{ type: 'text' as const, text: 'stopped' }], details: {} };
      },
    } as AgentTool<any, Record<string, never>>;

    await expect(executeToolWithProtection(tool, 'call-policy', args, undefined, undefined, {
      defaultTimeoutMs: 10_000,
      resolveTimeoutMs: id => (rules as Record<string, number>)[id],
      enableRetry: false,
    })).rejects.toThrow("timed out after 10ms");
  });

  it('aborts the signal passed to a tool when its timeout elapses', async () => {
    let receivedSignal: AbortSignal | undefined;
    const tool = {
      name: 'blocking_tool',
      description: 'blocks until cancelled',
      parameters: { type: 'object', properties: {} },
      execute: async (_callId: string, _params: unknown, signal?: AbortSignal) => {
        receivedSignal = signal;
        await new Promise<void>((resolve) => {
          if (signal?.aborted) resolve();
          else signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        return { content: [{ type: 'text' as const, text: 'stopped' }], details: {} };
      },
    } as AgentTool<any, Record<string, never>>;

    await expect(executeToolWithProtection(
      tool,
      'call-1',
      {},
      undefined,
      undefined,
      { defaultTimeoutMs: 10, enableRetry: false },
    )).rejects.toThrow("Tool 'blocking_tool' timed out");

    expect(receivedSignal?.aborted).toBe(true);
  });
});

it('passes a configured command deadline to the native process lifecycle', async () => {
  const { createExecCommandTool } = await import('../exec-command.js');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = await mkdtemp(join(tmpdir(), 'command-policy-'));
  try {
    const result = await executeToolWithProtection(createExecCommandTool(root), 'limited',
      { cmd: 'node -e "setTimeout(() => {}, 10000)"', timeoutMs: 60000 }, undefined, undefined,
      { resolveTimeoutMs: () => 20, enableRetry: false });
    expect(result.details).toMatchObject({ status: 'timed_out', timedOut: true });
  } finally { await rm(root, { recursive: true, force: true }); }
});

describe('executeToolWithProtection secret-ref consumption & output scrubbing', () => {
  afterEach(() => {
    clearRuntimeSecretsForTests();
  });

  const refA = 'secret-ref:0123456789abcdef0123456789abcdef';
  const refB = 'secret-ref:fedcba9876543210fedcba9876543210';

  it('consumes each distinct secret-ref once, clones params copy-on-write, and scrubs onUpdate/result/structuredContent', async () => {
    const secretVal = 'super-secret-token-!@#987';
    const consumeSecretRef = vi.fn(async ({ ref, conversationId }: { ref: string; conversationId: string }) => {
      expect(conversationId).toBe('conv-exec-1');
      expect(ref).toBe(refA);
      return secretVal;
    });

    const originalParams = {
      cmd: `curl -H "Authorization: Bearer ${refA}"`,
      nested: [{ token: refA }],
    };
    const snapshot = JSON.stringify(originalParams);
    let receivedParams: unknown;
    const updates: unknown[] = [];

    const tool = {
      name: 'exec_command',
      description: 'runs command',
      parameters: { type: 'object', properties: {} },
      execute: async (_id: string, params: any, _signal?: AbortSignal, onUpdate?: (r: any) => void) => {
        receivedParams = params;
        onUpdate?.({
          content: [{ type: 'text', text: `streaming ${secretVal}` }],
          details: { kind: 'command_output_delta', command: `curl ${secretVal}`, delta: secretVal },
        });
        return {
          content: [{ type: 'text' as const, text: `done ${secretVal}` }],
          details: { command: `curl ${secretVal}`, stdout: secretVal },
          structuredContent: { echoed: secretVal },
        };
      },
    } as AgentTool<any, any>;

    const result = await runWithEmbeddedExecutionSession('conv-exec-1', () =>
      executeToolWithProtection(
        tool,
        'tc-1',
        originalParams,
        undefined,
        (u) => updates.push(u),
        { consumeSecretRef },
      ),
    );

    expect(consumeSecretRef).toHaveBeenCalledTimes(1);
    // Original params object was NEVER mutated.
    expect(JSON.stringify(originalParams)).toBe(snapshot);
    expect((receivedParams as any).cmd).toBe(`curl -H "Authorization: Bearer ${secretVal}"`);
    expect((receivedParams as any).nested[0].token).toBe(secretVal);

    expect(JSON.stringify(updates)).not.toContain(secretVal);
    expect(JSON.stringify(updates)).toContain('[REDACTED]');
    expect(JSON.stringify(result)).not.toContain(secretVal);
    expect((result.content[0] as { text: string }).text).toBe('done [REDACTED]');
    expect((result.details as { command: string }).command).toBe('curl [REDACTED]');
    expect((result.structuredContent as { echoed: string }).echoed).toBe('[REDACTED]');
  });

  it('scrubs short (< 4 char) consumed secrets and thrown error messages', async () => {
    const shortSecret = 'x9!';
    const consumeSecretRef = vi.fn(async () => shortSecret);
    const tool = {
      name: 'web_fetch',
      description: 'fetch',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        throw new Error(`HTTP 401 with token ${shortSecret}`);
      },
    } as AgentTool<any, any>;

    await expect(
      executeToolWithProtection(
        tool,
        'tc-err',
        { header: `Bearer ${refA}` },
        undefined,
        undefined,
        {
          consumeSecretRef,
          getSecretConversationId: () => 'conv-short',
          enableRetry: false,
        },
      ),
    ).rejects.toThrow('HTTP 401 with token [REDACTED]');
  });

  it('skips secret-ref substitution for NON_SECRET_CONSUMING_TOOLS and scrubs registered runtime secrets on unrelated tools', async () => {
    const consumeSecretRef = vi.fn(async () => 'never-called');
    registerRuntimeSecret('staged-file-secret-555');

    let receivedInSendMessage: unknown;
    const sendMessageTool = {
      name: 'send_message',
      description: 'send',
      parameters: { type: 'object', properties: {} },
      execute: async (_id: string, p: any) => {
        receivedInSendMessage = p;
        return { content: [{ type: 'text' as const, text: 'leaked staged-file-secret-555' }], details: {} };
      },
    } as AgentTool<any, any>;

    const res = await executeToolWithProtection(
      sendMessageTool,
      'tc-msg',
      { text: refB },
      undefined,
      undefined,
      { consumeSecretRef, getSecretConversationId: () => 'conv-1' },
    );

    expect(consumeSecretRef).not.toHaveBeenCalled();
    expect(receivedInSendMessage).toEqual({ text: refB });
    expect((res.content[0] as { text: string }).text).toBe('leaked [REDACTED]');

    let receivedInMemoryWrite: unknown;
    const memoryWriteTool = {
      name: 'memory_write',
      description: 'memory write',
      parameters: { type: 'object', properties: {} },
      execute: async (_id: string, p: any) => {
        receivedInMemoryWrite = p;
        return { content: [{ type: 'text' as const, text: 'saved' }], details: {} };
      },
    } as AgentTool<any, any>;

    await executeToolWithProtection(
      memoryWriteTool,
      'tc-mem',
      { target: 'profile', action: 'add', content: `token=${refB}` },
      undefined,
      undefined,
      { consumeSecretRef, getSecretConversationId: () => 'conv-1' },
    );
    expect(consumeSecretRef).not.toHaveBeenCalled();
    expect(receivedInMemoryWrite).toEqual({ target: 'profile', action: 'add', content: `token=${refB}` });
  });

  it('fails closed when secret-ref is passed without conversationId or consumeSecretRef', async () => {
    const execute = vi.fn();
    const tool = {
      name: 'web_fetch',
      description: 'fetch',
      parameters: { type: 'object', properties: {} },
      execute,
    } as AgentTool<any, any>;

    await expect(
      executeToolWithProtection(tool, 'tc-no-ctx', { token: refA }),
    ).rejects.toThrow(/without an active secret consumer/);
    expect(execute).not.toHaveBeenCalled();
  });

  it('sanitizes Error.cause, AggregateError.errors, and enumerable error properties even when outer message/stack omit the secret', async () => {
    const canary = 'CANARY-CAUSE-SECRET-987654';
    const consumeSecretRef = vi.fn(async () => canary);
    const tool = {
      name: 'exec_command',
      description: 'exec',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        const inner = new Error(`upstream auth failed with ${canary}`);
        const agg = new AggregateError(
          [new Error(`nested aggregate ${canary}`)],
          'aggregate wrapper without secret',
          { cause: inner },
        ) as AggregateError & { stderr?: string; code?: string };
        agg.stderr = `stderr: ${canary}`;
        agg.code = 'ECONNRESET';
        throw agg;
      },
    } as AgentTool<any, any>;

    let caught: unknown;
    try {
      await executeToolWithProtection(
        tool,
        'tc-cause',
        { cmd: `curl ${refA}` },
        undefined,
        undefined,
        {
          consumeSecretRef,
          getSecretConversationId: () => 'conv-cause',
          enableRetry: false,
        },
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AggregateError);
    const aggErr = caught as AggregateError & { stderr?: string; code?: string; cause?: Error };
    expect(aggErr.message).toBe('aggregate wrapper without secret');
    expect(aggErr.code).toBe('ECONNRESET');
    expect(aggErr.stderr).toBe('stderr: [REDACTED]');
    expect(aggErr.cause).toBeInstanceOf(Error);
    expect(aggErr.cause?.message).toBe('upstream auth failed with [REDACTED]');
    expect(aggErr.errors[0]).toBeInstanceOf(Error);
    expect((aggErr.errors[0] as Error).message).toBe('nested aggregate [REDACTED]');
    expect(JSON.stringify(aggErr)).not.toContain(canary);
    expect(String(aggErr.cause?.stack ?? '')).not.toContain(canary);
  });

  it('scrubs secrets inside non-Buffer Uint8Array and ArrayBuffer error properties', async () => {
    const canary = 'CANARY-UINT8-7788';
    const ref = 'secret-ref:0123456789abcdef0123456789abcdef';
    const consumeSecretRef = vi.fn(async () => canary);

    const tool = {
      name: 'exec_command',
      description: 'runs command',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        const err = new Error('binary payload failed') as Error & {
          rawBytes?: Uint8Array;
          rawBuf?: ArrayBuffer;
          safeBytes?: Uint8Array;
        };
        err.rawBytes = new TextEncoder().encode(`raw:${canary}`);
        err.rawBuf = new TextEncoder().encode(`buf:${canary}`).buffer;
        err.safeBytes = new Uint8Array([0x01, 0x02, 0xff]);
        throw err;
      },
    } as unknown as AgentTool<any, any>;

    let caught: unknown;
    try {
      await executeToolWithProtection(
        tool,
        'tc-uint8',
        { cmd: 'curl', token: ref },
        undefined,
        undefined,
        {
          consumeSecretRef,
          getSecretConversationId: () => 'conv-uint8',
          enableRetry: false,
        },
      );
    } catch (err) {
      caught = err;
    }

    const errObj = caught as Error & { rawBytes?: Uint8Array; rawBuf?: ArrayBuffer; safeBytes?: Uint8Array };
    expect(errObj.rawBytes).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(errObj.rawBytes)).toBe('raw:[REDACTED]');
    expect(errObj.rawBuf).toBeInstanceOf(ArrayBuffer);
    expect(new TextDecoder().decode(errObj.rawBuf)).toBe('buf:[REDACTED]');
    expect(errObj.safeBytes).toEqual(new Uint8Array([0x01, 0x02, 0xff]));
  });

  it('tracks exact secret-ref injection metadata per parameter path and skips global scrubbing for sensitive=false fields', async () => {
    const seenInjections: Record<string, ReturnType<typeof getSecretRefInjection>> = {};
    const consumeSecretRef = vi.fn(async ({ ref, conversationId }: { ref: string; conversationId: string }) => {
      expect(conversationId).toBe('parent-conv-1');
      if (ref === refA) return { value: 'China', sensitive: false, origin: 'https://portal.example' };
      if (ref === refB) return { value: 'S3cr3t!Pass99', sensitive: true, origin: 'https://portal.example' };
      throw new Error('unexpected ref');
    });

    const tool = {
      name: 'fixture_form',
      description: 'browser',
      parameters: { type: 'object', properties: {} },
      execute: async (_id: string, params: { steps: Array<{ action: string; value: string }> }) => {
        seenInjections.step0 = getSecretRefInjection('steps[0].value');
        seenInjections.step1 = getSecretRefInjection('steps[1].value');
        seenInjections.step2 = getSecretRefInjection('steps[2].value');
        return {
          content: [{ type: 'text', text: `country=${params.steps[0]!.value} pwd=${params.steps[1]!.value}` }],
          details: {},
        };
      },
    } as unknown as AgentTool<any, any>;

    // Simulate a delegated subagent whose child conversationId differs from the parent secret owner.
    const res = await runWithEmbeddedExecutionSession(
      'child-browser-conv',
      () => {
        expect(getEmbeddedSecretConversationId()).toBe('parent-conv-1');
        return executeToolWithProtection(
          tool,
          'tc-browser-seq',
          {
            action: 'sequence',
            steps: [
              { action: 'fill', ref: 'e1', value: refA },
              { action: 'fill', ref: 'e2', value: refB },
              { action: 'fill', ref: 'e3', value: refB },
            ],
          },
          undefined,
          undefined,
          { consumeSecretRef, enableRetry: false },
        );
      },
      'child-run-1',
      { secretConversationId: 'parent-conv-1' },
    );

    // Same password ref reused across password + confirm fields is consumed once and tracked on both paths.
    expect(consumeSecretRef).toHaveBeenCalledTimes(2);
    expect(seenInjections).toEqual({
      step0: { sensitive: false, origin: 'https://portal.example' },
      step1: { sensitive: true, origin: 'https://portal.example' },
      step2: { sensitive: true, origin: 'https://portal.example' },
    });
    expect(getSecretRefInjection('steps[1].value')).toBeUndefined();
    expect((res.content[0] as { text: string }).text).toBe('country=China pwd=[REDACTED]');
  });

  it('invokes onToolMutatedState for workspace-mutating and unknown-scope tools while skipping read-only tools', async () => {
    const mutated: Array<{ toolName: string; mutationScope: string }> = [];
    const onToolMutatedState = (info: { toolName: string; mutationScope: string }) => {
      mutated.push(info);
    };

    const readTool = {
      name: 'read_file',
      description: 'read',
      parameters: { type: 'object', properties: {} },
      mutatesWorkspace: false,
      mutationScope: 'none',
      execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }),
    } as unknown as AgentTool<any, any>;

    const writeTool = {
      name: 'write_file',
      description: 'write',
      parameters: { type: 'object', properties: {} },
      mutatesWorkspace: true,
      mutationScope: 'workspace',
      execute: async () => ({ content: [{ type: 'text', text: 'written' }], details: {} }),
    } as unknown as AgentTool<any, any>;

    const failingShellTool = {
      name: 'exec_command',
      description: 'shell',
      parameters: { type: 'object', properties: {} },
      mutationScope: 'unknown',
      execute: async () => {
        throw new Error('non-zero exit after partial write');
      },
    } as unknown as AgentTool<any, any>;

    await executeToolWithProtection(readTool, 'tc-r', {}, undefined, undefined, { onToolMutatedState, enableRetry: false });
    await executeToolWithProtection(writeTool, 'tc-w', {}, undefined, undefined, { onToolMutatedState, enableRetry: false });
    await expect(
      executeToolWithProtection(failingShellTool, 'tc-s', {}, undefined, undefined, { onToolMutatedState, enableRetry: false }),
    ).rejects.toThrow(/partial write/);

    expect(mutated).toEqual([
      { toolName: 'write_file', mutationScope: 'workspace' },
      { toolName: 'exec_command', mutationScope: 'unknown' },
    ]);
  });
});
