import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildSessionTimeline } from '../../../session/transcript-outline.js';
import { syncSessionTimeline } from '../timeline-sync.js';
import { getSqliteDatabase } from '../transaction.js';
import { seedTestDatabase } from '../../../../test/sqlite-fixture.js';

import type { AgentMessage } from '@earendil-works/pi-agent-core';

import { ProjectStore } from '../../../projects/project-store.js';
import { SessionStatus } from '../../../session/types.js';
import {
  closeXopcDatabase,
  deleteSessionConfig,
  deleteSessionRecord,
  ensureSessionRecord,
  getGlobalSessionStats,
  getSessionConfig,
  getSessionMetadata,
  listCompactionBoundaries,
  listSessionMetadata,
  loadLlmMessagesForSession,
  loadTranscriptHistoryRowsForSession,
  loadTranscriptRowsForSession,
  openXopcDatabase,
  patchSessionMetadata,
  replaceTranscriptRows,
  resetSessionRecord,
  resetXopcDatabaseSingletonForTest,
  restoreBeforeCompactionBoundary,
  setSessionConfig,
  appendTranscriptEntry,
  appendCompactionBoundaryIfUnchanged,
  appendMediaToAssistantTranscriptEntry,
  findLatestAssistantTranscriptEntryId,
  loadCompactionSourceSnapshot,
  paginateTranscriptMessages,
  searchSessionTranscript,
} from '../index.js';

const CONVERSATION_ID = "f3745a3a-cedd-4f7f-8e27-09b81615fea4";
const CWD = '/tmp/workspace';
const METADATA = {
  sourceChannel: 'webchat',
  sourceChatId: 'default:dm:test-user',
  routing: {
    agentId: 'main',
    source: 'webchat',
    accountId: 'default',
    peerKind: 'dm',
    peerId: 'test-user',
  },
};

function userMessage(text: string): AgentMessage {
  return { role: 'user', content: text };
}

function assistantMessage(text: string): AgentMessage {
  return { role: 'assistant', content: text };
}

describe('sqlite repositories', () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-repo-'));
    resetXopcDatabaseSingletonForTest();
    seedTestDatabase(join(stateDir, 'xopc.db'));
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('continues the timeline across appends and invalidates edited, reset and stale prefixes', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, METADATA);
    const all = () => buildSessionTimeline(loadTranscriptHistoryRowsForSession(CONVERSATION_ID));
    appendTranscriptEntry(CONVERSATION_ID, userMessage('first'));
    const first = syncSessionTimeline(CONVERSATION_ID);
    expect(first.items).toEqual(all());
    expect(syncSessionTimeline(CONVERSATION_ID, first.cursor)).toEqual({ append: true, cursor: first.cursor, items: [] });
    appendTranscriptEntry(CONVERSATION_ID, assistantMessage('part one'));
    const second = syncSessionTimeline(CONVERSATION_ID, first.cursor);
    expect(second.append).toBe(true);
    expect([...first.items, ...second.items]).toEqual(all());
    appendTranscriptEntry(CONVERSATION_ID, assistantMessage('part two'));
    appendTranscriptEntry(CONVERSATION_ID, userMessage('next'));
    const third = syncSessionTimeline(CONVERSATION_ID, second.cursor);
    expect([...first.items, ...second.items, ...third.items]).toEqual(all());
    const db = getSqliteDatabase();
    db.exec("BEGIN; DELETE FROM transcript_entries; ROLLBACK");
    expect(syncSessionTimeline(CONVERSATION_ID, third.cursor).append).toBe(true);
    db.prepare("UPDATE transcript_entries SET payload_json = replace(payload_json, 'first', 'edited') WHERE seq = 1").run();
    const edit = syncSessionTimeline(CONVERSATION_ID, third.cursor);
    expect(edit.append).toBe(false);
    expect(edit.items).toEqual(all());
    resetSessionRecord(CONVERSATION_ID, CWD);
    appendTranscriptEntry(CONVERSATION_ID, userMessage('reset'));
    const reset = syncSessionTimeline(CONVERSATION_ID, edit.cursor);
    expect(reset.append).toBe(false);
    expect(reset.items).toEqual(all());
    expect(syncSessionTimeline(CONVERSATION_ID, first.cursor).append).toBe(false);
  });

  it('rechecks the prefix after a different SQLite connection writes', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, METADATA);
    appendTranscriptEntry(CONVERSATION_ID, userMessage('initial'));
    const first = syncSessionTimeline(CONVERSATION_ID);
    const remote = new DatabaseSync(join(stateDir, 'xopc.db'));
    try {
      remote.exec("UPDATE transcript_entries SET payload_json = replace(payload_json, 'initial', 'changed')");
    } finally {
      remote.close();
    }
    const result = syncSessionTimeline(CONVERSATION_ID, first.cursor);
    expect(result.append).toBe(false);
    expect(result.items[0]?.preview).toBe('changed');
  });

  it('creates and reads session metadata', () => {
    const created = ensureSessionRecord(CONVERSATION_ID, CWD, METADATA);
    expect(created.key).toBe(CONVERSATION_ID);
    expect(created.transcriptId).toBeTruthy();
    expect(created.messageCount).toBe(0);

    const loaded = getSessionMetadata(CONVERSATION_ID);
    expect(loaded?.transcriptId).toBe(created.transcriptId);
    expect(loaded?.routing?.agentId).toBe('main');
    expect(loaded?.sourceChannel).toBe('webchat');
  });

  it('does not infer metadata from session key', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: "main" });
    const loaded = getSessionMetadata(CONVERSATION_ID);
    expect(loaded?.routing).toBeUndefined();
    expect(loaded?.sourceChannel).toBe('');
    expect(loaded?.sourceChatId).toBe('');
  });

  it('lists and patches session metadata', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: "main" });
    patchSessionMetadata(CONVERSATION_ID, {
      name: 'Test chat',
      tags: ['alpha'],
      status: SessionStatus.PINNED,
    });

    const page = listSessionMetadata({ search: 'Test chat', limit: 10 });
    expect(page.total).toBe(1);
    expect(page.items[0]?.name).toBe('Test chat');
    expect(page.items[0]?.tags).toEqual(['alpha']);
    expect(page.items[0]?.status).toBe(SessionStatus.PINNED);
  });

  it('filters unassigned sessions separately from project sessions', () => {
    const unassignedKey = "6d16b7d4-c87c-45b2-8ff3-1c035daae3a4";
    const projectKey = "0edfc629-b4dc-4949-8beb-0e744f97b9a0";

    ensureSessionRecord(unassignedKey, CWD, {
      ...METADATA,
      sourceChatId: 'default:direct:chat_unassigned',
    });
    ensureSessionRecord(projectKey, CWD, {
      ...METADATA,
      sourceChatId: 'default:direct:chat_project',
      projectId: 'project-1',
    });

    const unassigned = listSessionMetadata({ unassigned: true, limit: 10 });
    expect(unassigned.items.map((item) => item.key)).toContain(unassignedKey);
    expect(unassigned.items.map((item) => item.key)).not.toContain(projectKey);

    const project = listSessionMetadata({ projectId: 'project-1', limit: 10 });
    expect(project.items.map((item) => item.key)).toEqual([projectKey]);
  });

  it('lists empty projects alongside projects with sidebar-eligible sessions', () => {
    const projects = new ProjectStore();
    const emptyProject = projects.create({ name: 'Empty Project' });
    const oldProject = projects.create({ name: 'Old Project' });
    const recentProject = projects.create({ name: 'Recent Project' });
    const pinnedProject = projects.create({ name: 'Pinned Project' });
    const currentProject = projects.create({ name: 'Current Project' });
    const cutoff = Date.now() - 60 * 24 * 60 * 60 * 1000;
    const oldIso = new Date(cutoff - 24 * 60 * 60 * 1000).toISOString();

    const oldKey = "0de1651e-babb-48fe-8ce1-7b680b7797dd";
    const recentKey = "7fffbe3b-03a4-420e-87fc-732fe386b11e";
    const pinnedKey = "0c38d52f-073d-483d-894b-1ac98ed37ed0";
    const currentKey = "5ecc36e0-fc25-4023-8d99-ffb6f2aaaaeb";

    ensureSessionRecord(oldKey, CWD, { ...METADATA, projectId: oldProject.id });
    ensureSessionRecord(recentKey, CWD, { ...METADATA, projectId: recentProject.id });
    ensureSessionRecord(pinnedKey, CWD, { ...METADATA, projectId: pinnedProject.id });
    ensureSessionRecord(currentKey, CWD, { ...METADATA, projectId: currentProject.id });
    patchSessionMetadata(oldKey, { updatedAt: oldIso, lastAccessedAt: oldIso });
    patchSessionMetadata(pinnedKey, {
      status: SessionStatus.PINNED,
      updatedAt: oldIso,
      lastAccessedAt: oldIso,
    });
    patchSessionMetadata(currentKey, { updatedAt: oldIso, lastAccessedAt: oldIso });

    const withoutCurrent = projects.listWithSidebarSessions({
      status: 'active',
      updatedAfter: cutoff,
      includePinned: true,
      limit: 10,
    });
    expect(withoutCurrent.items.map((project) => project.id)).toContain(recentProject.id);
    expect(withoutCurrent.items.map((project) => project.id)).toContain(pinnedProject.id);
    expect(withoutCurrent.items.map((project) => project.id)).toContain(emptyProject.id);
    expect(withoutCurrent.items.map((project) => project.id)).not.toContain(oldProject.id);
    expect(withoutCurrent.items.map((project) => project.id)).not.toContain(currentProject.id);

    const withCurrent = projects.listWithSidebarSessions({
      status: 'active',
      updatedAfter: cutoff,
      includePinned: true,
      includeConversationId: currentKey,
      limit: 10,
    });
    expect(withCurrent.items.map((project) => project.id)).toContain(currentProject.id);
  });

  it('moves deleted project sessions to unassigned while keeping sidebar age filtering', () => {
    const projects = new ProjectStore();
    const project = projects.create({ name: 'Deleted Project' });
    const cutoff = Date.now() - 60 * 24 * 60 * 60 * 1000;
    const oldIso = new Date(cutoff - 24 * 60 * 60 * 1000).toISOString();
    const key = "63c8a52d-af81-4afa-8c45-8b9796efcc21";

    ensureSessionRecord(key, CWD, { ...METADATA, projectId: project.id });
    patchSessionMetadata(key, { updatedAt: oldIso, lastAccessedAt: oldIso });
    projects.delete(project.id);

    expect(getSessionMetadata(key)?.projectId).toBeUndefined();
    expect(listSessionMetadata({
      unassigned: true,
      updatedAfter: cutoff,
      includePinned: true,
      limit: 10,
    }).items.map((item) => item.key)).not.toContain(key);
    expect(listSessionMetadata({
      unassigned: true,
      updatedAfter: cutoff,
      includePinned: true,
      includeConversationId: key,
      limit: 10,
    }).items.map((item) => item.key)).toContain(key);
  });

  it('hides empty shells from default session lists until a user message is written', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, {
      ...METADATA,
      hiddenFromSessionList: true,
      customData: { genericNewChatShell: true },
    });

    expect(listSessionMetadata({ limit: 10 }).items.map((item) => item.key)).not.toContain(CONVERSATION_ID);
    expect(listSessionMetadata({ includeHidden: true, limit: 10 }).items.map((item) => item.key)).toContain(CONVERSATION_ID);

    appendTranscriptEntry(CONVERSATION_ID, userMessage('hello'));

    const meta = getSessionMetadata(CONVERSATION_ID);
    expect(meta?.hiddenFromSessionList).toBe(false);
    expect(listSessionMetadata({ limit: 10 }).items.map((item) => item.key)).toContain(CONVERSATION_ID);
  });

  it('unhides shells when transcript rows are replaced with user messages', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, {
      ...METADATA,
      hiddenFromSessionList: true,
      customData: { genericNewChatShell: true },
    });

    replaceTranscriptRows(CONVERSATION_ID, [userMessage('restored user turn')]);

    expect(getSessionMetadata(CONVERSATION_ID)?.hiddenFromSessionList).toBe(false);
    expect(listSessionMetadata({ limit: 10 }).items.map((item) => item.key)).toContain(CONVERSATION_ID);
  });

  it('keeps background shells hidden until their output is ready', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, {
      ...METADATA,
      hiddenFromSessionList: true,
      customData: { deferVisibilityUntilOutput: true },
    });

    appendTranscriptEntry(CONVERSATION_ID, userMessage('internal automation instruction'));
    expect(getSessionMetadata(CONVERSATION_ID)?.hiddenFromSessionList).toBe(true);

    replaceTranscriptRows(CONVERSATION_ID, [userMessage('restored internal instruction')]);
    expect(getSessionMetadata(CONVERSATION_ID)?.hiddenFromSessionList).toBe(true);
  });

  it('keeps permanently hidden conversations out of session lists after user input', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, {
      ...METADATA,
      hiddenFromSessionList: true,
      customData: { keepHiddenFromSessionList: true },
    });

    appendTranscriptEntry(CONVERSATION_ID, userMessage('hello'));
    replaceTranscriptRows(CONVERSATION_ID, [userMessage('restored turn'), assistantMessage('reply')]);

    expect(getSessionMetadata(CONVERSATION_ID)?.hiddenFromSessionList).toBe(true);
    expect(listSessionMetadata({ limit: 10 }).items.map((item) => item.key)).not.toContain(CONVERSATION_ID);
  });



  it('always hides system memory maintenance sessions from default lists', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, {
      ...METADATA,
      name: 'Memory daily reconciliation',
      sourceChannel: 'automation',
      hiddenFromSessionList: false,
      customData: {
        origin: 'automation',
        automationId: 'system-memory-daily-reconciliation',
      },
    });
    appendTranscriptEntry(CONVERSATION_ID, assistantMessage('completed'));

    expect(listSessionMetadata({ limit: 10 }).items.map((item) => item.key)).not.toContain(CONVERSATION_ID);
    expect(listSessionMetadata({ includeHidden: true, limit: 10 }).items.map((item) => item.key))
      .toContain(CONVERSATION_ID);
  });

  it('appends transcript rows and paginates messages', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: "main" });
    appendTranscriptEntry(CONVERSATION_ID, userMessage('hello'));
    appendTranscriptEntry(CONVERSATION_ID, assistantMessage('hi there'));

    const rows = loadTranscriptRowsForSession(CONVERSATION_ID);
    expect(rows).toHaveLength(2);

    const llm = loadLlmMessagesForSession(CONVERSATION_ID);
    expect(llm.map((m) => m.role)).toEqual(['user', 'assistant']);

    const page = paginateTranscriptMessages(CONVERSATION_ID, { limit: 1, offset: 0 });
    expect(page.total).toBe(2);
    expect(page.messages).toHaveLength(1);

    const meta = getSessionMetadata(CONVERSATION_ID);
    expect(meta?.messageCount).toBe(2);
  });

  it('excludes hidden empty project sessions from project counts and recent sessions', () => {
    const projects = new ProjectStore();
    const project = projects.create({ name: 'Session Visibility' });
    const hiddenKey = "9d6e49b8-74c9-49ab-8700-96c622499382";
    const visibleKey = "2c37343b-a6f9-48e1-8e13-8a54112fecb6";

    ensureSessionRecord(hiddenKey, CWD, {
      sourceChannel: 'webchat',
      sourceChatId: 'default:direct:chat_hidden',
      routing: {
        agentId: 'main',
        source: 'webchat',
        accountId: 'default',
        peerKind: 'direct',
        peerId: 'chat_hidden',
      },
      projectId: project.id,
      hiddenFromSessionList: true,
    });
    ensureSessionRecord(visibleKey, CWD, {
      sourceChannel: 'webchat',
      sourceChatId: 'default:direct:chat_visible',
      routing: {
        agentId: 'main',
        source: 'webchat',
        accountId: 'default',
        peerKind: 'direct',
        peerId: 'chat_visible',
      },
      projectId: project.id,
    });
    appendTranscriptEntry(visibleKey, userMessage('visible'));

    expect(projects.getSessionCount(project.id)).toBe(1);
    expect(projects.getRecentSessions(project.id).map((session) => session.key)).toEqual([visibleKey]);
  });

  it('replaces transcript rows exactly', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: "main" });
    replaceTranscriptRows(CONVERSATION_ID, [userMessage('one'), assistantMessage('two')]);
    replaceTranscriptRows(CONVERSATION_ID, [userMessage('replacement')]);

    const rows = loadTranscriptRowsForSession(CONVERSATION_ID);
    expect(rows).toEqual([userMessage('replacement')]);
  });

  it('attaches media to one assistant entry without rewriting neighboring rows', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: 'main' });
    appendTranscriptEntry(CONVERSATION_ID, userMessage('question'));
    const first = appendTranscriptEntry(CONVERSATION_ID, assistantMessage('first answer'));
    const second = appendTranscriptEntry(CONVERSATION_ID, assistantMessage('second answer'));
    const media = {
      id: 'reply.mp3',
      bucket: 'tts' as const,
      type: 'voice' as const,
      mimeType: 'audio/mpeg',
      name: 'reply.mp3',
      size: 6,
      uri: 'media://tts/reply.mp3' as const,
      path: '/tmp/reply.mp3',
    };

    expect(findLatestAssistantTranscriptEntryId(CONVERSATION_ID)).toBe(second.entry_id);
    expect(appendMediaToAssistantTranscriptEntry(CONVERSATION_ID, first.entry_id, media)).toBe(true);
    expect(appendMediaToAssistantTranscriptEntry(CONVERSATION_ID, first.entry_id, media)).toBe(true);

    const rows = loadTranscriptRowsForSession(CONVERSATION_ID) as Array<AgentMessage & { media?: unknown[] }>;
    expect(rows[1]).toMatchObject({ role: 'assistant', content: 'first answer', media: [media] });
    expect(rows[2]).toEqual(assistantMessage('second answer'));
  });

  it('refuses to mutate an assistant entry after the session transcript resets', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: 'main' });
    const assistant = appendTranscriptEntry(CONVERSATION_ID, assistantMessage('old answer'));
    resetSessionRecord(CONVERSATION_ID, CWD);

    expect(appendMediaToAssistantTranscriptEntry(CONVERSATION_ID, assistant.entry_id, {
      id: 'reply.mp3', bucket: 'tts', type: 'voice', mimeType: 'audio/mpeg', name: 'reply.mp3',
      size: 6, uri: 'media://tts/reply.mp3', path: '/tmp/reply.mp3',
    })).toBe(false);
  });

  it('resets session with new session id while keeping session key', () => {
    const created = ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: "main" });
    appendTranscriptEntry(CONVERSATION_ID, userMessage('before reset'));

    const reset = resetSessionRecord(CONVERSATION_ID, CWD);
    expect(reset?.previousTranscriptId).toBe(created.transcriptId);
    expect(reset?.transcriptId).not.toBe(created.transcriptId);

    const meta = getSessionMetadata(CONVERSATION_ID);
    expect(meta?.transcriptId).toBe(reset?.transcriptId);
    expect(meta?.messageCount).toBe(0);
    expect(loadTranscriptRowsForSession(CONVERSATION_ID)).toHaveLength(0);
  });

  it('paginates archived reset transcripts for read-only conversation history', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: "main" });
    appendTranscriptEntry(CONVERSATION_ID, userMessage('before reset'));
    resetSessionRecord(CONVERSATION_ID, CWD);
    appendTranscriptEntry(CONVERSATION_ID, userMessage('after reset'));

    const activeOnly = paginateTranscriptMessages(CONVERSATION_ID, { limit: 10 });
    expect(activeOnly.rows.map((row) => (row as AgentMessage).content)).toEqual(['after reset']);

    const fullHistory = paginateTranscriptMessages(CONVERSATION_ID, {
      limit: 10,
      includeArchived: true,
    });
    expect(fullHistory.total).toBe(2);
    expect(fullHistory.rows.map((row) => (row as AgentMessage).content)).toEqual([
      'before reset',
      'after reset',
    ]);

    const tail = paginateTranscriptMessages(CONVERSATION_ID, {
      limit: 1,
      includeArchived: true,
    });
    expect(tail.rows.map((row) => (row as AgentMessage).content)).toEqual(['after reset']);

    const older = paginateTranscriptMessages(CONVERSATION_ID, {
      limit: 1,
      beforeIndex: 1,
      includeArchived: true,
    });
    expect(older.rows.map((row) => (row as AgentMessage).content)).toEqual(['before reset']);

    expect(
      loadTranscriptHistoryRowsForSession(CONVERSATION_ID).map(
        (row) => (row as AgentMessage).content,
      ),
    ).toEqual(['before reset', 'after reset']);
  });

  it('invalidates visible history counts across local edits, rollbacks and other connections', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: 'main' });
    const empty = '04fe7cb7-006b-402c-8a4a-c4beac62a69d';
    ensureSessionRecord(empty, CWD, { agentId: 'main' });
    appendTranscriptEntry(CONVERSATION_ID, userMessage('first'));
    const page = (key = CONVERSATION_ID) => paginateTranscriptMessages(key, {
      includeContext: true, excludeVoiceConversation: true, skipLlmMessages: true, limit: 1,
    });
    expect(page().total).toBe(1);
    appendTranscriptEntry(CONVERSATION_ID, assistantMessage('second'));
    expect(page().total).toBe(2);
    expect(page(empty).total).toBe(0);
    expect(page().total).toBe(2);
    const db = getSqliteDatabase();
    const hide = `UPDATE transcript_entries SET payload_json = json_set(payload_json,
      '$.metadata.voiceConversation', 1) WHERE seq = 2`;
    db.exec('BEGIN');
    try {
      db.exec(hide);
      expect(page().total).toBe(1);
    } finally {
      db.exec('ROLLBACK');
    }
    expect(page().total).toBe(2);
    const remote = new DatabaseSync(join(stateDir, 'xopc.db'));
    try {
      remote.exec(hide);
      expect(page()).toMatchObject({ total: 1, endSeq: 1, revision: 2 });
    } finally {
      remote.close();
    }
    db.exec("UPDATE transcript_entries SET payload_json = json_remove(payload_json, '$.metadata.voiceConversation')");
    expect(page()).toMatchObject({ total: 2, endSeq: 2 });
  });

  it('keeps older page boundaries stable across mixed appends and discards them on prefix edits', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: 'main' });
    const db = getSqliteDatabase();
    const page = (beforeIndex?: number) => paginateTranscriptMessages(CONVERSATION_ID, {
      beforeIndex, limit: 2, includeContext: true, excludeVoiceConversation: true, skipLlmMessages: true,
    });
    for (let i = 1; i <= 6; i++) appendTranscriptEntry(CONVERSATION_ID, userMessage(String(i)));
    expect(page()).toMatchObject({ total: 6, startSeq: 5, endSeq: 6 });
    appendTranscriptEntry(CONVERSATION_ID, { ...assistantMessage('voice'), metadata: { voiceConversation: true } } as AgentMessage);
    appendTranscriptEntry(CONVERSATION_ID, assistantMessage('visible'));
    expect(page(4)).toMatchObject({ total: 7, startSeq: 3, endSeq: 4, revision: 8 });
    db.exec("UPDATE transcript_entries SET payload_json = json_set(payload_json, '$.metadata.voiceConversation', 1) WHERE seq = 2");
    expect(page(4)).toMatchObject({ total: 6, startSeq: 4, endSeq: 5 });
    db.exec('DELETE FROM transcript_entries WHERE seq = 1');
    expect(page(4)).toMatchObject({ total: 5, startSeq: 5, endSeq: 6 });
    replaceTranscriptRows(CONVERSATION_ID, [userMessage('replacement')]);
    expect(page(4)).toMatchObject({ total: 1, startSeq: 1, endSeq: 1 });
  });

  it('invalidates the voice outcome filter when a matching input changes', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: 'main' });
    appendTranscriptEntry(CONVERSATION_ID, userMessage('question'));
    appendTranscriptEntry(CONVERSATION_ID, assistantMessage('answer'));
    const db = getSqliteDatabase();
    db.exec(`UPDATE transcript_entries SET payload_json = json_set(payload_json,
      '$.customType', 'turn_outcome', '$.data.turnId', 'turn') WHERE seq = 2`);
    const total = () => paginateTranscriptMessages(CONVERSATION_ID, {
      includeContext: true, excludeVoiceConversation: true, skipLlmMessages: true,
    }).total;
    expect(total()).toBe(2);
    db.prepare(`INSERT INTO session_inputs (id, conversation_id, client_message_id, requested_delivery,
      effective_delivery, status, content, origin_json, position, run_id, created_at_ms, updated_at_ms)
      VALUES ('i', ?, 'm', 'next', 'next', 'completed', 'text', '{"type":"channel","channel":"voice"}',
        1, 'turn', 1, 1)`).run(CONVERSATION_ID);
    expect(total()).toBe(1);
    db.exec("UPDATE session_inputs SET run_id = 'other' WHERE id = 'i'");
    expect(total()).toBe(2);
    db.exec("UPDATE session_inputs SET run_id = 'turn' WHERE id = 'i'");
    expect(total()).toBe(1);
    db.exec("DELETE FROM session_inputs WHERE id = 'i'");
    expect(total()).toBe(2);
  });

  it('keeps visible cursor boundaries across hidden rows and oversized turns in both scan directions', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: 'main' });
    const rows = Array.from({ length: 69 }, (_, i) => i % 7 === 1
      ? userMessage(String(i))
      : assistantMessage(String(i)));
    for (const [index, row] of rows.entries()) {
      if (index % 4 === 0) appendTranscriptEntry(CONVERSATION_ID, {
        ...assistantMessage('hidden'), metadata: { voiceConversation: true },
      } as AgentMessage);
      appendTranscriptEntry(CONVERSATION_ID, row);
    }
    for (const userTurns of [true, false]) {
      for (const maxRows of [3, 14, 24]) {
        let beforeIndex = rows.length;
        const seen: string[] = [];
        while (beforeIndex > 0) {
          const page = paginateTranscriptMessages(CONVERSATION_ID, {
            beforeIndex, userTurns, limit: 2, maxRows, includeContext: true,
            excludeVoiceConversation: true, skipLlmMessages: true,
          });
          expect(page.total).toBe(rows.length);
          expect(page.rows.length).toBeGreaterThan(0);
          expect(page.rows.length).toBeLessThanOrEqual(userTurns ? maxRows : 2);
          if (userTurns) {
            expect(page.rows.filter(row => 'role' in row && row.role === 'user').length).toBeLessThanOrEqual(2);
          }
          seen.unshift(...page.rows.map(row => String((row as AgentMessage).content)));
          beforeIndex -= page.rows.length;
        }
        expect(seen).toEqual(rows.map((_, index) => String(index)));
      }
    }
  });

  it('deletes session and cascades config', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: "main" });
    setSessionConfig(CONVERSATION_ID, { thinkingLevel: 'high' }, CWD);
    expect(getSessionConfig(CONVERSATION_ID)?.thinkingLevel).toBe('high');

    expect(deleteSessionRecord(CONVERSATION_ID)).toBe(true);
    expect(getSessionMetadata(CONVERSATION_ID)).toBeNull();
    deleteSessionConfig(CONVERSATION_ID);
    expect(getSessionConfig(CONVERSATION_ID)).toBeNull();
  });

  it('persists the per-session user understanding mode', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: 'main' });
    setSessionConfig(CONVERSATION_ID, { userContextMode: 'off' }, CWD);
    expect(getSessionConfig(CONVERSATION_ID)?.userContextMode).toBe('off');

    setSessionConfig(CONVERSATION_ID, { userContextMode: 'enabled' }, CWD);
    expect(getSessionConfig(CONVERSATION_ID)?.userContextMode).toBe('enabled');
  });

  it('restores context by truncating the selected compaction boundary and later rows', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: "main" });
    replaceTranscriptRows(CONVERSATION_ID, [userMessage('keep'), assistantMessage('me')]);
    const snapshot = loadCompactionSourceSnapshot(CONVERSATION_ID)!;
    const boundary = appendCompactionBoundaryIfUnchanged(CONVERSATION_ID, snapshot, {
      type: 'compaction',
      at: new Date().toISOString(),
      plannerVersion: 3,
      summaryModelRef: 'test/model',
      qualityAudit: 'passed',
      handover: { version: 1, sourceThroughSeq: 2, items: [] },
      audit: { status: 'passed', mode: 'structural', missingItemsFound: 0, repaired: false },
      summary: 'condensed',
      messages: [userMessage('summary')],
      firstKeptIndex: 2,
      tokensBefore: 100,
      tokensAfter: 10,
    });
    expect(boundary).not.toBeNull();
    expect(loadLlmMessagesForSession(CONVERSATION_ID).map((row) => (row as AgentMessage).content))
      .toEqual(['summary']);
    expect(loadCompactionSourceSnapshot(CONVERSATION_ID)!.entries.slice(0, 2).map((entry) =>
      (entry.row as AgentMessage).content)).toEqual(['keep', 'me']);
    appendTranscriptEntry(CONVERSATION_ID, userMessage('later'));
    expect(loadLlmMessagesForSession(CONVERSATION_ID).map((row) => (row as AgentMessage).content))
      .toEqual(['summary', 'later']);

    restoreBeforeCompactionBoundary(CONVERSATION_ID, boundary!.entry_id);

    const llm = loadLlmMessagesForSession(CONVERSATION_ID);
    expect(llm).toHaveLength(2);
    expect((llm[0] as AgentMessage).content).toBe('keep');
    const boundaries = listCompactionBoundaries(CONVERSATION_ID);
    expect(boundaries).toHaveLength(0);
  });

  it('captures transcript source metadata and rejects a stale compaction boundary', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: "main" });
    const first = appendTranscriptEntry(CONVERSATION_ID, userMessage('first'));
    const snapshot = loadCompactionSourceSnapshot(CONVERSATION_ID);

    expect(snapshot).toMatchObject({ lastSeq: 1 });
    expect(snapshot?.entries[0]).toMatchObject({
      entryId: first.entry_id,
      seq: 1,
      row: { role: 'user', content: 'first' },
    });

    appendTranscriptEntry(CONVERSATION_ID, assistantMessage('concurrent'));
    const stale = appendCompactionBoundaryIfUnchanged(CONVERSATION_ID, snapshot!, {
      type: 'compaction',
      at: new Date().toISOString(),
      plannerVersion: 3,
      summaryModelRef: 'test/model',
      qualityAudit: 'passed',
      handover: { version: 1, sourceThroughSeq: 1, items: [] },
      audit: { status: 'passed', mode: 'structural', missingItemsFound: 0, repaired: false },
      summary: 'stale',
      messages: [userMessage('summary')],
      firstKeptIndex: 1,
      tokensBefore: 10,
      tokensAfter: 5,
    });

    expect(stale).toBeNull();
    expect(listCompactionBoundaries(CONVERSATION_ID)).toHaveLength(0);
  });

  it('rejects a compaction snapshot when an existing row changes without changing sequence count', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: 'main' });
    const entry = appendTranscriptEntry(CONVERSATION_ID, userMessage('original'));
    const snapshot = loadCompactionSourceSnapshot(CONVERSATION_ID)!;
    getSqliteDatabase().prepare('UPDATE transcript_entries SET payload_json = ? WHERE entry_id = ?')
      .run(JSON.stringify(userMessage('edited')), entry.entry_id);
    expect(loadCompactionSourceSnapshot(CONVERSATION_ID)!.lastSeq).toBe(snapshot.lastSeq);
    const stale = appendCompactionBoundaryIfUnchanged(CONVERSATION_ID, snapshot, {
      type: 'compaction', at: new Date().toISOString(), plannerVersion: 3,
      summaryModelRef: 'test/model', qualityAudit: 'passed',
      handover: { version: 1, sourceThroughSeq: 1, items: [] },
      audit: { status: 'passed', mode: 'structural', missingItemsFound: 0, repaired: false },
      summary: 'stale', messages: [userMessage('summary')], firstKeptIndex: 1, tokensBefore: 10, tokensAfter: 5,
    });
    expect(stale).toBeNull();
    expect(JSON.stringify(loadLlmMessagesForSession(CONVERSATION_ID))).toContain('edited');
  });

  it('carries concurrent tail appends when allowTailAppends is enabled and keeps rejecting prefix edits or rival compactions', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: 'main' });
    const first = appendTranscriptEntry(CONVERSATION_ID, userMessage('first'));
    const snapshot = loadCompactionSourceSnapshot(CONVERSATION_ID)!;

    appendTranscriptEntry(CONVERSATION_ID, {
      role: 'custom',
      customType: 'voice_omni_transcript',
      content: '查到了吗？',
      display: false,
      details: { role: 'user', callId: 'call-1' },
      timestamp: 20,
    });
    appendTranscriptEntry(CONVERSATION_ID, {
      role: 'custom',
      customType: 'voice_chat_message',
      content: '**语音通话** · 2分34秒',
      display: true,
      details: { role: 'assistant', source: 'call_summary', publicationId: 'call-summary:call-1' },
      timestamp: 30,
    });

    const carried = appendCompactionBoundaryIfUnchanged(CONVERSATION_ID, snapshot, {
      type: 'compaction',
      at: new Date().toISOString(),
      plannerVersion: 3,
      summaryModelRef: 'test/model',
      qualityAudit: 'passed',
      handover: { version: 1, sourceThroughSeq: 1, items: [] },
      audit: { status: 'passed', mode: 'structural', missingItemsFound: 0, repaired: false },
      summary: 'condensed',
      messages: [userMessage('summary')],
      firstKeptIndex: 1,
      tokensBefore: 100,
      tokensAfter: 10,
    }, { allowTailAppends: true });

    expect(carried).not.toBeNull();
    const llm = loadLlmMessagesForSession(CONVERSATION_ID);
    expect(JSON.stringify(llm)).toContain('summary');
    expect(JSON.stringify(llm)).toContain('查到了吗？');
    expect(JSON.stringify(llm)).toContain('**语音通话** · 2分34秒');

    // A rival compaction already exists after snapshot.lastSeq, so re-applying the same snapshot must fail.
    const rival = appendCompactionBoundaryIfUnchanged(CONVERSATION_ID, snapshot, {
      type: 'compaction',
      at: new Date().toISOString(),
      plannerVersion: 3,
      summaryModelRef: 'test/model',
      qualityAudit: 'passed',
      handover: { version: 1, sourceThroughSeq: 1, items: [] },
      audit: { status: 'passed', mode: 'structural', missingItemsFound: 0, repaired: false },
      summary: 'rival',
      messages: [userMessage('rival')],
      firstKeptIndex: 1,
      tokensBefore: 100,
      tokensAfter: 10,
    }, { allowTailAppends: true });
    expect(rival).toBeNull();

    // Restoring before the boundary keeps both original prefix and concurrent tail entries.
    restoreBeforeCompactionBoundary(CONVERSATION_ID, carried!.entry_id);
    const restored = loadLlmMessagesForSession(CONVERSATION_ID);
    expect(JSON.stringify(restored)).toContain('first');
    expect(JSON.stringify(restored)).toContain('查到了吗？');

    // Editing a row inside the snapshot prefix must still be rejected even with allowTailAppends.
    getSqliteDatabase().prepare('UPDATE transcript_entries SET payload_json = ? WHERE entry_id = ?')
      .run(JSON.stringify(userMessage('mutated-prefix')), first.entry_id);
    const mutatedPrefix = appendCompactionBoundaryIfUnchanged(CONVERSATION_ID, snapshot, {
      type: 'compaction',
      at: new Date().toISOString(),
      plannerVersion: 3,
      summaryModelRef: 'test/model',
      qualityAudit: 'passed',
      handover: { version: 1, sourceThroughSeq: 1, items: [] },
      audit: { status: 'passed', mode: 'structural', missingItemsFound: 0, repaired: false },
      summary: 'stale',
      messages: [userMessage('summary')],
      firstKeptIndex: 1,
      tokensBefore: 100,
      tokensAfter: 10,
    }, { allowTailAppends: true });
    expect(mutatedPrefix).toBeNull();
  });

  it('recalls authoritative raw turns older than a compaction boundary', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: "main" });
    appendTranscriptEntry(CONVERSATION_ID, userMessage('The exact launch code is ORBIT-7429.'));
    appendTranscriptEntry(CONVERSATION_ID, assistantMessage('Acknowledged.'));
    appendTranscriptEntry(CONVERSATION_ID, {
      role: 'assistant',
      content: [{
        type: 'toolCall',
        id: 'tool-1',
        name: 'deployctl',
        arguments: { artifact: 'release-candidate-17' },
      }],
    } as unknown as AgentMessage);
    const snapshot = loadCompactionSourceSnapshot(CONVERSATION_ID)!;
    appendCompactionBoundaryIfUnchanged(CONVERSATION_ID, snapshot, {
      type: 'compaction',
      at: new Date().toISOString(),
      plannerVersion: 3,
      summaryModelRef: 'test/model',
      qualityAudit: 'passed',
      handover: { version: 1, sourceThroughSeq: 1, items: [] },
      audit: { status: 'passed', mode: 'structural', missingItemsFound: 0, repaired: false },
      summary: 'A launch code was discussed.',
      messages: [userMessage('summary without the exact code')],
      firstKeptIndex: 1,
      tokensBefore: 20,
      tokensAfter: 5,
    });
    appendTranscriptEntry(CONVERSATION_ID, userMessage('Continue.'));

    const matches = searchSessionTranscript(CONVERSATION_ID, 'ORBIT-7429');

    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      seq: 1,
      role: 'user',
      content: 'The exact launch code is ORBIT-7429.',
    });
    const toolArgument = searchSessionTranscript(CONVERSATION_ID, 'release-candidate-17');
    expect(toolArgument).toHaveLength(1);
    expect(toolArgument[0]?.content).toContain('deployctl');
  });

  it('paginates chronological transcript search without skipping lower-ranked recent matches', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: 'main' });
    appendTranscriptEntry(CONVERSATION_ID, userMessage('ORBIT'));
    appendTranscriptEntry(CONVERSATION_ID, userMessage(`ORBIT ${'context '.repeat(80)}`));
    appendTranscriptEntry(CONVERSATION_ID, userMessage(`ORBIT ${'context '.repeat(160)}`));
    const first = searchSessionTranscript(CONVERSATION_ID, 'ORBIT', { limit: 1, orderBySeq: true });
    expect(first.map(row => row.seq)).toEqual([3]);
    const next = searchSessionTranscript(CONVERSATION_ID, 'ORBIT', { limit: 2, beforeSeq: first[0].seq, orderBySeq: true });
    expect(next.map(row => row.seq)).toEqual([2, 1]);
  });

  it('computes global session stats', () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: "main" });
    ensureSessionRecord("192c8bfa-679c-4ae0-80c7-e8f3a125cdb1", CWD, { agentId: "main" });
    appendTranscriptEntry(CONVERSATION_ID, userMessage('msg'));

    const stats = getGlobalSessionStats();
    expect(stats.totalSessions).toBe(2);
    expect(stats.totalMessages).toBe(1);
  });

  it('handles concurrent transcript appends', async () => {
    ensureSessionRecord(CONVERSATION_ID, CWD, { agentId: "main" });
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        Promise.resolve(appendTranscriptEntry(CONVERSATION_ID, userMessage(`msg-${i}`))),
      ),
    );

    const meta = getSessionMetadata(CONVERSATION_ID);
    expect(meta?.messageCount).toBe(20);
    expect(loadTranscriptRowsForSession(CONVERSATION_ID)).toHaveLength(20);
  });

});
