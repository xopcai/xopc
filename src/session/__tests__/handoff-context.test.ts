import { calculateContextTokens } from '@earendil-works/pi-coding-agent';
import { describe, expect, it } from 'vitest';

import type { TranscriptSourceEntry } from '../../storage/sqlite/transcript-repository.js';
import {
  buildPortableSessionHandoff,
  selectPortableHandoffItems,
  type PortableHandoffItem,
} from '../handoff-context.js';
import { buildSessionContextForLlm } from '../session-context-for-llm.js';

function makeEntry(
  seq: number,
  row: TranscriptSourceEntry['row'],
  entryId = `entry-${seq}`,
): TranscriptSourceEntry {
  return {
    entryId,
    seq,
    createdAt: 1_700_000_000_000 + seq * 1000,
    row,
  };
}

describe('handoff-context', () => {
  it('returns null when source session has no visible user/assistant turns', () => {
    const result = buildPortableSessionHandoff({
      sourceConversationId: 'conv-src',
      sourceTranscriptId: 'tx-src',
      sourceAgentId: 'main',
      targetConversationId: 'conv-dst',
      targetAgentId: 'codex',
      entries: [
        makeEntry(1, { kind: 'context', text: 'internal note' }),
      ],
    });
    expect(result).toBeNull();
  });

  it('scrubs foreign toolCall blocks into portable text summaries and feeds buildSessionContextForLlm cleanly', () => {
    const handoff = buildPortableSessionHandoff({
      sourceConversationId: 'conv-src',
      sourceTranscriptId: 'tx-src',
      sourceSessionName: 'Auth Refactor',
      sourceAgentId: 'main',
      sourceAgentName: 'Smart Assistant',
      targetConversationId: 'conv-dst',
      targetAgentId: 'codex',
      targetAgentName: 'Codex',
      entries: [
        makeEntry(1, {
          role: 'user',
          content: [{ type: 'text', text: 'Inspect auth middleware and plan the refactor.' }],
          timestamp: 1_700_000_001_000,
        }),
        makeEntry(2, {
          role: 'assistant',
          content: [
            { type: 'text', text: 'I inspected gateway-principal.ts and found two call sites.' },
            { type: 'toolCall', id: 'tc-1', name: 'read_file', arguments: { path: 'src/auth.ts' } },
          ],
          timestamp: 1_700_000_002_000,
        } as unknown as TranscriptSourceEntry['row']),
        makeEntry(3, {
          role: 'toolResult',
          toolCallId: 'tc-1',
          toolName: 'read_file',
          content: [{ type: 'text', text: 'raw tool result payload' }],
          timestamp: 1_700_000_003_000,
        } as unknown as TranscriptSourceEntry['row']),
      ],
    });

    expect(handoff).not.toBeNull();
    expect(handoff!.stats.selectedCount).toBe(2);
    expect(handoff!.stats.omittedCount).toBe(0);
    expect(handoff!.stats.contextPreview).toBe('Inspect auth middleware and plan the refactor.');
    expect(handoff!.externalPromptBlock).toContain('<conversation_handoff>');
    expect(handoff!.externalPromptBlock).toContain('Auth Refactor');
    expect(handoff!.externalPromptBlock).toContain('[Executed tools: read_file]');
    expect(handoff!.externalPromptBlock).not.toContain('raw tool result payload');

    const llmContext = buildSessionContextForLlm([
      handoff!.originEntry,
      handoff!.incomingContextEntry,
      {
        role: 'user',
        content: [{ type: 'text', text: 'Now implement the changes.' }],
        timestamp: 1_700_000_010_000,
      } as TranscriptSourceEntry['row'],
    ]);

    expect(llmContext.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    const serialized = JSON.stringify(llmContext);
    expect(serialized).not.toContain('"type":"toolCall"');
    const ackMessage = llmContext[1] as {
      role: 'assistant';
      usage: Parameters<typeof calculateContextTokens>[0];
      stopReason: string;
    };
    expect(ackMessage.stopReason).toBe('stop');
    expect(calculateContextTokens(ackMessage.usage)).toBe(0);
    expect(ackMessage.usage.cost.total).toBe(0);
  });

  it('preserves first user, latest user, and latest assistant turns intact while omitting older middle turns under budget', () => {
    const items: PortableHandoffItem[] = [
      { entryId: 'e-first-user', role: 'user', text: 'Original goal: migrate API to v2', estimatedTokens: 120, truncated: false },
      { entryId: 'e-mid-1', role: 'assistant', text: 'x'.repeat(1200), estimatedTokens: 300, truncated: false },
      { entryId: 'e-mid-2', role: 'user', text: 'y'.repeat(1200), estimatedTokens: 300, truncated: false },
      { entryId: 'e-mid-3', role: 'assistant', text: 'Recent progress step 3', estimatedTokens: 120, truncated: false },
      { entryId: 'e-last-user', role: 'user', text: 'Latest constraint: keep backward compatibility', estimatedTokens: 120, truncated: false },
      { entryId: 'e-last-assistant', role: 'assistant', text: 'Ready to update routes next.', estimatedTokens: 120, truncated: false },
    ];

    const selection = selectPortableHandoffItems(items, { maxTokens: 520 });
    expect(selection.selected.map((i) => i.entryId)).toEqual([
      'e-first-user',
      'e-mid-3',
      'e-last-user',
      'e-last-assistant',
    ]);
    expect(selection.omittedCount).toBe(2);
    expect(selection.omittedEntryIds).toEqual(['e-mid-1', 'e-mid-2']);
  });

  it('preserves transitive context across chained handoffs (A -> B -> C)', () => {
    const firstHandoff = buildPortableSessionHandoff({
      sourceConversationId: 'conv-a',
      sourceTranscriptId: 'tx-a',
      sourceAgentId: 'main',
      targetConversationId: 'conv-b',
      targetAgentId: 'researcher',
      entries: [
        makeEntry(1, {
          role: 'user',
          content: [{ type: 'text', text: 'Design a zero-migration handoff protocol.' }],
        }),
      ],
    })!;

    const secondHandoff = buildPortableSessionHandoff({
      sourceConversationId: 'conv-b',
      sourceTranscriptId: 'tx-b',
      sourceAgentId: 'researcher',
      targetConversationId: 'conv-c',
      targetAgentId: 'codex',
      entries: [
        makeEntry(1, firstHandoff.originEntry, 'origin-b'),
        makeEntry(2, firstHandoff.incomingContextEntry, 'ctx-b'),
        makeEntry(3, {
          role: 'user',
          content: [{ type: 'text', text: 'Refine the token budget selection.' }],
        }, 'u-b-1'),
      ],
    });

    expect(secondHandoff).not.toBeNull();
    expect(secondHandoff!.externalPromptBlock).toContain('Design a zero-migration handoff protocol.');
    expect(secondHandoff!.externalPromptBlock).toContain('Refine the token budget selection.');
  });
});
