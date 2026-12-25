import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  return {
    request: vi.fn(),
    history: vi.fn(),
    activeRun: vi.fn(),
    draft: vi.fn(),
    pendingInput: vi.fn(),
    reconcile: vi.fn(),
    cachedHistory: vi.fn(),
    rememberHistory: vi.fn(),
    listSecretRequests: vi.fn(),
    respondToSecretRequest: vi.fn(),
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    reconnect: vi.fn(),
    start: vi.fn(),
    currentState: vi.fn(() => 'connected'),
    currentTransportState: vi.fn(() => ({ phase: 'connected', generation: 1, networkStatus: 'online', attempt: 0 })),
    notifyCredentialsChanged: vi.fn(),
  };
});

vi.mock('@kit.BasicServicesKit', () => ({ BusinessError: class extends Error {} }));
vi.mock('@kit.NetworkKit', () => ({ http: { createHttp: vi.fn(), RequestMethod: { GET: 'GET' }, HttpDataType: { STRING: 0 } } }));
vi.mock('@kit.CoreFileKit', () => ({ fileIo: {} }));
vi.mock('@kit.ArkTS', () => ({ util: {} }));
vi.mock('../entry/src/main/ets/service/requestProof.ets', () => ({ signedHttpRequest: vi.fn() }));
vi.mock('../entry/src/main/ets/service/deviceCrypto.ets', () => ({ XopcDeviceCrypto: class { uuid() { return 'uuid-1'; } } }));
vi.mock('../entry/src/main/ets/service/secureStore.ets', () => ({ XopcSecureStore: class { read = vi.fn(); write = vi.fn(); } }));
vi.mock('../entry/src/main/ets/service/chatHistoryCache.ets', () => ({
  chatHistoryCache: { revision: () => 0, read: vi.fn(), readPage: vi.fn(), write: vi.fn(), writePage: vi.fn(), remove: vi.fn() },
}));
vi.mock('../entry/src/main/ets/service/chatSessionCache.ets', () => ({
  chatSessionCache: { peek: vi.fn(), read: vi.fn(), write: vi.fn() },
}));

vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({
  gatewaySession: {
    request: mocks.request,
    connectionRevision: () => 1,
    assertConnection: () => {},
    currentProfile: () => ({ gatewayId: 'gateway', deviceId: 'device' }),
  },
}));

vi.mock('../entry/src/main/ets/service/localSessionStore.ets', () => ({
  localSessionStore: {
    read: vi.fn().mockResolvedValue(undefined),
    scope: () => 'gateway:device',
    queued: async () => [],
    readCommand: vi.fn().mockResolvedValue(undefined),
    clearCommand: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../entry/src/main/ets/service/realtimeClient.ets', () => ({
  realtimeClient: {
    subscribe: mocks.subscribe,
    unsubscribe: mocks.unsubscribe,
    reconnect: mocks.reconnect,
    start: mocks.start,
    currentState: mocks.currentState,
    currentTransportState: mocks.currentTransportState,
    notifyCredentialsChanged: mocks.notifyCredentialsChanged,
    environment: () => ({}),
    supportsClarificationV2: () => true,
    turnClaim: () => ({ deviceId: 'device', generation: 1 }),
  },
}));

import {
  SECRET_REQUEST_SINGLE_KEY,
  XopcSecretRequestView,
  buildSecretSubmission,
  canSaveSecretRequest,
  canUseSecretReference,
  extractSecretRequestErrorMessage,
  hasOwnSecretValue,
  readOwnSecretValue,
  secretValuesFromMap,
  upsertSecretRequest,
  validateSecretPageUrl,
  validateSecretReference,
  withOwnSecretValue,
} from '../entry/src/main/ets/model/chat.ets';
import { XopcHttpError } from '../entry/src/main/ets/service/transport.ets';
import { XopcChatRepository } from '../entry/src/main/ets/repository/chatRepository.ets';
import { XopcChatViewModel } from '../entry/src/main/ets/viewmodel/chatViewModel.ets';
import { realtimeClient } from '../entry/src/main/ets/service/realtimeClient.ets';

function makeRequest(overrides: Partial<XopcSecretRequestView> = {}): XopcSecretRequestView {
  return {
    requestId: 'req-1',
    conversationId: 'conv-1',
    runId: 'run-1',
    toolCallId: 'tool-1',
    label: 'OpenAI API Key',
    reason: 'Required to run the integration check.',
    delivery: 'tool',
    status: 'pending',
    supportsReference: false,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('HarmonyOS secret request model helpers', () => {
  it('validates http(s) URLs with non-empty host and rejects unsafe schemes or userinfo', () => {
    expect(validateSecretPageUrl('https://platform.openai.com/api-keys')).toEqual({
      href: 'https://platform.openai.com/api-keys',
      host: 'platform.openai.com',
    });
    expect(validateSecretPageUrl('http://localhost:8080/token')).toEqual({
      href: 'http://localhost:8080/token',
      host: 'localhost',
    });
    expect(validateSecretPageUrl('https://[::1]:8443/keys')).toEqual({
      href: 'https://[::1]:8443/keys',
      host: '[::1]',
    });

    expect(validateSecretPageUrl(undefined)).toBeUndefined();
    expect(validateSecretPageUrl('')).toBeUndefined();
    expect(validateSecretPageUrl('javascript:alert(1)')).toBeUndefined();
    expect(validateSecretPageUrl('data:text/html,<script>alert(1)</script>')).toBeUndefined();
    expect(validateSecretPageUrl('file:///etc/passwd')).toBeUndefined();
    expect(validateSecretPageUrl('https:///no-host')).toBeUndefined();
    expect(validateSecretPageUrl('https://user:pass@example.com/keys')).toBeUndefined();
    expect(validateSecretPageUrl('https://example.com/a b')).toBeUndefined();
  });

  it('gates password manager reference mode on supportsReference && !fields?.length', () => {
    expect(canUseSecretReference(makeRequest({ supportsReference: false }))).toBe(false);
    expect(canUseSecretReference(makeRequest({ supportsReference: true }))).toBe(true);
    expect(canUseSecretReference(makeRequest({ supportsReference: true, fields: [] }))).toBe(true);
    expect(canUseSecretReference(makeRequest({
      supportsReference: true,
      fields: [{ id: 'username', label: 'Username' }],
    }))).toBe(false);
  });

  it('validates op:// secret references strictly', () => {
    expect(validateSecretReference('op://Private/GitHub/token')).toBe(true);
    expect(validateSecretReference('op://Work/API/Section/secret?attribute=otp')).toBe(true);
    expect(validateSecretReference('')).toBe(false);
    expect(validateSecretReference('https://example.com')).toBe(false);
    expect(validateSecretReference('op://VaultOnly')).toBe(false);
    expect(validateSecretReference('op://Vault/Item')).toBe(false);
    expect(validateSecretReference('op://Vault/Item/field\nextra')).toBe(false);
    expect(validateSecretReference('op://Vault/Item/' + 'a'.repeat(1020))).toBe(false);
  });

  it('validates and builds submissions for single, multi-field, and reference modes', () => {
    const singleReq = makeRequest({ supportsReference: true });
    expect(canSaveSecretRequest(singleReq, false, {}, '')).toBe(false);
    expect(canSaveSecretRequest(singleReq, false, { [SECRET_REQUEST_SINGLE_KEY]: '   ' }, '')).toBe(false);
    expect(canSaveSecretRequest(singleReq, false, { [SECRET_REQUEST_SINGLE_KEY]: 'sk-123' }, '')).toBe(true);
    expect(buildSecretSubmission(singleReq, false, { [SECRET_REQUEST_SINGLE_KEY]: 'sk-123' }, '')).toEqual({
      action: 'save',
      value: 'sk-123',
    });

    expect(canSaveSecretRequest(singleReq, true, {}, 'op://Private/OpenAI/key')).toBe(true);
    expect(buildSecretSubmission(singleReq, true, {}, '  op://Private/OpenAI/key  ')).toEqual({
      action: 'save',
      reference: { provider: 'one_password', reference: 'op://Private/OpenAI/key' },
    });

    const multiReq = makeRequest({
      supportsReference: true,
      fields: [
        { id: 'client_id', label: 'Client ID', required: true, secret: false },
        { id: 'client_secret', label: 'Client Secret', required: true, secret: true },
        { id: 'tenant', label: 'Tenant', required: false, secret: false },
      ],
    });
    expect(canSaveSecretRequest(multiReq, true, {}, 'op://Private/OAuth/secret')).toBe(false);
    expect(canSaveSecretRequest(multiReq, false, { client_id: 'cid' }, '')).toBe(false);
    expect(canSaveSecretRequest(multiReq, false, { client_id: 'cid', client_secret: 'csec' }, '')).toBe(true);
    expect(buildSecretSubmission(multiReq, false, { client_id: 'cid', client_secret: 'csec', tenant: '  ' }, '')).toEqual({
      action: 'save',
      values: { client_id: 'cid', client_secret: 'csec' },
    });
  });

  it('extracts backend 422 reference_unreadable error messages from XopcHttpError.body', () => {
    const err422 = new XopcHttpError(
      422,
      JSON.stringify({
        ok: false,
        error: {
          code: 'reference_unreadable',
          message: 'Could not read the secret from the secret provider "1Password". Unlock it and try again, or enter the value.',
        },
      }),
    );
    expect(extractSecretRequestErrorMessage(err422)).toBe(
      'Could not read the secret from the secret provider "1Password". Unlock it and try again, or enter the value.',
    );

    expect(extractSecretRequestErrorMessage(new XopcHttpError(422, ''), true)).toContain('密码管理器');
    expect(extractSecretRequestErrorMessage(new XopcHttpError(403, ''), false)).toContain('permission');
    expect(extractSecretRequestErrorMessage(new XopcHttpError(409, ''), false)).toContain('no longer pending');
  });

  it('keeps supportsReference false on realtime inserts until authoritative GET confirms', () => {
    const realtimeNew = makeRequest({ supportsReference: true, url: 'javascript:alert(1)' });
    const afterRealtime = upsertSecretRequest([], realtimeNew, true);
    expect(afterRealtime).toHaveLength(1);
    expect(afterRealtime[0].supportsReference).toBe(false);
    expect(afterRealtime[0].url).toBeUndefined();

    const afterGet = upsertSecretRequest(afterRealtime, makeRequest({ supportsReference: true }), false);
    expect(afterGet[0].supportsReference).toBe(true);

    const afterStatusUpdate = upsertSecretRequest(afterGet, makeRequest({ status: 'saved', supportsReference: false }), true);
    expect(afterStatusUpdate[0].status).toBe('saved');
    expect(afterStatusUpdate[0].supportsReference).toBe(true);
  });

  it('handles prototype-key field IDs (constructor, toString, __proto__) without crashing or dropping values', () => {
    const protoReq = makeRequest({
      fields: [
        { id: 'constructor', label: 'C' },
        { id: 'toString', label: 'T' },
        { id: '__proto__', label: 'P' },
      ],
    });
    const emptyValues: Record<string, string> = {};
    expect(() => canSaveSecretRequest(protoReq, false, emptyValues, '')).not.toThrow();
    expect(canSaveSecretRequest(protoReq, false, emptyValues, '')).toBe(false);
    expect(buildSecretSubmission(protoReq, false, emptyValues, '')).toBeUndefined();

    let populated: Record<string, string> = {};
    populated = withOwnSecretValue(populated, 'constructor', 'c-val');
    populated = withOwnSecretValue(populated, 'toString', 't-val');
    populated = withOwnSecretValue(populated, '__proto__', 'my-secret');

    expect(hasOwnSecretValue(populated, '__proto__')).toBe(true);
    expect(canSaveSecretRequest(protoReq, false, populated, '')).toBe(true);
    const built = buildSecretSubmission(protoReq, false, populated, '');
    expect(built).toBeDefined();
    expect(built?.action).toBe('save');
    expect(built?.values).toBeDefined();
    expect(Object.hasOwn(built!.values!, 'constructor')).toBe(true);
    expect(Object.hasOwn(built!.values!, 'toString')).toBe(true);
    expect(Object.hasOwn(built!.values!, '__proto__')).toBe(true);
    expect(readOwnSecretValue(built!.values!, '__proto__')).toBe('my-secret');
    expect(JSON.parse(JSON.stringify(built)).values).toEqual(
      expect.objectContaining({ constructor: 'c-val', toString: 't-val' }),
    );
    expect(JSON.stringify(built)).toContain('"__proto__":"my-secret"');

    // Also verify secretValuesFromMap with Map input (used by SecretRequestCard.valuesRecord).
    const cardMap = new Map<string, string>([
      ['constructor', 'c2'],
      ['toString', 't2'],
      ['__proto__', 'my-secret'],
    ]);
    const fromCard = buildSecretSubmission(protoReq, false, secretValuesFromMap(cardMap), '');
    expect(Object.hasOwn(fromCard!.values!, '__proto__')).toBe(true);
    expect(readOwnSecretValue(fromCard!.values!, '__proto__')).toBe('my-secret');
  });
});

describe('HarmonyOS secret request repository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists secret requests and posts responses against the backend endpoints', async () => {
    const repo = new XopcChatRepository();
    const pending = makeRequest();
    const saved = makeRequest({ status: 'saved', updatedAt: 2000 });

    mocks.request.mockResolvedValueOnce(JSON.stringify({ requests: [pending] }));
    const listed = await repo.listSecretRequests('conv-1');
    expect(listed).toEqual([pending]);
    expect(mocks.request).toHaveBeenCalledWith('/api/sessions/conv-1/secret-requests');

    mocks.request.mockResolvedValueOnce(JSON.stringify({ ok: true, request: saved }));
    const updated = await repo.respondToSecretRequest('req-1', { action: 'save', value: 'sk-secret' });
    expect(updated).toEqual(saved);
    expect(mocks.request).toHaveBeenCalledWith(
      '/api/secret-requests/req-1/responses',
      'POST',
      JSON.stringify({ action: 'save', value: 'sk-secret' }),
    );
  });
});

describe('HarmonyOS XopcChatViewModel secret request integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.request.mockImplementation(async (path: string) => {
      if (path.endsWith('/history?view=compact&limit=20')) {
        return JSON.stringify({
          session: { key: 'conv-1', transcriptId: 't-1', messages: [] },
          pagination: { hasMore: false },
        });
      }
      if (path.endsWith('/run')) {
        return JSON.stringify({ payload: { active: true, runId: 'run-1' } });
      }
      if (path.endsWith('/secret-requests')) {
        return JSON.stringify({ requests: [] });
      }
      return '{}';
    });
  });

  it('subscribes session:<id> before run:<runId> and syncs GET + realtime + 422 failure', async () => {
    const chat = new XopcChatViewModel();
    try {
      const pending = makeRequest({ supportsReference: true });
      mocks.request.mockImplementation(async (path: string, method?: string) => {
        if (path.includes('/history')) {
          return JSON.stringify({
            session: { key: 'conv-1', transcriptId: 't-1', messages: [{ role: 'assistant', content: 'Need key' }] },
            pagination: { hasMore: false },
          });
        }
        if (path.endsWith('/run')) {
          return JSON.stringify({ payload: { active: true, runId: 'run-1' } });
        }
        if (path.endsWith('/secret-requests')) {
          return JSON.stringify({ requests: [pending] });
        }
        if (path.endsWith('/responses') && method === 'POST') {
          throw new XopcHttpError(
            422,
            JSON.stringify({
              ok: false,
              error: {
                code: 'reference_unreadable',
                message: 'Could not read the secret from the secret provider "1Password". Unlock it and try again, or enter the value.',
              },
            }),
          );
        }
        return '{}';
      });

      chat.start('conv-1');
      await vi.waitFor(() => expect(chat.runId).toBe('run-1'));
      await vi.waitFor(() => expect(chat.activeSecretRequest?.requestId).toBe('req-1'));

      // Critical M3 rule: last subscription must remain run:<runId>.
      expect(mocks.subscribe.mock.calls.at(-1)).toEqual(['run:run-1']);
      expect(mocks.subscribe).toHaveBeenCalledWith('session:conv-1');
      expect(chat.activeSecretRequest?.supportsReference).toBe(true);

      // Failed 422 response must keep card pending and expose server message.
      const okFail = await chat.respondSecret('req-1', {
        action: 'save',
        reference: { provider: 'one_password', reference: 'op://Private/Key/val' },
      });
      expect(okFail).toBe(false);
      expect(chat.activeSecretRequest?.status).toBe('pending');
      expect(chat.secretRequestError).toContain('Unlock it and try again');

      // Realtime update on run:<runId> masks supportsReference for new requests until GET confirms.
      const runHandled = realtimeClient.onEvent({
        topic: 'run:run-1',
        seq: 1,
        event: 'secret_request',
        data: {
          type: 'secret_request',
          runId: 'run-1',
          conversationId: 'conv-1',
          payload: {
            ...makeRequest({ requestId: 'req-2', supportsReference: true }),
          },
        },
      });
      expect(runHandled).toBe(true);
      expect(chat.secretRequests.find(item => item.requestId === 'req-2')?.supportsReference).toBe(false);

      // Realtime update on session:<id> marks request saved after run ends.
      const sessionHandled = realtimeClient.onEvent({
        topic: 'session:conv-1',
        seq: 2,
        event: 'secret_request',
        data: makeRequest({ requestId: 'req-1', status: 'saved', updatedAt: 2000 }),
      });
      expect(sessionHandled).toBe(true);
      expect(chat.secretRequests.find(item => item.requestId === 'req-1')?.status).toBe('saved');
      expect(chat.answeredSecretRequests.map(item => item.requestId)).toContain('req-1');
    } finally {
      chat.dispose();
    }
  });

  it('refreshes secretRequests on 409/404 response errors and clears error via clearSecretRequestError', async () => {
    const chat = new XopcChatViewModel();
    try {
      const pending = makeRequest();
      const alreadySaved = makeRequest({ status: 'saved', updatedAt: 2000 });
      let listCallCount = 0;

      mocks.request.mockImplementation(async (path: string, method?: string) => {
        if (path.includes('/history')) {
          return JSON.stringify({
            session: { key: 'conv-1', transcriptId: 't-1', messages: [] },
            pagination: { hasMore: false },
          });
        }
        if (path.endsWith('/run')) {
          return JSON.stringify({ payload: { active: false } });
        }
        if (path.endsWith('/secret-requests')) {
          listCallCount += 1;
          return JSON.stringify({ requests: listCallCount === 1 ? [pending] : [alreadySaved] });
        }
        if (path.endsWith('/responses') && method === 'POST') {
          throw new XopcHttpError(
            409,
            JSON.stringify({
              ok: false,
              error: { code: 'already_answered', message: 'Secret request was already answered.' },
            }),
          );
        }
        return '{}';
      });

      chat.start('conv-1');
      await vi.waitFor(() => expect(chat.activeSecretRequest?.requestId).toBe('req-1'));

      const ok = await chat.respondSecret('req-1', { action: 'save', value: 'sk-123' });
      expect(ok).toBe(false);
      expect(chat.secretRequestError).toBe('Secret request was already answered.');

      await vi.waitFor(() => expect(listCallCount).toBeGreaterThanOrEqual(2));
      await vi.waitFor(() => expect(chat.activeSecretRequest).toBeUndefined());
      expect(chat.answeredSecretRequests.map(item => item.requestId)).toEqual(['req-1']);

      chat.clearSecretRequestError();
      expect(chat.secretRequestError).toBe('');
    } finally {
      chat.dispose();
    }
  });
});

describe('HarmonyOS SecretRequestCard & ChatView structural hygiene', () => {
  it('enforces input clearing before submit, password masking, and R5 handoff preservation', () => {
    const cardSource = readFileSync(new URL('../entry/src/main/ets/view/SecretRequestCard.ets', import.meta.url), 'utf8');
    const chatViewSource = readFileSync(new URL('../entry/src/main/ets/view/ChatView.ets', import.meta.url), 'utf8');
    const handoffBannersSource = readFileSync(new URL('../entry/src/main/ets/view/ChatHandoffBanners.ets', import.meta.url), 'utf8');

    expect(cardSource).toContain('InputType.Password');
    expect(cardSource).toContain('.enableAutoFill(false)');
    expect(cardSource).toContain('validateSecretPageUrl');
    expect(cardSource).toContain("openLink(target.href, { appLinkingOnly: false })");
    expect(cardSource).toContain('xopcToast(');
    expect(cardSource).toContain('onClearError');
    expect(cardSource).not.toMatch(/hilog\./);

    const clearIdx = cardSource.indexOf('this.values = new Map<string, string>();');
    const awaitIdx = cardSource.indexOf('await this.onSubmit(targetId, submission);');
    expect(clearIdx).toBeGreaterThan(0);
    expect(awaitIdx).toBeGreaterThan(clearIdx);

    // R5 Handoff & Agent selector preservation
    expect(chatViewSource).toContain('XopcChatHandoffIncomingBanner(');
    expect(chatViewSource).toContain('XopcChatHandoffOutgoingBanner(');
    expect(handoffBannersSource).toContain("id('chat-handoff-incoming-banner')");
    expect(handoffBannersSource).toContain("id('chat-handoff-outgoing-banner')");
    expect(chatViewSource).toContain('switchAgent(');
    expect(chatViewSource).toContain('XopcSecretRequestCard(');
    expect(chatViewSource).toContain('clearSecretRequestError()');
  });
});
