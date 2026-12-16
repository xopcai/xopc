import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { gatewayFetch, outbox } = vi.hoisted(() => ({
  gatewayFetch: vi.fn(),
  outbox: new Map<string, unknown>(),
}));

vi.mock('./auth', () => ({
  gatewayFetch,
  getAccessProfile: vi.fn().mockResolvedValue({ gatewayUrl: 'http://localhost:8080' }),
  readProfile: vi.fn().mockResolvedValue({ gatewayId: 'gateway', deviceId: 'device' }),
}));

vi.mock('@xopcai/realtime-client', () => ({
  RealtimeClient: class {},
}));

vi.mock('./chat-outbox', () => ({
  readBrowserOutbox: vi.fn(async (conversationId: string) => outbox.get(conversationId)),
  writeBrowserOutbox: vi.fn(async (conversationId: string, value: unknown) => { outbox.set(conversationId, value); }),
  deleteBrowserOutbox: vi.fn(async (conversationId: string) => { outbox.delete(conversationId); }),
}));

import { BrowserChatClient, type BrowserChatSnapshot } from './chat-client';
import { readProfile } from './auth';

type ClientInternals = {
  profileIdentity?: { gatewayId: string; deviceId: string; gatewayPublicKey?: string };
  snapshot: BrowserChatSnapshot;
  turnClaim?: { endpointId: string; token: string };
  runTopic?: string;
  connectPanel(): void;
  reloadMessages(): Promise<void>;
  loadModels(): Promise<void>;
  onRealtimeEvent(topic: string, seq: number, event: string, data: unknown): Promise<void>;
  update(patch: Partial<BrowserChatSnapshot>): void;
};

function internals(client: BrowserChatClient): ClientInternals {
  return client as unknown as ClientInternals;
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function acceptedInput(_path: unknown, init: RequestInit): Promise<Response> {
  const command = JSON.parse(String(init.body));
  return Promise.resolve(response({ payload: {
    receipt: { conversationId: 'chat:one', clientMessageId: command.clientMessageId, transcriptId: 'transcript' },
    session: { transcriptId: 'transcript' }, inputState: { inputs: [] },
    agentConfig: { model: 'test/one', thinkingLevel: 'off', fixedModel: true, activityDetail: 'on', configVersion: 1 },
  } }));
}

function stubChrome() {
  const session = new Map<string, unknown>();
  const messages: Record<string, string> = {
    errorWaitQueuedMessage: 'Wait for the queued message to be delivered before sending another',
    errorSentStatusUnknown: 'Message sent, but the response status could not be refreshed. Reopen this chat to sync it.',
  };
  vi.stubGlobal('chrome', {
    i18n: { getMessage: (key: string) => messages[key] ?? key },
    storage: {
      session: {
        get: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(list.flatMap((key) => session.has(key) ? [[key, session.get(key)]] : []));
        }),
        set: vi.fn(async (values: Record<string, unknown>) => {
          Object.entries(values).forEach(([key, value]) => session.set(key, value));
        }),
        remove: vi.fn(async (keys: string | string[]) => {
          (Array.isArray(keys) ? keys : [keys]).forEach((key) => session.delete(key));
        }),
      },
      local: { get: vi.fn(), set: vi.fn() },
    },
  });
  return session;
}

function readyClient(): BrowserChatClient {
  const client = new BrowserChatClient();
  internals(client).profileIdentity = { gatewayId: 'gateway', deviceId: 'device' };
  internals(client).update({ conversationId: 'chat:one', transcriptId: 'transcript', endpointReady: true,
    modelConfig: { model: 'test/one', thinkingLevel: 'off', activityDetail: 'on', fixedModel: true, configVersion: 1 } });
  internals(client).turnClaim = { endpointId: 'browser:one', token: 'turn-token' };
  return client;
}

beforeEach(() => {
  vi.mocked(readProfile).mockResolvedValue({ gatewayId: 'gateway', deviceId: 'device' } as Awaited<ReturnType<typeof readProfile>>);
  gatewayFetch.mockReset();
  outbox.clear();
  stubChrome();
});

afterEach(() => vi.unstubAllGlobals());

it('tracks the panel lifetime without idle polling and recovers after worker disconnect', async () => {
  vi.useFakeTimers();
  const client = new BrowserChatClient();
  const onMessage = vi.fn(), onDisconnect = vi.fn(), postMessage = vi.fn(), disconnect = vi.fn();
  const connect = vi.fn(() => ({ onMessage: { addListener: onMessage }, onDisconnect: { addListener: onDisconnect },
    postMessage, disconnect }));
  vi.stubGlobal('chrome', { runtime: { connect } });
  vi.stubGlobal('document', { visibilityState: 'visible', removeEventListener: vi.fn() });
  try {
    internals(client).connectPanel();
    onMessage.mock.calls[0]![0]({ claim: { endpointId: 'browser:one', token: 'token' } });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ visible: true });
    expect(internals(client).snapshot.endpointReady).toBe(true);
    const recover = vi.fn(async () => {});
    Object.assign(client, { recoverOutbox: recover });
    internals(client).update({ pendingDelivery: true });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(recover).toHaveBeenCalledOnce();
    internals(client).update({ pendingDelivery: false });
    onDisconnect.mock.calls[0]![0]();
    expect(internals(client).snapshot.endpointReady).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(connect).toHaveBeenCalledTimes(2);
    client.stop();
    onDisconnect.mock.calls[1]![0]();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(connect).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

describe('BrowserChatClient delivery safety', () => {
  it.each([['test/configured', 'test/configured'], [undefined, '']])('creates locally using only the configured default %s', async (defaultId, expected) => {
    const client = readyClient();
    gatewayFetch.mockResolvedValue(response({ payload: { defaultId, models: [
      { id: 'test/first', name: 'First' },
      { id: 'test/configured', name: 'Configured', thinking: { mode: 'levels', initialValue: 'high' } },
    ] } }));
    await internals(client).loadModels();
    gatewayFetch.mockClear();
    vi.spyOn(client, 'openSession').mockResolvedValue(undefined);
    await client.createSession();
    expect(gatewayFetch).not.toHaveBeenCalled();
    expect([...outbox.values()]).toEqual([expect.objectContaining({ model: expected,
      thinkingLevel: defaultId ? 'high' : 'off' })]);
  });

  it('does not submit the previous conversation under a newly selected profile', async () => {
    const client = readyClient();
    vi.mocked(readProfile).mockResolvedValue({ gatewayId: 'other', deviceId: 'device' } as Awaited<ReturnType<typeof readProfile>>);
    await expect(client.send('old conversation text')).rejects.toThrow('errorChatChanged');
    expect(gatewayFetch).not.toHaveBeenCalled();
    expect(outbox.size).toBe(0);
  });
  it('retains the original outbox and ignores a receipt after profile switching', async () => {
    const client = readyClient();
    const creation = { agentId: 'main', projectId: null, execution: null, temporary: false,
      model: 'test/one', thinkingLevel: 'off' };
    outbox.set('creation:gateway:device:chat:one', creation);
    gatewayFetch.mockImplementation(async (path, init) => {
      vi.mocked(readProfile).mockResolvedValue({ gatewayId: 'other', deviceId: 'device' } as Awaited<ReturnType<typeof readProfile>>);
      return acceptedInput(path, init);
    });
    await expect(client.send('private draft')).resolves.toBe('queued');
    expect(outbox.get('creation:gateway:device:chat:one')).toEqual(creation);
    expect(outbox.has('input:creation:gateway:device:chat:one')).toBe(true);
    expect([...outbox.keys()].some(key => key.includes('other'))).toBe(false);
    expect(gatewayFetch).toHaveBeenCalledTimes(1);
    expect(gatewayFetch.mock.calls[0]?.[2]).toMatchObject({ gatewayId: 'gateway', deviceId: 'device' });
  });

  it('switches a session that already has a fixed model selection', async () => {
    const client = readyClient();
    internals(client).update({
      models: [
        { id: 'test/first', name: 'First' },
        { id: 'test/second', name: 'Second', thinking: { mode: 'levels', options: ['low'], initialValue: 'low' } },
      ],
      modelConfig: {
        model: 'test/first',
        thinkingLevel: 'high',
        activityDetail: 'on',
        configVersion: 7,
        fixedModel: true,
      },
    });
    gatewayFetch.mockResolvedValueOnce(response({
      payload: {
        model: 'test/second',
        thinkingLevel: 'low',
        configVersion: 8,
        fixedModel: true,
      },
    }));

    await client.updateModel('test/second');

    expect(gatewayFetch).toHaveBeenCalledWith('/api/sessions/chat%3Aone/agent-config', expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ model: 'test/second', thinkingLevel: 'low', configVersion: 7 }),
    }));
    expect(internals(client).snapshot.modelConfig).toEqual({
      model: 'test/second',
      thinkingLevel: 'low',
      activityDetail: 'on',
      configVersion: 8,
      fixedModel: true,
    });
  });

  it('keeps an uncertain delivery queued and blocks a second message', async () => {
    const client = readyClient();
    gatewayFetch
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await expect(client.send('hello')).resolves.toBe('queued');

    expect(internals(client).snapshot).toMatchObject({ submitting: false, pendingDelivery: true });
    expect(internals(client).snapshot.messages.at(-1)).toMatchObject({
      role: 'user',
      blocks: [{ type: 'text', text: 'hello' }],
    });
    expect(outbox.has('input:creation:gateway:device:chat:one')).toBe(true);
    await expect(client.send('send twice')).rejects.toThrow('queued message');
    expect(gatewayFetch).toHaveBeenCalledTimes(1);
    expect(gatewayFetch).toHaveBeenNthCalledWith(1, '/api/sessions/chat%3Aone/inputs', expect.objectContaining({ method: 'POST' }), expect.objectContaining({ gatewayId: 'gateway', deviceId: 'device' }));
  });

  it('rolls back an optimistic message when the Gateway rejects it', async () => {
    const client = readyClient();
    gatewayFetch
      .mockResolvedValueOnce(response({ error: { message: 'Invalid input' } }, 400));

    await expect(client.send('invalid')).rejects.toThrow('Invalid input');

    expect(internals(client).snapshot).toMatchObject({ submitting: false, pendingDelivery: false, messages: [] });
    expect(outbox.has('input:creation:gateway:device:chat:one')).toBe(false);
    expect(gatewayFetch).toHaveBeenNthCalledWith(1, '/api/sessions/chat%3Aone/inputs', expect.objectContaining({ method: 'POST' }), expect.objectContaining({ gatewayId: 'gateway', deviceId: 'device' }));
  });

  it('does not queue a message again after the Gateway accepted it', async () => {
    const client = readyClient();
    gatewayFetch
      .mockImplementationOnce(acceptedInput)
      .mockRejectedValueOnce(new TypeError('Could not refresh input state'));

    await expect(client.send('accepted')).resolves.toBe('sent');

    expect(internals(client).snapshot).toMatchObject({ submitting: false, pendingDelivery: false });
    expect(internals(client).snapshot.messages.at(-1)).toMatchObject({
      blocks: [{ type: 'text', text: 'accepted' }],
    });
    expect(internals(client).snapshot.error).toContain('Message sent');
    expect(outbox.has('input:creation:gateway:device:chat:one')).toBe(false);
    expect(gatewayFetch).toHaveBeenCalledTimes(2);
    expect(gatewayFetch).toHaveBeenNthCalledWith(1, '/api/sessions/chat%3Aone/inputs', expect.objectContaining({ method: 'POST' }), expect.objectContaining({ gatewayId: 'gateway', deviceId: 'device' }));
    expect(gatewayFetch).toHaveBeenNthCalledWith(2, '/api/sessions/chat%3Aone/input-state');
  });

  it('sends the source claim without changing the execution target', async () => {
    const client = readyClient();
    gatewayFetch.mockImplementationOnce(acceptedInput).mockResolvedValueOnce(response({ payload: { inputs: [] } }));
    await expect(client.send('continue on the selected Mac')).resolves.toBe('sent');
    expect(gatewayFetch.mock.calls.every(([path]) => !String(path).includes('/endpoint-tools/targets/'))).toBe(true);
    const body = JSON.parse(String(gatewayFetch.mock.calls[0][1].body));
    expect(body.origin).toEqual({ type: 'endpoint', endpointId: 'browser:one', token: 'turn-token' });
  });

  it('does not apply a late transcript response to a different chat', async () => {
    const client = readyClient();
    let finishRequest!: (value: Response) => void;
    gatewayFetch.mockReturnValueOnce(new Promise<Response>((resolve) => { finishRequest = resolve; }));

    const loading = internals(client).reloadMessages();
    internals(client).update({ conversationId: 'chat:two', messages: [] });
    finishRequest(response({ payload: { messages: [{ role: 'assistant', content: 'old chat' }] } }));
    await loading;

    expect(internals(client).snapshot.conversationId).toBe('chat:two');
    expect(internals(client).snapshot.messages).toEqual([]);
  });

  it('restores safe attachment metadata for attachment-only messages', async () => {
    const client = readyClient();
    gatewayFetch.mockResolvedValueOnce(response({
      payload: {
        messages: [{
          id: 'message-with-file',
          role: 'user',
          content: '',
          media: [{
            type: 'photo',
            mimeType: 'image/png',
            name: 'diagram.png',
            size: 2048,
            path: '/private/path/diagram.png',
            uri: 'media://inbound/diagram.png',
            data: 'must-not-reach-ui',
          }],
        }],
      },
    }));

    await internals(client).reloadMessages();

    expect(internals(client).snapshot.messages).toEqual([{
      id: 'message-with-file',
      role: 'user',
      blocks: [],
      attachments: [{ type: 'image', mimeType: 'image/png', name: 'diagram.png', size: 2048 }],
    }]);
    expect(JSON.stringify(internals(client).snapshot.messages)).not.toContain('/private/path');
    expect(JSON.stringify(internals(client).snapshot.messages)).not.toContain('media://');
  });
});

describe('composer delivery concurrency', () => {
  it('rejects a duplicate while the first input is in flight', async () => {
    const client = readyClient();
    let resolveBinding!: (response: Response) => void;
    gatewayFetch.mockImplementationOnce(() => new Promise(resolve => { resolveBinding = resolve; }))
      .mockImplementationOnce(acceptedInput);
    const first = client.send('one');
    await expect(client.send('two')).rejects.toThrow('Wait for the queued');
    await vi.waitFor(() => expect(resolveBinding).toBeTypeOf('function'));
    resolveBinding(response({ ok: true }));
    await first;
    expect(gatewayFetch.mock.calls.filter(([url]) => String(url).endsWith('/inputs'))).toHaveLength(1);
  });

  it('keeps an uncertain in-flight input on its original conversation after switching chats', async () => {
    const client = readyClient();
    let resolveInput!: (response: Response) => void;
    gatewayFetch.mockImplementationOnce(() => new Promise(resolve => { resolveInput = resolve; }));
    const sending = client.send('belongs to one');
    await vi.waitFor(() => expect(resolveInput).toBeTypeOf('function'));
    internals(client).update({ conversationId: 'chat:two' });
    resolveInput(response({ ok: true }));
    await expect(sending).resolves.toBe('queued');
    expect(gatewayFetch.mock.calls.map(([url]) => url)).toEqual(['/api/sessions/chat%3Aone/inputs']);
    expect(outbox.has('input:creation:gateway:device:chat:one')).toBe(true);
    expect(outbox.has('input:creation:gateway:device:chat:two')).toBe(false);
  });

  it('edits only queued text and keeps existing attachments and contexts on the server', async () => {
    const client = readyClient();
    gatewayFetch.mockResolvedValueOnce(response({ ok: true }))
      .mockResolvedValueOnce(response({ payload: { inputs: [{ id: 'input-one', version: 3, status: 'queued', content: 'edited' }] } }));
    await client.editInput('input-one', 2, 'edited');
    expect(JSON.parse(gatewayFetch.mock.calls[0][1].body as string)).toEqual({ version: 2, content: 'edited' });
    expect(internals(client).snapshot.queuedInputs?.[0].content).toBe('edited');
  });
});

describe('composer model and run state', () => {
  it('includes the selected fixed model version in the submitted input', async () => {
    const client = readyClient();
    internals(client).update({ modelConfig: { model: 'test/one', thinkingLevel: 'high', activityDetail: 'on', fixedModel: true, configVersion: 7 } });
    gatewayFetch.mockResolvedValueOnce(response({ ok: true }))
      .mockImplementationOnce(acceptedInput);
    await client.send('hello');
    const call = gatewayFetch.mock.calls.find(([url]) => String(url).endsWith('/inputs'))!;
    expect(JSON.parse(call[1].body as string).configVersion).toBe(7);
  });

  it('clears the previous stream when the next queued run starts', async () => {
    const client = readyClient();
    internals(client).update({ runId: 'old-run', streamingMessage: { id: 'old', role: 'assistant', blocks: [{ type: 'text', text: 'old response' }] } });
    internals(client).reloadMessages = vi.fn().mockResolvedValue(undefined);
    gatewayFetch.mockResolvedValueOnce(response({ payload: { activeRunId: 'new-run', inputs: [] } }));
    await client.refreshInputs();
    expect(internals(client).reloadMessages).toHaveBeenCalled();
    expect(internals(client).snapshot).toMatchObject({ runId: 'new-run', streamingMessage: { id: 'stream:new-run', blocks: [] } });
  });

  it('reduces thinking and tool events into the live assistant message', async () => {
    const client = readyClient();
    const state = internals(client);
    state.runTopic = 'run:run-one';
    state.update({ runId: 'run-one' });

    await state.onRealtimeEvent('run:run-one', 1, 'thinking_delta', {
      timestamp: 10,
      payload: { delta: 'inspect' },
    });
    await state.onRealtimeEvent('run:run-one', 2, 'tool_start', {
      timestamp: 20,
      payload: { toolCallId: 'call-1', toolName: 'read_file' },
    });
    await state.onRealtimeEvent('run:run-one', 3, 'tool_end', {
      timestamp: 30,
      payload: { toolCallId: 'call-1', toolName: 'read_file', status: 'success' },
    });
    await state.onRealtimeEvent('run:run-one', 4, 'assistant_delta', {
      timestamp: 40,
      payload: { messageId: 'answer-1', delta: 'done' },
    });

    expect(state.snapshot.streamingMessage?.blocks).toMatchObject([
      { type: 'thinking', text: 'inspect', streaming: false },
      { type: 'tool', toolCallId: 'call-1', status: 'done' },
      { type: 'text', text: 'done' },
    ]);
  });
});


describe('structured clarification handling', () => {
  it('displays approvals without automatically responding', async () => {
    const client = readyClient();
    const event = { id: 'approval', kind: 'approval', status: 'open', conversationId: 'chat:one',
      question: 'Continue?', version: 2, approval: { operation: 'Deploy' } };
    await internals(client).onRealtimeEvent('gateway', 1, 'clarification.updated', event);
    await internals(client).onRealtimeEvent('gateway', 2, 'clarification.updated', event);
    expect(gatewayFetch).not.toHaveBeenCalled();
    expect(internals(client).snapshot.clarification).toMatchObject({ kind: 'approval', approval: { operation: 'Deploy' } });
  });
  it('keeps a stable key when retrying an explicit decision after a lost response', async () => {
    const client = readyClient();
    await internals(client).onRealtimeEvent('gateway', 1, 'clarification.updated', {
      id: 'approval', kind: 'approval', status: 'open', conversationId: 'chat:one', question: 'Continue?', version: 1,
      approval: { operation: 'Deploy' },
    });
    gatewayFetch.mockRejectedValueOnce(new Error('offline'));
    await expect(client.respondToClarification('answer', { decision: 'approve' })).rejects.toThrow('offline');
    expect(internals(client).snapshot.clarification?.kind).toBe('approval');
    gatewayFetch.mockImplementation(async () => response({ ok: true, payload: { clarification: null } }));
    await client.respondToClarification('answer', { decision: 'approve' });
    const posts = gatewayFetch.mock.calls.filter(call => call[1]?.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(JSON.parse(posts[0][1].body)).toEqual(JSON.parse(posts[1][1].body));
    expect(JSON.parse(posts[0][1].body)).toMatchObject({ decision: 'approve', expectedVersion: 1 });
    expect(JSON.parse(posts[0][1].body).answer).toBeUndefined();
  });
});

describe('transcriptId hydration and recovery', () => {
  it('preserves transcriptId across reloadMessages when the session is absent from the session list', async () => {
    const client = readyClient();
    internals(client).update({ sessions: [], transcriptId: 'transcript-live' });
    gatewayFetch
      .mockResolvedValueOnce(response({ payload: { messages: [{ id: 'm1', role: 'assistant', content: 'hi' }] } }))
      .mockImplementationOnce(async (_path, init) => {
        const command = JSON.parse(String(init.body));
        expect(command.expectedTranscriptId).toBe('transcript-live');
        return response({ payload: {
          receipt: { conversationId: 'chat:one', clientMessageId: command.clientMessageId, transcriptId: 'transcript-live' },
          session: { transcriptId: 'transcript-live' }, inputState: { inputs: [] },
          agentConfig: { model: 'test/one', thinkingLevel: 'off', fixedModel: true, activityDetail: 'on', configVersion: 1 },
        } });
      })
      .mockResolvedValueOnce(response({ payload: { inputs: [] } }));

    await internals(client).reloadMessages();
    expect(internals(client).snapshot.transcriptId).toBe('transcript-live');
    await expect(client.send('next turn')).resolves.toBe('sent');
  });

  it('captures transcriptId returned by /messages payload', async () => {
    const client = readyClient();
    internals(client).update({ sessions: [], transcriptId: undefined });
    gatewayFetch.mockResolvedValueOnce(response({
      payload: { messages: [{ id: 'm1', role: 'assistant', content: 'hello' }], transcriptId: 'tx-from-messages' },
    }));

    await internals(client).reloadMessages();
    expect(internals(client).snapshot.transcriptId).toBe('tx-from-messages');
  });

  it('hydrates missing expectedTranscriptId and configVersion from agent-config before sending', async () => {
    const client = readyClient();
    internals(client).update({ sessions: [], transcriptId: undefined, modelConfig: undefined });
    gatewayFetch
      .mockResolvedValueOnce(response({
        payload: {
          model: 'test/one',
          thinkingLevel: 'off',
          fixedModel: true,
          configVersion: 4,
          transcriptId: 'hydrated-tx',
        },
      }))
      .mockImplementationOnce(async (_path, init) => {
        const command = JSON.parse(String(init.body));
        expect(command.expectedTranscriptId).toBe('hydrated-tx');
        expect(command.configVersion).toBe(4);
        return response({ payload: {
          receipt: { conversationId: 'chat:one', clientMessageId: command.clientMessageId, transcriptId: 'hydrated-tx' },
          session: { transcriptId: 'hydrated-tx' }, inputState: { inputs: [] },
          agentConfig: { model: 'test/one', thinkingLevel: 'off', fixedModel: true, activityDetail: 'on', configVersion: 4 },
        } });
      })
      .mockResolvedValueOnce(response({ payload: { inputs: [] } }));

    await expect(client.send('hydrated send')).resolves.toBe('sent');
    expect(gatewayFetch).toHaveBeenNthCalledWith(
      1,
      '/api/sessions/chat%3Aone/agent-config',
      {},
      expect.objectContaining({ gatewayId: 'gateway', deviceId: 'device' }),
    );
  });

  it('falls back to /api/sessions/resolve when agent-config omits transcriptId and throws a friendly error if still missing', async () => {
    const client = readyClient();
    internals(client).update({ sessions: [], transcriptId: undefined, modelConfig: undefined });
    gatewayFetch
      .mockResolvedValueOnce(response({
        payload: { model: 'test/one', thinkingLevel: 'off', fixedModel: true, configVersion: 2 },
      }))
      .mockResolvedValueOnce(response({ ok: false, error: 'Session not found' }, 404));

    await expect(client.send('missing identity')).rejects.toThrow('errorSessionSyncRequired');
  });

  it('refreshes modelConfig automatically after a 409 CONFIG_CHANGED rejection', async () => {
    const client = readyClient();
    gatewayFetch
      .mockResolvedValueOnce(response({ error: { code: 'CONFIG_CHANGED', message: 'Model configuration changed' } }, 409))
      .mockResolvedValueOnce(response({
        payload: { model: 'test/two', thinkingLevel: 'high', fixedModel: true, configVersion: 9, transcriptId: 'transcript' },
      }));

    await expect(client.send('stale config')).rejects.toThrow('Model configuration changed');
    await vi.waitFor(() => expect(internals(client).snapshot.modelConfig?.configVersion).toBe(9));
    expect(internals(client).snapshot.modelConfig?.model).toBe('test/two');
  });

  it('retries once with a refreshed endpoint claim on 401 INVALID_ENDPOINT', async () => {
    const client = readyClient();
    const sendMessage = vi.fn().mockResolvedValue({ claim: { endpointId: 'browser:one', token: 'fresh-token' } });
    vi.stubGlobal('chrome', {
      ...(globalThis as unknown as { chrome: Record<string, unknown> }).chrome,
      runtime: { sendMessage },
    });
    gatewayFetch
      .mockResolvedValueOnce(response({ error: { code: 'INVALID_ENDPOINT', message: 'Endpoint connection is not active' } }, 401))
      .mockImplementationOnce(acceptedInput)
      .mockResolvedValueOnce(response({ payload: { inputs: [] } }));

    await expect(client.send('after reconnect')).resolves.toBe('sent');
    const posts = gatewayFetch.mock.calls.filter(([url]) => String(url).endsWith('/inputs'));
    expect(posts).toHaveLength(2);
    expect(JSON.parse(String(posts[1][1].body)).origin).toEqual({
      type: 'endpoint',
      endpointId: 'browser:one',
      token: 'fresh-token',
    });
  });

  it('supports session rename, pin, reset, and delete operations', async () => {
    const client = readyClient();
    gatewayFetch
      .mockResolvedValueOnce(response({ ok: true }))
      .mockResolvedValueOnce(response({ items: [{ key: 'chat:one', name: 'Renamed', status: 'pinned', updatedAt: '2026-11-23T00:00:00Z' }] }));
    await client.renameSession('chat:one', 'Renamed');
    expect(gatewayFetch).toHaveBeenNthCalledWith(1, '/api/sessions/chat%3Aone/rename', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ name: 'Renamed' }),
    }));
    expect(internals(client).snapshot.sessions[0]).toMatchObject({ title: 'Renamed', pinned: true });

    gatewayFetch.mockReset();
    gatewayFetch
      .mockResolvedValueOnce(response({ ok: true, transcriptId: 'tx-reset' }))
      .mockResolvedValueOnce(response({ payload: { model: 'test/one', thinkingLevel: 'off', fixedModel: true, configVersion: 2, transcriptId: 'tx-reset' } }))
      .mockResolvedValueOnce(response({ items: [] }));
    await client.resetSession('chat:one');
    expect(internals(client).snapshot.transcriptId).toBe('tx-reset');
    expect(internals(client).snapshot.messages).toEqual([]);
  });
});

describe('P0-P2 resilience and conversation capabilities', () => {
  it('surfaces stream error event messages on snapshot.error instead of silently dropping them', async () => {
    const client = readyClient();
    const state = internals(client);
    state.runTopic = 'run:run-err';
    state.update({ runId: 'run-err', streamingMessage: { id: 'stream:run-err', role: 'assistant', blocks: [] } });
    gatewayFetch
      .mockResolvedValueOnce(response({ payload: { messages: [], transcriptId: 'transcript' } }))
      .mockResolvedValueOnce(response({ items: [] }));

    await state.onRealtimeEvent('run:run-err', 3, 'error', {
      timestamp: 100,
      payload: { error: { message: 'Provider rate limit exceeded' } },
    });

    expect(state.snapshot.runId).toBeUndefined();
    expect(state.snapshot.error).toBe('Provider rate limit exceeded');
  });

  it('discards a stuck pending outbox message and returns the unsent text', async () => {
    const client = readyClient();
    gatewayFetch.mockRejectedValueOnce(new TypeError('Offline'));
    await expect(client.send('unsent prompt')).resolves.toBe('queued');
    expect(internals(client).snapshot.pendingDelivery).toBe(true);
    expect(internals(client).snapshot.messages).toHaveLength(1);

    const restored = await client.discardPendingDelivery();
    expect(restored).toBe('unsent prompt');
    expect(internals(client).snapshot.pendingDelivery).toBe(false);
    expect(internals(client).snapshot.messages).toEqual([]);
    expect(outbox.has('input:creation:gateway:device:chat:one')).toBe(false);
  });

  it('loads earlier message pages using cursor pagination and deduplicates', async () => {
    const client = readyClient();
    gatewayFetch
      .mockResolvedValueOnce(response({
        payload: { messages: [{ id: 'm2', role: 'user', content: 'newer' }], transcriptId: 'transcript' },
        pagination: { hasMore: true, nextBeforeCursor: 'cursor-1' },
      }))
      .mockResolvedValueOnce(response({
        payload: { messages: [{ id: 'm1', role: 'user', content: 'older' }, { id: 'm2', role: 'user', content: 'newer' }] },
        pagination: { hasMore: false },
      }));

    await internals(client).reloadMessages();
    expect(internals(client).snapshot.hasMoreHistory).toBe(true);

    const added = await client.loadEarlierMessages();
    expect(added).toBe(1);
    expect(internals(client).snapshot.messages.map((message) => message.id)).toEqual(['m1', 'm2']);
    expect(internals(client).snapshot.hasMoreHistory).toBe(false);
  });

  it('replaces the latest user turn via /turns/:turnId/replace', async () => {
    const client = readyClient();
    gatewayFetch
      .mockResolvedValueOnce(response({ payload: { state: { activeRunId: 'run-replaced' } } }, 202))
      .mockResolvedValueOnce(response({ payload: { messages: [{ id: 'm1', turnId: 'turn-1', role: 'user', content: 'edited' }], transcriptId: 'transcript' } }));

    await client.replaceLatestTurn('turn-1', 'edited');
    expect(gatewayFetch).toHaveBeenNthCalledWith(
      1,
      '/api/sessions/chat%3Aone/turns/turn-1/replace',
      expect.objectContaining({ method: 'POST' }),
      expect.objectContaining({ gatewayId: 'gateway', deviceId: 'device' }),
    );
    const body = JSON.parse(String(gatewayFetch.mock.calls[0][1].body));
    expect(body).toMatchObject({
      expectedTranscriptId: 'transcript',
      configVersion: 1,
      content: 'edited',
      delivery: 'next',
    });
    expect(internals(client).snapshot.runId).toBe('run-replaced');
  });

  it('compacts session context and exports markdown', async () => {
    const client = readyClient();
    gatewayFetch
      .mockResolvedValueOnce(response({ ok: true, payload: { result: { compacted: true } } }))
      .mockResolvedValueOnce(response({ payload: { messages: [], transcriptId: 'transcript' } }))
      .mockResolvedValueOnce(response({ items: [] }))
      .mockResolvedValueOnce(response({ content: '# Chat Export\n\nHello' }));

    await expect(client.compactSession('chat:one')).resolves.toBe(true);
    await expect(client.exportSessionMarkdown('chat:one')).resolves.toBe('# Chat Export\n\nHello');
  });

  it('keeps media:// URIs out of snapshot.messages while loading inline image previews via /api/media/read', async () => {
    const client = readyClient();
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview-1');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    gatewayFetch
      .mockResolvedValueOnce(response({
        payload: {
          messages: [{
            id: 'img-msg',
            role: 'user',
            content: '',
            media: [{ type: 'photo', mimeType: 'image/png', name: 'chart.png', size: 128, uri: 'media://inbound/chart.png' }],
          }],
        },
      }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'image/png' } }));

    await internals(client).reloadMessages();
    expect(JSON.stringify(internals(client).snapshot.messages)).not.toContain('media://');
    expect(client.hasAttachmentPreview('img-msg', 0)).toBe(true);
    await expect(client.loadAttachmentPreview('img-msg', 0)).resolves.toBe('blob:preview-1');
    expect(gatewayFetch).toHaveBeenNthCalledWith(
      2,
      '/api/media/read?uri=media%3A%2F%2Finbound%2Fchart.png&conversationId=chat%3Aone',
    );
    client.stop();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:preview-1');
    createObjectURL.mockRestore();
    revokeObjectURL.mockRestore();
  });
});
