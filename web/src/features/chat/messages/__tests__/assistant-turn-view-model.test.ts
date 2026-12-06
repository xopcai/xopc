import { describe, expect, it } from 'vitest';
import { A2UI_PROTOCOL_V1, A2UI_V1_BASIC_CATALOG_ID } from '@xopcai/gateway-contract';

import { reconcileSessionSnapshot, sessionWireToUiMessages } from '@/features/chat/messages/agent-messages';
import { buildAssistantTurnViewModel } from '@/features/chat/messages/assistant-turn-view-model';
import type { Message, ReasoningLevel } from '@/features/chat/messages/messages.types';

describe('buildAssistantTurnViewModel', () => {
  it('keeps the same Rich UI surface when history reconciles a completed live turn', () => {
    const surfaceId = 'live-then-history';
    const delivery = { version: 2, operation: 'created', presentation: {
      kind: 'a2ui_surface', surfaceId, title: 'Preferences', fallbackMarkdown: 'Select your preference.',
      messagesV1: [{ version: A2UI_PROTOCOL_V1, createSurface: { surfaceId, catalogId: A2UI_V1_BASIC_CATALOG_ID } }],
    } };
    const details = { delivery };
    const tool = { id: 'form-call', name: 'emit_a2ui_surface', hasResult: true, isError: false };
    const live: Message = { role: 'assistant', content: [{ type: 'tool_use', id: tool.id, name: tool.name,
      status: 'done', result: JSON.stringify({ details }) }] };
    const rawAssistant = { role: 'assistant', content: '' };
    const loaded = sessionWireToUiMessages([{ ...rawAssistant, toolCalls: [{ ...tool, details }] }]);
    const cachedWithoutCard = sessionWireToUiMessages([{ ...rawAssistant, toolCalls: [tool] }]);

    for (const previous of [[live], cachedWithoutCard]) {
      const [reconciled] = reconcileSessionSnapshot(previous, loaded);
      const view = buildAssistantTurnViewModel({ message: reconciled, isStreaming: false, reasoningLevel: 'off' });
      expect(view.deliveries).toMatchObject([{ key: tool.id, delivery: { presentation: { surfaceId } } }]);
    }
  });

  it('recovers the exact execution from historical tool output for old cards and message links', () => {
    const delivery = { version: 2, operation: 'started', primary: { kind: 'automation', id: 'a1', title: 'Progress', capabilities: ['open'] } };
    const result = JSON.stringify({ run: { id: 'original-run', automationId: 'a1' } }) + '\nOpen in xopc: [Open](xopc://open?kind=automation&id=a1)\nxopc-product-delivery:' + encodeURIComponent(JSON.stringify(delivery));
    const view = buildAssistantTurnViewModel({ message: { role: 'assistant', content: [{ type: 'tool_use', id: 'run', name: 'xopc_use', status: 'done', result }] }, isStreaming: false, reasoningLevel: 'off' });
    expect(view.deliveries[0]?.delivery.primary?.runId).toBe('original-run');
  });
  it.each(['off', 'on', 'stream'] as const)('groups Personal progress with tools with %s reasoning detail', (reasoningLevel) => {
    const message: Message = { role: 'assistant', textSurface: 'conversation', content: [
      { type: 'thinking', text: 'private thought', streaming: true },
      { type: 'text', text: '我先核对数值。', presentation: 'pending' },
      { type: 'tool_use', id: 'check', name: 'delegate_task', status: 'running' },
    ] };
    const live = buildAssistantTurnViewModel({ message, isStreaming: true, reasoningLevel });
    expect(live.answerContent).toEqual([]);
    expect(live.answer.started).toBe(false);
    expect(live.lifecycle.state).toBe('using_tool');
    expect(live.workLog.items).toContain(message.content[1]);
    const history = { ...message, textSurface: undefined, content: message.content.map((block) =>
      block.type === 'text' ? { ...block, presentation: 'narration' as const } : block) };
    expect(buildAssistantTurnViewModel({ message: history, personal: true, isStreaming: false, reasoningLevel }).answerContent)
      .toEqual([]);
  });

  it('holds a status row before the first event and yields its place to an immediate answer', () => {
    const empty = buildAssistantTurnViewModel({ message: { role: 'assistant', content: [] }, isStreaming: true, reasoningLevel: 'stream' });
    expect(empty.workLog.active).toBe(true);
    expect(empty.answer.showStreamingCursor).toBe(false);

    const answer = buildAssistantTurnViewModel({ message: { role: 'assistant', content: [{ type: 'text', text: 'Hello', presentation: 'answer' }] }, isStreaming: true, reasoningLevel: 'stream' });
    expect(answer.workLog.active).toBe(false);
    expect(answer.answer.showStreamingCursor).toBe(true);
  });
  it('keeps separate deliveries while deduplicating replayed tool calls', () => {
    const delivery = { version: 2, operation: 'updated', presentation: { kind: 'table', items: [], truncated: false } };
    const block = { type: 'tool_use' as const, id: 'query', name: 'xopc_use', status: 'done' as const, details: { delivery } };
    const view = buildAssistantTurnViewModel({ message: { role: 'assistant', content: [block, { ...block, id: 'other-query' }, block] },
      isStreaming: false, reasoningLevel: 'off' });
    expect(view.deliveries.map(item => item.key)).toEqual(['query', 'other-query']);
  });
  it('keeps a concise tool status visible when activity detail is off', () => {
    const message: Message = {
      role: 'assistant',
      content: [
        { type: 'thinking', text: 'private reasoning', streaming: true },
        {
          type: 'tool_use',
          id: 'tool-1',
          name: 'read_file',
          status: 'running',
        },
      ],
    };

    const view = buildAssistantTurnViewModel({
      message,
      isStreaming: true,
      reasoningLevel: 'off',
    });

    expect(view.workLog.items).toHaveLength(1);
    expect(view.workLog.items[0]?.type).toBe('tool_use');
    expect(view.lifecycle.state).toBe('using_tool');
  });

  it('preserves immediate text streaming in concise mode without opening a process drawer', () => {
    const view = buildAssistantTurnViewModel({ message: { role: 'assistant', content: [
      { type: 'text', text: 'A direct reply', segmentId: 'reply', presentation: 'pending' },
    ] }, isStreaming: true, reasoningLevel: 'off' });
    expect(view.answerContent).toHaveLength(1);
    expect(view.answer.showStreamingCursor).toBe(true);
    expect(view.workLog.compact).toBe(true);
    expect(view.workLog.expandedByDefault).toBe(false);
  });

  it('streams unclassified text in an independent answer region', () => {
    const message: Message = {
      role: 'assistant',
      content: [
        { type: 'text', text: '我先检查项目。', presentation: 'pending' },
      ],
    };

    const view = buildAssistantTurnViewModel({
      message,
      isStreaming: true,
      reasoningLevel: 'stream',
    });

    expect(view.answerContent).toEqual(message.content);
    expect(view.answer.started).toBe(true);
    expect(view.workLog.expandedByDefault).toBe(false);
    expect(view.workLog.items).toEqual([]);
  });

  it.each<{
    level: ReasoningLevel;
    expectedWorkLog: string[];
  }>([
    { level: 'off', expectedWorkLog: ['text:正在分析。', 'text:我先检查项目。', 'tool:read-1'] },
    {
      level: 'on',
      expectedWorkLog: [
        'thinking',
        'text:正在分析。',
        'text:我先检查项目。',
        'tool:read-1',
      ],
    },
    {
      level: 'stream',
      expectedWorkLog: [
        'thinking',
        'text:正在分析。',
        'text:我先检查项目。',
        'tool:read-1',
      ],
    },
  ])('partitions answer and work log for $level activity detail', ({ level, expectedWorkLog }) => {
    const message: Message = {
      role: 'assistant',
      content: [
        { type: 'thinking', text: 'private reasoning', streaming: false },
        { type: 'text', text: '正在分析。', presentation: 'pending' },
        { type: 'text', text: '我先检查项目。', presentation: 'narration' },
        { type: 'tool_use', id: 'read-1', name: 'read_file', status: 'done' },
        { type: 'text', text: '最终答案。', presentation: 'answer' },
      ],
    };

    const view = buildAssistantTurnViewModel({ message, isStreaming: false, reasoningLevel: level });
    const contentLabels = view.workLog.items.map((block) => {
      if (block.type === 'text') return `text:${block.text}`;
      if (block.type === 'tool_use') return `tool:${block.id}`;
      return block.type;
    });

    expect(contentLabels).toEqual(expectedWorkLog);
    expect(view.answerContent).toEqual([
      { type: 'text', text: '最终答案。', presentation: 'answer' },
    ]);
  });

  it.each<{
    level: ReasoningLevel;
    expectedTypes: string[];
    expanded: boolean;
  }>([
    { level: 'off', expectedTypes: ['tool_use'], expanded: false },
    { level: 'on', expectedTypes: ['thinking', 'tool_use'], expanded: true },
    { level: 'stream', expectedTypes: ['thinking', 'tool_use'], expanded: true },
  ])('applies the $level default expansion policy', ({ level, expectedTypes, expanded }) => {
    const message: Message = {
      role: 'assistant',
      content: [
        { type: 'thinking', text: 'working', streaming: true },
        { type: 'tool_use', id: 'read-1', name: 'read_file', status: 'running' },
      ],
    };

    const view = buildAssistantTurnViewModel({ message, isStreaming: true, reasoningLevel: level });

    expect(view.workLog.items.map((block) => block.type)).toEqual(expectedTypes);
    expect(view.workLog.expandedByDefault).toBe(expanded);
    expect(view.workLog.compact).toBe(level === 'off');
  });

  it('promotes the latest object delivery to the turn result surface', () => {
    const delivery = {
      version: 2,
      operation: 'updated',
      primary: {
        kind: 'note',
        id: 'note-1',
        title: 'Updated note',
        capabilities: ['open'],
      },
    } as const;
    const message: Message = {
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id: 'note-update',
          name: 'xopc_use',
          status: 'done',
          result: `Updated\nxopc-product-delivery:${encodeURIComponent(JSON.stringify(delivery))}`,
        },
        {
          type: 'tool_use',
          id: 'send-final',
          name: 'send_message',
          status: 'done',
          result: 'Message sent',
        },
      ],
    };

    const view = buildAssistantTurnViewModel({
      message,
      isStreaming: false,
      reasoningLevel: 'off',
    });

    expect(view.deliveries).toEqual([{ key: 'note-update', delivery }]);
  });

  it('does not promote a note delivery that only opens an existing note', () => {
    const delivery = {
      version: 2,
      operation: 'opened',
      primary: {
        kind: 'note',
        id: 'note-1',
        title: 'Existing note',
        capabilities: ['open'],
      },
    } as const;
    const message: Message = {
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id: 'note-open',
          name: 'xopc_use',
          status: 'done',
          result: `Opened\nxopc-product-delivery:${encodeURIComponent(JSON.stringify(delivery))}`,
        },
      ],
    };

    const view = buildAssistantTurnViewModel({
      message,
      isStreaming: false,
      reasoningLevel: 'off',
    });

    expect(view.deliveries).toEqual([]);
  });

  it('does not promote read-only delivery results', () => {
    const openedFile = {
      version: 2,
      operation: 'opened',
      primary: {
        kind: 'file',
        id: 'workspace.readme',
        title: 'README.md',
        capabilities: ['preview'],
      },
    } as const;
    const openedList = {
      version: 2,
      operation: 'opened',
      presentation: {
        kind: 'table',
        truncated: false,
        items: [{ kind: 'task', id: 'task-1', title: 'Existing task', capabilities: ['open'] }],
      },
    } as const;
    const message: Message = {
      role: 'assistant',
      content: [
        { type: 'tool_use', id: 'file-open', name: 'read_file', status: 'done', details: { delivery: openedFile } },
        { type: 'tool_use', id: 'task-list', name: 'xopc_use', status: 'done', details: { delivery: openedList } },
      ],
    };

    const view = buildAssistantTurnViewModel({ message, isStreaming: false, reasoningLevel: 'off' });

    expect(view.deliveries).toEqual([]);
  });
});
