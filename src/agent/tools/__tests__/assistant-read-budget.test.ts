import { Type } from '@sinclair/typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { describe, expect, it } from 'vitest';

import { withAssistantReadBudgetNudge } from '../assistant-read-budget.js';
import { isEagerCoreTool } from '../toolExposure.js';

function makeTool(name: string): AgentTool {
  return {
    name,
    label: name,
    description: name,
    parameters: Type.Object({}),
    async execute() {
      return { content: [{ type: 'text', text: `${name}:ok` }], details: {} };
    },
  };
}

describe('assistant foreground read budget and tool exposure', () => {
  it('defers heavy mutation/exec tools on Ada personal conversations while keeping them eager elsewhere', () => {
    expect(isEagerCoreTool('write_file', 'main')).toBe(true);
    expect(isEagerCoreTool('apply_patch', 'coder')).toBe(true);
    expect(isEagerCoreTool('exec_command', 'main')).toBe(true);

    expect(isEagerCoreTool('write_file', 'assistant-123', { assistantConversation: true })).toBe(false);
    expect(isEagerCoreTool('apply_patch', 'assistant-123', { assistantConversation: true })).toBe(false);
    expect(isEagerCoreTool('exec_command', 'assistant-123', { assistantConversation: true })).toBe(false);

    // Quick local reads and delegation remain eager on Ada.
    expect(isEagerCoreTool('read_file', 'assistant-123', { assistantConversation: true })).toBe(true);
    expect(isEagerCoreTool('web_search', 'assistant-123', { assistantConversation: true })).toBe(true);
    expect(isEagerCoreTool('delegate_task', 'assistant-123', { assistantConversation: true })).toBe(true);
    expect(isEagerCoreTool('delegate_subagent', 'assistant-123', { assistantConversation: true })).toBe(true);
  });

  it('appends a non-blocking delegation nudge only after exceeding the per-run direct read budget', async () => {
    let currentRunId: string | undefined = 'run-1';
    const tools = withAssistantReadBudgetNudge(
      [makeTool('read_file'), makeTool('web_search'), makeTool('delegate_task')],
      { getRunId: () => currentRunId, maxDirectReads: 2 },
    );
    const readTool = tools.find((tool) => tool.name === 'read_file')!;
    const searchTool = tools.find((tool) => tool.name === 'web_search')!;
    const delegateTool = tools.find((tool) => tool.name === 'delegate_task')!;

    const first = await readTool.execute('c1', {}, undefined, undefined as never);
    const second = await searchTool.execute('c2', {}, undefined, undefined as never);
    const third = await readTool.execute('c3', {}, undefined, undefined as never);
    const delegated = await delegateTool.execute('c4', {}, undefined, undefined as never);

    expect(first.content).toHaveLength(1);
    expect(second.content).toHaveLength(1);
    expect(third.content).toHaveLength(2);
    expect((third.content[1] as { text?: string }).text).toContain('Foreground budget hint');
    expect((third.content[1] as { text?: string }).text).toContain('delegate_task(command="submit")');
    expect(delegated.content).toHaveLength(1);

    // New run resets the per-run counter.
    currentRunId = 'run-2';
    const nextRunFirst = await readTool.execute('c5', {}, undefined, undefined as never);
    expect(nextRunFirst.content).toHaveLength(1);
  });
});
