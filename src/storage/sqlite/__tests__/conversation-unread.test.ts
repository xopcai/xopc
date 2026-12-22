import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { serve } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestDatabase } from '../../../../test/sqlite-fixture.js';
import { AgentCatalogRepository } from '../../../agent-catalog/repository.js';
import { ConfigSchema } from '../../../config/schema.js';
import { createHonoApp } from '../../../gateway/hono/app.js';
import type { GatewayService } from '../../../gateway/service.js';
import { assistantAgentId, assistantConversationId } from '../../../assistant/repository.js';
import { createConversation } from '../conversation-repository.js';
import {
  buildConversationUnreadEventPayload,
  markAllOrdinaryConversationsRead,
  readConversationLastMessagePreviewMap,
  readConversationUnreadMap,
  readConversationUnreadSnapshot,
  readConversationUnreadSummary,
  updateConversationReadCursor,
} from '../conversation-unread-repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../index.js';
import { resetSessionRecord } from '../session-repository.js';
import { appendTranscriptEntry } from '../transcript-repository.js';
import { getSqliteDatabase } from '../transaction.js';

let directory: string;
const adaId = assistantConversationId('local-owner');

function appendAssistant(conversationId: string, text = 'Hello', opts?: { stopReason?: string; hidden?: boolean }) {
  return appendTranscriptEntry(conversationId, {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'openai-responses',
    provider: 'openai',
    model: 'test',
    usage: {
      input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: opts?.stopReason ?? 'stop',
    ...(opts?.hidden ? { metadata: { hiddenFromClient: true } } : {}),
    timestamp: Date.now(),
  } as never);
}

function appendAssistantMedia(conversationId: string) {
  return appendTranscriptEntry(conversationId, {
    role: 'assistant',
    content: [{ type: 'image', url: 'https://example.com/a.png' }],
    api: 'openai-responses',
    provider: 'openai',
    model: 'test',
    usage: {
      input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
  } as never);
}

function appendUser(conversationId: string, text = 'Hi', hidden = false) {
  return appendTranscriptEntry(conversationId, {
    role: 'user',
    content: [{ type: 'text', text }],
    ...(hidden ? { metadata: { hiddenFromClient: true } } : {}),
    timestamp: Date.now(),
  } as never);
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'conv-unread-'));
  resetXopcDatabaseSingletonForTest();
  seedTestDatabase(join(directory, 'xopc.db'));
  openXopcDatabase({ path: join(directory, 'xopc.db') });
  const catalog = new AgentCatalogRepository();
  catalog.ensureInitialized();
  catalog.create({ id: assistantAgentId('local-owner'), profile: { name: 'Ada' } }, { ready: true });
  createConversation({ agentId: assistantAgentId('local-owner'), customData: { assistant: true } }, '', adaId);
});

afterEach(() => {
  vi.restoreAllMocks();
  closeXopcDatabase();
  resetXopcDatabaseSingletonForTest();
  rmSync(directory, { recursive: true, force: true });
});

describe('Unified conversation unread tracking', () => {
  it('reuses large unread ranges without losing cursor changes, replacements or rollbacks', () => {
    const key = createConversation({ agentId: 'main' }, directory).key;
    const db = getSqliteDatabase();
    for (let i = 0; i < 70; i++) appendAssistant(key);
    const snapshot = readConversationUnreadSnapshot(key)!;
    expect(snapshot.unreadCount).toBe(70);
    expect(Object.keys(snapshot).sort()).toEqual(['conversationId', 'lastSeq', 'transcriptId', 'unreadCount']);
    expect(readConversationUnreadMap([key]).get(key)).toEqual(snapshot);
    const total = () => readConversationUnreadSummary().conversations.totalUnreadCount;
    expect(total()).toBe(70);
    appendAssistant(key, 'tool', { stopReason: 'toolUse' });
    appendAssistantMedia(key);
    expect(total()).toBe(71);
    updateConversationReadCursor(key, snapshot.transcriptId, 3);
    expect(total()).toBe(68);
    const hide = `UPDATE transcript_entries SET payload_json =
      json_set(payload_json, '$.metadata.hiddenFromClient', 1) WHERE seq = 5`;
    db.exec('BEGIN');
    try {
      db.exec(hide);
      expect(total()).toBe(67);
    } finally {
      db.exec('ROLLBACK');
    }
    expect(total()).toBe(68);
    const external = new DatabaseSync(join(directory, 'xopc.db'));
    try {
      external.exec(hide);
      expect(total()).toBe(67);
    } finally {
      external.close();
    }
    db.exec('DELETE FROM transcript_entries WHERE seq = 6');
    expect(total()).toBe(66);
    db.exec(`INSERT OR REPLACE INTO transcript_entries
      SELECT entry_id, transcript_id, seq, entry_kind, role,
        json_set(payload_json, '$.metadata.hiddenFromClient', 0), created_at FROM transcript_entries WHERE seq = 5`);
    expect(total()).toBe(67);
    updateConversationReadCursor(key, snapshot.transcriptId, snapshot.lastSeq);
    expect(total()).toBe(1);
  });

  it('separates Ada and ordinary conversations, counts media replies, and excludes archived/hidden/toolUse', () => {
    const convA = createConversation({ agentId: 'main', name: 'Trip plan' }, directory).key;
    const convB = createConversation({ agentId: 'main', name: 'Code review' }, directory).key;
    const archived = createConversation({ agentId: 'main', name: 'Old chat' }, directory).key;

    appendAssistant(adaId, 'Ada ping');
    appendAssistantMedia(adaId);
    appendAssistant(convA, 'Plan ready');
    appendAssistant(convA, 'Checking tools', { stopReason: 'toolUse' });
    appendAssistant(convA, 'Hidden note', { hidden: true });
    appendAssistant(convA, 'Second reply');
    appendAssistant(convB, 'Review done');
    appendAssistant(archived, 'Archived reply');
    getSqliteDatabase().prepare("UPDATE sessions SET status = 'archived' WHERE conversation_id = ?").run(archived);

    const summary = readConversationUnreadSummary({
      assistantConversationId: adaId,
      activeRunConversationIds: new Set([convB]),
    });

    expect(summary.assistant).toMatchObject({
      conversationId: adaId,
      unreadCount: 2,
      hasActiveRun: false,
    });
    expect(summary.conversations.totalUnreadCount).toBe(3);
    expect(summary.conversations.unreadConversationCount).toBe(2);
    expect(summary.conversations.activeRunCount).toBe(1);
    expect(summary.conversations.byConversation).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ conversationId: convA, unreadCount: 2, hasActiveRun: false }),
        expect.objectContaining({ conversationId: convB, unreadCount: 1, hasActiveRun: true }),
      ]),
    );
    expect(summary.conversations.byConversation.find(item => item.conversationId === archived)).toBeUndefined();
    expect(summary.conversations.byConversation.find(item => item.conversationId === adaId)).toBeUndefined();
  });

  it('advances cursor monotonically on read and on visible user messages, but not on hidden user turns', () => {
    const conv = createConversation({ agentId: 'main', name: 'Test' }, directory).key;
    appendAssistant(conv, 'First');
    const firstSnap = readConversationUnreadSnapshot(conv)!;
    expect(firstSnap.unreadCount).toBe(1);

    // Hidden user prompt must not clear unread.
    appendUser(conv, 'internal trigger', true);
    expect(readConversationUnreadSnapshot(conv)?.unreadCount).toBe(1);

    // Visible user message advances cursor past prior unread.
    appendUser(conv, 'Thanks!');
    expect(readConversationUnreadSnapshot(conv)?.unreadCount).toBe(0);

    // Next assistant reply is unread again.
    appendAssistant(conv, 'You are welcome');
    const afterReply = readConversationUnreadSnapshot(conv)!;
    expect(afterReply.unreadCount).toBe(1);

    // Stale cursor never regresses.
    updateConversationReadCursor(conv, firstSnap.transcriptId, firstSnap.lastSeq);
    expect(readConversationUnreadSnapshot(conv)?.unreadCount).toBe(1);

    // Exact cursor clears unread.
    updateConversationReadCursor(conv, afterReply.transcriptId, afterReply.lastSeq);
    expect(readConversationUnreadSnapshot(conv)?.unreadCount).toBe(0);

    // Reset invalidates old transcript cursor.
    resetSessionRecord(conv, directory);
    appendAssistant(conv, 'After reset');
    updateConversationReadCursor(conv, afterReply.transcriptId, afterReply.lastSeq);
    expect(readConversationUnreadSnapshot(conv)?.unreadCount).toBe(1);
  });

  it('marks all ordinary conversations read without clearing Ada', () => {
    const convA = createConversation({ agentId: 'main', name: 'A' }, directory).key;
    const convB = createConversation({ agentId: 'main', name: 'B' }, directory).key;
    appendAssistant(adaId, 'Ada message');
    appendAssistant(convA, 'A message');
    appendAssistant(convB, 'B message');

    markAllOrdinaryConversationsRead();

    expect(readConversationUnreadSnapshot(adaId)?.unreadCount).toBe(1);
    expect(readConversationUnreadSnapshot(convA)?.unreadCount).toBe(0);
    expect(readConversationUnreadSnapshot(convB)?.unreadCount).toBe(0);
    const map = readConversationUnreadMap([adaId, convA, convB]);
    expect(map.get(adaId)?.unreadCount).toBe(1);
    expect(map.get(convA)?.unreadCount).toBe(0);
  });

  it('builds realtime unread event payloads with preview text', () => {
    const conv = createConversation({ agentId: 'main', name: 'Launch' }, directory).key;
    appendAssistant(conv, 'Build is green');
    const event = buildConversationUnreadEventPayload(conv, 'assistant_reply', { includePreview: true });
    expect(event).toMatchObject({
      conversationId: conv,
      domain: 'conversations',
      unreadCount: 1,
      totalDomainUnread: 1,
      unreadConversationCount: 1,
      preview: { title: 'Launch', text: 'Build is green' },
      reason: 'assistant_reply',
    });
  });

  it('serves unread-summary, per-session read, read-all, and session list unread fields over authenticated HTTP', async () => {
    const conv = createConversation({ agentId: 'main', name: 'Design' }, directory).key;
    appendAssistant(adaId, 'Ada hello');
    appendAssistant(conv, 'Design draft ready');

    const token = 'unread-http-token';
    const publishConversationUnread = vi.fn();
    const publishAllOrdinaryConversationsRead = vi.fn();
    const emit = vi.fn();
    const app = createHonoApp({
      service: {
        currentConfig: ConfigSchema.parse({ gateway: { auth: { mode: 'token', token } } }),
        getResolvedAuth: () => ({ mode: 'token', token }),
        getAuthToken: () => token,
        isGatewayReady: () => true,
        getExtensionLoader: () => null,
        emit,
        publishConversationUnread,
        publishAllOrdinaryConversationsRead,
        sessions: {
          listActiveRuns: () => [{ conversationId: conv, runId: 'run-1' }],
          listSessions: async () => ({
            items: [{ key: conv, agentId: 'main', name: 'Design', status: 'active' }],
            total: 1,
            limit: 20,
            offset: 0,
            hasMore: false,
          }),
        },
      } as unknown as GatewayService,
    });
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    try {
      const address = server.address() as { port: number };
      const base = `http://127.0.0.1:${address.port}/api/sessions`;
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

      expect((await fetch(`${base}/unread-summary`)).status).toBe(401);

      const summaryRes = await (await fetch(`${base}/unread-summary`, { headers })).json();
      expect(summaryRes.ok).toBe(true);
      expect(summaryRes.payload.assistant.unreadCount).toBe(1);
      expect(summaryRes.payload.conversations.totalUnreadCount).toBe(1);
      expect(summaryRes.payload.conversations.activeRunCount).toBe(1);

      const listRes = await (await fetch(`${base}`, { headers })).json();
      expect(listRes.items[0]).toMatchObject({
        key: conv,
        unreadCount: 1,
        hasActiveRun: true,
        lastMessagePreview: 'Design draft ready',
      });

      const item = summaryRes.payload.conversations.byConversation[0];
      const readRes = await (await fetch(`${base}/${conv}/read`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ transcriptId: item.transcriptId, lastSeq: item.lastSeq }),
      })).json();
      expect(readRes.ok).toBe(true);
      expect(readRes.payload.unreadCount).toBe(0);
      expect(publishConversationUnread).toHaveBeenCalledWith(conv, 'marked_read');

      // Explicitly mark conversation unread and verify read clears it again.
      const unreadRes = await (await fetch(`${base}/${conv}/unread`, {
        method: 'POST',
        headers,
      })).json();
      expect(unreadRes.ok).toBe(true);
      expect(unreadRes.payload.unreadCount).toBe(1);
      expect(publishConversationUnread).toHaveBeenCalledWith(conv, 'marked_unread');

      const reReadRes = await (await fetch(`${base}/${conv}/read`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ transcriptId: item.transcriptId, lastSeq: item.lastSeq }),
      })).json();
      expect(reReadRes.ok).toBe(true);
      expect(reReadRes.payload.unreadCount).toBe(0);

      // Add another unread and verify read-all clears conversations but keeps Ada.
      appendAssistant(conv, 'Follow-up');
      const readAllRes = await (await fetch(`${base}/read-all`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ scope: 'conversations' }),
      })).json();
      expect(readAllRes.ok).toBe(true);
      expect(readAllRes.payload.conversations.totalUnreadCount).toBe(0);
      expect(readAllRes.payload.assistant.unreadCount).toBe(1);
      expect(publishAllOrdinaryConversationsRead).toHaveBeenCalledTimes(1);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    }
  });

  it('extracts clean lastMessagePreview from the latest visible user or assistant message', () => {
    const convWithReply = createConversation({ agentId: 'main', name: 'MCP' }, directory).key;
    const convWithUserOnly = createConversation({ agentId: 'main', name: 'Draft' }, directory).key;
    const convEmpty = createConversation({ agentId: 'main', name: 'Empty' }, directory).key;

    appendUser(convWithReply, 'How to test MCP?');
    appendAssistant(convWithReply, '### Steps\n- Run **`pnpm test`** and check [docs](https://example.com)');
    appendAssistant(convWithReply, 'Hidden internal note', { hidden: true });
    appendAssistant(convWithReply, 'Tool call stub', { stopReason: 'toolUse' });
    appendAssistant(convWithReply, 'NO_REPLY');

    appendUser(convWithUserOnly, 'First user prompt');

    const previews = readConversationLastMessagePreviewMap([convWithReply, convWithUserOnly, convEmpty]);
    expect(previews.get(convWithReply)).toBe('Steps Run pnpm test and check docs');
    expect(previews.get(convWithUserOnly)).toBe('First user prompt');
    expect(previews.has(convEmpty)).toBe(false);
  });
});
