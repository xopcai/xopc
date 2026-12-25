import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  closeXopcDatabase,
  openXopcDatabase,
} from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { appendTranscriptEntry, loadTranscriptRowsForSession } from '../../storage/sqlite/transcript-repository.js';
import { insertSessionInput, getSessionInputState } from '../../storage/sqlite/session-input-repository.js';
import { resolveReplyToInTranscript } from '../reply-to-resolver.js';
import { buildSessionContextForLlm } from '../session-context-for-llm.js';
import { transcriptRowsToClientHistory } from '../client-history.js';
import { compactHistory } from '../compact-history.js';

describe('reply-to resolver and transcript pipeline', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-reply-to-'));
    openXopcDatabase(join(dir, 'xopc.db'));
  });

  afterEach(() => {
    closeXopcDatabase();
    rmSync(dir, { recursive: true, force: true });
  });

  it('resolves assistant and user messages by entryId or clientMessageId and preserves clean display vs LLM projection', () => {
    const conv = createConversation({
      agentId: 'default',
      sourceChannel: 'webchat',
      sourceChatId: 'chat-1',
    });

    const userRow = appendTranscriptEntry(conv.key, {
      role: 'user',
      content: 'Find a good sushi restaurant in Tokyo',
      timestamp: 1000,
      turnId: 'run-1',
      metadata: { clientMessageId: 'cm-user-1' },
    } as never);

    const assistantRow = appendTranscriptEntry(conv.key, {
      role: 'assistant',
      content: [{ type: 'text', text: 'Whenever you want to look up or book a restaurant on Tabelog — just say the word!' }],
      timestamp: 2000,
      turnId: 'run-1',
      api: 'test',
      provider: 'test',
      model: 'test',
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop',
    } as never);

    const resolvedAssistant = resolveReplyToInTranscript(conv.key, { messageId: assistantRow.entry_id });
    expect(resolvedAssistant).toMatchObject({
      messageId: assistantRow.entry_id,
      role: 'assistant',
      preview: 'Whenever you want to look up or book a restaurant on Tabelog — just say the word!',
    });
    expect(resolvedAssistant?.excerpt).toContain('Tabelog');

    const resolvedUserByClientId = resolveReplyToInTranscript(conv.key, { clientMessageId: 'cm-user-1' });
    expect(resolvedUserByClientId).toMatchObject({
      messageId: userRow.entry_id,
      role: 'user',
      preview: 'Find a good sushi restaurant in Tokyo',
    });

    // Persisting a queued input with replyTo stores full snapshot and strips excerpt in input-state view
    insertSessionInput({
      id: 'inp-2',
      conversationId: conv.key,
      clientMessageId: 'cm-user-2',
      expectedTranscriptId: conv.transcriptId,
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: 'Yes, book Sukiyabashi Jiro',
      replyTo: resolvedAssistant!,
      origin: { type: 'system', source: 'cli' },
    });
    const state = getSessionInputState(conv.key);
    expect(state.inputs[0]?.replyTo).toEqual({
      messageId: assistantRow.entry_id,
      role: 'assistant',
      preview: 'Whenever you want to look up or book a restaurant on Tabelog — just say the word!',
    });
    expect(state.inputs[0]?.replyTo && 'excerpt' in state.inputs[0].replyTo).toBe(false);

    // Persisting the user reply keeps content clean while LLM context injects <quoted_message>
    appendTranscriptEntry(conv.key, {
      role: 'user',
      content: 'Yes, book Sukiyabashi Jiro',
      timestamp: 3000,
      turnId: 'run-2',
      metadata: {
        clientMessageId: 'cm-user-2',
        replyTo: resolvedAssistant!,
      },
    } as never);

    const rows = loadTranscriptRowsForSession(conv.key);
    const history = transcriptRowsToClientHistory(rows);
    const replyMsg = history.find((m) => m.metadata?.clientMessageId === 'cm-user-2');
    expect(replyMsg?.content).toBe('Yes, book Sukiyabashi Jiro');
    expect(replyMsg?.metadata?.replyTo).toEqual({
      messageId: assistantRow.entry_id,
      role: 'assistant',
      preview: 'Whenever you want to look up or book a restaurant on Tabelog — just say the word!',
    });

    const compact = compactHistory(history);
    const compactAssistant = compact.find((m) => m.role === 'assistant');
    expect(compactAssistant?.transcriptEntryId).toBe(assistantRow.entry_id);

    const llmMessages = buildSessionContextForLlm(rows);
    const lastLlmUser = llmMessages[llmMessages.length - 1] as { role: string; content: string };
    expect(lastLlmUser.role).toBe('user');
    expect(lastLlmUser.content).toContain(`<quoted_message role="assistant" id="${assistantRow.entry_id}">`);
    expect(lastLlmUser.content).toContain('Tabelog');
    expect(lastLlmUser.content).toContain('Yes, book Sukiyabashi Jiro');
  });
});
