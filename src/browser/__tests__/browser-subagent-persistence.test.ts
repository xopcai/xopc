import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { InMemoryTranscriptRuntime } from '../../agent/embedded/transcript-runtime.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { BrowserSubagentRegistry } from '../subagent-registry.js';

describe('BrowserSubagentRegistry SQLite persistence', () => {
  let stateDir: string;

  beforeEach(() => {
    resetXopcDatabaseSingletonForTest();
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-browser-subagent-db-'));
    openXopcDatabase({ stateDir });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('persists folded checkpoints to SQLite and hydrates after memory eviction / restart', async () => {
    let now = 10_000;
    const registry = new BrowserSubagentRegistry({
      maxEntries: 2,
      ttlMs: 30_000,
      durableTtlMs: 3_600_000,
      now: () => now,
      persistToSqlite: true,
    });

    const rt = new InMemoryTranscriptRuntime({ runtimeId: 'child-durable-1', cwd: stateDir });
    const messages: AgentMessage[] = [
      { role: 'user', content: 'Log in and check invoice #42', timestamp: now },
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'tc-1', name: 'browser_use', arguments: { action: 'observe' } }],
        timestamp: now + 1,
      } as AgentMessage,
      {
        role: 'toolResult',
        toolCallId: 'tc-1',
        toolName: 'browser_use',
        isError: false,
        timestamp: now + 2,
        content: [
          {
            type: 'text',
            text: [
              'Session: bs-42',
              'Tab: tab-1',
              'Revision: 1',
              '<untrusted_page_observation>',
              'URL: https://portal.example/login',
              'Title: Sign in',
              'Interactive elements:',
              '- [e1] textbox "Email"',
              '</untrusted_page_observation>',
            ].join('\n'),
          },
          { type: 'image', data: 'iVBORw0KGgoAAAANSUhEUg==', mimeType: 'image/jpeg' },
        ],
      } as AgentMessage,
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Paused on login page for user takeover.' }],
        timestamp: now + 3,
      } as AgentMessage,
    ];

    registry.save({
      resumeId: 'child-durable-1',
      parentConversationId: 'parent-conv-1',
      browserTarget: 'builtin',
      workspace: stateDir,
      transcriptRuntime: rt,
      browserSessionId: 'bs-42',
      lastUrl: 'https://portal.example/login',
      summary: 'Waiting for user to complete SSO login.',
      messages,
    });

    // Simulate Gateway restart: create a brand-new empty registry instance backed by the same SQLite DB.
    now += 60_000; // past 30s in-memory TTL, well within 1h durable TTL
    const restartedRegistry = new BrowserSubagentRegistry({
      maxEntries: 2,
      ttlMs: 30_000,
      durableTtlMs: 3_600_000,
      now: () => now,
      persistToSqlite: true,
    });

    // Cross-conversation access remains blocked after restart.
    expect(restartedRegistry.get('child-durable-1', 'other-parent')).toBeUndefined();

    const restored = restartedRegistry.get('child-durable-1', 'parent-conv-1');
    expect(restored).toBeDefined();
    expect(restored?.browserSessionId).toBe('bs-42');
    expect(restored?.browserTarget).toBe('builtin');
    expect(restored?.lastUrl).toBe('https://portal.example/login');
    expect(restored?.summary).toBe('Waiting for user to complete SSO login.');

    const hydratedMessages = await restored!.transcriptRuntime.loadMessages();
    expect(hydratedMessages.length).toBeGreaterThanOrEqual(3);
    const serialized = JSON.stringify(hydratedMessages);
    expect(serialized).toContain('portal.example/login');
    expect(serialized).not.toContain('iVBORw0KGgoAAAANSUhEUg==');
    expect(serialized).toContain('Screenshot omitted in persisted checkpoint');

    // Delete removes from both memory and SQLite.
    expect(restartedRegistry.delete('child-durable-1')).toBe(true);
    const thirdRegistry = new BrowserSubagentRegistry({
      maxEntries: 2,
      ttlMs: 30_000,
      durableTtlMs: 3_600_000,
      now: () => now,
      persistToSqlite: true,
    });
    expect(thirdRegistry.get('child-durable-1', 'parent-conv-1')).toBeUndefined();
  });

  it('expires durable SQLite entries once durableTtlMs elapses', () => {
    let now = 10_000;
    const registry = new BrowserSubagentRegistry({
      maxEntries: 4,
      ttlMs: 5_000,
      durableTtlMs: 20_000,
      now: () => now,
      persistToSqlite: true,
    });

    const rt = new InMemoryTranscriptRuntime({ runtimeId: 'child-exp', cwd: stateDir });
    registry.save({
      resumeId: 'child-exp',
      parentConversationId: 'parent-exp',
      workspace: stateDir,
      transcriptRuntime: rt,
      browserSessionId: 'bs-exp',
    });

    now += 25_000;
    const restarted = new BrowserSubagentRegistry({
      maxEntries: 4,
      ttlMs: 5_000,
      durableTtlMs: 20_000,
      now: () => now,
      persistToSqlite: true,
    });
    expect(restarted.get('child-exp', 'parent-exp')).toBeUndefined();
  });
});
