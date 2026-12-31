import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  return {
    request: vi.fn(),
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    reconnect: vi.fn(),
    start: vi.fn(),
    currentTransportState: vi.fn(() => ({ phase: 'connected', generation: 1, networkStatus: 'online', attempt: 0 })),
    notifyCredentialsChanged: vi.fn(),
    addBrowserPreviewListener: vi.fn(() => () => {}),
    addBrowserLiveListener: vi.fn(() => () => {}),
    sendBrowserPreview: vi.fn(() => true),
    activeClientId: vi.fn(() => 'harmony-client-1'),
  };
});

vi.mock('@kit.BasicServicesKit', () => ({ BusinessError: class extends Error {} }));
vi.mock('@kit.NetworkKit', () => ({ http: { createHttp: vi.fn(), RequestMethod: { GET: 'GET' }, HttpDataType: { STRING: 0, ARRAY_BUFFER: 2 } } }));
vi.mock('@kit.ImageKit', () => ({ image: { createImageSource: vi.fn() } }));
vi.mock('@kit.PerformanceAnalysisKit', () => ({ hilog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@kit.CoreFileKit', () => ({ fileIo: {} }));
vi.mock('@kit.ArkTS', () => ({ util: { generateRandomUUID: () => '11111111-1111-4111-8111-111111111111' } }));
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
    currentProfile: () => ({ gatewayId: 'gateway', deviceId: 'device-1' }),
    transferAuth: vi.fn(),
  },
}));

vi.mock('../entry/src/main/ets/service/localSessionStore.ets', () => ({
  localSessionStore: {
    read: vi.fn().mockResolvedValue(undefined),
    scope: () => 'gateway:device-1',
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
    currentTransportState: mocks.currentTransportState,
    notifyCredentialsChanged: mocks.notifyCredentialsChanged,
    addBrowserPreviewListener: mocks.addBrowserPreviewListener,
    addBrowserLiveListener: mocks.addBrowserLiveListener,
    sendBrowserPreview: mocks.sendBrowserPreview,
    activeClientId: mocks.activeClientId,
    environment: () => ({}),
    supportsClarificationV2: () => true,
    turnClaim: () => ({ deviceId: 'device-1', generation: 1 }),
  },
}));

import {
  XopcBrowserInputFormView,
  XopcBrowserInteractionApiError,
  XopcBrowserTakeoverView,
  formatBrowserInteractionError,
  generateUuidV4,
  parseBrowserInteractionApiError,
  upsertBrowserInputForm,
  upsertBrowserTakeover,
  validateBrowserInputFieldValue,
} from '../entry/src/main/ets/model/browserInteraction.ets';
import { XopcHttpError } from '../entry/src/main/ets/service/transport.ets';
import { XopcChatRepository } from '../entry/src/main/ets/repository/chatRepository.ets';
import { XopcChatViewModel } from '../entry/src/main/ets/viewmodel/chatViewModel.ets';
import { realtimeClient } from '../entry/src/main/ets/service/realtimeClient.ets';
import {
  BrowserLiveAccess,
  BrowserVaultApiError,
  XopcBrowserLiveController,
  formatBrowserVaultError,
  isVaultConflictOrMissingError,
  parseBrowserVaultApiError,
} from '../entry/src/main/ets/service/browserLiveAccess.ets';

function makeForm(overrides: Partial<XopcBrowserInputFormView> = {}): XopcBrowserInputFormView {
  return {
    formId: 'form-1',
    conversationId: 'conv-1',
    runId: 'run-1',
    toolCallId: 'tool-1',
    revision: 1,
    title: '登录 GitHub',
    siteOrigin: 'https://github.com',
    siteHost: 'github.com',
    category: 'credential',
    mode: 'form',
    status: 'init',
    saveOffered: true,
    expiresAt: Date.now() + 600_000,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeTakeover(overrides: Partial<XopcBrowserTakeoverView> = {}): XopcBrowserTakeoverView {
  return {
    assistanceId: 'tk-1',
    conversationId: 'conv-1',
    runId: 'run-1',
    toolCallId: 'tool-2',
    revision: 1,
    kind: 'payment',
    title: '确认支付',
    message: '请在页面中完成支付确认',
    amountText: '¥128.00',
    phase: 'pending',
    site: 'checkout.example.com',
    url: 'https://checkout.example.com/pay',
    driver: 'playwright',
    browserSessionId: 'bs-1',
    expiresAt: Date.now() + 600_000,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function collectEtsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectEtsFiles(full));
    } else if (full.endsWith('.ets')) {
      out.push(full);
    }
  }
  return out;
}

describe('HarmonyOS browser interaction models & helpers', () => {
  it('performs revision-guarded upserts for input forms and takeovers', () => {
    const f1 = makeForm({ revision: 2, status: 'init' });
    const list1 = upsertBrowserInputForm([], f1);
    expect(list1).toHaveLength(1);
    expect(list1[0].revision).toBe(2);

    // Stale lower revision is ignored
    const stale = makeForm({ revision: 1, status: 'expired' });
    const listAfterStale = upsertBrowserInputForm(list1, stale);
    expect(listAfterStale[0].revision).toBe(2);
    expect(listAfterStale[0].status).toBe('init');

    // Equal or higher revision updates in place
    const filled = makeForm({ revision: 3, status: 'filled', outcome: 'submitted' });
    const listAfterFill = upsertBrowserInputForm(listAfterStale, filled);
    expect(listAfterFill).toHaveLength(1);
    expect(listAfterFill[0].status).toBe('filled');

    const tk1 = makeTakeover({ revision: 2, phase: 'controlling' });
    const tkList1 = upsertBrowserTakeover([], tk1);
    expect(upsertBrowserTakeover(tkList1, makeTakeover({ revision: 1, phase: 'pending' }))[0].phase).toBe('controlling');
    const completedList = upsertBrowserTakeover(tkList1, makeTakeover({ revision: 3, phase: 'completed' }));
    expect(completedList[0].phase).toBe('completed');

    // Completed takeover must never regress to non-terminal phases even at higher revision
    expect(upsertBrowserTakeover(completedList, makeTakeover({ revision: 4, phase: 'pending' }))[0].phase).toBe('completed');
    expect(upsertBrowserTakeover(completedList, makeTakeover({ revision: 5, phase: 'controlling' }))[0].phase).toBe('completed');
    expect(upsertBrowserTakeover(completedList, makeTakeover({ revision: 6, phase: 'in_progress' }))[0].phase).toBe('completed');
    // Terminal completed -> expired transition is allowed at equal or higher revision
    expect(upsertBrowserTakeover(completedList, makeTakeover({ revision: 7, phase: 'expired' }))[0].phase).toBe('expired');
  });

  it('validates browser input field values aligned with gateway-contract', () => {
    // Whitespace preserved on password / new_password / account
    expect(validateBrowserInputFieldValue({ purpose: 'password', required: true }, '   ').ok).toBe(true);
    expect(validateBrowserInputFieldValue({ purpose: 'new_password', required: true }, ' p@ss ').ok).toBe(true);
    expect(validateBrowserInputFieldValue({ purpose: 'account', required: true }, ' user ').ok).toBe(true);
    expect(validateBrowserInputFieldValue({ purpose: 'password', required: true }, '').code).toBe('required');

    // Whitespace trimmed on non-credential fields
    expect(validateBrowserInputFieldValue({ purpose: 'name', required: true }, '   ').code).toBe('required');
    expect(validateBrowserInputFieldValue({ purpose: 'name', required: false }, '   ').ok).toBe(true);

    // Null byte rejected
    expect(validateBrowserInputFieldValue({ purpose: 'password', required: true }, 'abc\0def').code).toBe('invalid_chars');

    // Max length checks
    expect(validateBrowserInputFieldValue({ purpose: 'custom', required: true, maxLength: 5 }, '123456').code).toBe('value_too_long');
    expect(validateBrowserInputFieldValue({ purpose: 'custom', required: true }, 'a'.repeat(4097)).code).toBe('value_too_long');

    // Email validation
    expect(validateBrowserInputFieldValue({ purpose: 'email', required: true }, 'alice@example.com').ok).toBe(true);
    expect(validateBrowserInputFieldValue({ purpose: 'email', required: true }, ' alice@example.com').code).toBe('invalid_email');
    expect(validateBrowserInputFieldValue({ purpose: 'email', required: true }, 'alice@.example.com').code).toBe('invalid_email');
    expect(validateBrowserInputFieldValue({ purpose: 'email', required: true }, 'alice@example..com').code).toBe('invalid_email');

    // Date validation
    expect(validateBrowserInputFieldValue({ purpose: 'date', required: true }, '2026-08-15').ok).toBe(true);
    expect(validateBrowserInputFieldValue({ purpose: 'date', required: true }, '2026-13-01').code).toBe('invalid_date');
    expect(validateBrowserInputFieldValue({ purpose: 'date', required: true }, '2026/08/15').code).toBe('invalid_date');

    // Choice validation
    expect(validateBrowserInputFieldValue({ purpose: 'choice', required: true, options: ['A', 'B'] }, 'A').ok).toBe(true);
    expect(validateBrowserInputFieldValue({ purpose: 'choice', required: true, options: ['A', 'B'] }, 'C').code).toBe('invalid_choice');
  });

  it('generates valid RFC4122 v4 UUIDs and formats API errors cleanly', () => {
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const u1 = generateUuidV4();
    const u2 = generateUuidV4();
    expect(uuidRe.test(u1)).toBe(true);
    expect(uuidRe.test(u2)).toBe(true);
    expect(u1).not.toBe(u2);

    const httpErr = new XopcHttpError(
      400,
      JSON.stringify({ ok: false, code: 'INVALID_VALUES', fieldKey: 'email', error: 'Enter a valid email address.' }),
    );
    const parsed = parseBrowserInteractionApiError(httpErr);
    expect(parsed).toBeInstanceOf(XopcBrowserInteractionApiError);
    expect(parsed?.code).toBe('INVALID_VALUES');
    expect(parsed?.fieldKey).toBe('email');

    const expiredErr = new XopcHttpError(409, JSON.stringify({ ok: false, code: 'FORM_EXPIRED', error: 'Expired' }));
    expect(formatBrowserInteractionError(expiredErr, true)).toContain('表单已过期');
  });
});

describe('HarmonyOS browser interaction repository REST APIs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls all interaction endpoints including Idempotency-Key on submit', async () => {
    const repo = new XopcChatRepository();
    const form = makeForm();
    const takeover = makeTakeover();

    mocks.request.mockResolvedValueOnce(JSON.stringify({ ok: true, payload: { inputForms: [form], takeovers: [takeover] } }));
    const listed = await repo.listBrowserInteractions('conv-1');
    expect(listed.inputForms).toEqual([form]);
    expect(listed.takeovers).toEqual([takeover]);
    expect(mocks.request).toHaveBeenCalledWith('/api/browser/conversations/conv-1/interactions');

    const startData = {
      formId: 'form-1',
      revision: 1,
      title: '登录 GitHub',
      siteOrigin: 'https://github.com',
      siteHost: 'github.com',
      category: 'credential',
      mode: 'form',
      saveOffered: true,
      sensitiveOrigin: false,
      expiresAt: form.expiresAt,
      fields: [{ key: 'account', purpose: 'account', control: 'text', label: '账号', required: true }],
    };

    mocks.request.mockResolvedValueOnce(JSON.stringify({ ok: true, payload: startData }));
    await repo.peekBrowserInputForm('form-1');
    expect(mocks.request).toHaveBeenLastCalledWith('/api/browser/input-forms/form-1/peek', 'POST', '', '');

    mocks.request.mockResolvedValueOnce(JSON.stringify({ ok: true, payload: startData }));
    await repo.startBrowserInputForm('form-1');
    expect(mocks.request).toHaveBeenLastCalledWith('/api/browser/input-forms/form-1/start', 'POST', '', '');

    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: { pageId: 'phone', optionId: 'staged.phone.1', hint: '138****0000' },
    }));
    const staged = await repo.stageBrowserInputFormPage('form-1', 'phone', { phone: '13800138000' }, true);
    expect(staged.optionId).toBe('staged.phone.1');
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/browser/input-forms/form-1/stage',
      'POST',
      JSON.stringify({ pageId: 'phone', values: { phone: '13800138000' }, saveToVault: true }),
      '',
    );

    const idemKey = '123e4567-e89b-42d3-a456-426614174000';
    const filledView = makeForm({ revision: 2, status: 'filled', outcome: 'submitted' });
    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: { state: 'submitted', view: filledView, fields: [{ key: 'account', status: 'filled' }] },
    }));
    const submitted = await repo.submitBrowserInputForm(
      'form-1',
      { mode: 'direct', values: { account: 'alice' }, saveToVault: true },
      idemKey,
    );
    expect(submitted.view.status).toBe('filled');
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/browser/input-forms/form-1/submit',
      'POST',
      JSON.stringify({ mode: 'direct', values: { account: 'alice' }, saveToVault: true }),
      idemKey,
    );

    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: { takeover: makeTakeover({ revision: 2, phase: 'controlling' }) },
    }));
    await repo.openBrowserTakeover('tk-1', 'conv-1', 'harmony-client-1', false);
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/browser/takeover/tk-1/open',
      'POST',
      JSON.stringify({ conversationId: 'conv-1', autoAcquireControl: false, clientId: 'harmony-client-1' }),
      '',
    );

    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: { takeover: makeTakeover({ revision: 3, phase: 'in_progress' }) },
    }));
    await repo.dismissBrowserTakeover('tk-1', 'conv-1', 'harmony-client-1');
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/browser/takeover/tk-1/dismiss',
      'POST',
      JSON.stringify({ conversationId: 'conv-1', clientId: 'harmony-client-1' }),
      '',
    );

    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: { takeover: makeTakeover({ revision: 4, phase: 'completed' }) },
    }));
    await repo.completeBrowserTakeover('tk-1', 'conv-1', 'harmony-client-1');
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/browser/takeover/tk-1/complete',
      'POST',
      JSON.stringify({ conversationId: 'conv-1', clientId: 'harmony-client-1' }),
      '',
    );
  });
});

describe('HarmonyOS XopcChatViewModel browser interaction hydration & realtime sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('hydrates on open, upserts session realtime events with revision guard, syncs takeover lifecycle, and clears on switch', async () => {
    const chat = new XopcChatViewModel();
    const initialForm = makeForm({ revision: 1, status: 'init' });
    const initialTakeover = makeTakeover({ revision: 1, phase: 'pending' });
    let interactionFetchCount = 0;

    mocks.request.mockImplementation(async (path: string, method?: string) => {
      if (path.includes('/history')) {
        const key = path.includes('conv-2') ? 'conv-2' : 'conv-1';
        return JSON.stringify({
          session: { key, transcriptId: 't-' + key, messages: [] },
          pagination: { hasMore: false },
        });
      }
      if (path.endsWith('/run')) {
        return JSON.stringify({ payload: { active: false } });
      }
      if (path.endsWith('/secret-requests')) {
        return JSON.stringify({ requests: [] });
      }
      if (path.includes('/api/browser/conversations/conv-1/interactions')) {
        interactionFetchCount += 1;
        return JSON.stringify({ ok: true, payload: { inputForms: [initialForm], takeovers: [initialTakeover] } });
      }
      if (path.includes('/api/browser/conversations/conv-2/interactions')) {
        return JSON.stringify({ ok: true, payload: { inputForms: [], takeovers: [] } });
      }
      if (path.endsWith('/dismiss') && method === 'POST') {
        return JSON.stringify({ ok: true, payload: { takeover: makeTakeover({ revision: 3, phase: 'in_progress' }) } });
      }
      if (path.endsWith('/complete') && method === 'POST') {
        return JSON.stringify({ ok: true, payload: { takeover: makeTakeover({ revision: 4, phase: 'completed' }) } });
      }
      return '{}';
    });

    try {
      chat.start('conv-1');
      await vi.waitFor(() => expect(chat.browserInputForms).toHaveLength(1));
      expect(chat.browserTakeovers).toHaveLength(1);
      expect(chat.browserInputForms[0].status).toBe('init');
      expect(chat.browserTakeovers[0].phase).toBe('pending');

      // Realtime browser_input_form upgrade
      const formHandled = realtimeClient.onEvent({
        topic: 'session:conv-1',
        seq: 1,
        event: 'browser_input_form',
        data: makeForm({ revision: 2, status: 'filled', outcome: 'submitted' }),
      });
      expect(formHandled).toBe(true);
      expect(chat.browserInputForms[0].status).toBe('filled');

      // Stale realtime event must be ignored
      realtimeClient.onEvent({
        topic: 'session:conv-1',
        seq: 2,
        event: 'browser_input_form',
        data: makeForm({ revision: 1, status: 'init' }),
      });
      expect(chat.browserInputForms[0].status).toBe('filled');

      // Realtime browser_takeover upgrade
      const tkHandled = realtimeClient.onEvent({
        topic: 'session:conv-1',
        seq: 3,
        event: 'browser_takeover',
        data: makeTakeover({ revision: 2, phase: 'controlling' }),
      });
      expect(tkHandled).toBe(true);
      expect(chat.browserTakeovers[0].phase).toBe('controlling');

      // Workbench pause -> in_progress, then complete -> completed
      await chat.notifyTakeoverPaused('conv-1', 'harmony-client-1', 'tk-1');
      expect(chat.browserTakeovers[0].phase).toBe('in_progress');

      await chat.notifyTakeoverCompleted('conv-1', 'harmony-client-1', 'tk-1');
      expect(chat.browserTakeovers[0].phase).toBe('completed');

      // Gap triggers re-hydration
      const prevCount = interactionFetchCount;
      realtimeClient.onGap('session:conv-1');
      await vi.waitFor(() => expect(interactionFetchCount).toBeGreaterThan(prevCount));

      // Conversation switch clears prior interactions
      await chat.open('conv-2');
      expect(chat.browserInputForms).toEqual([]);
      expect(chat.browserTakeovers).toEqual([]);
    } finally {
      chat.dispose();
    }
  });

  it('subscribes to session:<cid> on localDraft turn-1 deliver and hydrates when loadHistory clears localDraft', async () => {
    const repo = new XopcChatRepository();
    let isDraft = true;
    vi.spyOn(repo, 'draft').mockImplementation(async (id: string) => {
      if (!isDraft || id !== 'draft-conv') return undefined;
      return {
        conversationId: 'draft-conv',
        scope: 'gateway:device-1',
        creation: { agentId: 'default', model: 'gpt-5', projectId: null },
        createdAt: 1000,
      } as never;
    });
    vi.spyOn(repo, 'reconcile').mockResolvedValue(undefined);
    vi.spyOn(repo, 'send').mockImplementation(async () => {
      isDraft = false;
      return 'run-turn-1';
    });

    const chat = new XopcChatViewModel(repo);
    try {
      chat.start('draft-conv');
      await vi.waitFor(() => expect(chat.localDraft).toBe(true));
      expect(mocks.subscribe).not.toHaveBeenCalledWith('session:draft-conv');

      const sent = await chat.send('Log into GitHub');
      expect(sent).toBe(true);
      expect(chat.localDraft).toBe(false);
      expect(mocks.subscribe).toHaveBeenCalledWith('session:draft-conv');

      // Realtime browser_input_form arrives immediately on turn 1
      const handled = realtimeClient.onEvent({
        topic: 'session:draft-conv',
        seq: 1,
        event: 'browser_input_form',
        data: makeForm({ formId: 'f-turn1', conversationId: 'draft-conv', revision: 1, status: 'init' }),
      });
      expect(handled).toBe(true);
      expect(chat.browserInputForms).toHaveLength(1);
      expect(chat.browserInputForms[0].formId).toBe('f-turn1');
    } finally {
      chat.dispose();
    }

    // Also verify loadHistory() clearing localDraft triggers trackSession + refreshSecretRequests + refreshBrowserInteractions
    mocks.subscribe.mockClear();
    mocks.request.mockReset();
    let draft2 = true;
    const repo2 = new XopcChatRepository();
    vi.spyOn(repo2, 'draft').mockImplementation(async (id: string) => {
      if (!draft2 || id !== 'draft-conv-2') return undefined;
      return {
        conversationId: 'draft-conv-2',
        scope: 'gateway:device-1',
        creation: { agentId: 'default', model: 'gpt-5', projectId: null },
        createdAt: 1000,
      } as never;
    });
    vi.spyOn(repo2, 'reconcile').mockResolvedValue(undefined);
    let secretFetched = false;
    let interactionsFetched = false;
    mocks.request.mockImplementation(async (path: string) => {
      if (path.includes('/history')) {
        return JSON.stringify({
          session: { key: 'draft-conv-2', transcriptId: 't-draft-2', messages: [] },
          pagination: { hasMore: false },
        });
      }
      if (path.endsWith('/secret-requests')) {
        secretFetched = true;
        return JSON.stringify({ requests: [] });
      }
      if (path.includes('/api/browser/conversations/draft-conv-2/interactions')) {
        interactionsFetched = true;
        return JSON.stringify({
          ok: true,
          payload: {
            inputForms: [makeForm({ formId: 'f-hydrated', conversationId: 'draft-conv-2', createdAt: 2000 })],
            takeovers: [],
          },
        });
      }
      return '{}';
    });

    const chat2 = new XopcChatViewModel(repo2);
    try {
      chat2.start('draft-conv-2');
      await vi.waitFor(() => expect(chat2.localDraft).toBe(true));
      draft2 = false;
      await chat2.loadHistory(false);
      expect(chat2.localDraft).toBe(false);
      expect(mocks.subscribe).toHaveBeenCalledWith('session:draft-conv-2');
      await vi.waitFor(() => {
        expect(secretFetched).toBe(true);
        expect(interactionsFetched).toBe(true);
        expect(chat2.browserInputForms).toHaveLength(1);
      });
    } finally {
      chat2.dispose();
    }
  });

  it('sorts hydrated inputForms chronologically, expires superseded active takeovers, and keeps markBrowserInputFormExpired revision uninflated', async () => {
    const chat = new XopcChatViewModel();
    let fetchPhase = 0;

    mocks.request.mockImplementation(async (path: string) => {
      if (path.includes('/history')) {
        return JSON.stringify({
          session: { key: 'conv-sort', transcriptId: 't-sort', messages: [] },
          pagination: { hasMore: false },
        });
      }
      if (path.endsWith('/run')) {
        return JSON.stringify({ payload: { active: false } });
      }
      if (path.endsWith('/secret-requests')) {
        return JSON.stringify({ requests: [] });
      }
      if (path.includes('/api/browser/conversations/conv-sort/interactions')) {
        fetchPhase += 1;
        if (fetchPhase === 1) {
          // Server returns reverse chronological forms and two takeovers (one active, one completed)
          return JSON.stringify({
            ok: true,
            payload: {
              inputForms: [
                makeForm({ formId: 'f-newer', conversationId: 'conv-sort', revision: 1, createdAt: 3000 }),
                makeForm({ formId: 'f-older', conversationId: 'conv-sort', revision: 1, createdAt: 1000 }),
                makeForm({ formId: 'f-mid', conversationId: 'conv-sort', revision: 1, createdAt: 2000 }),
              ],
              takeovers: [
                makeTakeover({ assistanceId: 'tk-active', conversationId: 'conv-sort', revision: 2, phase: 'controlling', createdAt: 1000 }),
                makeTakeover({ assistanceId: 'tk-done', conversationId: 'conv-sort', revision: 3, phase: 'completed', createdAt: 2000 }),
              ],
            },
          });
        }
        // Second fetch: tk-active is no longer returned by server; f-older is now filled at revision 1
        return JSON.stringify({
          ok: true,
          payload: {
            inputForms: [
              makeForm({ formId: 'f-older', conversationId: 'conv-sort', revision: 1, status: 'filled', createdAt: 1000 }),
            ],
            takeovers: [
              makeTakeover({ assistanceId: 'tk-new', conversationId: 'conv-sort', revision: 1, phase: 'pending', createdAt: 3000 }),
            ],
          },
        });
      }
      return '{}';
    });

    try {
      chat.start('conv-sort');
      await vi.waitFor(() => expect(chat.browserInputForms).toHaveLength(3));
      // Sorted chronologically ascending by createdAt
      expect(chat.browserInputForms.map((f) => f.formId)).toEqual(['f-older', 'f-mid', 'f-newer']);
      expect(chat.browserTakeovers.map((t) => `${t.assistanceId}:${t.phase}`)).toEqual([
        'tk-active:controlling',
        'tk-done:completed',
      ]);

      // Locally expire f-older without inflating revision -> refreshBrowserInteractions accepts server filled@rev1
      chat.markBrowserInputFormExpired('f-older');
      expect(chat.browserInputForms[0].revision).toBe(1);
      await vi.waitFor(() => expect(fetchPhase).toBeGreaterThanOrEqual(2));
      expect(chat.browserInputForms.find((f) => f.formId === 'f-older')?.status).toBe('filled');

      // Superseded active takeover tk-active was marked expired; completed tk-done stayed completed; tk-new added
      expect(chat.browserTakeovers.map((t) => `${t.assistanceId}:${t.phase}`)).toEqual([
        'tk-active:expired',
        'tk-done:completed',
        'tk-new:pending',
      ]);
    } finally {
      chat.dispose();
    }
  });
});

describe('HarmonyOS unified Vault items API & privacy/lifecycle controller hooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls unified /api/browser/vault/items endpoints for logins, generic credentials, and personal info', async () => {
    const access = new BrowserLiveAccess();

    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: {
        logins: [{ id: 'l-1', origin: 'https://github.com', label: 'GitHub', usernameHint: 'a***@x.com', hasTotp: true }],
        credentials: [{ id: 'c-1', revision: 1, title: 'Corp SSO', owner: '本人', hasPassword: true, hasTotp: false, createdAt: 1, updatedAt: 1 }],
        personalInfo: [{ id: 'p-1', revision: 1, detailKind: 'phone', owner: '本人', valueHint: '138****8000', createdAt: 1, updatedAt: 1 }],
        canManage: true,
      },
    }));
    const items = await access.vaultListItems();
    expect(items.logins).toHaveLength(1);
    expect(items.credentials).toHaveLength(1);
    expect(items.personalInfo).toHaveLength(1);
    expect(mocks.request).toHaveBeenCalledWith('/api/browser/vault/items', 'GET');

    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: {
        kind: 'credential',
        item: { id: 'c-2', revision: 1, title: '12306', owner: '本人', hasPassword: true, hasTotp: false, createdAt: 1, updatedAt: 1 },
      },
    }));
    const cred = await access.vaultCreateGenericCredential({ title: '12306', account: 'alice', password: 'secret' });
    expect(cred.id).toBe('c-2');
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/browser/vault/items',
      'POST',
      JSON.stringify({ kind: 'credential', title: '12306', account: 'alice', password: 'secret' }),
    );

    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: {
        kind: 'credential',
        item: { id: 'c-2', revision: 2, title: '12306 Pro', owner: '本人', hasPassword: true, hasTotp: false, createdAt: 1, updatedAt: 2 },
      },
    }));
    const updatedCred = await access.vaultUpdateGenericCredential('c-2', { revision: 1, title: '12306 Pro' });
    expect(updatedCred.revision).toBe(2);
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/browser/vault/items/credential/c-2',
      'PUT',
      JSON.stringify({ revision: 1, title: '12306 Pro' }),
    );

    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: {
        kind: 'personal_info',
        item: { id: 'p-2', revision: 1, detailKind: 'email', owner: '本人', valueHint: 'a***@x.com', createdAt: 1, updatedAt: 1 },
      },
    }));
    const pInfo = await access.vaultCreatePersonalInfo({ detailKind: 'email', value: 'alice@x.com', owner: '本人' });
    expect(pInfo.id).toBe('p-2');
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/browser/vault/items',
      'POST',
      JSON.stringify({ kind: 'personal_info', detailKind: 'email', value: 'alice@x.com', owner: '本人' }),
    );

    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: {
        kind: 'personal_info',
        item: { id: 'p-2', revision: 2, detailKind: 'email', owner: '家人', valueHint: 'b***@x.com', createdAt: 1, updatedAt: 2 },
      },
    }));
    const updatedPInfo = await access.vaultUpdatePersonalInfo('p-2', { revision: 1, owner: '家人' });
    expect(updatedPInfo.revision).toBe(2);
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/browser/vault/items/personal_info/p-2',
      'PUT',
      JSON.stringify({ revision: 1, owner: '家人' }),
    );

    mocks.request.mockResolvedValueOnce(JSON.stringify({ ok: true, payload: { deleted: true } }));
    await access.vaultDeleteItem('personal_info', 'p-2', 2);
    expect(mocks.request).toHaveBeenLastCalledWith('/api/browser/vault/items/personal_info/p-2?revision=2', 'DELETE');
  });

  it('tracks secure sheet window privacy mode with multi-owner ref-counting and resets on gateway switch', () => {
    const ctrl = new XopcBrowserLiveController();
    const events: boolean[] = [];
    ctrl.setPrivacyModeHandler((enabled: boolean) => events.push(enabled));

    ctrl.setSecureSheetPrivacyMode(true);
    ctrl.setSecureSheetPrivacyMode(true); // idempotent for default owner
    ctrl.setSecureSheetPrivacyMode(false);
    expect(events).toEqual([true, false]);

    // Concurrent owners do not clobber each other
    events.length = 0;
    ctrl.setSecureSheetPrivacyMode(true, 'card-1');
    ctrl.setSecureSheetPrivacyMode(true, 'card-2');
    ctrl.setSecureSheetPrivacyMode(false, 'card-1');
    expect(events).toEqual([true]); // still active for card-2
    ctrl.setSecureSheetPrivacyMode(false, 'card-2');
    expect(events).toEqual([true, false]);

    // resetForGatewaySwitch clears active secure-sheet privacy owners
    events.length = 0;
    ctrl.setSecureSheetPrivacyMode(true, 'card-3');
    expect(events).toEqual([true]);
    ctrl.resetForGatewaySwitch();
    expect(events).toEqual([true, false]);
  });

  it('parses Vault HTTP error bodies into structured BrowserVaultApiError with localized messages', async () => {
    const access = new BrowserLiveAccess();

    mocks.request.mockRejectedValueOnce(
      new XopcHttpError(409, JSON.stringify({ ok: false, error: { code: 'VAULT_ITEM_CHANGED', message: 'Revision mismatch' } })),
    );
    let caught: unknown;
    try {
      await access.vaultUpdateGenericCredential('c-1', { revision: 1, title: 'Updated' });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(BrowserVaultApiError);
    expect((caught as BrowserVaultApiError).code).toBe('VAULT_ITEM_CHANGED');
    expect((caught as BrowserVaultApiError).status).toBe(409);
    expect(isVaultConflictOrMissingError(caught as Error)).toBe(true);
    expect(formatBrowserVaultError(caught as Error)).toContain('刷新');

    const policyErr = parseBrowserVaultApiError(
      new XopcHttpError(400, JSON.stringify({ ok: false, error: { code: 'VAULT_POLICY_RESTRICTED', message: 'Restricted' } })),
    );
    expect(policyErr.code).toBe('VAULT_POLICY_RESTRICTED');
    expect(formatBrowserVaultError(policyErr)).toContain('金融');

    const totpErr = parseBrowserVaultApiError(
      new XopcHttpError(400, JSON.stringify({ ok: false, error: { code: 'INVALID_TOTP', message: 'Bad TOTP' } })),
    );
    expect(totpErr.code).toBe('INVALID_TOTP');
    expect(formatBrowserVaultError(totpErr)).toContain('2FA');

    const missingErr = parseBrowserVaultApiError(
      new XopcHttpError(404, JSON.stringify({ ok: false, error: { code: 'VAULT_ENTRY_NOT_FOUND', message: 'Missing' } })),
    );
    expect(isVaultConflictOrMissingError(missingErr)).toBe(true);
    expect(formatBrowserVaultError(missingErr)).toContain('不存在');
  });

  it('reverts displayMode/privacy on startTakeover failure and syncs dismiss directly on close of extension/pending takeover', async () => {
    const access = new BrowserLiveAccess();
    const ctrl = new XopcBrowserLiveController(access);
    const privacyEvents: boolean[] = [];
    ctrl.setPrivacyModeHandler((enabled: boolean) => privacyEvents.push(enabled));

    // Setup watch mode with control frame ready, then fail /takeover POST
    mocks.request.mockImplementation(async (path: string, method?: string) => {
      if (path.includes('/api/browser/preview/conv-fail')) {
        return JSON.stringify({
          available: true,
          mode: 'managed',
          interactive: true,
          webrtcAvailable: true,
          status: 'needs_user',
          browserSessionId: 'bs-fail',
          assistanceId: 'tk-fail',
          url: 'https://example.com',
          title: 'Example',
          viewport: { preset: 'mobile', width: 390, height: 844 },
          ownControl: false,
          controlEpoch: 0,
          privacyPaused: false,
        });
      }
      if (path.endsWith('/takeover') && method === 'POST') {
        throw new XopcHttpError(409, JSON.stringify({ ok: false, error: { code: 'CONTROL_BUSY', message: 'Busy' } }));
      }
      if (path.endsWith('/api/browser/takeover/tk-ext/dismiss') && method === 'POST') {
        return JSON.stringify({ ok: true, payload: { takeover: makeTakeover({ assistanceId: 'tk-ext', conversationId: 'conv-ext', phase: 'in_progress', revision: 2 }) } });
      }
      if (path.includes('/api/browser/preview/conv-ext')) {
        return JSON.stringify({
          available: true,
          mode: 'extension',
          interactive: false,
          webrtcAvailable: true,
          status: 'needs_user',
          browserSessionId: 'bs-ext',
          assistanceId: 'tk-ext',
          url: 'https://example.com',
          title: 'Example',
          viewport: { preset: 'desktop', width: 1280, height: 800 },
          ownControl: false,
          controlEpoch: 0,
          privacyPaused: false,
        });
      }
      return JSON.stringify({ ok: true, payload: {} });
    });

    await ctrl.openWatch('conv-fail', 'tk-fail');
    ctrl.webrtcAccepted = true;
    ctrl.videoWidth = 390;
    ctrl.videoHeight = 844;
    ctrl.webrtcPlaying = true;
    await ctrl.startTakeover('conv-fail', ctrl.status);
    expect(ctrl.displayMode).toBe('watch');
    expect(privacyEvents[privacyEvents.length - 1]).toBe(false);

    // Extension takeover closed even when no ChatView listener is attached -> calls /dismiss directly
    await ctrl.openWatch('conv-ext', 'tk-ext');
    const lifecycleEvents: string[] = [];
    ctrl.addTakeoverLifecycleListener((ev, cid, aid, synced) => {
      lifecycleEvents.push(`${ev}:${cid}:${aid}:${synced ? '1' : '0'}`);
    });
    ctrl.close();
    await vi.waitFor(() => {
      expect(mocks.request).toHaveBeenCalledWith(
        '/api/browser/takeover/tk-ext/dismiss',
        'POST',
        JSON.stringify({ conversationId: 'conv-ext', clientId: 'harmony-client-1' }),
      );
      expect(lifecycleEvents).toContain('paused:conv-ext:tk-ext:1');
    });
  });
});

describe('HarmonyOS legacy removal & new UI contract checks', () => {
  it('ensures zero legacy BrowserTakeoverBanner / BrowserAssistanceVaultSheet / /api/browser/assistance/ references remain', () => {
    const etsRoot = new URL('../entry/src/main/ets', import.meta.url).pathname;
    expect(existsSync(join(etsRoot, 'view/BrowserTakeoverBanner.ets'))).toBe(false);
    expect(existsSync(join(etsRoot, 'view/BrowserAssistanceVaultSheet.ets'))).toBe(false);

    const forbiddenTokens = [
      'BrowserTakeoverBanner',
      'BrowserAssistanceVaultSheet',
      'XopcChatBrowserActivityCard',
      'XopcFloatingBrowserBar',
      '/api/browser/assistance/',
      'assistanceVaultOpen',
      'assistanceVaultAvailable',
      'browserActivityMessageId',
      'inlineThumbnailPixelMap',
      'maybeAutoOpenMini',
    ];

    const files = collectEtsFiles(etsRoot);
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      for (const token of forbiddenTokens) {
        expect(content, `${file} should not contain legacy token ${token}`).not.toContain(token);
      }
    }
  });

  it('verifies ChatView, BrowserInteractionCards, and 3-tab BrowserVaultSettingsView wiring', () => {
    const chatView = readFileSync(new URL('../entry/src/main/ets/view/ChatView.ets', import.meta.url), 'utf8');
    const cards = readFileSync(new URL('../entry/src/main/ets/view/BrowserInteractionCards.ets', import.meta.url), 'utf8');
    const vaultSettings = readFileSync(new URL('../entry/src/main/ets/view/BrowserVaultSettingsView.ets', import.meta.url), 'utf8');

    // ChatView keeps browserPreviewButton and mounts new two-tool cards + lifecycle sync
    expect(chatView).toContain('browserPreviewButton()');
    expect(chatView).toContain('XopcBrowserInputCard({');
    expect(chatView).toContain('XopcBrowserTakeoverCard({');
    expect(chatView).toContain('addTakeoverLifecycleListener');

    // BrowserInteractionCards enforces window privacy mode, secret wiping, password masking, and anti-phishing bind
    expect(cards).toContain('setSecureSheetPrivacyMode(true');
    expect(cards).toContain('setSecureSheetPrivacyMode(false');
    expect(cards).toContain('onWillDismiss');
    expect(cards).toContain('wipeSheetSecrets()');
    expect(cards).toContain('InputType.Password');
    expect(cards).toContain('.enableAutoFill(false)');
    expect(cards).toContain("mode: 'bind_credential'");
    expect(cards).toContain("mode: 'selections'");
    expect(cards).not.toMatch(/hilog\./);

    // Settings Vault has 3 tabs and unified Vault APIs + complete audit labels
    expect(vaultSettings).toContain('密码箱');
    expect(vaultSettings).toContain('个人资料');
    expect(vaultSettings).toContain('使用记录');
    expect(vaultSettings).toContain('vaultListItems()');
    expect(vaultSettings).toContain('vaultCreateGenericCredential');
    expect(vaultSettings).toContain('vaultCreatePersonalInfo');
    expect(vaultSettings).toContain('vaultDeleteItem');
    expect(vaultSettings).toContain('bind_credential');
    expect(vaultSettings).toContain('fill_personal_info');
    expect(vaultSettings).toContain('auto_fill_password');
    expect(vaultSettings).toContain('auto_fill_totp');
    expect(vaultSettings).toContain('金融网站仅支持每次询问或人工接管时手动填入');
    expect(vaultSettings).toContain("it.id + '@' + it.revision");
  });
});
