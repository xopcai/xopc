import { describe, expect, it } from 'vitest';

import { sessionWireToUiMessages } from '../agent-messages';
import type { ToolUseContent } from '../messages.types';

describe('agent-messages stripped toolCalls handling', () => {
  it('marks stripped toolCalls with hasResult: true or boolean isError as completed instead of running', () => {
    const messages = sessionWireToUiMessages([
      {
        role: 'assistant',
        content: '',
        timestamp: 1_700_000_000_000,
        toolCalls: [
          {
            id: 'tc-ok',
            name: 'exec_command',
            args: { cmd: 'ls' },
            hasResult: true,
            isError: false,
          },
          {
            id: 'tc-err',
            name: 'read_file',
            args: { path: '/missing' },
            hasResult: true,
            isError: true,
          },
          {
            id: 'tc-pending',
            name: 'fetch_url',
            args: { url: 'https://example.com' },
          },
        ],
      },
    ]);

    expect(messages).toHaveLength(1);
    const tools = messages[0].content.filter((b): b is ToolUseContent => b.type === 'tool_use');
    expect(tools).toHaveLength(3);
    expect(tools[0]).toMatchObject({ id: 'tc-ok', status: 'done' });
    expect(tools[0].result).toBeUndefined();
    expect(tools[1]).toMatchObject({ id: 'tc-err', status: 'error' });
    expect(tools[2]).toMatchObject({ id: 'tc-pending', status: 'running' });
  });

  it('preserves inline result when rawContent or live block already has it while wire toolCall omits result', () => {
    const messages = sessionWireToUiMessages([
      {
        role: 'assistant',
        content: '',
        rawContent: [
          {
            type: 'tool_use',
            id: 'tc-existing',
            name: 'read_file',
            input: { path: 'a.ts' },
            result: 'cached-content',
          },
        ],
        toolCalls: [
          {
            id: 'tc-existing',
            name: 'read_file',
            args: { path: 'a.ts' },
            hasResult: true,
            isError: false,
          },
        ],
        timestamp: 1_700_000_000_000,
      },
    ]);

    const tool = messages[0].content.find((b): b is ToolUseContent => b.type === 'tool_use');
    expect(tool).toMatchObject({
      id: 'tc-existing',
      status: 'done',
      result: 'cached-content',
    });
  });
});
