import { createHash } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../config/schema.js';
import { formatMemoryEntryLine, parseMemoryDocument, upsertDocIndex } from '../../memory-store/index.js';
import { assistantAgentId } from '../../assistant/repository.js';
import { ProjectStore } from '../../projects/project-store.js';
import { setSessionConfig } from '../../storage/sqlite/config-repository.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, getSqliteDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { listSessionMetadata } from '../../storage/sqlite/session-repository.js';
import {
  appendTranscriptEntry,
  readSessionTranscriptEntries,
  replaceTranscriptRows,
} from '../../storage/sqlite/transcript-repository.js';
import { deleteSessionRecord } from '../../storage/sqlite/session-repository.js';
import { updateExternalTranscriptEntry } from '../../agent/external/session-binding.js';
import { VOICE_TRANSCRIPT_TYPE } from '../voice-transcript.js';
import {
  canRecallConversation,
  canSearchConversation,
  canSearchHistoryEntry,
  canShareConversationHistory,
  filterSearchableConversations,
  filterShareableConversationHistory,
} from '../history-recall-policy.js';
import { bindOwnerIdentity } from '../../user-context/identity-bindings.js';

const uuid = (label: string) => {
  const h = createHash('sha256').update(label).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

describe('cross-session history recall vs active search policy', () => {
  beforeEach(() => {
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: ':memory:' });
    seedTestAgentCatalog();
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
  });

  it('allows active cross-agent, cross-project, cross-workspace, and Ada session search while keeping automatic recall strict', () => {
    const config = structuredClone(ConfigSchema.parse({}));
    const projectA = new ProjectStore().create({ name: 'Alpha', workspaceRoot: '/ws-alpha' });
    const projectB = new ProjectStore().create({ name: 'Beta', workspaceRoot: '/ws-beta' });
    const adaAgentId = assistantAgentId('local-owner');

    const adaId = createConversation({
      agentId: adaAgentId,
      sourceChannel: 'webchat',
      name: 'Ada',
      hiddenFromSessionList: true,
      customData: { assistant: true, keepHiddenFromSessionList: true },
    }, '/ws-home', uuid('ada')).key;
    const coderId = createConversation({
      agentId: 'coder',
      sourceChannel: 'webchat',
      projectId: projectA.id,
      name: 'Alpha API refactor',
    }, '/ws-alpha', uuid('coder')).key;
    const writerId = createConversation({
      agentId: 'writer',
      sourceChannel: 'webchat',
      projectId: projectB.id,
      name: 'Beta launch blog',
    }, '/ws-beta', uuid('writer')).key;

    appendTranscriptEntry(adaId, { role: 'user', content: 'This week I focused on Alpha and Beta', timestamp: 1_700_000_000_000 });
    appendTranscriptEntry(coderId, { role: 'user', content: 'Finished the Alpha API migration', timestamp: 1_700_000_100_000 });
    appendTranscriptEntry(writerId, { role: 'user', content: 'Drafted the Beta launch post', timestamp: 1_700_000_200_000 });

    // Even when a project-scoped memory entry is linked to coder's conversation, active cross-project search still allows reading it.
    upsertDocIndex(parseMemoryDocument(
      `projects/${projectA.id}.md`,
      [
        '---',
        `id: project-${projectA.id}`,
        'title: Alpha',
        'kind: project',
        `scope: project:${projectA.id}`,
        `projectId: ${projectA.id}`,
        'summary: Alpha facts',
        'updated: 2026-07-06',
        '---',
        '',
        '## Facts',
        formatMemoryEntryLine({
          content: 'Alpha uses GraphQL v2',
          origin: 'explicit',
          sourceRef: `xopc://chat/${coderId}`,
        }),
        '',
      ].join('\n'),
    ));

    const adaCtx = { agentId: adaAgentId, workspaceId: '/ws-home', conversationId: adaId };
    const coderCtx = { agentId: 'coder', workspaceId: '/ws-alpha', conversationId: coderId, projectId: projectA.id };

    // Ada can search coder (Project A) and writer (Project B)
    expect(canSearchConversation(config, adaCtx, coderId)).toBe(true);
    expect(canSearchConversation(config, adaCtx, writerId)).toBe(true);
    // Coder (Project A) can search Ada's personal chat and writer (Project B)
    expect(canSearchConversation(config, coderCtx, adaId)).toBe(true);
    expect(canSearchConversation(config, coderCtx, writerId)).toBe(true);

    // Automatic deepRecall policy remains strictly scoped to same agent/project/workspace
    expect(canRecallConversation(config, adaCtx, coderId)).toBe(false);
    expect(canRecallConversation(config, coderCtx, writerId)).toBe(false);
    expect(canRecallConversation(config, coderCtx, adaId)).toBe(false);

    // listSessionMetadata excludes Ada by default but includes Ada when includePersonalAgent=true
    expect(listSessionMetadata({ limit: 10 }).items.map(s => s.key)).not.toContain(adaId);
    expect(listSessionMetadata({ limit: 10, includePersonalAgent: true }).items.map(s => s.key)).toEqual(
      expect.arrayContaining([adaId, coderId, writerId]),
    );
  });

  it('still enforces owner-only, non-temporary, session-only markers, and session-scoped facts in active cross-session search', () => {
    const config = structuredClone(ConfigSchema.parse({}));
    const callerId = createConversation({ agentId: 'main', sourceChannel: 'webchat' }, '/ws', uuid('caller')).key;
    const tempId = createConversation({ agentId: 'coder', sourceChannel: 'webchat' }, '/ws-other', uuid('temp')).key;
    const narrowId = createConversation({ agentId: 'coder', sourceChannel: 'webchat' }, '/ws-other', uuid('narrow')).key;
    const groupId = createConversation({
      agentId: 'coder',
      sourceChannel: 'telegram',
      routing: { agentId: 'coder', source: 'telegram', accountId: 'default', peerKind: 'group', peerId: 'grp-1' },
    }, '/ws-other', uuid('group')).key;

    setSessionConfig(tempId, { userContextMode: 'temporary' }, '/ws-other');
    appendTranscriptEntry(narrowId, { role: 'user', content: '仅当前会话记住：这是秘密草稿', timestamp: Date.now() });

    const callerCtx = { agentId: 'main', workspaceId: '/ws', conversationId: callerId };

    expect(canSearchConversation(config, callerCtx, tempId)).toBe(false);
    expect(canSearchConversation(config, callerCtx, narrowId)).toBe(false);
    expect(canSearchConversation(config, callerCtx, groupId)).toBe(false);
    expect(canSearchHistoryEntry(callerCtx, narrowId, 'e1', '仅当前会话记住：秘密')).toBe(false);
    expect(canSearchHistoryEntry(callerCtx, narrowId, 'e2', 'Only in this chat: private note')).toBe(false);

    // Caller in temporary mode cannot search any other session
    const allowedId = createConversation({ agentId: 'writer', sourceChannel: 'webchat' }, '/ws-other', uuid('allowed')).key;
    expect(canSearchConversation(config, callerCtx, allowedId)).toBe(true);
    setSessionConfig(callerId, { userContextMode: 'temporary' }, '/ws');
    expect(canSearchConversation(config, callerCtx, allowedId)).toBe(false);
  });

  it('reads chronological transcript entries with time bounds, pagination, and voice transcripts', () => {
    const id = createConversation({ agentId: assistantAgentId('local-owner'), sourceChannel: 'webchat' }, '/ws', uuid('voice')).key;
    const e1 = appendTranscriptEntry(id, { role: 'user', content: 'Old topic from last month', timestamp: 1_000 });
    const e2 = appendTranscriptEntry(id, { role: 'assistant', content: 'Old reply', timestamp: 2_000 });
    const e3 = appendTranscriptEntry(id, {
      role: 'custom',
      customType: VOICE_TRANSCRIPT_TYPE,
      content: 'Spoken weekly update about Q4 roadmap',
      details: { role: 'user' },
      timestamp: 5_000,
    } as never);
    const e4 = appendTranscriptEntry(id, { role: 'assistant', content: 'Got it, tracking Q4 roadmap.', timestamp: 6_000 });
    const updateTime = getSqliteDatabase().prepare('UPDATE transcript_entries SET created_at = ? WHERE entry_id = ?');
    updateTime.run(1_000, e1.entry_id);
    updateTime.run(2_000, e2.entry_id);
    updateTime.run(5_000, e3.entry_id);
    updateTime.run(6_000, e4.entry_id);

    const windowPage = readSessionTranscriptEntries(id, { since: 4_000, until: 7_000, limit: 10 });
    expect(windowPage.total).toBe(2);
    expect(windowPage.hasMore).toBe(false);
    expect(windowPage.entries.map(e => ({ role: e.role, content: e.content }))).toEqual([
      { role: 'user', content: 'Spoken weekly update about Q4 roadmap' },
      { role: 'assistant', content: 'Got it, tracking Q4 roadmap.' },
    ]);

    const paged = readSessionTranscriptEntries(id, { offset: 0, limit: 2 });
    expect(paged.total).toBe(4);
    expect(paged.hasMore).toBe(true);
    expect(paged.entries).toHaveLength(2);
  });

  it('matches canShareConversationHistory exactly in batch mode across SQL LIKE rules, roles, bindings, and exceptions', () => {
    const config = structuredClone(ConfigSchema.parse({}));
    const sourceId = createConversation({ agentId: 'main', sourceChannel: 'webchat' }, '/ws', uuid('batch-source')).key;
    const okId = createConversation({ agentId: 'coder', sourceChannel: 'webchat' }, '/ws', uuid('batch-ok')).key;
    const cnOnlyLongGapId = createConversation({ agentId: 'coder', sourceChannel: 'webchat' }, '/ws', uuid('batch-cn-gap')).key;
    const cnZhiId = createConversation({ agentId: 'coder', sourceChannel: 'webchat' }, '/ws', uuid('batch-cn-zhi')).key;
    const cnBenciId = createConversation({ agentId: 'coder', sourceChannel: 'webchat' }, '/ws', uuid('batch-cn-benci')).key;
    const enChatLongGapId = createConversation({ agentId: 'coder', sourceChannel: 'webchat' }, '/ws', uuid('batch-en-chat')).key;
    const enSessionId = createConversation({ agentId: 'coder', sourceChannel: 'webchat' }, '/ws', uuid('batch-en-session')).key;
    const regexOnlyNotSqlId = createConversation({ agentId: 'coder', sourceChannel: 'webchat' }, '/ws', uuid('batch-regex-only')).key;
    const assistantMarkerId = createConversation({ agentId: 'coder', sourceChannel: 'webchat' }, '/ws', uuid('batch-assistant-marker')).key;
    const tempId = createConversation({ agentId: 'coder', sourceChannel: 'webchat' }, '/ws', uuid('batch-temp')).key;
    const groupId = createConversation({
      agentId: 'coder',
      sourceChannel: 'telegram',
      routing: { agentId: 'coder', source: 'telegram', accountId: 'default', peerKind: 'group', peerId: 'grp-batch' },
    }, '/ws', uuid('batch-group')).key;
    const unboundDmId = createConversation({
      agentId: 'coder',
      sourceChannel: 'telegram',
      sourceChatId: 'peer-unbound',
      routing: { agentId: 'coder', source: 'telegram', accountId: 'acct-1', peerKind: 'direct', peerId: 'peer-unbound' },
    }, '/ws', uuid('batch-unbound-dm')).key;
    const boundDmId = createConversation({
      agentId: 'coder',
      sourceChannel: 'telegram',
      sourceChatId: 'peer-bound',
      routing: { agentId: 'coder', source: 'telegram', accountId: 'acct-1', peerKind: 'direct', peerId: 'peer-bound' },
    }, '/ws', uuid('batch-bound-dm')).key;

    bindOwnerIdentity({ channel: 'telegram', accountId: 'acct-1', peerId: 'peer-bound' });
    setSessionConfig(tempId, { userContextMode: 'temporary' }, '/ws');

    // Source conversation has a narrow marker but must still be allowed via current-session exception.
    appendTranscriptEntry(sourceId, { role: 'user', content: 'only this chat secret', timestamp: Date.now() });
    appendTranscriptEntry(okId, { role: 'user', content: 'normal shareable note', timestamp: Date.now() });
    // Long gaps match SQL LIKE '%仅%当前会话%' and '%only%this%chat%' even though they exceed NARROW_SESSION_TEXT_RE distance.
    appendTranscriptEntry(cnOnlyLongGapId, { role: 'user', content: '仅在这段很长的上下文说明里提到当前会话生效', timestamp: Date.now() });
    appendTranscriptEntry(cnZhiId, { role: 'user', content: '只在当前会话记录这条', timestamp: Date.now() });
    appendTranscriptEntry(cnBenciId, { role: 'user', content: '仅限本次会话可见', timestamp: Date.now() });
    appendTranscriptEntry(enChatLongGapId, { role: 'user', content: 'ONLY keep this secret inside a very long note for THIS specific CHAT', timestamp: Date.now() });
    appendTranscriptEntry(enSessionId, { role: 'user', content: 'Only in this session please', timestamp: Date.now() });
    // Matches NARROW_SESSION_TEXT_RE ('仅这个对话') but NOT the original SQL LIKE branches; batch must preserve SQL semantics.
    appendTranscriptEntry(regexOnlyNotSqlId, { role: 'user', content: '仅这个对话使用', timestamp: Date.now() });
    // Assistant message containing narrow marker must NOT block conversation sharing (only user role counts).
    appendTranscriptEntry(assistantMarkerId, { role: 'assistant', content: 'only this chat echoed by assistant', timestamp: Date.now() });

    const allIds = [
      sourceId, okId, cnOnlyLongGapId, cnZhiId, cnBenciId,
      enChatLongGapId, enSessionId, regexOnlyNotSqlId, assistantMarkerId,
      tempId, groupId, unboundDmId, boundDmId,
    ];

    const batchWithSource = filterShareableConversationHistory(config, allIds, sourceId);
    for (const id of allIds) {
      expect(batchWithSource.has(id), `with sourceId: ${id}`).toBe(canShareConversationHistory(config, id, sourceId));
    }
    expect(batchWithSource.has(sourceId)).toBe(true);
    expect(batchWithSource.has(okId)).toBe(true);
    expect(batchWithSource.has(regexOnlyNotSqlId)).toBe(true);
    expect(batchWithSource.has(assistantMarkerId)).toBe(true);
    expect(batchWithSource.has(boundDmId)).toBe(true);
    expect(batchWithSource.has(cnOnlyLongGapId)).toBe(false);
    expect(batchWithSource.has(cnZhiId)).toBe(false);
    expect(batchWithSource.has(cnBenciId)).toBe(false);
    expect(batchWithSource.has(enChatLongGapId)).toBe(false);
    expect(batchWithSource.has(enSessionId)).toBe(false);
    expect(batchWithSource.has(tempId)).toBe(false);
    expect(batchWithSource.has(groupId)).toBe(false);
    expect(batchWithSource.has(unboundDmId)).toBe(false);

    // Without sourceConversationId, even sourceId is subject to narrow-marker filtering.
    const batchWithoutSource = filterShareableConversationHistory(config, allIds);
    for (const id of allIds) {
      expect(batchWithoutSource.has(id), `without sourceId: ${id}`).toBe(canShareConversationHistory(config, id));
    }
    expect(batchWithoutSource.has(sourceId)).toBe(false);

    // When userContext.enabled is false, nothing is shareable.
    const disabledConfig = structuredClone(config);
    disabledConfig.userContext.enabled = false;
    expect(filterShareableConversationHistory(disabledConfig, allIds, sourceId).size).toBe(0);

    // Verify idx_memory_entries_source_ref and idx_transcript_narrow_markers_conv indexes are used by SQLite query planner.
    const plan = getSqliteDatabase().prepare(`
      EXPLAIN QUERY PLAN
      SELECT d.scope_type FROM memory_entries e
      JOIN memory_docs d ON d.doc_id = e.doc_id
      WHERE e.source_ref = ?
    `).all(`xopc://chat/${okId}`) as Array<{ detail: string }>;
    expect(plan.some(row => row.detail.includes('idx_memory_entries_source_ref'))).toBe(true);

    const markerPlan = getSqliteDatabase().prepare(`
      EXPLAIN QUERY PLAN
      SELECT 1 FROM transcript_narrow_markers WHERE conversation_id = ? LIMIT 1
    `).all(okId) as Array<{ detail: string }>;
    expect(markerPlan.some(row => row.detail.includes('idx_transcript_narrow_markers_conv'))).toBe(true);

    // filterSearchableConversations matches canSearchConversation.
    const callerCtx = { agentId: 'main', workspaceId: '/ws', conversationId: sourceId };
    const searchableBatch = filterSearchableConversations(config, callerCtx, allIds);
    for (const id of allIds) {
      expect(searchableBatch.has(id), `searchableBatch: ${id}`).toBe(canSearchConversation(config, callerCtx, id));
    }
  });

  it('keeps transcript_narrow_markers consistent across insert, external update, replace, delete, and session delete', () => {
    const config = structuredClone(ConfigSchema.parse({}));
    const sourceId = createConversation({ agentId: 'main', sourceChannel: 'webchat' }, '/ws', uuid('sync-src')).key;
    const conv = createConversation({ agentId: 'coder', sourceChannel: 'webchat' }, '/ws', uuid('sync-target'));
    const targetId = conv.key;
    const transcriptId = conv.transcriptId!;

    expect(canShareConversationHistory(config, targetId, sourceId)).toBe(true);

    // 1. Insert user narrow marker -> blocked.
    const inserted = appendTranscriptEntry(targetId, { role: 'user', content: 'only this chat secret', timestamp: 1_000 });
    expect(canShareConversationHistory(config, targetId, sourceId)).toBe(false);

    // 2. External update removes marker -> unblocked; re-adding marker -> blocked again.
    expect(updateExternalTranscriptEntry(
      { conversationId: targetId, transcriptId },
      inserted.entry_id,
      { role: 'user', content: 'sanitized normal message', timestamp: 1_000 },
    )).toBe(true);
    expect(canShareConversationHistory(config, targetId, sourceId)).toBe(true);

    expect(updateExternalTranscriptEntry(
      { conversationId: targetId, transcriptId },
      inserted.entry_id,
      { role: 'user', content: '仅当前会话保留', timestamp: 1_000 },
    )).toBe(true);
    expect(canShareConversationHistory(config, targetId, sourceId)).toBe(false);

    // 3. replaceTranscriptRows removes marker -> unblocked.
    replaceTranscriptRows(targetId, [{ role: 'user', content: 'fresh clean transcript', timestamp: 2_000 }]);
    expect(canShareConversationHistory(config, targetId, sourceId)).toBe(true);

    // 4. Deleting the marked entry directly fires trigger -> unblocked.
    const markedAgain = appendTranscriptEntry(targetId, { role: 'user', content: 'Only in this session', timestamp: 3_000 });
    expect(canShareConversationHistory(config, targetId, sourceId)).toBe(false);
    getSqliteDatabase().prepare('DELETE FROM transcript_entries WHERE entry_id = ?').run(markedAgain.entry_id);
    expect(canShareConversationHistory(config, targetId, sourceId)).toBe(true);

    // 5. Deleting the session fires trigger -> removes marker rows cleanly.
    appendTranscriptEntry(targetId, { role: 'user', content: '只限当前会话', timestamp: 4_000 });
    expect(getSqliteDatabase().prepare('SELECT COUNT(*) AS n FROM transcript_narrow_markers WHERE conversation_id = ?').get(targetId)?.n).toBe(1);
    expect(deleteSessionRecord(targetId)).toBe(true);
    expect(getSqliteDatabase().prepare('SELECT COUNT(*) AS n FROM transcript_narrow_markers WHERE conversation_id = ?').get(targetId)?.n).toBe(0);
  });
});
