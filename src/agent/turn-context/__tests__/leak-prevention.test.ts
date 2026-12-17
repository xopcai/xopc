import { describe, expect, it, vi } from 'vitest';

import { ChatStreamMapper } from '../../../gateway/chat-stream/mapper.js';
import { messagesToClientHistory, transcriptRowsToClientHistory } from '../../../session/client-history.js';
import { compactHistory } from '../../../session/compact-history.js';
import { StreamManager } from '../../messaging/stream-manager.js';
import { OutboundCoordinator } from '../../messaging/outbound-coordinator.js';

describe('end-to-end client leak prevention for <turn_context> and internal blocks', () => {
  it('filters leaked <turn_context> across streaming assistant deltas in ChatStreamMapper', () => {
    const mapper = new ChatStreamMapper({
      runId: 'run-leak-1',
      conversationId: 'conv-1',
      channel: 'webchat',
      textSurface: 'conversation',
    });

    const leaked = '<turn_context>\nYour human sent this message from Slack.\n</turn_context>\n\nHere is your answer.';
    const emitted: string[] = [];

    mapper.map({ type: 'message_start', message: { role: 'assistant', content: [] } });
    for (let i = 0; i < leaked.length; i += 4) {
      const chunk = leaked.slice(i, i + 4);
      const events = mapper.map({
        type: 'message_update',
        message: { role: 'assistant', content: [{ type: 'text', text: leaked.slice(0, i + 4) }] },
        assistantMessageEvent: { type: 'text_delta', delta: chunk },
      });
      for (const evt of events) {
        if (evt.type === 'assistant_delta') {
          emitted.push(String(evt.payload.delta));
        }
      }
    }
    const endEvents = mapper.map({
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: leaked }] },
    });
    for (const evt of endEvents) {
      if (evt.type === 'assistant_delta') {
        emitted.push(String(evt.payload.delta));
      }
    }

    const combined = emitted.join('').trim();
    expect(combined).toBe('Here is your answer.');
    expect(combined).not.toContain('turn_context');
    expect(combined).not.toContain('Slack');
  });

  it('scrubs leaked <turn_context> from both user and assistant persisted history APIs', () => {
    const messages = [
      {
        role: 'user' as const,
        content: 'Check my flights\n\n<turn_context>\nIt is Sunday.\n</turn_context>',
        timestamp: 1000,
      },
      {
        role: 'assistant' as const,
        content: '<turn_context>\nInternal facts\n</turn_context>\nYour flight is on time.',
        timestamp: 2000,
      },
    ];

    const fromTranscript = messagesToClientHistory(messages);
    expect(fromTranscript[0]!.content).toBe('Check my flights');
    expect(fromTranscript[1]!.content).toBe('Your flight is on time.');

    const fromRows = transcriptRowsToClientHistory([
      {
        role: 'user',
        content: [{ type: 'text', text: 'Check my flights\n\n<turn_context>\nIt is Sunday.\n</turn_context>' }],
        timestamp: 1000,
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: '<runtime_context>\nsecret\n</runtime_context>\nYour flight is on time.' }],
        timestamp: 2000,
      },
    ] as never);

    expect(fromRows[0]!.content).toBe('Check my flights');
    expect(fromRows[1]!.content).toBe('Your flight is on time.');
    expect(JSON.stringify(fromRows[1]!.rawContent)).not.toContain('runtime_context');

    const compacted = compactHistory(fromRows, true);
    expect(compacted[1]!.content).toBe('Your flight is on time.');
  });

  it('sanitizes streamed channel drafts in StreamManager and final replies in OutboundCoordinator', async () => {
    const streamUpdates: string[] = [];
    const streamManager = new StreamManager();
    streamManager.setHandle({
      update: (text) => streamUpdates.push(text),
      end: async () => {},
      abort: async () => {},
      messageId: () => 1,
    });
    streamManager.update('<turn_context>\nLeaked\n</turn_context>\nDraft reply');
    expect(streamUpdates).toEqual(['Draft reply']);

    const publishOutbound = vi.fn(async () => {});
    const coordinator = new OutboundCoordinator({
      bus: { publishOutbound } as never,
      hookHandler: {
        runMessageSending: vi.fn(async (_to, content) => ({ send: true, content })),
        runMessageSent: vi.fn(async () => {}),
        triggerWithConversationId: vi.fn(async () => {}),
      } as never,
      streamManager: new StreamManager(),
      getLastAssistantPlainText: () => '<turn_context>\nSecret\n</turn_context>\nFinal reply',
      reviewTaskTurn: vi.fn(async () => {}),
    });

    await coordinator.sendFinalResponse(
      { channel: 'telegram', chat_id: 'chat-1', sender_id: 'u1', content: 'hi', timestamp: Date.now() } as never,
      { conversationId: 'conv-1', channel: 'telegram', chatId: 'chat-1', senderId: 'u1', isGroup: false } as never,
    );

    expect(publishOutbound).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'Final reply' }),
      expect.anything(),
    );
  });
});
