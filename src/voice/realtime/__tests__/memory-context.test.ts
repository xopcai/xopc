import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentCatalogRepository } from '../../../agent-catalog/repository.js';
import type { ExecutionContext } from '../../../agent/context/execution-context.types.js';
import { ConfigSchema } from '../../../config/schema.js';
import { assistantAgentId } from '../../../assistant/repository.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import { updateSessionConfig } from '../../../storage/sqlite/config-repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../storage/sqlite/index.js';
import { parseMemoryDocument } from '../../../memory-store/markdown-parser.js';
import { removeDocIndex, upsertDocIndex } from '../../../memory-store/index-store.js';
import { notifyUserContextChange } from '../../../user-context/changes.js';
import { buildVoiceMemoryContext } from '../memory-context.js';

const retrieval = vi.hoisted(() => vi.fn());
vi.mock('../../../agent/context/execution-context.js', () => ({ buildExecutionContext: retrieval }));

let conversationId: string;
let context: ExecutionContext;
beforeEach(() => {
  resetXopcDatabaseSingletonForTest(); openXopcDatabase({ path: ':memory:' });
  const catalog = new AgentCatalogRepository(); catalog.ensureInitialized();
  const agentId = assistantAgentId('local-owner'); catalog.create({ id: agentId }, { ready: true });
  conversationId = createConversation({ agentId, sourceChannel: 'webchat', sourceChatId: '' }).key;
  context = { traceId: 'test', asOf: Date.now(), query: '', rules: [], goals: [], priorities: [] };
  retrieval.mockImplementation(() => context);
});
afterEach(() => { closeXopcDatabase(); resetXopcDatabaseSingletonForTest(); vi.clearAllMocks(); });

function seedProfileFacts(lines: string[], updatedAt = 1_700_000_000_000) {
  const doc = parseMemoryDocument(
    'PROFILE.md',
    [
      '---',
      'id: profile',
      'title: Profile',
      'kind: profile',
      'scope: global',
      'summary: Core profile',
      '---',
      '',
      '## Identity',
      ...lines.map((line) => `- ${line}`),
    ].join('\n'),
    updatedAt,
  );
  upsertDocIndex(doc, updatedAt);
  return doc;
}

function build(maxChars = 400) {
  return buildVoiceMemoryContext({ getConfig: () => ConfigSchema.parse({}), conversationId, workspaceId: '/workspace', history: [], maxChars });
}

describe('bounded native voice memory', () => {
  it('uses the canonical Agent id even when routing JSON is empty', () => {
    build();
    expect(retrieval).toHaveBeenCalledWith(expect.objectContaining({ agentId: assistantAgentId('local-owner') }));
  });

  it('keeps fitting facts when another retrieved item exceeds the budget and tracks only included sources', () => {
    const doc = seedProfileFacts(['x'.repeat(5000), 'Prefers to be called Alice.']);
    const aliceEntry = doc.entries.find((e) => e.cleanText === 'Prefers to be called Alice.')!;
    const snapshot = build()!;
    expect(snapshot.block.length).toBeLessThanOrEqual(400);
    expect(JSON.parse(snapshot.block).backgroundMemory).toMatchObject({ confirmedFacts: ['Prefers to be called Alice.'], omittedItems: 1 });
    expect(snapshot.references.map(item => item.id)).toEqual([aliceEntry.entryKey]);
    expect(snapshot.isCurrent()).toBe(true);
    removeDocIndex('profile');
    expect(snapshot.isCurrent()).toBe(false);
  });

  it('keeps the snapshot valid through unrelated settings writes and invalidates it when privacy changes', () => {
    seedProfileFacts(['Prefers to be called Alice.']);
    const snapshot = build()!;
    updateSessionConfig(conversationId, { responseLanguage: 'zh' }, '/workspace');
    expect(snapshot.isCurrent()).toBe(true);
    updateSessionConfig(conversationId, { userContextMode: 'off' }, '/workspace');
    expect(snapshot.isCurrent()).toBe(false);
  });

  it('signals relevant policy changes until the subscription is released', async () => {
    seedProfileFacts(['Prefers to be called Alice.']);
    const onChange = vi.fn(); const unsubscribe = build()!.subscribe(onChange);
    notifyUserContextChange({ kind: 'policy' }); await Promise.resolve();
    expect(onChange).toHaveBeenCalledOnce();
    unsubscribe(); notifyUserContextChange({ kind: 'policy' }); await Promise.resolve();
    expect(onChange).toHaveBeenCalledOnce();
  });

  it('reads Memory V2 indexed entries first and invalidates when updated', () => {
    const doc1 = parseMemoryDocument(
      'topics/voice-prefs.md',
      [
        '---',
        'id: topic:voice-prefs',
        'title: Voice Preferences',
        'kind: topic',
        'scope: global',
        'summary: User voice communication preferences',
        '---',
        '',
        '## Style',
        '- Keep voice answers brief and direct.',
      ].join('\n'),
      1_700_000_000_000,
    );
    upsertDocIndex(doc1, 1_700_000_000_000);

    const snapshot = buildVoiceMemoryContext({
      getConfig: () => ConfigSchema.parse({}),
      conversationId,
      workspaceId: '/workspace',
      history: [{ role: 'user', content: 'How should voice answers be formatted?', timestamp: 1_700_000_000_000 }],
      maxChars: 600,
    })!;
    expect(snapshot).toBeDefined();
    expect(JSON.parse(snapshot.block).backgroundMemory.knowledge).toContain(
      'Keep voice answers brief and direct.',
    );
    expect(snapshot.references.some((ref) => ref.kind === 'memory_v2')).toBe(true);
    expect(snapshot.isCurrent()).toBe(true);

    const doc2 = parseMemoryDocument(
      'topics/voice-prefs.md',
      [
        '---',
        'id: topic:voice-prefs',
        'title: Voice Preferences',
        'kind: topic',
        'scope: global',
        'summary: User voice communication preferences',
        '---',
        '',
        '## Style',
        '- Keep voice answers brief and direct.',
        '- Prefer Mandarin for status summaries.',
      ].join('\n'),
      1_700_000_005_000,
    );
    upsertDocIndex(doc2, 1_700_000_005_000);
    expect(snapshot.isCurrent()).toBe(false);
  });

  it('filters secrets and unrelated project docs while keeping profile entries even when newer topics exist', () => {
    upsertDocIndex(
      parseMemoryDocument(
        'PROFILE.md',
        [
          '---',
          'id: profile',
          'title: Profile',
          'kind: profile',
          'scope: global',
          'summary: Core profile',
          '---',
          '',
          '## Preferences',
          '- Prefer concise answers.',
          '- Secret token sk-live-1234567890abcdef1234567890abcdef should never leak.',
        ].join('\n'),
        1_700_000_000_000,
      ),
      1_700_000_000_000,
    );
    upsertDocIndex(
      parseMemoryDocument(
        'projects/secret-proj.md',
        [
          '---',
          'id: project:secret-proj',
          'title: Secret Project',
          'kind: project',
          'scope: project:proj-secret',
          'projectId: proj-secret',
          'summary: Private project context',
          '---',
          '',
          '## Rules',
          '- [pinned] Never mention Project Secret outside its workspace.',
        ].join('\n'),
        1_700_000_010_000,
      ),
      1_700_000_010_000,
    );
    upsertDocIndex(
      parseMemoryDocument(
        'topics/recent-notes.md',
        [
          '---',
          'id: topic:recent-notes',
          'title: Recent Notes',
          'kind: topic',
          'scope: global',
          'summary: Many newer unpinned items',
          '---',
          '',
          '## Notes',
          '- Unpinned topic note 1.',
          '- Unpinned topic note 2.',
          '- Unpinned topic note 3.',
          '- Unpinned topic note 4.',
          '- Unpinned topic note 5.',
        ].join('\n'),
        1_700_000_020_000,
      ),
      1_700_000_020_000,
    );

    const snapshot = build(800)!;
    expect(snapshot).toBeDefined();
    const bg = JSON.parse(snapshot.block).backgroundMemory;
    expect(bg.confirmedFacts).toContain('Prefer concise answers.');
    expect(JSON.stringify(bg)).not.toContain('sk-live-');
    expect(JSON.stringify(bg)).not.toContain('Project Secret');
  });
});
