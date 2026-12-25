import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { listPendingHiddenContexts } from '../../storage/sqlite/hidden-context-repository.js';
import {
  closeXopcDatabase,
  getSqliteDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import {
  ChatPreviewAlreadyDoneError,
  ChatPreviewRevisionConflictError,
  ChatPreviewService,
} from '../service.js';

describe('ChatPreviewService', () => {
  beforeEach(() => {
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: ':memory:' });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
  });

  it('stores immutable revisions without creating a project', () => {
    const conversationId = createConversation({ agentId: 'main', sourceChannel: 'webchat' }).key;
    const service = new ChatPreviewService();
    const created = service.create(conversationId, {
      title: 'Login page',
      markup: '<main>Sign in</main>',
      styles: 'main { padding: 2rem; }',
      script: '',
      preferredHeight: 420,
    });

    expect(created.preview.conversationId).toBe(conversationId);
    expect(created.revision.sourceHash).toMatch(/^[a-f0-9]{64}$/);
    expect((getSqliteDatabase().prepare('SELECT count(*) AS count FROM projects').get() as { count: number }).count).toBe(0);

    const revised = service.revise(created.preview.id, {
      baseRevision: created.revision.sourceHash,
      markup: '<main>Welcome back</main>',
      styles: created.revision.styles,
      script: '',
    });
    expect(revised.revision.sourceHash).not.toBe(created.revision.sourceHash);
    expect(service.getRevision(created.preview.id, created.revision.sourceHash).markup).toContain('Sign in');
    expect(() => service.revise(created.preview.id, {
      baseRevision: created.revision.sourceHash,
      markup: '<main>Stale</main>',
      styles: '',
      script: '',
    })).toThrow(ChatPreviewRevisionConflictError);
  });

  it('rejects a preview for a missing conversation', () => {
    const service = new ChatPreviewService();
    expect(() => service.create(randomUUID(), {
      title: 'Detached', markup: '<main />', styles: '', script: '', preferredHeight: 480,
    })).toThrow();
  });

  it('persists micro-app state, finalizes cleanly, and writes hidden context for the conversation', () => {
    const conversation = createConversation({ agentId: 'main', sourceChannel: 'webchat' });
    const service = new ChatPreviewService();
    const created = service.create(conversation.key, {
      title: 'Vendor Comparison',
      markup: '<main>Compare</main>',
      styles: '',
      script: '',
      preferredHeight: 480,
      openInSidepane: true,
      initialState: { selectedVendor: 'A', weight: 0.6 },
    });

    expect(created.preview.openInSidepane).toBe(true);
    expect(created.preview.status).toBe('active');
    expect(created.preview.state).toEqual({ selectedVendor: 'A', weight: 0.6 });

    const saved = service.saveState(created.preview.id, {
      state: { selectedVendor: 'B', weight: 0.8 },
    });
    expect(saved.state).toEqual({ selectedVendor: 'B', weight: 0.8 });

    const finalized = service.submit(created.preview.id, {
      summary: 'Selected Vendor B with weight 0.8.',
    });
    expect(finalized.status).toBe('done');
    expect(finalized.state).toBeNull();
    expect(finalized.finalizedSummary).toBe('Selected Vendor B with weight 0.8.');
    expect(finalized.finalizedData).toEqual({ selectedVendor: 'B', weight: 0.8 });
    expect(finalized.finalizedAt).toBeTypeOf('number');

    expect(() => service.saveState(created.preview.id, {
      state: { selectedVendor: 'C' },
    })).toThrow(ChatPreviewAlreadyDoneError);

    // Idempotent second submit returns the same finalized record.
    expect(service.submit(created.preview.id, { summary: 'ignored' }).finalizedSummary)
      .toBe('Selected Vendor B with weight 0.8.');

    const hidden = listPendingHiddenContexts(conversation.key, conversation.transcriptId);
    expect(hidden).toHaveLength(1);
    expect(hidden[0]?.sourceKind).toBe('mcp_app_context');
    expect(hidden[0]?.summaryText).toContain('Vendor Comparison');
    expect(hidden[0]?.summaryText).toContain('Selected Vendor B with weight 0.8.');
  });
});
