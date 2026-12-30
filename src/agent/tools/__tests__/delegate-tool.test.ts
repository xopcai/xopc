import { describe, expect, it, vi } from 'vitest';
import { Type } from '@sinclair/typebox';

const childRunnerMock = vi.hoisted(() => ({
  createDelegateChildHandle: vi.fn(),
}));
const yieldSignalMock = vi.hoisted(() => ({
  current: undefined as AbortSignal | undefined,
}));

vi.mock('../../child-agent-factory.js', () => ({
  createDelegateChildHandle: childRunnerMock.createDelegateChildHandle,
}));
vi.mock('../../embedded/runs.js', async () => {
  const actual = await vi.importActual<typeof import('../../embedded/runs.js')>('../../embedded/runs.js');
  return {
    ...actual,
    getEmbeddedCommandYieldSignal: () => yieldSignalMock.current,
  };
});

import { AsyncHandleRegistry } from '../../async-handles/registry.js';
import { resolveToolLockMode } from '../concurrency.js';
import {
  createDelegateTool,
  DELEGATE_BLOCKED_TOOLS,
  DEFAULT_DELEGATE_TOOLS,
  delegateToolNames,
} from '../delegate-tool.js';

function fakeBudget() {
  return {
    tier: 'standard' as const,
    limits: { maxToolCalls: 30, maxTotalTokens: 100_000, timeoutMs: 300_000 },
    usage: { toolCalls: 1, totalTokens: 100, elapsedMs: 10 },
  };
}

function makeDeps(asyncHandles: AsyncHandleRegistry) {
  const readTool = {
    name: 'read_file',
    label: 'Read File',
    description: 'Read a file',
    parameters: Type.Object({}),
    execute: vi.fn(),
  };
  return {
    workspace: '/tmp/ws',
    getParentTools: () => [readTool as never],
    getSubagentModel: () => ({ id: 'gpt-4.1', provider: 'openai', api: 'openai-completions' } as never),
    bus: {} as never,
    getConfig: () => undefined,
    getCurrentContext: () => ({ conversationId: 'conv-delegate' }),
    buildChildTools: () => [],
    asyncHandles,
  };
}

describe('delegate_task allowlist', () => {
  it('default toolset has no blocked tools', () => {
    for (const name of DEFAULT_DELEGATE_TOOLS) {
      expect(DELEGATE_BLOCKED_TOOLS.has(name)).toBe(false);
    }
    expect(DELEGATE_BLOCKED_TOOLS.has('wait_async')).toBe(true);
  });

  it('cannot grant write or shell tools to a readonly subagent', () => {
    expect(delegateToolNames('readonly', ['exec_command', 'apply_patch', 'read_file', 'delegate_task'])).toEqual(['read_file']);
    expect(delegateToolNames('coding', ['exec_command', 'delegate_task', 'managed_job', 'wait_async', 'unknown'])).toEqual(['exec_command']);
  });

  it('strips blocked names from a requested toolset', () => {
    const requested = ['read_file', 'delegate_task', 'clarify', 'wait_async', 'exec_command'];
    const allowed = requested.filter((t) => !DELEGATE_BLOCKED_TOOLS.has(t));
    expect(allowed).toEqual(['read_file', 'exec_command']);
  });
});

describe('delegate_subagent parallel and async execution', () => {
  it('declares parallel-safe metadata and runs independent subagents concurrently', async () => {
    yieldSignalMock.current = undefined;
    const handles = new AsyncHandleRegistry();
    const tool = createDelegateTool(makeDeps(handles));
    expect(resolveToolLockMode(tool)).toBe('none');

    // Use a barrier that only resolves once BOTH subagents have entered run() concurrently.
    let active = 0;
    const bothStarted = Promise.withResolvers<void>();
    childRunnerMock.createDelegateChildHandle.mockImplementation((opts: { goal: string }) => ({
      abort: vi.fn(),
      run: async () => {
        active += 1;
        if (active === 2) bothStarted.resolve();
        await Promise.race([
          bothStarted.promise,
          new Promise((_, reject) => setTimeout(() => reject(new Error(`barrier timeout active=${active}`)), 500)),
        ]);
        return {
          status: 'success',
          stopReason: 'completed',
          summary: `done:${opts.goal}`,
          messages: [],
          budget: fakeBudget(),
          handoff: { requested: false },
        };
      },
    }));

    const [first, second] = await Promise.all([
      tool.execute('c1', { mode: 'readonly', goal: 'inspect-a' }),
      tool.execute('c2', { mode: 'readonly', goal: 'inspect-b' }),
    ]);

    expect({
      calls: childRunnerMock.createDelegateChildHandle.mock.calls.length,
      first: (first.content[0] as { text: string }).text,
      second: (second.content[0] as { text: string }).text,
    }).toMatchObject({
      calls: 2,
      first: expect.stringContaining('done:inspect-a'),
      second: expect.stringContaining('done:inspect-b'),
    });
  });

  it('starts background subagents immediately and settles them in AsyncHandleRegistry', async () => {
    yieldSignalMock.current = undefined;
    const handles = new AsyncHandleRegistry();
    const tool = createDelegateTool(makeDeps(handles));
    const gate = Promise.withResolvers<void>();

    childRunnerMock.createDelegateChildHandle.mockImplementation((opts: { goal: string }) => ({
      abort: vi.fn(),
      run: async () => {
        await gate.promise;
        return {
          status: 'success',
          stopReason: 'completed',
          summary: `bg-result:${opts.goal}`,
          messages: [],
          budget: fakeBudget(),
          handoff: { requested: false },
        };
      },
    }));

    const started = await tool.execute('bg-1', { mode: 'read', goal: 'deep-scan', background: true });
    const details = started.details as { status: string; handleId: string; kind: string };
    expect(details).toMatchObject({ status: 'running', kind: 'subagent' });
    expect(details.handleId).toBeTruthy();
    expect(handles.get('conv-delegate', details.handleId)?.status).toBe('running');

    const waiter = handles.wait('conv-delegate', { handleIds: [details.handleId], timeoutMs: 5_000 });
    gate.resolve();
    const waited = await waiter;
    expect(waited.wakeReason).toBe('all_completed');
    expect(waited.settled[0]).toMatchObject({ id: details.handleId, kind: 'subagent', status: 'completed' });
    expect(waited.settled[0]?.summary).toContain('bg-result:deep-scan');
  });

  it('yields a foreground subagent to background when steered while keeping the child running', async () => {
    const yieldController = new AbortController();
    yieldSignalMock.current = yieldController.signal;
    const handles = new AsyncHandleRegistry();
    const tool = createDelegateTool(makeDeps(handles));
    const gate = Promise.withResolvers<void>();
    const childAbort = vi.fn();

    childRunnerMock.createDelegateChildHandle.mockImplementation(() => ({
      abort: childAbort,
      run: async () => {
        await gate.promise;
        return {
          status: 'success',
          stopReason: 'completed',
          summary: 'finished-after-yield',
          messages: [],
          budget: fakeBudget(),
          handoff: { requested: false },
        };
      },
    }));

    const callPromise = tool.execute('fg-yield', { mode: 'read', goal: 'slow-read' });
    setTimeout(() => yieldController.abort(), 15);
    const res = await callPromise;
    const details = res.details as { status: string; handleId: string; yielded: boolean };
    expect(details).toMatchObject({ status: 'running', yielded: true });
    expect(childAbort).not.toHaveBeenCalled();

    const waiter = handles.wait('conv-delegate', { handleIds: [details.handleId], timeoutMs: 5_000 });
    gate.resolve();
    const waited = await waiter;
    expect(waited.settled[0]?.summary).toContain('finished-after-yield');
    yieldSignalMock.current = undefined;
  });
});
