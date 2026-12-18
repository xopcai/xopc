import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  beginToolExecutionJournal,
  closeXopcDatabase,
  openXopcDatabase,
  settleToolExecutionJournal,
} from '../../storage/sqlite/index.js';
import { formatForegroundActionsSection } from '../task-context-assembler.js';
import {
  classifyForegroundAction,
  collectForegroundActionsForRun,
} from '../task-handoff.js';

describe('TaskHandoff foregroundActions', () => {
  beforeEach(() => {
    openXopcDatabase(':memory:');
  });

  afterEach(() => {
    closeXopcDatabase();
  });

  it('classifies completed foreground tool calls into reusable_fact, unverified_lead, and in_flight_do_not_duplicate', () => {
    beginToolExecutionJournal({
      conversationId: 'conv-personal',
      transcriptId: 'tr-1',
      runId: 'run-fg-1',
      toolCallId: 'tc-1',
      toolName: 'read_file',
      args: { path: 'docs/plan.md' },
      sideEffectLevel: 'read_only',
    });
    settleToolExecutionJournal({
      conversationId: 'conv-personal',
      transcriptId: 'tr-1',
      toolCallId: 'tc-1',
      status: 'completed',
      result: [{ type: 'text', text: '# Q1 Plan\nTarget: 20%' }],
    });

    beginToolExecutionJournal({
      conversationId: 'conv-personal',
      transcriptId: 'tr-1',
      runId: 'run-fg-1',
      toolCallId: 'tc-2',
      toolName: 'web_search',
      args: { query: 'competitor pricing 2026' },
      sideEffectLevel: 'read_only',
    });
    settleToolExecutionJournal({
      conversationId: 'conv-personal',
      transcriptId: 'tr-1',
      toolCallId: 'tc-2',
      status: 'completed',
      result: [{ type: 'text', text: 'Found 3 snippets about pricing.' }],
    });

    beginToolExecutionJournal({
      conversationId: 'conv-personal',
      transcriptId: 'tr-1',
      runId: 'run-fg-1',
      toolCallId: 'tc-3',
      toolName: 'write_file',
      args: { path: 'notes/draft.md' },
      sideEffectLevel: 'reconcilable',
    });
    settleToolExecutionJournal({
      conversationId: 'conv-personal',
      transcriptId: 'tr-1',
      toolCallId: 'tc-3',
      status: 'completed',
      result: [{ type: 'text', text: 'Wrote 128 bytes.' }],
    });

    // delegate_task and failed calls should be skipped.
    beginToolExecutionJournal({
      conversationId: 'conv-personal',
      transcriptId: 'tr-1',
      runId: 'run-fg-1',
      toolCallId: 'tc-4',
      toolName: 'delegate_task',
      args: { command: 'submit', objective: 'Finish report' },
      sideEffectLevel: 'irreversible',
    });
    settleToolExecutionJournal({
      conversationId: 'conv-personal',
      transcriptId: 'tr-1',
      toolCallId: 'tc-4',
      status: 'completed',
      result: [{ type: 'text', text: '{"ok":true}' }],
    });

    beginToolExecutionJournal({
      conversationId: 'conv-personal',
      transcriptId: 'tr-1',
      runId: 'run-fg-1',
      toolCallId: 'tc-5',
      toolName: 'web_fetch',
      args: { url: 'https://example.com' },
      sideEffectLevel: 'read_only',
    });
    settleToolExecutionJournal({
      conversationId: 'conv-personal',
      transcriptId: 'tr-1',
      toolCallId: 'tc-5',
      status: 'failed',
      error: '503',
    });

    const actions = collectForegroundActionsForRun('run-fg-1', 'conv-personal');
    expect(actions).toHaveLength(3);
    expect(actions.map((item) => [item.toolName, item.disposition])).toEqual([
      ['read_file', 'reusable_fact'],
      ['web_search', 'unverified_lead'],
      ['write_file', 'in_flight_do_not_duplicate'],
    ]);
    expect(actions[0]?.sourceRefs).toEqual(['docs/plan.md']);
    expect(actions[1]?.sourceRefs).toEqual(['competitor pricing 2026']);

    const rendered = formatForegroundActionsSection(actions);
    expect(rendered).toContain('[reusable_fact');
    expect(rendered).toContain('docs/plan.md');
    expect(rendered).toContain('[unverified_lead');
    expect(rendered).toContain('MUST verify independently');
    expect(rendered).toContain('[in_flight_do_not_duplicate');
    expect(rendered).toContain('DO NOT repeat');
  });

  it('truncates long summaries to <= 400 characters', () => {
    const record = classifyForegroundAction({
      id: 'j-1',
      conversationId: 'c-1',
      transcriptId: 't-1',
      runId: 'r-1',
      toolCallId: 'tc-1',
      toolName: 'read_file',
      argsHash: 'h',
      args: { path: 'big.txt' },
      sideEffectLevel: 'read_only',
      idempotencyKey: 'k',
      status: 'completed',
      result: 'x'.repeat(1000),
      createdAtMs: 1,
      updatedAtMs: 2,
    });
    expect(record).toBeDefined();
    expect(record!.summary.length).toBeLessThanOrEqual(400);
    expect(record!.summary.endsWith('…')).toBe(true);
  });

  it('redacts secrets, skips privileged tools, and distinguishes browser read vs mutating actions', () => {
    const secretFile = classifyForegroundAction({
      id: 'j-env',
      conversationId: 'c-1',
      transcriptId: 't-1',
      runId: 'r-1',
      toolCallId: 'tc-env',
      toolName: 'read_file',
      argsHash: 'h',
      args: { path: '/repo/.env.production' },
      sideEffectLevel: 'read_only',
      idempotencyKey: 'k',
      status: 'completed',
      result: 'OPENAI_API_KEY=sk-1234567890abcdef1234',
      createdAtMs: 1,
      updatedAtMs: 2,
    });
    expect(secretFile?.summary).toContain('[sensitive file contents omitted]');
    expect(secretFile?.summary).not.toContain('sk-1234567890');

    const bearerOut = classifyForegroundAction({
      id: 'j-web',
      conversationId: 'c-1',
      transcriptId: 't-1',
      runId: 'r-1',
      toolCallId: 'tc-web',
      toolName: 'web_fetch',
      argsHash: 'h',
      args: { url: 'https://example.com' },
      sideEffectLevel: 'read_only',
      idempotencyKey: 'k',
      status: 'completed',
      result: 'Header: Bearer supersecrettoken123456',
      createdAtMs: 1,
      updatedAtMs: 2,
    });
    expect(bearerOut?.summary).toContain('[REDACTED]');
    expect(bearerOut?.summary).not.toContain('supersecrettoken123456');

    expect(classifyForegroundAction({
      id: 'j-priv',
      conversationId: 'c-1',
      transcriptId: 't-1',
      runId: 'r-1',
      toolCallId: 'tc-priv',
      toolName: 'request_secret',
      argsHash: 'h',
      args: {},
      sideEffectLevel: 'irreversible',
      idempotencyKey: 'k',
      status: 'completed',
      result: 'ok',
      createdAtMs: 1,
      updatedAtMs: 2,
    })).toBeUndefined();

    const browserRead = classifyForegroundAction({
      id: 'j-br-read',
      conversationId: 'c-1',
      transcriptId: 't-1',
      runId: 'r-1',
      toolCallId: 'tc-br-1',
      toolName: 'browser_use',
      argsHash: 'h',
      args: { action: 'observe', url: 'https://example.com' },
      sideEffectLevel: 'irreversible',
      idempotencyKey: 'k',
      status: 'completed',
      result: 'Observed pricing page',
      createdAtMs: 1,
      updatedAtMs: 2,
    });
    expect(browserRead?.disposition).toBe('unverified_lead');

    const browserClick = classifyForegroundAction({
      id: 'j-br-click',
      conversationId: 'c-1',
      transcriptId: 't-1',
      runId: 'r-1',
      toolCallId: 'tc-br-2',
      toolName: 'browser_use',
      argsHash: 'h',
      args: { action: 'click', url: 'https://example.com/submit' },
      sideEffectLevel: 'irreversible',
      idempotencyKey: 'k',
      status: 'completed',
      result: 'Submitted form',
      createdAtMs: 1,
      updatedAtMs: 2,
    });
    expect(browserClick?.disposition).toBe('in_flight_do_not_duplicate');
  });
});
