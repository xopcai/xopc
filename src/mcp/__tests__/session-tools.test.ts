import { createHash } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { assistantAgentId } from '../../assistant/repository.js';
import { CapabilityDispatcher, CapabilityError, type CapabilityContext } from '../../capabilities/runtime/dispatcher.js';
import { ConfigSchema } from '../../config/schema.js';
import { ProjectStore } from '../../projects/project-store.js';
import { readSessionSearchSnippet, readSessionSearchSnippetsBatch } from '../../session/search-snippet.js';
import { setSessionConfig } from '../../storage/sqlite/config-repository.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { searchSessionsFast } from '../../storage/sqlite/global-search-repository.js';
import {
  closeXopcDatabase,
  getSqliteDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { mcpSessionTools, registerSessionTools } from '../session-tools.js';
import { registerWorkspaceSearch } from '../workspace-search.js';

const uuid = (label: string) => {
  const h = createHash('sha256').update(label).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

function makeContext(overrides: Partial<CapabilityContext> = {}): CapabilityContext {
  return {
    principalId: 'mcp:test',
    surface: 'mcp',
    actor: { kind: 'integration', id: 'mcp:test' },
    scopes: ['workspace.read'],
    authorize: () => true,
    ...overrides,
  };
}

describe('MCP session tools batched privacy filtering, snippets, and cooperative yielding', () => {
  let dispatcher: CapabilityDispatcher;

  beforeEach(() => {
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: ':memory:' });
    seedTestAgentCatalog();
    const cfg = ConfigSchema.parse({});
    dispatcher = new CapabilityDispatcher();
    registerSessionTools(dispatcher, () => cfg);
    dispatcher.exposeToMcp('xopc.sessions.list', mcpSessionTools['xopc.sessions.list']);
    dispatcher.exposeToMcp('xopc.sessions.search', mcpSessionTools['xopc.sessions.search']);
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
  });

  it('produces identical snippets in batch mode vs single-session readSessionSearchSnippet', () => {
    const convA = createConversation({ agentId: 'main', sourceChannel: 'webchat', name: 'Conv A' }, '/ws', uuid('snip-a')).key;
    const convB = createConversation({ agentId: 'main', sourceChannel: 'webchat', name: 'Conv B' }, '/ws', uuid('snip-b')).key;
    const convC = createConversation({ agentId: 'main', sourceChannel: 'webchat', name: 'Conv C' }, '/ws', uuid('snip-c')).key;

    appendTranscriptEntry(convA, { role: 'user', content: 'alpha deployment checklist first draft', timestamp: 1_000 });
    appendTranscriptEntry(convA, { role: 'assistant', content: 'alpha alpha alpha detailed checklist review', timestamp: 2_000 });
    appendTranscriptEntry(convB, { role: 'user', content: 'only this chat alpha secret', timestamp: 3_000 });
    appendTranscriptEntry(convB, { role: 'assistant', content: 'alpha public summary note', timestamp: 4_000 });
    appendTranscriptEntry(convC, { role: 'user', content: 'completely unrelated content', timestamp: 5_000 });

    const canRead = (_id: string, _entryId: string, text: string) => !/only this chat/i.test(text);
    const batch = readSessionSearchSnippetsBatch([convA, convB, convC], 'alpha', canRead);

    expect(batch.get(convA)).toBe(readSessionSearchSnippet(convA, 'alpha', canRead));
    expect(batch.get(convB)).toBe(readSessionSearchSnippet(convB, 'alpha', canRead));
    expect(batch.get(convC)).toBe(readSessionSearchSnippet(convC, 'alpha', canRead));
    expect(batch.get(convB)).toContain('alpha public summary note');
    expect(batch.get(convC)).toBeUndefined();
  });

  it('preserves visibility rules, handoff ancestor exceptions, title fallback, and multi-page tail hits in search & list', async () => {
    const db = getSqliteDatabase();
    const projects = new ProjectStore();
    const projectA = projects.create({ name: 'Project A', workspaceRoot: '/ws-a' });
    const projectB = projects.create({ name: 'Project B', workspaceRoot: '/ws-b' });

    const setUpdatedAt = (id: string, ts: number) => {
      db.prepare('UPDATE sessions SET updated_at = ? WHERE conversation_id = ?').run(ts, id);
    };

    // Create 105 restricted sessions with newer timestamps so visible sessions land on page 2 (cursor = 100).
    const baseTs = 2_000_000;
    for (let i = 0; i < 105; i += 1) {
      const restrictedId = createConversation(
        { agentId: 'main', sourceChannel: 'webchat', projectId: projectA.id, name: `Restricted ${i}` },
        '/ws-a',
        uuid(`restricted-${i}`),
      ).key;
      appendTranscriptEntry(restrictedId, {
        role: 'user',
        content: `phoenixmarker ${i % 2 === 0 ? '仅当前会话保留' : 'Only in this session private'}`,
        timestamp: baseTs + 1_000 + i,
      });
      setUpdatedAt(restrictedId, baseTs + 1_000 + i);
    }

    // Hidden & personal assistant sessions must always stay excluded.
    const hiddenId = createConversation(
      {
        agentId: 'main',
        sourceChannel: 'webchat',
        projectId: projectA.id,
        hiddenFromSessionList: true,
        customData: { keepHiddenFromSessionList: true },
        name: 'Hidden',
      },
      '/ws-a',
      uuid('hidden-1'),
    ).key;
    appendTranscriptEntry(hiddenId, { role: 'user', content: 'phoenixmarker hidden', timestamp: baseTs + 500 });
    setUpdatedAt(hiddenId, baseTs + 500);

    const assistantId = createConversation(
      {
        agentId: assistantAgentId('local-owner'),
        sourceChannel: 'webchat',
        projectId: projectA.id,
        customData: { assistant: true },
        name: 'Ada',
      },
      '/ws-a',
      uuid('assistant-1'),
    ).key;
    appendTranscriptEntry(assistantId, { role: 'user', content: 'phoenixmarker assistant', timestamp: baseTs + 450 });
    setUpdatedAt(assistantId, baseTs + 450);

    // Visible session on page 2 matching by transcript.
    const visibleTailId = createConversation(
      { agentId: 'main', sourceChannel: 'webchat', projectId: projectA.id, name: 'Tail Match' },
      '/ws-a',
      uuid('visible-tail'),
    ).key;
    appendTranscriptEntry(visibleTailId, { role: 'user', content: 'phoenixmarker visible on page two', timestamp: baseTs + 400 });
    setUpdatedAt(visibleTailId, baseTs + 400);

    // Visible session on page 2 matching only by title.
    const titleOnlyId = createConversation(
      { agentId: 'main', sourceChannel: 'webchat', projectId: projectA.id, name: 'phoenixmarker Title Only' },
      '/ws-a',
      uuid('title-only'),
    ).key;
    appendTranscriptEntry(titleOnlyId, { role: 'user', content: 'unrelated body text', timestamp: baseTs + 350 });
    setUpdatedAt(titleOnlyId, baseTs + 350);

    // Direct handoff chain across projects: ancestor5 -> ancestor4 -> ... -> ancestor1 -> currentConv (project A).
    // ancestor1 is in project B AND has temporary mode, yet direct handoff ancestor (hop 1) must still be visible.
    // ancestor6 (hop 6) is beyond the 5-hop limit and must be excluded under projectA mcpProjectIds.
    let parentId: string | undefined;
    const chainIds: string[] = [];
    for (let hop = 6; hop >= 1; hop -= 1) {
      const id = createConversation(
        {
          agentId: 'main',
          sourceChannel: 'webchat',
          projectId: projectB.id,
          parentConversationId: parentId,
          name: `Hop ${hop}`,
        },
        '/ws-b',
        uuid(`hop-${hop}`),
      ).key;
      appendTranscriptEntry(id, { role: 'user', content: `phoenixmarker from hop ${hop}`, timestamp: baseTs + 200 + hop });
      setUpdatedAt(id, baseTs + 200 + hop);
      if (hop === 1) {
        setSessionConfig(id, { userContextMode: 'temporary' }, '/ws-b');
      }
      chainIds.push(id);
      parentId = id;
    }
    const [hop6Id, , , , , hop1Id] = chainIds;
    const currentConvId = createConversation(
      {
        agentId: 'main',
        sourceChannel: 'webchat',
        projectId: projectA.id,
        parentConversationId: hop1Id,
        name: 'Current Conv',
      },
      '/ws-a',
      uuid('current-conv'),
    ).key;
    appendTranscriptEntry(currentConvId, { role: 'user', content: 'phoenixmarker only this chat current', timestamp: baseTs + 300 });
    setUpdatedAt(currentConvId, baseTs + 300);

    const ctx = makeContext({
      conversationId: currentConvId,
      mcpProjectIds: [projectA.id],
    });

    const searchResult = await dispatcher.call('xopc.sessions.search', { query: 'phoenixmarker', limit: 20 }, ctx) as {
      items: Array<{ conversationId: string; snippet?: string }>;
    };
    const searchIds = searchResult.items.map(item => item.conversationId);

    // Expected visible items in updatedAt DESC order:
    // visibleTailId (400), titleOnlyId (350), currentConvId (300), hop5..hop1 (205..201)
    expect(searchIds).toContain(visibleTailId);
    expect(searchIds).toContain(titleOnlyId);
    expect(searchIds).toContain(currentConvId);
    expect(searchIds).toContain(hop1Id);
    expect(searchIds).not.toContain(hop6Id);
    expect(searchIds).not.toContain(hiddenId);
    expect(searchIds).not.toContain(assistantId);
    expect(searchIds).toHaveLength(8);
    expect(searchResult.items.find(item => item.conversationId === visibleTailId)?.snippet).toContain('phoenixmarker visible on page two');
    expect(searchResult.items.find(item => item.conversationId === titleOnlyId)?.snippet).toBeUndefined();

    // xopc.sessions.list must return accurate total, hasMore, and offset across pages.
    const listPage1 = await dispatcher.call('xopc.sessions.list', { limit: 3, offset: 0 }, ctx) as {
      items: Array<{ conversationId: string }>;
      total: number;
      hasMore: boolean;
    };
    expect(listPage1.total).toBe(8);
    expect(listPage1.hasMore).toBe(true);
    expect(listPage1.items.map(i => i.conversationId)).toEqual([visibleTailId, titleOnlyId, currentConvId]);

    const listPageTail = await dispatcher.call('xopc.sessions.list', { limit: 5, offset: 5 }, ctx) as {
      items: Array<{ conversationId: string }>;
      total: number;
      hasMore: boolean;
    };
    expect(listPageTail.total).toBe(8);
    expect(listPageTail.hasMore).toBe(false);
    expect(listPageTail.items).toHaveLength(3);

    // xopc.workspace.search delegates to xopc.sessions.search and sees the same filtered sessions.
    registerWorkspaceSearch(dispatcher);
    dispatcher.exposeToMcp('xopc.workspace.search', {});
    const workspaceRes = await dispatcher.call(
      'xopc.workspace.search',
      { query: 'phoenixmarker', kinds: ['session'], limitPerKind: 5 },
      ctx,
    ) as { hits: Array<{ kind: string; id: string }>; truncatedKinds?: string[] };
    expect(workspaceRes.hits.map(h => h.id)).toEqual(searchIds.slice(0, 5));
    expect(workspaceRes.truncatedKinds).toEqual(['session']);
  });

  it('re-checks assertCurrent and AbortSignal when yielding between pages', async () => {
    for (let i = 0; i < 120; i += 1) {
      const id = createConversation({ agentId: 'main', sourceChannel: 'webchat', name: `R ${i}` }, '/ws', uuid(`yield-${i}`)).key;
      appendTranscriptEntry(id, { role: 'user', content: 'yieldword only this chat', timestamp: Date.now() + i });
    }

    // 1. Authorization revoked between page 1 and page 2.
    let assertCalls = 0;
    const revokedCtx = makeContext({
      assertCurrent: () => {
        assertCalls += 1;
        // 1st call: dispatcher.validateInput, 2nd call: execute entry, 3rd call: after yielding before page 2
        if (assertCalls >= 3) {
          throw new CapabilityError('FORBIDDEN', 'MCP connection authorization changed');
        }
      },
    });
    await expect(
      dispatcher.call('xopc.sessions.search', { query: 'yieldword', limit: 10 }, revokedCtx),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // 2. Request aborted between page 1 and page 2.
    const controller = new AbortController();
    let listAssertCalls = 0;
    const abortCtx = makeContext({
      signal: controller.signal,
      assertCurrent: () => {
        listAssertCalls += 1;
        if (listAssertCalls === 2) {
          setImmediate(() => controller.abort());
        }
      },
    });
    await expect(
      dispatcher.call('xopc.sessions.list', { limit: 10, offset: 0 }, abortCtx),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('deduplicates canRead checks per conversation in searchSessionsFast', () => {
    const convId = createConversation({ agentId: 'main', sourceChannel: 'webchat', name: 'Starlight Session' }, '/ws', uuid('dedup-1')).key;
    for (let i = 0; i < 6; i += 1) {
      appendTranscriptEntry(convId, { role: 'user', content: `starlight message number ${i}`, timestamp: 1_000 + i });
    }

    const canRead = vi.fn((_id: string) => true);
    const result = searchSessionsFast('starlight', { limit: 10, canRead });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.conversationId).toBe(convId);
    expect(canRead).toHaveBeenCalledTimes(1);
  });

  it('uses batch filterReadable once across distinct conversations in searchSessionsFast', () => {
    const convA = createConversation({ agentId: 'main', sourceChannel: 'webchat', name: 'Nebula Alpha' }, '/ws', uuid('batch-fast-a')).key;
    const convB = createConversation({ agentId: 'main', sourceChannel: 'webchat', name: 'Nebula Beta' }, '/ws', uuid('batch-fast-b')).key;
    appendTranscriptEntry(convA, { role: 'user', content: 'nebula launch plan', timestamp: 1_000 });
    appendTranscriptEntry(convB, { role: 'user', content: 'nebula private draft', timestamp: 2_000 });

    const canRead = vi.fn((_id: string) => true);
    const filterReadable = vi.fn((ids: readonly string[]) => new Set(ids.filter(id => id === convA)));
    const result = searchSessionsFast('nebula', { limit: 10, canRead, filterReadable });

    expect(result.items.map(i => i.conversationId)).toEqual([convA]);
    expect(filterReadable).toHaveBeenCalledTimes(1);
    expect(canRead).not.toHaveBeenCalled();
  });
});
