import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  FALLBACK_MAX_TOTAL_CHARS,
  FALLBACK_MAX_TURNS,
  readSuggestionSnapshot,
} from '../snapshot.js';
import {
  appendTranscriptEntry,
  claimNextSessionInput,
  closeXopcDatabase,
  ensureSessionRecord,
  finishSessionInputRun,
  getCurrentTranscriptId,
  insertSessionInput,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../storage/sqlite/index.js';

describe('readSuggestionSnapshot', () => {
  let dir: string;
  const origin = { type: 'endpoint' as const, endpointId: 'test-endpoint' };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-next-turn-snapshot-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads recent native turns intact without synthetic omission markers and extracts lastModelRef', () => {
    const conversationId = randomUUID();
    ensureSessionRecord(conversationId, '', { agentId: 'main', sessionType: 'chat' });
    const transcriptId = getCurrentTranscriptId(conversationId)!;

    let lastRunId = '';
    for (let i = 1; i <= 5; i += 1) {
      const runId = randomUUID();
      lastRunId = runId;
      insertSessionInput({
        conversationId,
        id: randomUUID(),
        clientMessageId: randomUUID(),
        expectedTranscriptId: transcriptId,
        requestedDelivery: 'next',
        effectiveDelivery: 'next',
        status: 'queued',
        content: `Question ${i}`,
        origin,
      });
      claimNextSessionInput(conversationId, runId);
      appendTranscriptEntry(conversationId, { role: 'user', content: `Question ${i}`, timestamp: i * 2 - 1 });
      appendTranscriptEntry(conversationId, {
        role: 'assistant',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        content: [{ type: 'text', text: `Answer ${i} with full details.` }],
        stopReason: 'stop',
        timestamp: i * 2,
      } as never);
      finishSessionInputRun(conversationId, runId, 'completed');
    }

    const snapshot = readSuggestionSnapshot(conversationId);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.sourceRunId).toBe(lastRunId);
    expect(snapshot!.lastModelRef).toBe('anthropic/claude-sonnet-4-5');
    expect(snapshot!.messages).toHaveLength(10);
    expect(snapshot!.messages[0]).toEqual({ role: 'user', text: 'Question 1' });
    expect(snapshot!.messages.at(-1)).toEqual({ role: 'assistant', text: 'Answer 5 with full details.' });
    expect(snapshot!.messages.every(m => !m.text.includes('[... system preview omitted'))).toBe(true);
  });

  it('drops oldest turns when exceeding the fallback char budget while preserving the latest turn', () => {
    const conversationId = randomUUID();
    ensureSessionRecord(conversationId, '', { agentId: 'main', sessionType: 'chat' });
    const transcriptId = getCurrentTranscriptId(conversationId)!;

    const longBody = 'Detailed implementation context for this turn. '.repeat(140);
    for (let i = 1; i <= FALLBACK_MAX_TURNS + 2; i += 1) {
      const runId = randomUUID();
      insertSessionInput({
        conversationId,
        id: randomUUID(),
        clientMessageId: randomUUID(),
        expectedTranscriptId: transcriptId,
        requestedDelivery: 'next',
        effectiveDelivery: 'next',
        status: 'queued',
        content: `Turn ${i}`,
        origin,
      });
      claimNextSessionInput(conversationId, runId);
      appendTranscriptEntry(conversationId, { role: 'user', content: `Turn ${i}`, timestamp: i * 2 - 1 });
      appendTranscriptEntry(conversationId, {
        role: 'assistant',
        content: [{ type: 'text', text: `Reply ${i}: ${longBody}` }],
        stopReason: 'stop',
        timestamp: i * 2,
      } as never);
      finishSessionInputRun(conversationId, runId, 'completed');
    }

    const snapshot = readSuggestionSnapshot(conversationId);
    expect(snapshot).not.toBeNull();
    const totalChars = snapshot!.messages.reduce((sum, m) => sum + m.text.length, 0);
    expect(totalChars).toBeLessThanOrEqual(FALLBACK_MAX_TOTAL_CHARS);
    expect(snapshot!.messages.at(-2)?.text).toBe(`Turn ${FALLBACK_MAX_TURNS + 2}`);
    expect(snapshot!.messages.at(-1)?.text).toContain(`Reply ${FALLBACK_MAX_TURNS + 2}:`);
    expect(snapshot!.messages.length).toBeLessThan((FALLBACK_MAX_TURNS + 2) * 2);
  });

  it('prefers xopc.model-selection custom entry matching sourceRunId for lastModelRef', () => {
    const conversationId = randomUUID();
    ensureSessionRecord(conversationId, '', { agentId: 'main', sessionType: 'chat' });
    const transcriptId = getCurrentTranscriptId(conversationId)!;
    const runId = randomUUID();

    insertSessionInput({
      conversationId,
      id: randomUUID(),
      clientMessageId: randomUUID(),
      expectedTranscriptId: transcriptId,
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: '帮我重构一下',
      origin,
    });
    claimNextSessionInput(conversationId, runId);
    appendTranscriptEntry(conversationId, { role: 'user', content: '帮我重构一下', timestamp: 1 });
    appendTranscriptEntry(conversationId, {
      role: 'assistant',
      content: [{ type: 'text', text: '已经给出重构计划。' }],
      stopReason: 'stop',
      timestamp: 2,
    } as never);
    appendTranscriptEntry(conversationId, {
      role: 'custom',
      customType: 'xopc.model-selection',
      data: { runId, model: 'openai/gpt-5.4', thinkingLevel: 'high' },
      timestamp: 3,
    } as never);
    finishSessionInputRun(conversationId, runId, 'completed');

    const snapshot = readSuggestionSnapshot(conversationId);
    expect(snapshot?.lastModelRef).toBe('openai/gpt-5.4');
  });
});
