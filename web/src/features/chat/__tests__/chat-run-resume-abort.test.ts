import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import batchFixture from '../../../../../packages/gateway-contract/fixtures/clarification-v2.json';
import {
  hasPendingAgentRunForChat,
  readPendingAgentRunCursor,
  advancePendingAgentRunCursor,
  MessageSender,
  pendingAgentRunStorageKey,
  setPendingAgentRun,
} from '@/features/chat/messages/message-sender';
import type { MessagingCallbacks } from '@/features/chat/messages/message-sender';
import { fetchSessionActiveRun, resolveResumeRunId } from '@/features/chat/session/resolve-resume-run-id';
import { selectDisplayMessages } from '@/features/chat/session/chat-session-view';
import {
  clearEndpointTurnClaim,
  publishEndpointTurnClaim,
} from '@/features/endpoint-tools/turn-claim';
import type { RealtimeEventPayload } from '@xopcai/realtime-protocol';
import { contextRefWireToken, sessionInputCommandSchema, type AppContextEnvelope } from '@xopcai/gateway-contract';
import { SessionManager, SessionModelRequiredError } from '@/features/chat/session/session-manager';
import { savePendingSessionCommand, readPendingSessionCommand, clearPendingSessionCommand, readLocalSessionDraft, confirmSessionCommand, type LocalSessionDraft } from '@/features/chat/session/local-session-drafts';

const realtimeState = vi.hoisted(() => ({
  listener: undefined as undefined | {
    onEvent: (event: RealtimeEventPayload) => void;
    onGap?: (gap: { topic: string; requestedSeq: number; earliestSeq: number; recoverable: boolean }) => void;
  },
}));

vi.mock('@/lib/fetch', () => ({
  apiFetch: vi.fn(),
}));

vi.mock('@/stores/gateway-store', async () => {
  const { create } = await import('zustand');
  return { useGatewayStore: create(() => ({ token: 'test-token', onUnauthorized: () => {} })) };
});

vi.mock('@/features/gateway/gateway-realtime', () => ({
  subscribeRealtimeTopic: vi.fn((_topic: string, listener: typeof realtimeState.listener) => {
    realtimeState.listener = listener;
    return vi.fn();
  }),
}));

import { apiFetch } from '@/lib/fetch';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';

vi.mock('@/features/chat/session/local-session-drafts', () => ({
  readLocalSessionDraft: vi.fn(async () => undefined),
  readSessionTranscript: vi.fn(async () => 'transcript'),
  rememberSessionTranscript: vi.fn(), acknowledgeLocalSessionDraft: vi.fn(), saveLocalSessionDraft: vi.fn(),
  readPendingSessionCommand: vi.fn(async () => undefined), savePendingSessionCommand: vi.fn(),
  clearPendingSessionCommand: vi.fn(), confirmSessionCommand: vi.fn(),
}));

function acceptedInput(conversationId: string, clientMessageId: string, inputState: {
  inputs: Array<{ id: string; clientMessageId: string }>;
} = { inputs: [] }): Response {
  return new Response(JSON.stringify({ payload: { inputState,
    receipt: { conversationId, clientMessageId, transcriptId: 'transcript' }, session: { transcriptId: 'transcript' },
  } }), { status: 202 });
}

describe('resolveResumeRunId', () => {
  const conversationId = 'agent:main:webchat:default:direct:abc';
  const storage = new Map<string, string>();

  beforeEach(() => {
    vi.mocked(apiFetch).mockReset();
    storage.clear();
    realtimeState.listener = undefined;
    vi.stubGlobal('window', {
      location: { origin: 'http://localhost:3000' },
      dispatchEvent: vi.fn(),
    });
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, v);
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
      clear: () => storage.clear(),
    });
  });

  it('fetchSessionActiveRun reads gateway payload', async () => {
    vi.mocked(apiFetch).mockResolvedValue({
      ok: true,
      json: async () => ({ payload: { active: true, runId: 'run-gateway' } }),
    } as Response);

    await expect(fetchSessionActiveRun(conversationId)).resolves.toEqual({
      active: true,
      runId: 'run-gateway',
    });
  });

  it('prefers gateway active run and syncs sessionStorage', async () => {
    vi.mocked(apiFetch).mockResolvedValue({
      ok: true,
      json: async () => ({ payload: { active: true, runId: 'run-gateway' } }),
    } as Response);

    const runId = await resolveResumeRunId(conversationId);
    expect(runId).toBe('run-gateway');
    expect(sessionStorage.getItem(pendingAgentRunStorageKey(conversationId))).toContain('run-gateway');
  });

  it('clears stale sessionStorage when gateway authoritatively reports inactive', async () => {
    vi.mocked(apiFetch).mockResolvedValue({
      ok: true,
      json: async () => ({ payload: { active: false } }),
    } as Response);
    setPendingAgentRun(conversationId, 'run-local');

    const runId = await resolveResumeRunId(conversationId);
    expect(runId).toBeNull();
    expect(hasPendingAgentRunForChat(conversationId)).toBe(false);
  });

  it.each([true, false])('keeps a newer announced run while an older lookup resolves (remote active=%s)', active => {
    return (async () => {
      let reply!: (value: Response) => void;
      vi.mocked(apiFetch).mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
      setPendingAgentRun(conversationId, 'old');
      const lookup = resolveResumeRunId(conversationId);
      await Promise.resolve();
      setPendingAgentRun(conversationId, 'new');
      reply(Response.json({ payload: active ? { active: true, runId: 'old' } : { active: false } }));
      await expect(lookup).resolves.toBe('new');
      expect(sessionStorage.getItem(pendingAgentRunStorageKey(conversationId))).toContain('new');
    })();
  });

  it('falls back to sessionStorage only when the gateway lookup is unavailable', async () => {
    vi.mocked(apiFetch).mockRejectedValue(new Error('gateway starting'));
    setPendingAgentRun(conversationId, 'run-local');

    await expect(resolveResumeRunId(conversationId)).resolves.toBe('run-local');
  });
});

describe('selectDisplayMessages', () => {
  it('returns empty when view key mismatches session key', () => {
    expect(
      selectDisplayMessages({
        viewConversationId: 'a',
        conversationId: 'b',
        messages: [{ role: 'user', content: [], timestamp: 1 }],
        streamingMsg: null,
      }),
    ).toEqual([]);
  });
});

describe('MessageSender abort', () => {
  const conversationId = 'agent:main:webchat:default:direct:abort-me';
  const storage = new Map<string, string>();

  beforeEach(() => {
    vi.mocked(apiFetch).mockReset();
    storage.clear();
    vi.stubGlobal('window', {
      location: { origin: 'http://localhost:3000' },
      dispatchEvent: vi.fn(),
    });
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, v);
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
      clear: () => storage.clear(),
    });
  });

  it('clears pending run state after aborting so sidebar status can go idle', () => {
    const sender = new MessageSender();
    const internals = sender as unknown as {
      _abort: AbortController;
      _chatId: string;
      _trackedRunId?: string;
    };
    internals._abort = new AbortController();
    internals._chatId = conversationId;
    internals._trackedRunId = 'run-abort';
    setPendingAgentRun(conversationId, 'run-abort');
    vi.mocked(window.dispatchEvent).mockClear();

    sender.abort();

    expect(sender.isStreamingFor(conversationId)).toBe(false);
    expect(hasPendingAgentRunForChat(conversationId)).toBe(false);
    expect(window.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'xopc-pending-agent-run-changed' }),
    );
  });
});

describe('MessageSender terminal state', () => {
  const conversationId = 'agent:main:webchat:default:direct:complete-me';
  const storage = new Map<string, string>();

  beforeEach(() => {
    useChatSessionStore.setState({ sessions: { [conversationId]: { configVersion: 1 } } } as never);
    vi.mocked(apiFetch).mockReset();
    storage.clear();
    realtimeState.listener = undefined;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, v);
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
      clear: () => storage.clear(),
    });
    publishEndpointTurnClaim('web-test', 'test-turn-token');
  });

  it('rewinds a persisted cursor when the corresponding rendered buffer was lost on reload', async () => {
    const { subscribeRealtimeTopic } = await import('@/features/gateway/gateway-realtime');
    setPendingAgentRun(conversationId, 'reload-run');
    advancePendingAgentRunCursor(conversationId, 'reload-run', 42);
    const sender = new MessageSender();
    const pending = sender.resume('reload-run', conversationId, undefined, { replayFromStart: true });
    expect(vi.mocked(subscribeRealtimeTopic).mock.calls.at(-1)?.[2]).toBe(0);
    expect(readPendingAgentRunCursor(conversationId, 'reload-run')).toBe(0);
    advancePendingAgentRunCursor(conversationId, 'reload-run', 7);
    expect(readPendingAgentRunCursor(conversationId, 'reload-run')).toBe(7);
    sender.abort(false); await pending;
  });

  it('replays only the assistant output after the last steer already in history', async () => {
    const sender = new MessageSender();
    const onToken = vi.fn();
    const onUserMessage = vi.fn();
    const callbacks = { onToken, onUserMessage, onResult: vi.fn(), onError: vi.fn() } as unknown as MessagingCallbacks;
    const pending = sender.resume('reload-run', conversationId, callbacks, { replayFromStart: true, afterSteerId: 'saved-steer' });
    const event = (seq: number, name: string, payload: unknown) => realtimeState.listener!.onEvent({
      topic: 'run:reload-run', seq, event: name, data: { runId: 'reload-run', payload },
    });
    event(1, 'assistant_delta', { delta: 'Already in history' });
    event(2, 'user_message', { message: { role: 'user', content: 'Saved update', metadata: { steered: true, clientMessageId: 'saved-steer' } } });
    event(3, 'assistant_delta', { delta: 'New output' });
    expect(onUserMessage).not.toHaveBeenCalled();
    expect(onToken).toHaveBeenCalledExactlyOnceWith('New output', undefined, undefined);
    expect(readPendingAgentRunCursor(conversationId, 'reload-run')).toBe(3);
    sender.abort(false);
    await pending;
  });

  it('keeps a successor subscription intact when the predecessor promise finishes', async () => {
    const sender = new MessageSender();
    const oldResult = vi.fn(); const newResult = vi.fn();
    const oldCallbacks = { onResult: oldResult, onError: vi.fn() } as unknown as MessagingCallbacks;
    const newCallbacks = { onResult: newResult, onError: vi.fn() } as unknown as MessagingCallbacks;
    const old = sender.resume('old', conversationId, oldCallbacks);
    const oldListener = realtimeState.listener!;
    const next = sender.resume('new', conversationId, newCallbacks);
    const newListener = realtimeState.listener!;
    await expect(old).resolves.toBe(false);
    expect(sender.isTrackingRun(conversationId, 'new')).toBe(true);
    expect(hasPendingAgentRunForChat(conversationId)).toBe(true);
    const ended = (runId: string) => ({ topic: `run:${runId}`, seq: 1, event: 'run_end',
      data: { type: 'run_end', runId, conversationId, timestamp: Date.now(), payload: { status: 'success' } } });
    oldListener.onEvent(ended('old'));
    expect(oldResult).not.toHaveBeenCalled();
    expect(sender.isTrackingRun(conversationId, 'new')).toBe(true);
    newListener.onEvent(ended('new'));
    await expect(next).resolves.toBe(true);
    expect(newResult).toHaveBeenCalledOnce();
  });

  it('sends a fallback abort only for its own tracked execution', async () => {
    const sender = new MessageSender();
    const pending = sender.resume('old', conversationId);
    setPendingAgentRun(conversationId, 'new');
    vi.mocked(apiFetch).mockResolvedValue(Response.json({ ok: true }));
    sender.abort();
    await pending;
    expect(JSON.parse(String(vi.mocked(apiFetch).mock.calls.at(-1)?.[1]?.body))).toEqual({ runId: 'old' });
    expect(sessionStorage.getItem(pendingAgentRunStorageKey(conversationId))).toContain('new');
  });

  it.each(['ready', 'preparing', 'preparation_failed', 'not_received', 'already_confirmed'])('recovers %s materialization before the first input', async lifecycle => {
    useChatSessionStore.setState({ sessions: { [conversationId]: { localDraft: true, model: 'test/model' } } } as never);
    let draft: LocalSessionDraft | undefined = {
      conversationId, createdAt: new Date().toISOString(),
      creation: { agentId: 'main', model: 'test/model', thinkingLevel: 'off', temporary: false, projectId: null, execution: null },
      materialization: { commandId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', purpose: 'session_resources' },
    };
    const original = structuredClone(draft);
    if (lifecycle === 'already_confirmed') draft = undefined;
    vi.mocked(readLocalSessionDraft).mockImplementation(async () => draft);
    vi.mocked(confirmSessionCommand).mockImplementation(async () => { draft = undefined; });
    const receipt = { conversationId, clientMessageId: original.materialization!.commandId,
      transcriptId: 'transcript', lifecycle: lifecycle === 'not_received' ? 'preparing' : lifecycle };
    vi.mocked(apiFetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/agent-config')) return new Response(JSON.stringify({ ok: true, payload: {
        model: 'test/model', configVersion: 7, thinkingLevel: 'off',
        activityDetail: { default: 'on', override: null, effective: 'on', source: 'default' },
        effectiveWorkspacePath: '', workingDirectoryLocked: false, workspaceSource: 'agent_default_root', userContextMode: 'enabled',
      } }));
      if (String(url).includes('/input-receipts/')) {
        return lifecycle === 'not_received' ? new Response(null, { status: 404 })
          : new Response(JSON.stringify({ payload: { receipt, session: { transcriptId: 'transcript' } } }));
      }
      if (String(url).endsWith('/materialize')) {
        expect(JSON.parse(String(init?.body))).toEqual({ ...original.materialization, creation: original.creation });
        return new Response(JSON.stringify({ payload: { receipt } }), { status: 202 });
      }
      return acceptedInput(conversationId, JSON.parse(String(init?.body)).clientMessageId);
    });
    try {
      await expect(new MessageSender().send('first message', conversationId)).resolves.toBeUndefined();
      const requests = vi.mocked(apiFetch).mock.calls.filter(([url]) => String(url).endsWith('/inputs'));
      expect(requests).toHaveLength(1);
      const body = JSON.parse(String(requests[0][1]?.body));
      expect(sessionInputCommandSchema.safeParse(body).success).toBe(true);
      expect(body).toMatchObject({ kind: 'append', configVersion: 7, expectedTranscriptId: 'transcript', input: { content: 'first message' } });
      expect(draft).toBeUndefined();
    } finally {
      vi.mocked(readLocalSessionDraft).mockImplementation(async () => undefined);
      vi.mocked(confirmSessionCommand).mockReset();
    }
  });

  it('hydrates an empty local draft model before starting a conversation', async () => {
    let draft: LocalSessionDraft = {
      conversationId, createdAt: new Date().toISOString(),
      creation: { agentId: 'main', projectId: null, execution: null, temporary: false, model: '', thinkingLevel: 'off' },
    };
    vi.mocked(readLocalSessionDraft).mockImplementation(async () => structuredClone(draft));
    const loadConfigSpy = vi.spyOn(SessionManager.prototype, 'loadSessionAgentConfig').mockImplementation(async () => {
      draft = { ...draft, creation: { ...draft.creation, model: 'xopc-cloud/auto', thinkingLevel: 'low' } };
      return {
        localDraft: true, model: 'xopc-cloud/auto', thinkingLevel: 'low', fixedModel: false,
        activityDetail: { default: 'on', override: null, effective: 'on', source: 'default' },
        effectiveWorkspacePath: '', workingDirectoryLocked: false,
        workspaceSource: 'agent_default_root', userContextMode: 'enabled',
      };
    });
    vi.mocked(apiFetch).mockImplementation(async (_url, init) => acceptedInput(conversationId, JSON.parse(String(init?.body)).clientMessageId));
    try {
      await expect(new MessageSender().send('hello after onboard', conversationId)).resolves.toBeUndefined();
      expect(loadConfigSpy).toHaveBeenCalledWith(conversationId);
      const requests = vi.mocked(apiFetch).mock.calls.filter(([url]) => String(url).endsWith('/inputs'));
      expect(requests).toHaveLength(1);
      const body = JSON.parse(String(requests[0][1]?.body));
      expect(sessionInputCommandSchema.safeParse(body).success).toBe(true);
      expect(body).toMatchObject({ kind: 'start', creation: { model: 'xopc-cloud/auto', thinkingLevel: 'low' } });
    } finally {
      loadConfigSpy.mockRestore();
      vi.mocked(readLocalSessionDraft).mockImplementation(async () => undefined);
      vi.mocked(confirmSessionCommand).mockReset();
    }
  });

  it('throws SessionModelRequiredError instead of a raw ZodError when a draft still has no model', async () => {
    const draft: LocalSessionDraft = {
      conversationId, createdAt: new Date().toISOString(),
      creation: { agentId: 'main', projectId: null, execution: null, temporary: false, model: '', thinkingLevel: 'off' },
    };
    vi.mocked(readLocalSessionDraft).mockImplementation(async () => structuredClone(draft));
    const loadConfigSpy = vi.spyOn(SessionManager.prototype, 'loadSessionAgentConfig').mockResolvedValue({
      localDraft: true, model: '', thinkingLevel: 'off', fixedModel: false,
      activityDetail: { default: 'on', override: null, effective: 'on', source: 'default' },
      effectiveWorkspacePath: '', workingDirectoryLocked: false,
      workspaceSource: 'agent_default_root', userContextMode: 'enabled',
    });
    try {
      await expect(new MessageSender().send('hello without model', conversationId)).rejects.toBeInstanceOf(SessionModelRequiredError);
      expect(vi.mocked(apiFetch)).not.toHaveBeenCalled();
    } finally {
      loadConfigSpy.mockRestore();
      vi.mocked(readLocalSessionDraft).mockImplementation(async () => undefined);
      vi.mocked(confirmSessionCommand).mockReset();
    }
  });

  it('keeps an unconfirmed materialization recoverable when receipt lookup fails', async () => {
    const draft = { materialization: { commandId: 'pending', purpose: 'session_resources' } } as LocalSessionDraft;
    vi.mocked(readLocalSessionDraft).mockResolvedValue(draft);
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ error: { message: 'Gateway unavailable' } }), { status: 503 }));
    try {
      await expect(new MessageSender().send('first message', conversationId)).rejects.toThrow('Gateway unavailable');
      expect(vi.mocked(apiFetch).mock.calls.every(([url]) => String(url).includes('/input-receipts/'))).toBe(true);
      expect(confirmSessionCommand).not.toHaveBeenCalled();
    } finally {
      vi.mocked(readLocalSessionDraft).mockImplementation(async () => undefined);
    }
  });

  it.each(['file', 'session'] as const)('sends @ %s references without composer display fields and preserves them on retry', async kind => {
    const sender = new MessageSender();
    const reference = { refId: 'ref-1', kind, sourceId: 'source-1', expectedVersion: 'revision-1',
      title: '追踪验收测试', ...(kind === 'file' ? { fileKind: 'file' as const } : {}) };
    const original = structuredClone(reference);
    const content = `${contextRefWireToken(reference.refId)} hello`;
    vi.mocked(apiFetch).mockImplementation(async (_url, init) => acceptedInput(conversationId, JSON.parse(String(init?.body)).clientMessageId));

    await expect(sender.send(content, conversationId, undefined, undefined, undefined, undefined, undefined, [reference])).resolves.toBeUndefined();
    const body = JSON.parse(String(vi.mocked(apiFetch).mock.calls[0]?.[1]?.body));
    expect(sessionInputCommandSchema.safeParse(body).success).toBe(true);
    expect(body.input.contextRefs).toEqual([{ refId: 'ref-1', kind, sourceId: 'source-1', expectedVersion: 'revision-1' }]);
    expect(body.input.content).toBe(content);
    expect(reference).toEqual(original);
    expect(savePendingSessionCommand).toHaveBeenCalledWith(conversationId, expect.objectContaining({ input: body.input }));

    vi.mocked(apiFetch).mockClear();
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'Forbidden' } }), { status: 403 }));
    await expect(sender.send(content, conversationId, undefined, undefined, undefined, undefined, undefined, [reference])).rejects.toThrow('Forbidden');
    expect(sender.isSending).toBe(false);
    await sender.send(content, conversationId, undefined, undefined, undefined, undefined, undefined, [reference]);
    const retried = JSON.parse(String(vi.mocked(apiFetch).mock.calls[1]?.[1]?.body));
    expect(retried.input).toEqual(body.input);
  });

  it('freezes page context and attachments before waiting for an endpoint', async () => {
    clearEndpointTurnClaim();
    const sender = new MessageSender();
    const appContext: AppContextEnvelope = {
      version: 1, clientInstanceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      tabId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', sequence: 1, surface: 'web', capturedAt: 10,
      resourceRefs: [{ kind: 'note', id: 'note', revision: '1' }], selection: { text: 'Original draft', draft: true },
    };
    const original = structuredClone(appContext);
    const attachments = [{ type: 'file', name: 'Original.txt', data: 'original' }];
    const refs = [{ kind: 'note' as const, sourceId: 'note', expectedVersion: '1' }];
    vi.mocked(apiFetch).mockImplementation(async (_url, init) => acceptedInput(conversationId, JSON.parse(String(init?.body)).clientMessageId));
    const sending = sender.send('Review', conversationId, attachments, undefined, undefined, undefined, undefined, refs, appContext);
    await expect(sender.send('Concurrent', conversationId)).rejects.toThrow('already in progress');
    appContext.selection!.text = 'Different page';
    attachments[0].data = 'Changed';
    refs[0].expectedVersion = '2';
    expect(apiFetch).not.toHaveBeenCalled();
    publishEndpointTurnClaim('web-test', 'test-turn-token');
    await sending;
    const body = JSON.parse(String(vi.mocked(apiFetch).mock.calls[0]?.[1]?.body));
    expect(body.kind).toBe('append');
    expect(body.input.appContext).toEqual(original);
    expect(body.input.attachments[0].data).toBe('original');
    expect(body.input.contextRefs[0].expectedVersion).toBe('1');
    expect(sender.isSending).toBe(false);
  });

  it('retains the same context retry identity after failure, but changes it for a different snapshot', async () => {
    const sender = new MessageSender();
    const appContext: AppContextEnvelope = {
      version: 1, clientInstanceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      tabId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', sequence: 1, surface: 'web', capturedAt: 10,
      resourceRefs: [], selection: { text: 'Draft', draft: true },
    };
    vi.mocked(apiFetch).mockImplementation(async () => new Response(JSON.stringify({ error: { message: 'Conflict' } }), { status: 409 }));
    const send = () => sender.send('Review', conversationId, undefined, undefined, undefined, undefined, undefined, undefined, appContext);
    await expect(send()).rejects.toThrow();
    expect(sender.isSending).toBe(false);
    await expect(send()).rejects.toThrow();
    appContext.selection!.text = 'Changed';
    await expect(send()).rejects.toThrow();
    const bodies = vi.mocked(apiFetch).mock.calls.map(call => JSON.parse(String(call[1]?.body)));
    expect(bodies[0].clientMessageId).toBe(bodies[1].clientMessageId);
    expect(bodies[2].clientMessageId).not.toBe(bodies[0].clientMessageId);
  });

  it('rejects unsupported replacement snapshots before starting a send', async () => {
    const sender = new MessageSender();
    await expect(sender.send('Review', conversationId, undefined, undefined, undefined, undefined, 'turn', undefined,
      {} as AppContextEnvelope)).rejects.toThrow('requires a new input');
    expect(sender.isSending).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('retries transient failures with a byte-identical frozen request', async () => {
    const sender = new MessageSender();
    const appContext: AppContextEnvelope = {
      version: 1, clientInstanceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      tabId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', sequence: 1, surface: 'web', capturedAt: 10,
      resourceRefs: [], selection: { text: 'Original selection', draft: true },
    };
    vi.mocked(apiFetch).mockImplementationOnce(async () => {
      appContext.selection!.text = 'Later selection';
      return new Response('{}', { status: 503 });
    }).mockImplementationOnce(async (_url, init) => acceptedInput(conversationId, JSON.parse(String(init?.body)).clientMessageId));
    await sender.send('Review', conversationId, undefined, undefined, undefined, undefined, undefined, undefined, appContext);
    expect(apiFetch).toHaveBeenCalledTimes(2);
    const bodies = vi.mocked(apiFetch).mock.calls.map(call => call[1]?.body);
    expect(bodies[1]).toBe(bodies[0]);
    expect(JSON.parse(String(bodies[1])).input.appContext.selection.text).toBe('Original selection');
    expect(sender.isSending).toBe(false);
  });

  it('attributes replayed user messages to their run', () => {
    const sender = new MessageSender();
    const onUserMessage = vi.fn();
    const dispatch = sender as unknown as {
      _dispatchStreamEvent: (
        event: string,
        parsed: Record<string, unknown>,
        callbacks: Partial<MessagingCallbacks>,
      ) => void;
    };

    dispatch._dispatchStreamEvent('user_message', {
      runId: 'run-user-message',
      payload: { message: { role: 'user', content: 'follow up', timestamp: 42 } },
    }, { onUserMessage });

    expect(onUserMessage).toHaveBeenCalledWith(expect.objectContaining({
      role: 'user',
      turnId: 'run-user-message',
    }));
  });

  it('passes task update provenance through a realtime run start', () => {
    const sender = new MessageSender();
    const onStreamStart = vi.fn();
    const trigger = { entryId: 'entry-1', taskId: 'task-1', taskTitle: 'Check prices', kind: 'result' };
    const dispatch = sender as unknown as {
      _dispatchStreamEvent: (event: string, parsed: Record<string, unknown>,
        callbacks: Partial<MessagingCallbacks>) => void;
    };
    dispatch._dispatchStreamEvent('run_start', { runId: 'task-run',
      payload: { startsNewBubble: true, taskTrigger: trigger } }, { onStreamStart });
    expect(onStreamStart).toHaveBeenCalledWith('task-run', true, trigger, undefined);
  });

  afterEach(() => {
    clearEndpointTurnClaim();
  });

  it('submits task chat input through the task endpoint with an active-session guard', async () => {
    const sender = new MessageSender();
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({
      payload: { conversationId, state: { inputs: [] } },
    }), { status: 202, headers: { 'Content-Type': 'application/json' } }));

    await sender.send('continue', conversationId, undefined, undefined, undefined, 'task-1');

    expect(apiFetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/tasks/task-1/inputs'),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'X-Xopc-Expected-Session-Key': conversationId }),
      }),
    );
  });

  it('submits edited messages through the turn replacement endpoint', async () => {
    const sender = new MessageSender();
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({
      payload: { conversationId, state: { inputs: [] } },
    }), { status: 202, headers: { 'Content-Type': 'application/json' } }));

    await sender.send('edited', conversationId, undefined, 'medium', undefined, undefined, 'turn-old');

    expect(apiFetch).toHaveBeenCalledWith(
      expect.stringContaining(`/turns/turn-old/replace`),
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('clears a first response that finishes before the submission snapshot', async () => {
    const sender = new MessageSender();
    const onReplayGap = vi.fn(async () => {});
    const onResult = vi.fn();
    vi.mocked(apiFetch).mockImplementation(async (_url, init) =>
      acceptedInput(conversationId, JSON.parse(String(init?.body)).clientMessageId));

    await sender.send('hello', conversationId, undefined, 'off', {
      onInputAccepted: vi.fn(), onStreamStart: vi.fn(), onToken: vi.fn(),
      onThinking: vi.fn(), onThinkingEnd: vi.fn(), onToolStart: vi.fn(),
      onToolEnd: vi.fn(), onProgress: vi.fn(), onReplayGap, onResult, onError: vi.fn(),
    });

    expect(onReplayGap).toHaveBeenCalledOnce();
    expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ status: 'success' }));
  });

  it('recovers a durable clarification when a fast run suspends before stream subscription', async () => {
    const sender = new MessageSender();
    const onClarifyRequest = vi.fn(), onResult = vi.fn();
    vi.mocked(apiFetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/clarification')) return new Response(JSON.stringify({ payload: { clarification: {
        ...batchFixture, id: 'batch-wait', question: 'Publish content', kind: 'input', status: 'open', version: 1, createdAt: 100,
      } } }), { status: 200 });
      return acceptedInput(conversationId, JSON.parse(String(init?.body)).clientMessageId);
    });
    await sender.send('hello', conversationId, undefined, 'off', {
      onStreamStart: vi.fn(), onToken: vi.fn(), onThinking: vi.fn(), onThinkingEnd: vi.fn(),
      onToolStart: vi.fn(), onToolEnd: vi.fn(), onProgress: vi.fn(), onResult, onError: vi.fn(), onClarifyRequest,
    });
    expect(onClarifyRequest).toHaveBeenCalledWith(expect.objectContaining({ schemaVersion: 2, requestId: 'batch-wait', questions: batchFixture.questions }));
    expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ status: 'suspended' }));
  });

  it.each(['started', 'completed', 'terminal-before-replay', 'inactive-before-replay'] as const)('uses a matching run %s event received before the POST receipt', async kind => {
    const bus = new EventTarget();
    vi.stubGlobal('window', {
      location: { origin: 'http://localhost:3000' },
      dispatchEvent: vi.fn(bus.dispatchEvent.bind(bus)),
      addEventListener: bus.addEventListener.bind(bus),
      removeEventListener: bus.removeEventListener.bind(bus),
    });
    const sender = new MessageSender();
    const onReplayGap = vi.fn(async () => {});
    const onResult = vi.fn();
    let clientMessageId = '';
    vi.mocked(apiFetch).mockImplementation(async (url, init) => {
      if (String(url).includes('/input-receipts/')) return Response.json({ payload: {
        receipt: { conversationId, clientMessageId, inputId: 'own-input', transcriptId: 'transcript' },
        session: { transcriptId: 'transcript' }, execution: { runId: 'own-run', status: 'completed' },
      } });
      clientMessageId = JSON.parse(String(init?.body)).clientMessageId;
      const detail = { conversationId, inputId: 'own-input', clientMessageId, runId: 'own-run' };
      bus.dispatchEvent(new CustomEvent('run-started', { detail: { ...detail, clientMessageId: 'other-client', runId: 'other-run' } }));
      bus.dispatchEvent(new CustomEvent(kind === 'completed' ? 'run-completed' : 'run-started', { detail: { ...detail, ...(kind === 'completed' ? { status: 'success' } : {}) } }));
      return acceptedInput(conversationId, clientMessageId, { inputs: [{ id: 'own-input', clientMessageId }] });
    });
    const pending = sender.send('hello', conversationId, undefined, 'off', {
      onStreamStart: vi.fn(), onToken: vi.fn(), onThinking: vi.fn(), onThinkingEnd: vi.fn(),
      onToolStart: vi.fn(), onToolEnd: vi.fn(), onProgress: vi.fn(), onReplayGap, onResult, onError: vi.fn(),
    });
    if (kind !== 'completed') {
      await vi.waitFor(() => expect(sender.trackedRunId).toBe('own-run'));
      if (kind === 'terminal-before-replay') expect(sender.reconcileTerminal(conversationId, 'own-run', 'success')).toBe(true);
      else if (kind === 'inactive-before-replay') expect(sender.reconcileInactive(conversationId, 'own-run', true)).toBe(true);
      else realtimeState.listener?.onEvent({ topic: 'run:own-run', seq: 1, event: 'run_end',
        data: { runId: 'own-run', conversationId, payload: { status: 'success' } } });
    }
    await pending;
    expect(apiFetch).toHaveBeenCalledTimes(kind === 'inactive-before-replay' ? 2 : 1);
    expect(onResult).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ runId: 'own-run', status: 'success' }));
    if (kind !== 'started') expect(onReplayGap).toHaveBeenCalledExactlyOnceWith({ runId: 'own-run', terminal: true, signal: expect.any(AbortSignal) });
    else expect(onReplayGap).not.toHaveBeenCalled();
  });

  it.each(['headers', 'body'] as const)('cancels a fallback waiting for %s when the matching announcement arrives', async stage => {
    const bus = new EventTarget();
    vi.stubGlobal('window', {
      location: { origin: 'http://localhost:3000' },
      dispatchEvent: vi.fn(bus.dispatchEvent.bind(bus)),
      addEventListener: bus.addEventListener.bind(bus),
      removeEventListener: bus.removeEventListener.bind(bus),
    });
    const sender = new MessageSender();
    let clientMessageId = '';
    let pollSignal: AbortSignal | undefined;
    let reading = false;
    vi.mocked(apiFetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/input-state')) {
        pollSignal = init?.signal as AbortSignal;
        const waitForAbort = () => {
          reading = true;
          return new Promise<never>((_resolve, reject) => pollSignal!.addEventListener('abort', () => reject(pollSignal!.reason), { once: true }));
        };
        if (stage === 'headers') return waitForAbort();
        const response = Response.json({});
        response.json = waitForAbort;
        return response;
      }
      clientMessageId = JSON.parse(String(init?.body)).clientMessageId;
      return acceptedInput(conversationId, clientMessageId, { inputs: [{ id: 'own-input', clientMessageId }] });
    });
    const pending = sender.send('hello', conversationId);
    await vi.waitFor(() => expect(reading).toBe(true));
    const announce = (inputId: string) => bus.dispatchEvent(new CustomEvent('run-started', {
      detail: { conversationId, inputId, clientMessageId, runId: 'own-run' },
    }));
    announce('unrelated-input');
    expect(pollSignal?.aborted).toBe(false);
    announce('own-input');
    await vi.waitFor(() => expect(sender.trackedRunId).toBe('own-run'));
    expect(pollSignal?.aborted).toBe(true);
    realtimeState.listener?.onEvent({ topic: 'run:own-run', seq: 1, event: 'run_end',
      data: { runId: 'own-run', conversationId, payload: { status: 'success' } } });
    await pending;
  });

  it('follows an accepted queued first input until it finishes', async () => {
    const sender = new MessageSender();
    const onReplayGap = vi.fn(async () => {});
    const onResult = vi.fn();
    const streamingStatesAtNotification: boolean[] = [];
    vi.mocked(window.dispatchEvent).mockImplementation(event => {
      if (event.type === 'xopc-pending-agent-run-changed') {
        streamingStatesAtNotification.push(sender.isStreamingFor(conversationId));
      }
      return true;
    });
    let clientMessageId = '';
    vi.mocked(apiFetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/input-state')) {
        return new Response(JSON.stringify({ payload: { inputs: [] } }), { status: 200 });
      }
      if (String(url).includes('/input-receipts/')) {
        return Response.json({ payload: { receipt: { conversationId, inputId: 'input-queued', transcriptId: 'transcript', clientMessageId },
          session: { transcriptId: 'transcript' }, execution: { runId: 'finished-run', status: 'completed' } } });
      }
      clientMessageId = JSON.parse(String(init?.body)).clientMessageId;
      return acceptedInput(conversationId, clientMessageId, {
        inputs: [{ id: 'input-queued', clientMessageId }],
      });
    });

    await sender.send('hello', conversationId, undefined, 'off', {
      onStreamStart: vi.fn(), onToken: vi.fn(), onThinking: vi.fn(),
      onThinkingEnd: vi.fn(), onToolStart: vi.fn(), onToolEnd: vi.fn(),
      onProgress: vi.fn(), onReplayGap, onResult, onError: vi.fn(),
    });

    expect(apiFetch).toHaveBeenCalledWith(
      expect.stringContaining('/input-state'), expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(onReplayGap).toHaveBeenCalledExactlyOnceWith({ runId: 'finished-run', terminal: true, signal: expect.any(AbortSignal) });
    expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ runId: 'finished-run', status: 'success' }));
    expect(streamingStatesAtNotification.at(-1)).toBe(false);
  });

  it.each(['send', 'resume'] as const)(
    'marks the %s stream idle before notifying sidebar listeners',
    async (method) => {
      const sender = new MessageSender();
      const onInputAccepted = vi.fn();
      const streamingStatesAtNotification: boolean[] = [];
      vi.stubGlobal('window', {
        location: { origin: 'http://localhost:3000' },
        dispatchEvent: vi.fn((event: Event) => {
          if (event.type === 'xopc-pending-agent-run-changed') {
            streamingStatesAtNotification.push(sender.isStreamingFor(conversationId));
          }
          return true;
        }),
      });
      vi.mocked(apiFetch).mockImplementation(async (url, init) => {
        if (String(url).includes('/inputs')) {
          const submitted = JSON.parse(String(init?.body)) as { clientMessageId: string };
          return new Response(JSON.stringify({
            payload: {
              receipt: { conversationId, clientMessageId: submitted.clientMessageId, transcriptId: 'transcript' }, session: { transcriptId: 'transcript' },
              inputState: {
                activeRunId: 'run-complete',
                activeInputId: 'input-1',
                inputs: [{ id: 'input-1', clientMessageId: submitted.clientMessageId }],
              },
            },
          }), { status: 202, headers: { 'Content-Type': 'application/json' } });
        }
        throw new Error(`Unexpected request: ${String(url)}`);
      });

      let pending: Promise<unknown>;
      if (method === 'send') {
        pending = sender.send('hello', conversationId, undefined, undefined, {
          onInputAccepted, onStreamStart: vi.fn(), onToken: vi.fn(), onThinking: vi.fn(), onThinkingEnd: vi.fn(),
          onToolStart: vi.fn(), onToolEnd: vi.fn(), onProgress: vi.fn(), onResult: vi.fn(), onError: vi.fn(),
        });
      } else {
        setPendingAgentRun(conversationId, 'run-complete');
        streamingStatesAtNotification.length = 0;
        pending = sender.resume('run-complete', conversationId);
      }
      await vi.waitFor(() => expect(realtimeState.listener).toBeDefined());
      expect(onInputAccepted).toHaveBeenCalledTimes(method === 'send' ? 1 : 0);
      realtimeState.listener?.onEvent({
        topic: 'run:run-complete',
        seq: 1,
        event: 'run_end',
        data: {
          type: 'run_end',
          runId: 'run-complete',
          conversationId,
          timestamp: Date.now(),
          payload: { status: 'success' },
        },
      });
      await pending;

      expect(streamingStatesAtNotification).toEqual(method === 'send' ? [true, false] : [false]);
      expect(sender.isStreamingFor(conversationId)).toBe(false);
      expect(hasPendingAgentRunForChat(conversationId)).toBe(false);
    },
  );

  it('reports an expired resume run so the session state can return to idle', async () => {
    const sender = new MessageSender();
    vi.stubGlobal('window', {
      location: { origin: 'http://localhost:3000' },
      dispatchEvent: vi.fn(),
    });
    setPendingAgentRun(conversationId, 'run-expired');

    const pending = sender.resume('run-expired', conversationId);
    await vi.waitFor(() => expect(realtimeState.listener).toBeDefined());
    realtimeState.listener?.onGap?.({
      topic: 'run:run-expired', requestedSeq: 0, earliestSeq: 1, recoverable: false,
    });
    await expect(pending).resolves.toBe(false);

    expect(sender.isStreamingFor(conversationId)).toBe(false);
    expect(hasPendingAgentRunForChat(conversationId)).toBe(false);
  });

  it('settles from the sessions-topic terminal when run_end is lost', async () => {
    const sender = new MessageSender();
    const onResult = vi.fn();
    const callbacks = {
      onStreamStart: vi.fn(), onToken: vi.fn(), onThinking: vi.fn(), onThinkingEnd: vi.fn(),
      onToolStart: vi.fn(), onToolEnd: vi.fn(), onProgress: vi.fn(), onResult, onError: vi.fn(),
    } satisfies MessagingCallbacks;

    const pending = sender.resume('run-reconciled', conversationId, callbacks);
    await vi.waitFor(() => expect(realtimeState.listener).toBeDefined());
    expect(sender.reconcileTerminal(conversationId, 'run-reconciled', 'success')).toBe(true);
    await expect(pending).resolves.toBe(true);

    expect(onResult).toHaveBeenCalledWith({
      runId: 'run-reconciled', conversationId, status: 'success',
    });
    expect(hasPendingAgentRunForChat(conversationId)).toBe(false);
  });

  it('delivers an empty canonical task plan as a clear snapshot', async () => {
    const sender = new MessageSender();
    const onTaskPlanUpdated = vi.fn();
    const callbacks: MessagingCallbacks = {
      onStreamStart: vi.fn(),
      onToken: vi.fn(),
      onThinking: vi.fn(),
      onThinkingEnd: vi.fn(),
      onToolStart: vi.fn(),
      onToolEnd: vi.fn(),
      onProgress: vi.fn(),
      onTaskPlanUpdated,
      onResult: vi.fn(),
      onError: vi.fn(),
    };
    vi.stubGlobal('window', {
      location: { origin: 'http://localhost:3000' },
      dispatchEvent: vi.fn(),
    });
    vi.mocked(apiFetch).mockImplementation(async (url, init) => {
      if (String(url).includes('/inputs')) {
        const submitted = JSON.parse(String(init?.body)) as { clientMessageId: string };
        return new Response(JSON.stringify({
          payload: {
            receipt: { conversationId, clientMessageId: submitted.clientMessageId, transcriptId: 'transcript' }, session: { transcriptId: 'transcript' },
            inputState: {
              activeRunId: 'run-plan',
              activeInputId: 'input-plan',
              inputs: [{ id: 'input-plan', clientMessageId: submitted.clientMessageId }],
            },
          },
        }), { status: 202, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`Unexpected request: ${String(url)}`);
    });

    const pending = sender.send('clear todos', conversationId, undefined, undefined, callbacks);
    await vi.waitFor(() => expect(realtimeState.listener).toBeDefined());
    realtimeState.listener?.onEvent({
      topic: 'run:run-plan',
      seq: 1,
      event: 'task_plan_updated',
      data: {
        type: 'task_plan_updated',
        runId: 'run-plan',
        conversationId,
        timestamp: Date.now(),
        payload: {
          planId: 'session:todo', revision: 2, source: 'todo', scope: 'session', items: [],
        },
      },
    });
    realtimeState.listener?.onEvent({
      topic: 'run:run-plan',
      seq: 2,
      event: 'run_end',
      data: {
        type: 'run_end', runId: 'run-plan', conversationId, timestamp: Date.now(),
        payload: { status: 'success' },
      },
    });
    await pending;

    expect(onTaskPlanUpdated).toHaveBeenCalledWith({
      planId: 'session:todo',
      revision: 2,
      source: 'todo',
      scope: 'session',
      explanation: undefined,
      items: [],
    });
  });

  it('reconciles an already-confirmed pending command before sending a new message', async () => {
    const sender = new MessageSender();
    vi.mocked(readPendingSessionCommand).mockResolvedValueOnce({
      kind: 'append',
      clientMessageId: 'prev-id',
      expectedTranscriptId: 'transcript',
      configVersion: 1,
      delivery: 'next',
      input: { content: 'previous message' },
    });
    vi.mocked(apiFetch).mockImplementation(async (url, init) => {
      if (String(url).includes('/input-receipts/prev-id')) {
        return acceptedInput(conversationId, 'prev-id');
      }
      if (String(url).endsWith('/inputs')) {
        const submitted = JSON.parse(String(init?.body)) as { clientMessageId: string; input: { content: string } };
        expect(submitted.input.content).toBe('aa');
        expect(submitted.clientMessageId).not.toBe('prev-id');
        return acceptedInput(conversationId, submitted.clientMessageId);
      }
      throw new Error(`Unexpected request: ${String(url)}`);
    });

    await expect(sender.send('aa', conversationId)).resolves.toBeUndefined();
    expect(confirmSessionCommand).toHaveBeenCalledWith(conversationId, 'transcript');
  });

  it('clears a pending command confirmed NOT_RECEIVED before sending a different message', async () => {
    const sender = new MessageSender();
    vi.mocked(readPendingSessionCommand).mockResolvedValueOnce({
      kind: 'append',
      clientMessageId: 'stale-id',
      expectedTranscriptId: 'transcript',
      configVersion: 1,
      delivery: 'next',
      input: { content: 'failed message' },
    });
    vi.mocked(apiFetch).mockImplementation(async (url, init) => {
      if (String(url).includes('/input-receipts/stale-id')) {
        return Response.json({ error: { code: 'NOT_RECEIVED', message: 'Input has not been received' } }, { status: 404 });
      }
      if (String(url).endsWith('/inputs')) {
        const submitted = JSON.parse(String(init?.body)) as { clientMessageId: string; input: { content: string } };
        expect(submitted.input.content).toBe('aa');
        return acceptedInput(conversationId, submitted.clientMessageId);
      }
      throw new Error(`Unexpected request: ${String(url)}`);
    });

    await expect(sender.send('aa', conversationId)).resolves.toBeUndefined();
    expect(clearPendingSessionCommand).toHaveBeenCalledWith(conversationId, 'stale-id');
  });

  it('keeps the awaiting-confirmation guard when receipt lookup cannot confirm the previous input', async () => {
    const sender = new MessageSender();
    vi.mocked(clearPendingSessionCommand).mockClear();
    vi.mocked(readPendingSessionCommand).mockResolvedValueOnce({
      kind: 'append',
      clientMessageId: 'unknown-id',
      expectedTranscriptId: 'transcript',
      configVersion: 1,
      delivery: 'next',
      input: { content: 'previous message' },
    });
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Gateway unreachable'));

    await expect(sender.send('aa', conversationId)).rejects.toThrow('The previous input is awaiting confirmation');
    expect(clearPendingSessionCommand).not.toHaveBeenCalled();
  });

  it('confirms an already-received input without reposting when retrying the same message', async () => {
    const sender = new MessageSender();
    const onInputAccepted = vi.fn();
    vi.mocked(readPendingSessionCommand).mockResolvedValueOnce({
      kind: 'append',
      clientMessageId: 'same-id',
      expectedTranscriptId: 'transcript',
      configVersion: 1,
      delivery: 'next',
      input: { content: 'retry me' },
    });
    vi.mocked(apiFetch).mockImplementation(async (url) => {
      if (String(url).includes('/input-receipts/same-id')) {
        return acceptedInput(conversationId, 'same-id');
      }
      throw new Error(`Unexpected request: ${String(url)}`);
    });

    await expect(sender.send('retry me', conversationId, undefined, 'off', {
      onInputAccepted, onStreamStart: vi.fn(), onToken: vi.fn(),
      onThinking: vi.fn(), onThinkingEnd: vi.fn(), onToolStart: vi.fn(),
      onToolEnd: vi.fn(), onProgress: vi.fn(), onResult: vi.fn(), onError: vi.fn(),
    })).resolves.toBeUndefined();
    expect(onInputAccepted).toHaveBeenCalledOnce();
    expect(vi.mocked(apiFetch).mock.calls.some(([url]) => String(url).endsWith('/inputs'))).toBe(false);
  });

  it('recovers a committed input via receipt lookup when POST /inputs drops its response', async () => {
    const sender = new MessageSender();
    const onInputAccepted = vi.fn();
    let submittedId = '';
    vi.mocked(apiFetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/inputs')) {
        submittedId = JSON.parse(String(init?.body)).clientMessageId;
        return new Response('{"payload":', { status: 202 });
      }
      if (String(url).includes(`/input-receipts/${submittedId}`)) {
        return acceptedInput(conversationId, submittedId);
      }
      throw new Error(`Unexpected request: ${String(url)}`);
    });

    await expect(sender.send('hello', conversationId, undefined, 'off', {
      onInputAccepted, onStreamStart: vi.fn(), onToken: vi.fn(),
      onThinking: vi.fn(), onThinkingEnd: vi.fn(), onToolStart: vi.fn(),
      onToolEnd: vi.fn(), onProgress: vi.fn(), onResult: vi.fn(), onError: vi.fn(),
    })).resolves.toBeUndefined();
    expect(onInputAccepted).toHaveBeenCalledOnce();
    expect(confirmSessionCommand).toHaveBeenCalledWith(conversationId, 'transcript');
  });

  it('clears the pending command when POST /inputs returns 401 INVALID_ENDPOINT', async () => {
    const sender = new MessageSender();
    vi.mocked(clearPendingSessionCommand).mockClear();
    vi.mocked(apiFetch).mockResolvedValueOnce(
      Response.json({ error: { code: 'INVALID_ENDPOINT', message: 'Endpoint connection is not active' } }, { status: 401 }),
    );

    await expect(sender.send('hello', conversationId)).rejects.toThrow('Endpoint connection is not active');
    expect(clearPendingSessionCommand).toHaveBeenCalledWith(conversationId, expect.any(String));
  });
});
