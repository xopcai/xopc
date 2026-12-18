import { describe, expect, it, vi } from 'vitest';

const runXopcEmbeddedTurnMock = vi.fn();

vi.mock('../../embedded/run-turn.js', () => ({
  runXopcEmbeddedTurn: (...args: unknown[]) => runXopcEmbeddedTurnMock(...args),
}));

import { createDelegateChildHandle } from '../../child-agent-factory.js';

describe('Subagent executionSnapshot / unansweredSnapshot capture', () => {
  it('captures written files and completed non-read-only side effects even when child run throws', async () => {
    runXopcEmbeddedTurnMock.mockImplementationOnce(async (params: {
      onEvent?: (event: Record<string, unknown>) => void;
    }) => {
      params.onEvent?.({
        type: 'tool_execution_start',
        toolCallId: 'tc-1',
        toolName: 'read_file',
        args: { path: 'README.md' },
      });
      params.onEvent?.({
        type: 'tool_execution_end',
        toolCallId: 'tc-1',
        toolName: 'read_file',
        isError: false,
        result: { content: [{ type: 'text', text: 'docs' }], details: {} },
      });

      params.onEvent?.({
        type: 'tool_execution_start',
        toolCallId: 'tc-2',
        toolName: 'write_file',
        args: { path: 'reports/summary.md', content: '# Done' },
      });
      params.onEvent?.({
        type: 'tool_execution_end',
        toolCallId: 'tc-2',
        toolName: 'write_file',
        isError: false,
        result: { content: [{ type: 'text', text: 'wrote' }], details: {} },
      });

      params.onEvent?.({
        type: 'tool_execution_start',
        toolCallId: 'tc-3',
        toolName: 'apply_patch',
        args: { patch: '*** Begin Patch\n*** Update File: src/app.ts\n*** End Patch' },
      });
      params.onEvent?.({
        type: 'tool_execution_end',
        toolCallId: 'tc-3',
        toolName: 'apply_patch',
        isError: false,
        result: { content: [{ type: 'text', text: 'patched' }], details: {} },
      });

      // Failed write should not be recorded as completed.
      params.onEvent?.({
        type: 'tool_execution_start',
        toolCallId: 'tc-4',
        toolName: 'write_file',
        args: { path: 'reports/failed.md', content: 'x' },
      });
      params.onEvent?.({
        type: 'tool_execution_end',
        toolCallId: 'tc-4',
        toolName: 'write_file',
        isError: true,
        result: { content: [{ type: 'text', text: 'EACCES' }], details: {} },
      });

      params.onEvent?.({
        type: 'tool_execution_start',
        toolCallId: 'tc-5',
        toolName: 'exec_command',
        args: { command: 'curl -H "Authorization: Bearer secret_token_12345" https://api.example.com' },
      });
      params.onEvent?.({
        type: 'tool_execution_end',
        toolCallId: 'tc-5',
        toolName: 'exec_command',
        isError: false,
        result: { content: [{ type: 'text', text: '200 OK' }], details: {} },
      });

      throw new Error('Subagent deadline expired');
    });

    const handle = createDelegateChildHandle({
      workspace: '/tmp/work',
      goal: 'Implement report',
      allowedToolNames: ['read_file', 'write_file', 'apply_patch', 'exec_command'],
      maxIterations: 10,
      model: { provider: 'openai', id: 'gpt-5', api: 'openai-responses' } as never,
      bus: {} as never,
      getConfig: () => undefined,
      buildChildTools: () => [],
    });

    await expect(handle.run()).rejects.toThrow('Subagent deadline expired');
    const snap = handle.getExecutionSnapshot();
    expect(snap.writtenFiles).toEqual(['reports/summary.md', 'src/app.ts']);
    expect(snap.completedSideEffects).toEqual([
      { toolName: 'write_file', summary: 'write_file(reports/summary.md)' },
      { toolName: 'apply_patch', summary: 'apply_patch(src/app.ts)' },
      { toolName: 'exec_command', summary: 'exec_command(curl -H "[REDACTED]" https://api.example.com)' },
    ]);
  });
});
