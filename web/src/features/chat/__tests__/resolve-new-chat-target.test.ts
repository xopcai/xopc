import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useGatewayStore } from '@/stores/gateway-store';
import {
  composerDraftStorage,
  confirmSessionCommand,
  saveLocalSessionDraft,
} from '../session/local-session-drafts';
import { resolveNewChatTarget } from '../session/resolve-new-chat-target';
import type { SessionManager } from '../session/session-manager';

describe('local new conversation resolution', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    useGatewayStore.setState({ conversationId: 'gateway:user-a', baseUrl: 'http://gateway-a' });
  });

  it('never lists or reuses server empty shells', async () => {
    const createSession = vi.fn().mockResolvedValue({ key: 'new-id' });
    const loadSessions = vi.fn();
    const sessionMgr = { createSession, loadSessions } as unknown as SessionManager;
    const result = await resolveNewChatTarget({ sessionMgr, agentId: 'main', currentConversationId: 'old-id' });
    expect(result.conversationId).toBe('new-id');
    expect(loadSessions).not.toHaveBeenCalled();
    expect(createSession).toHaveBeenCalledOnce();
  });

  it('reuses a matching local draft with unsent composer content for the exact (agentId, projectId) scope', async () => {
    await saveLocalSessionDraft({
      conversationId: 'draft-empty-newer',
      createdAt: '2026-07-14T00:05:00.000Z',
      creation: { agentId: 'main', projectId: null, execution: null, temporary: false, model: '', thinkingLevel: 'off' },
    });
    await saveLocalSessionDraft({
      conversationId: 'draft-with-text',
      createdAt: '2026-07-14T00:01:00.000Z',
      creation: { agentId: 'main', projectId: null, execution: null, temporary: false, model: '', thinkingLevel: 'off' },
    });
    await composerDraftStorage('draft-with-text').write({
      text: 'unsent message',
      attachments: [],
      refs: [],
    });

    const createSession = vi.fn().mockResolvedValue({ key: 'fresh-id' });
    const sessionMgr = { createSession } as unknown as SessionManager;

    const reused = await resolveNewChatTarget({
      sessionMgr,
      agentId: 'main',
      projectId: null,
      forceNew: true,
      reuseLocalDraft: true,
    });
    expect(reused.kind).toBe('reuse');
    expect(reused.conversationId).toBe('draft-with-text');
    expect(createSession).not.toHaveBeenCalled();
  });

  it('strictly isolates reusable drafts across projects and agents', async () => {
    await saveLocalSessionDraft({
      conversationId: 'draft-no-project',
      createdAt: '2026-07-14T00:01:00.000Z',
      creation: { agentId: 'main', projectId: null, execution: null, temporary: false, model: '', thinkingLevel: 'off' },
    });
    await composerDraftStorage('draft-no-project').write({ text: 'general draft', attachments: [], refs: [] });

    await saveLocalSessionDraft({
      conversationId: 'draft-proj-a',
      createdAt: '2026-07-14T00:02:00.000Z',
      creation: { agentId: 'main', projectId: 'proj-a', execution: null, temporary: false, model: '', thinkingLevel: 'off' },
    });
    await composerDraftStorage('draft-proj-a').write({ text: 'project a draft', attachments: [], refs: [] });

    const createSession = vi.fn().mockResolvedValue({ key: 'fresh-id' });
    const sessionMgr = { createSession } as unknown as SessionManager;

    const projAResult = await resolveNewChatTarget({
      sessionMgr,
      agentId: 'main',
      projectId: 'proj-a',
      reuseLocalDraft: true,
    });
    expect(projAResult.conversationId).toBe('draft-proj-a');

    const projBResult = await resolveNewChatTarget({
      sessionMgr,
      agentId: 'main',
      projectId: 'proj-b',
      reuseLocalDraft: true,
    });
    expect(projBResult.kind).toBe('create');
    expect(projBResult.conversationId).toBe('fresh-id');

    const otherAgentResult = await resolveNewChatTarget({
      sessionMgr,
      agentId: 'researcher',
      projectId: 'proj-a',
      reuseLocalDraft: true,
    });
    expect(otherAgentResult.kind).toBe('create');
    expect(createSession).toHaveBeenCalledTimes(2);
  });

  it('does not reuse temporary, agentSetup, executionMode, or confirmed drafts', async () => {
    await saveLocalSessionDraft({
      conversationId: 'draft-confirmed',
      createdAt: '2026-07-14T00:01:00.000Z',
      creation: { agentId: 'main', projectId: null, execution: null, temporary: false, model: '', thinkingLevel: 'off' },
    });
    await confirmSessionCommand('draft-confirmed', 'transcript-1');

    await saveLocalSessionDraft({
      conversationId: 'draft-temp',
      createdAt: '2026-07-14T00:02:00.000Z',
      creation: { agentId: 'main', projectId: null, execution: null, temporary: true, model: '', thinkingLevel: 'off' },
    });
    await saveLocalSessionDraft({
      conversationId: 'draft-setup',
      createdAt: '2026-07-14T00:03:00.000Z',
      creation: { agentId: 'main', projectId: null, execution: null, temporary: false, agentSetup: true, model: '', thinkingLevel: 'off' },
    });

    const createSession = vi.fn().mockResolvedValue({ key: 'fresh-id' });
    const sessionMgr = { createSession } as unknown as SessionManager;

    const result = await resolveNewChatTarget({
      sessionMgr,
      agentId: 'main',
      projectId: null,
      reuseLocalDraft: true,
    });
    expect(result.kind).toBe('create');
    expect(result.conversationId).toBe('fresh-id');
    expect(createSession).toHaveBeenCalledOnce();
  });
});
