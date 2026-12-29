import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { describe, expect, it } from 'vitest';

import {
  hasCompactedHistorySummary,
  projectUnavailableHistoricalTools,
} from '../unavailable-tool-projection.js';

describe('unavailable-tool-projection', () => {
  it('returns the exact same array reference when all historical tools are available (zero-allocation fast path)', () => {
    const messages: AgentMessage[] = [
      { role: 'user', content: 'read file', timestamp: 1 } as AgentMessage,
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'tc1', name: 'read_file', arguments: { path: 'a.ts' } }],
        timestamp: 2,
      } as unknown as AgentMessage,
      {
        role: 'toolResult',
        toolCallId: 'tc1',
        toolName: 'read_file',
        content: [{ type: 'text', text: 'file body' }],
        isError: false,
        timestamp: 3,
      } as unknown as AgentMessage,
      { role: 'user', content: 'next turn', timestamp: 4 } as AgentMessage,
    ];

    const out = projectUnavailableHistoricalTools(messages, new Set(['read_file', 'write_file']));
    expect(out).toBe(messages);
  });

  it('downgrades unavailable historical tool calls and paired results without mutating original messages', () => {
    const originalAssistant = {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Checking Jira...' },
        { type: 'toolCall', id: 'dup-1', name: 'mcp__jira__get_issue', arguments: { key: 'ENG-42', token: 'secret-tok' } },
        { type: 'toolCall', id: 'ok-1', name: 'read_file', arguments: { path: 'README.md' } },
      ],
      timestamp: 2,
    } as unknown as AgentMessage;

    const messages: AgentMessage[] = [
      { role: 'user', content: 'old turn', timestamp: 1 } as AgentMessage,
      originalAssistant,
      {
        role: 'toolResult',
        toolCallId: 'dup-1',
        toolName: 'mcp__jira__get_issue',
        content: [{ type: 'text', text: 'Issue ENG-42 is In Progress' }],
        isError: false,
        timestamp: 3,
      } as unknown as AgentMessage,
      {
        role: 'toolResult',
        toolCallId: 'ok-1',
        toolName: 'read_file',
        content: [{ type: 'text', text: 'readme content' }],
        isError: false,
        timestamp: 4,
      } as unknown as AgentMessage,
      // Active turn starts here: must stay native even if tool is unavailable
      { role: 'user', content: 'current turn', timestamp: 5 } as AgentMessage,
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'cur-1', name: 'mcp__jira__get_issue', arguments: { key: 'ENG-99' } }],
        timestamp: 6,
      } as unknown as AgentMessage,
      {
        role: 'toolResult',
        toolCallId: 'cur-1',
        toolName: 'mcp__jira__get_issue',
        content: [{ type: 'text', text: 'Tool unavailable' }],
        isError: true,
        timestamp: 7,
      } as unknown as AgentMessage,
    ];

    const out = projectUnavailableHistoricalTools(messages, new Set(['read_file']));
    expect(out).not.toBe(messages);

    // Original assistant message untouched
    expect((originalAssistant.content as unknown[])[1]).toMatchObject({ type: 'toolCall', name: 'mcp__jira__get_issue' });

    // Historical assistant kept text + available read_file toolCall, downgraded unavailable jira call with redacted token
    const projectedAssistant = out[1] as unknown as { content: Array<{ type: string; text?: string; name?: string }> };
    expect(projectedAssistant.content).toHaveLength(3);
    expect(projectedAssistant.content[0]).toEqual({ type: 'text', text: 'Checking Jira...' });
    expect(projectedAssistant.content[1]?.type).toBe('text');
    expect(projectedAssistant.content[1]?.text).toContain('unavailable tool: mcp__jira__get_issue');
    expect(projectedAssistant.content[1]?.text).toContain('[redacted]');
    expect(projectedAssistant.content[1]?.text).not.toContain('secret-tok');
    expect(projectedAssistant.content[2]).toMatchObject({ type: 'toolCall', name: 'read_file' });

    // Available read_file toolResult stays immediately adjacent to assistant; downgraded output
    // merges into the following user turn to preserve strict role alternation (no consecutive user messages).
    expect(out[2]?.role).toBe('toolResult');
    expect(out[3]?.role).toBe('user');
    const mergedUser = JSON.stringify(out[3]?.content);
    expect(mergedUser).toContain('Earlier session action output (mcp__jira__get_issue)');
    expect(mergedUser).toContain('Issue ENG-42 is In Progress');
    expect(mergedUser).toContain('current turn');

    // Active turn assistant & toolResult preserved natively right after the merged user turn
    expect(out[4]).toBe(messages[5]);
    expect(out[5]).toBe(messages[6]);
  });

  it('downgrades all historical tools when availableToolNames is empty and preserves strict role alternation before assistant', () => {
    const messages: AgentMessage[] = [
      { role: 'user', content: 'turn 1', timestamp: 1 } as AgentMessage,
      {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 'old-1', name: 'mcp__slack__post', arguments: { text: 'hi' } },
        ],
        timestamp: 2,
      } as unknown as AgentMessage,
      {
        role: 'toolResult',
        toolCallId: 'old-1',
        toolName: 'mcp__slack__post',
        content: [{ type: 'text', text: 'Posted OK' }],
        isError: false,
        timestamp: 3,
      } as unknown as AgentMessage,
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Done posting.' }],
        timestamp: 4,
      } as unknown as AgentMessage,
      { role: 'user', content: 'turn 2', timestamp: 5 } as AgentMessage,
    ];

    const out = projectUnavailableHistoricalTools(messages, new Set());
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user']);
    expect(JSON.stringify(out[2]?.content)).toContain('Earlier session action output (mcp__slack__post)');
    expect(JSON.stringify(out[2]?.content)).toContain('Posted OK');
  });

  it('detects persisted compaction summaries', () => {
    expect(hasCompactedHistorySummary([
      { role: 'user', content: 'hello', timestamp: 1 } as AgentMessage,
    ])).toBe(false);
    expect(hasCompactedHistorySummary([
      {
        role: 'user',
        content: [{ type: 'text', text: '<conversation_summary>\nEarlier context\n</conversation_summary>' }],
        timestamp: 1,
      } as unknown as AgentMessage,
    ])).toBe(true);
  });
});
