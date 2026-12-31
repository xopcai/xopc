import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBrowserRequestInputTool } from '../../../../agent/tools/browser/tool/browser-request-input-tool.js';
import { createBrowserTakeoverTool } from '../../../../agent/tools/browser/tool/browser-takeover-tool.js';
import { finalizeBrowserAssistanceNotice } from '../../../../agent/embedded/turn-browser-takeover.js';
import { createTurnExecutionState } from '../../../../agent/embedded/turn-tool-hooks.js';
import { runWithEmbeddedExecutionSession } from '../../../../agent/embedded/execution-context.js';
import { clearBrowserInputFormMemory } from '../../../../browser/input-forms.js';
import { rebindBrowserAssistanceSession, requireBrowserAssistance } from '../../../../browser/assistance.js';
import type { BrowserSessionManager } from '../../../../browser/engine/browser-session-manager.js';
import { BrowserVaultService } from '../../../../browser/vault/browser-vault.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../../storage/sqlite/connection.js';
import { createConversation } from '../../../../storage/sqlite/conversation-repository.js';
import type { GatewayService } from '../../../service.js';
import { setGatewayPrincipal } from '../../../security/gateway-principal.js';
import { registerBrowserInteractionRoutes } from '../browser-interactions.js';
import { registerBrowserVaultRoutes } from '../browser-vault.js';
import type { AuthenticatedRouteDeps } from '../deps.js';

describe('M2: browser_request_input, browser_takeover, Vault Items, and Gateway routes', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    closeXopcDatabase();
    while (tempDirs.length) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function setupFixture() {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-m2-browser-'));
    tempDirs.push(dir);
    openXopcDatabase(join(dir, 'xopc.sqlite'));
    const conv = createConversation({ agentId: 'main', title: 'Browser M2 Test', sourceChannel: 'webchat' });
    const vault = new BrowserVaultService({ credentialsDir: join(dir, 'creds') });

    const recentAuto = new Map<string, number>();
    const fillCalls: Array<{ fillToken: string; fields: Array<{ handle: string; value: string }>; submitHandle?: string }> = [];
    let nextOrigin = 'https://www.sf-express.com';
    let nextFields = [
      { ref: '@s1:e1', handle: 'h_user', tag: 'input', type: 'text', autocomplete: 'username', maxLength: 64, inputMode: '', visible: true, editable: true, frameOrigin: nextOrigin, labelText: '账号' },
      { ref: '@s1:e2', handle: 'h_pass', tag: 'input', type: 'password', autocomplete: 'current-password', maxLength: 64, inputMode: '', visible: true, editable: true, frameOrigin: nextOrigin, labelText: '密码' },
    ];

    const sessionManager = {
      getActiveSessionSnapshot: vi.fn(async () => ({
        sessionId: 'bsess-1',
        url: `${nextOrigin}/login`,
        title: 'Sign in',
        driver: 'playwright' as const,
        backendKind: 'managed_chrome' as const,
        targetGroup: 'builtin' as const,
      })),
      inspectSecureForm: vi.fn(async (_cid: string, params: { refs: readonly string[]; submitRef?: string }) => ({
        ok: true as const,
        origin: nextOrigin,
        url: `${nextOrigin}/login`,
        documentKey: `${nextOrigin}/login`,
        fillToken: `ft_${randomUUID().slice(0, 8)}`,
        fields: params.refs.map((ref, idx) => nextFields[idx] ?? {
          ref,
          handle: `h_f${idx}`,
          tag: 'input',
          type: 'text',
          autocomplete: '',
          maxLength: 120,
          inputMode: '',
          visible: true,
          editable: true,
          frameOrigin: nextOrigin,
          labelText: `Field ${idx}`,
        }),
        ...(params.submitRef ? { submitHandle: 'h_submit', submitLabel: '登录' } : {}),
      })),
      verifySecureForm: vi.fn(async () => ({ ok: true as const, origin: nextOrigin, documentKey: `${nextOrigin}/login` })),
      fillSecureForm: vi.fn(async (_cid: string, req: { fillToken: string; fields: Array<{ handle: string; value: string }>; submitHandle?: string }) => {
        fillCalls.push(req);
        return {
          ok: true as const,
          stage: req.submitHandle ? 'submitted' as const : 'filled' as const,
          fields: req.fields.map((f) => ({ handle: f.handle, status: 'filled' as const })),
        };
      }),
      hasRecentAutoFill: (cid: string, origin: string, windowMs = 120_000) => {
        const at = recentAuto.get(`${cid}\0${origin}`);
        return Boolean(at && Date.now() - at < windowMs);
      },
      recordAutoFill: (cid: string, origin: string) => {
        recentAuto.set(`${cid}\0${origin}`, Date.now());
      },
      recordTakeover: vi.fn(),
    } as unknown as BrowserSessionManager;

    const published: Array<{ conversationId: string; event: string; payload: unknown }> = [];
    const kickResume = vi.fn();
    const resumeAssistance = vi.fn();

    const service = {
      browserVault: vault,
      getBrowserSessionManager: () => sessionManager,
      publishBrowserInteractionEvent: (conversationId: string, event: string, payload: unknown) => {
        published.push({ conversationId, event, payload });
      },
      kickBrowserInputResume: kickResume,
      resumeBrowserAssistance: resumeAssistance,
      managedBrowserLive: {
        takeover: vi.fn(async () => ({ ownControl: true, controlEpoch: 1 })),
        release: vi.fn(() => ({ ownControl: false })),
        handback: vi.fn(() => ({ ownControl: false })),
      },
    } as unknown as GatewayService;

    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, {
        kind: 'owner',
        principalId: 'owner-1',
        scopes: ['sessions.read', 'agents.run', 'gateway.admin'],
        deviceId: 'dev-1',
      } as never);
      await next();
    });

    const deps = {
      service,
      strictRateLimitMiddleware: async (_c: unknown, next: () => Promise<void>) => next(),
    } as unknown as AuthenticatedRouteDeps;

    registerBrowserVaultRoutes(app, deps);
    registerBrowserInteractionRoutes(app, deps);

    return {
      app,
      conv,
      vault,
      service,
      sessionManager,
      fillCalls,
      published,
      kickResume,
      resumeAssistance,
      setNextOrigin: (o: string) => { nextOrigin = o; },
      setNextFields: (f: typeof nextFields) => { nextFields = f; },
    };
  }

  it('uses auto-policy fast path once, then enforces 120s anti-loop downgrade to selection card', async () => {
    const f = setupFixture();
    f.vault.create({
      origin: 'https://www.sf-express.com',
      username: '18500007733',
      password: 'AutoPassword123!',
      policy: 'auto',
    });

    const emitted: unknown[] = [];
    const tool = createBrowserRequestInputTool({
      sessionManager: f.sessionManager,
      getTaskId: () => f.conv.key,
      getVault: () => f.vault,
      emitFormEvent: (view) => emitted.push(view),
    });

    // 1st call: auto-fills synchronously without creating a card
    const first = await runWithEmbeddedExecutionSession(
      f.conv.key,
      () => tool.execute('tc-1', {
        title: '登录顺丰同城',
        fields: [
          { ref: '@s1:e1', purpose: 'account' },
          { ref: '@s1:e2', purpose: 'password' },
        ],
        submitRef: '@s1:e3',
      }),
      'run-1',
    );
    expect((first.details as { status?: string }).status).toBe('auto_filled');
    expect(f.fillCalls).toHaveLength(1);
    expect(f.fillCalls[0]!.fields).toEqual([
      { handle: 'h_user', value: '18500007733' },
      { handle: 'h_pass', value: 'AutoPassword123!' },
    ]);
    expect(emitted).toHaveLength(0);

    // 2nd call within 120s: downgrades to interactive Vault selection card
    const second = await runWithEmbeddedExecutionSession(
      f.conv.key,
      () => tool.execute('tc-2', {
        title: '登录顺丰同城',
        fields: [
          { ref: '@s1:e1', purpose: 'account' },
          { ref: '@s1:e2', purpose: 'password' },
        ],
      }),
      'run-1',
    );
    expect((second.details as { status?: string; mode?: string }).status).toBe('waiting');
    expect((second.details as { mode?: string }).mode).toBe('selection');
    expect(emitted).toHaveLength(1);
  });

  it('supports multi-page personal info peek, stage validation, and atomic submit with resume', async () => {
    const f = setupFixture();
    const phoneEntry = f.vault.createPersonalInfo({ detailKind: 'phone', value: '18565767754', owner: '我' });
    f.vault.createPersonalInfo({ detailKind: 'email', value: 'joyce@example.com', owner: '我' });

    const tool = createBrowserRequestInputTool({
      sessionManager: f.sessionManager,
      getTaskId: () => f.conv.key,
      getVault: () => f.vault,
    });

    const created = await runWithEmbeddedExecutionSession(
      f.conv.key,
      () => tool.execute('tc-pi', {
        title: '填写联系方式',
        fields: [
          { ref: '@s1:e1', purpose: 'phone', label: '手机号' },
          { ref: '@s1:e2', purpose: 'email', label: '邮箱' },
        ],
      }),
      'run-pi',
    );
    const formId = (created.details as { formId: string }).formId;
    expect((created.details as { mode: string }).mode).toBe('selection');

    // Peek returns 2 selection pages
    const peekRes = await f.app.request(`/api/browser/input-forms/${formId}/peek`, { method: 'POST' });
    expect(peekRes.status).toBe(200);
    const peekJson = await peekRes.json() as { payload: { selectionPages: Array<{ pageId: string; options: Array<{ optionId: string }> }> } };
    expect(peekJson.payload.selectionPages).toHaveLength(2);

    // Reject invalid email on stage before touching webpage
    const badStage = await f.app.request(`/api/browser/input-forms/${formId}/stage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageId: 'f1', values: { f1: 'invalid-email' }, saveToVault: false }),
    });
    expect(badStage.status).toBe(400);
    expect(f.fillCalls).toHaveLength(0);

    // Stage valid email
    const goodStage = await f.app.request(`/api/browser/input-forms/${formId}/stage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageId: 'f1', values: { f1: 'alt+qa@example.com' }, saveToVault: true }),
    });
    expect(goodStage.status).toBe(200);
    const stagedJson = await goodStage.json() as { payload: { optionId: string } };

    // Submit both pages atomically
    const idemKey = randomUUID();
    const submitRes = await f.app.request(`/api/browser/input-forms/${formId}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idemKey },
      body: JSON.stringify({
        mode: 'selections',
        selections: [
          { pageId: 'f0', optionId: `vault:${phoneEntry.id}:r${phoneEntry.revision}` },
          { pageId: 'f1', optionId: stagedJson.payload.optionId },
        ],
      }),
    });
    expect(submitRes.status).toBe(200);
    const submitJson = await submitRes.json() as { payload: { state: string; view: { status: string } } };
    expect(submitJson.payload.state).toBe('submitted');
    expect(submitJson.payload.view.status).toBe('filled');
    expect(f.fillCalls).toHaveLength(1);
    expect(f.fillCalls[0]!.fields).toEqual([
      { handle: 'h_user', value: '18565767754' },
      { handle: 'h_pass', value: 'alt+qa@example.com' },
    ]);
    expect(f.kickResume).toHaveBeenCalledWith(f.conv.key, 'run-pi');

    // Idempotent replay does NOT fill a second time
    const replayRes = await f.app.request(`/api/browser/input-forms/${formId}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idemKey },
      body: JSON.stringify({
        mode: 'selections',
        selections: [
          { pageId: 'f0', optionId: `vault:${phoneEntry.id}:r${phoneEntry.revision}` },
          { pageId: 'f1', optionId: stagedJson.payload.optionId },
        ],
      }),
    });
    expect(replayRes.status).toBe(200);
    expect(f.fillCalls).toHaveLength(1);
  });

  it('runs browser_takeover one-step open -> dismiss -> open -> complete lifecycle cleanly', async () => {
    const f = setupFixture();
    const emitted: unknown[] = [];
    const takeoverTool = createBrowserTakeoverTool({
      sessionManager: f.sessionManager,
      getTaskId: () => f.conv.key,
      emitTakeoverEvent: (view) => emitted.push(view),
    });

    const res = await runWithEmbeddedExecutionSession(
      f.conv.key,
      () => takeoverTool.execute('tc-tk', {
        kind: 'payment',
        title: '订单支付',
        amountText: '¥329.00',
        message: '请在收银台核对金额并完成支付',
      }),
      'run-tk',
    );
    const assistanceId = (res.details as { assistanceId: string }).assistanceId;
    expect(assistanceId).toBeTruthy();
    expect(emitted).toHaveLength(1);

    // Open -> controlling
    const openRes = await f.app.request(`/api/browser/takeover/${assistanceId}/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: f.conv.key, clientId: 'web-1', autoAcquireControl: true }),
    });
    expect(openRes.status).toBe(200);
    expect(((await openRes.json()) as { payload: { takeover: { phase: string } } }).payload.takeover.phase).toBe('controlling');

    // Dismiss without finishing -> in_progress (no resume!)
    const dismissRes = await f.app.request(`/api/browser/takeover/${assistanceId}/dismiss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: f.conv.key, clientId: 'web-1' }),
    });
    expect(dismissRes.status).toBe(200);
    expect(((await dismissRes.json()) as { payload: { takeover: { phase: string } } }).payload.takeover.phase).toBe('in_progress');
    expect(f.resumeAssistance).not.toHaveBeenCalled();

    // Complete -> completed + resume triggered
    const completeRes = await f.app.request(`/api/browser/takeover/${assistanceId}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: f.conv.key, clientId: 'web-1' }),
    });
    expect(completeRes.status).toBe(200);
    expect(((await completeRes.json()) as { payload: { takeover: { phase: string } } }).payload.takeover.phase).toBe('completed');
    expect(f.resumeAssistance).toHaveBeenCalledWith(f.conv.key, assistanceId);
  });

  it('supports unified Vault Items CRUD over /api/browser/vault/items', async () => {
    const f = setupFixture();
    const createCred = await f.app.request('/api/browser/vault/items', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'credential', title: '携程', owner: '我', account: 'joyce@example.com', password: 'pw1', website: 'ctrip.com' }),
    });
    expect(createCred.status).toBe(201);
    const credId = ((await createCred.json()) as { payload: { item: { id: string } } }).payload.item.id;

    const createPi = await f.app.request('/api/browser/vault/items', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'personal_info', detailKind: 'address', value: '上海市徐汇区 88 号', owner: '我' }),
    });
    expect(createPi.status).toBe(201);
    const piId = ((await createPi.json()) as { payload: { item: { id: string } } }).payload.item.id;

    const listRes = await f.app.request('/api/browser/vault/items');
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json() as { payload: { credentials: unknown[]; personalInfo: unknown[] } };
    expect(listJson.payload.credentials).toHaveLength(1);
    expect(listJson.payload.personalInfo).toHaveLength(1);

    const detailRes = await f.app.request(`/api/browser/vault/items/credential/${credId}`);
    expect(detailRes.status).toBe(200);
    expect(((await detailRes.json()) as { payload: { item: { password: string } } }).payload.item.password).toBe('pw1');

    const delRes = await f.app.request(`/api/browser/vault/items/personal_info/${piId}?revision=1`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
  });

  it('includes unstored required fields in mixed personal_info selection pages and enforces required validation', async () => {
    const f = setupFixture();
    f.vault.createPersonalInfo({ detailKind: 'name', value: '张三', owner: '本人' });
    // Intentionally do NOT store phone in Vault so the form is mixed (name saved, phone unstored).
    f.setNextFields([
      { ref: '@s1:e1', handle: 'h_name', tag: 'input', type: 'text', autocomplete: '', maxLength: 64, inputMode: '', visible: true, editable: true, frameOrigin: 'https://www.sf-express.com', labelText: '姓名' },
      { ref: '@s1:e2', handle: 'h_phone', tag: 'input', type: 'tel', autocomplete: '', maxLength: 32, inputMode: 'tel', visible: true, editable: true, frameOrigin: 'https://www.sf-express.com', labelText: '手机号' },
    ]);

    const tool = createBrowserRequestInputTool({
      sessionManager: f.sessionManager,
      getTaskId: () => f.conv.key,
      getVault: () => f.vault,
    });
    const res = await runWithEmbeddedExecutionSession(
      f.conv.key,
      () => tool.execute('tc-mixed', {
        title: '收货信息',
        fields: [
          { ref: '@s1:e1', purpose: 'name', label: '姓名', required: true },
          { ref: '@s1:e2', purpose: 'phone', label: '手机号', required: true },
        ],
      }),
      'run-mixed',
    );
    const formId = (res.details as { formId: string }).formId;

    const peekRes = await f.app.request(`/api/browser/input-forms/${formId}/peek`, { method: 'POST' });
    expect(peekRes.status).toBe(200);
    const peek = (await peekRes.json()) as {
      payload: {
        selectionPages: Array<{ pageId: string; purpose: string; options: Array<{ optionId: string }> }>;
      };
    };
    expect(peek.payload.selectionPages).toHaveLength(2);
    const namePage = peek.payload.selectionPages.find((p) => p.purpose === 'name')!;
    const phonePage = peek.payload.selectionPages.find((p) => p.purpose === 'phone')!;
    expect(namePage.options).toHaveLength(1);
    expect(phonePage.options).toHaveLength(0);

    // Submitting only name without required phone fails with 400 and releases submitting lock.
    const partialRes = await f.app.request(`/api/browser/input-forms/${formId}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({
        mode: 'selections',
        selections: [{ pageId: namePage.pageId, optionId: namePage.options[0]!.optionId }],
      }),
    });
    expect(partialRes.status).toBe(400);

    // Staging phone and submitting both succeeds.
    const stageRes = await f.app.request(`/api/browser/input-forms/${formId}/stage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageId: phonePage.pageId, values: { [phonePage.pageId]: '13800138000' }, saveToVault: false }),
    });
    expect(stageRes.status).toBe(200);
    const stagedOptionId = ((await stageRes.json()) as { payload: { optionId: string } }).payload.optionId;

    const fullIdemKey = randomUUID();
    const fullRes = await f.app.request(`/api/browser/input-forms/${formId}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': fullIdemKey },
      body: JSON.stringify({
        mode: 'selections',
        selections: [
          { pageId: namePage.pageId, optionId: namePage.options[0]!.optionId },
          { pageId: phonePage.pageId, optionId: stagedOptionId },
        ],
      }),
    });
    expect(fullRes.status).toBe(200);

    // Durable idempotency replay succeeds even after in-memory form memory is evicted.
    clearBrowserInputFormMemory(formId);
    const replayRes = await f.app.request(`/api/browser/input-forms/${formId}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': fullIdemKey },
      body: JSON.stringify({
        mode: 'selections',
        selections: [
          { pageId: namePage.pageId, optionId: namePage.options[0]!.optionId },
          { pageId: phonePage.pageId, optionId: stagedOptionId },
        ],
      }),
    });
    expect(replayRes.status).toBe(200);
    expect(((await replayRes.json()) as { payload: { state: string } }).payload.state).toBe('submitted');
  });

  it('rejects concurrent double-submit with 409 FORM_SUBMITTING and never emits takeover notices for input-form suspensions', async () => {
    const f = setupFixture();
    let releaseFill!: () => void;
    const fillGate = new Promise<void>((resolve) => { releaseFill = resolve; });
    (f.sessionManager.fillSecureForm as ReturnType<typeof vi.fn>).mockImplementationOnce(async (_cid: string, req: { fields: Array<{ handle: string }> }) => {
      await fillGate;
      return {
        ok: true as const,
        stage: 'filled' as const,
        fields: req.fields.map((item) => ({ handle: item.handle, status: 'filled' as const })),
      };
    });

    const tool = createBrowserRequestInputTool({
      sessionManager: f.sessionManager,
      getTaskId: () => f.conv.key,
      getVault: () => f.vault,
    });
    const res = await runWithEmbeddedExecutionSession(
      f.conv.key,
      () => tool.execute('tc-race', {
        title: '登录测试',
        fields: [
          { ref: '@s1:e1', purpose: 'account', label: '账号', required: true },
          { ref: '@s1:e2', purpose: 'password', label: '密码', required: true },
        ],
      }),
      'run-race',
    );
    const formId = (res.details as { formId: string }).formId;

    // Verify finalizeBrowserAssistanceNotice does NOT append a takeover notice when only browser_request_input suspended the turn.
    const state = createTurnExecutionState(false);
    state.browserStopped = true;
    const appendMessage = vi.fn();
    const appendCustomEntry = vi.fn();
    finalizeBrowserAssistanceNotice({
      session: { agent: { state: { messages: [] } } } as never,
      piSm: { appendMessage, appendCustomEntry },
      resolvedModel: { api: 'openai-responses', provider: 'openai', id: 'gpt-4.1' } as never,
      conversationId: f.conv.key,
      runId: 'run-race',
      state,
      onEvent: undefined,
    });
    expect(appendMessage).not.toHaveBeenCalled();
    expect(appendCustomEntry).not.toHaveBeenCalled();

    // Kick off first submit (held on fillGate), then send concurrent second submit.
    const req1Promise = f.app.request(`/api/browser/input-forms/${formId}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ mode: 'direct', values: { f0: 'alice', f1: 'secret' } }),
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    const req2 = await f.app.request(`/api/browser/input-forms/${formId}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ mode: 'direct', values: { f0: 'alice', f1: 'secret' } }),
    });
    expect(req2.status).toBe(409);
    expect(((await req2.json()) as { code: string }).code).toBe('FORM_SUBMITTING');

    releaseFill();
    const req1 = await req1Promise;
    expect(req1.status).toBe(200);
  });

  it('cold-recovers a reclaimed managed browser session on takeover /open and rejects hard-expired waits', async () => {
    const f = setupFixture();
    const wait = requireBrowserAssistance(f.conv.key, 'run-recover', 'tc-recover', {
      browserSessionId: 'bsess-old',
      category: 'confirmation',
      reason: 'Confirm action in browser',
      url: 'https://console.example.test/rules',
      title: 'Console',
    }, false);

    const recoverMock = vi.fn(async () => {
      rebindBrowserAssistanceSession(f.conv.key, wait.id, 'bsess-new', {
        url: 'https://console.example.test/rules',
        title: 'Console',
      });
      return { available: true, browserSessionId: 'bsess-new' };
    });
    (f.service.managedBrowserLive as unknown as { available: ReturnType<typeof vi.fn> }).available = vi.fn(() => false);
    (f.service as unknown as { recoverManagedBrowserAssistance: typeof recoverMock }).recoverManagedBrowserAssistance = recoverMock;

    const openRes = await f.app.request(`/api/browser/takeover/${wait.id}/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: f.conv.key, clientId: 'web-1', autoAcquireControl: true }),
    });
    expect(openRes.status).toBe(200);
    expect(recoverMock).toHaveBeenCalledTimes(1);
    const openJson = (await openRes.json()) as { payload: { takeover: { phase: string; browserSessionId: string } } };
    expect(openJson.payload.takeover.phase).toBe('controlling');
    expect(openJson.payload.takeover.browserSessionId).toBe('bsess-new');
    expect(f.service.managedBrowserLive.takeover).toHaveBeenCalledWith(
      f.conv.key,
      expect.objectContaining({ actorKey: expect.stringContaining(':web-1') }),
      'bsess-new',
      wait.id,
    );

    // Hard-expired takeover returns 409 TAKEOVER_EXPIRED and broadcasts phase='expired'.
    const expiredWait = requireBrowserAssistance(f.conv.key, 'run-expired', 'tc-expired', {
      browserSessionId: 'bsess-exp',
      category: 'login',
      reason: 'Sign in',
      url: 'https://console.example.test/login',
    }, false);
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue((expiredWait.hardExpiresAt ?? (expiredWait.createdAt + 2 * 60 * 60_000)) + 5_000);
    try {
      const expRes = await f.app.request(`/api/browser/takeover/${expiredWait.id}/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: f.conv.key, clientId: 'web-1' }),
      });
      expect(expRes.status).toBe(409);
      const expJson = (await expRes.json()) as { code: string; payload: { takeover: { phase: string } } };
      expect(expJson.code).toBe('TAKEOVER_EXPIRED');
      expect(expJson.payload.takeover.phase).toBe('expired');
      expect(f.published.some((e) => e.event === 'browser_takeover' && (e.payload as { assistanceId?: string; phase?: string }).assistanceId === expiredWait.id && (e.payload as { phase?: string }).phase === 'expired')).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('maps FORM_OUTCOME_UNKNOWN from fillSecureForm to not_filled instead of stale', async () => {
    const f = setupFixture();
    const tool = createBrowserRequestInputTool({
      sessionManager: f.sessionManager,
      getTaskId: () => f.conv.key,
      getVault: () => f.vault,
    });
    const created = await runWithEmbeddedExecutionSession(
      f.conv.key,
      () => tool.execute('tc-unknown', {
        title: '登录 12306',
        fields: [
          { ref: '@s1:e1', purpose: 'account' },
          { ref: '@s1:e2', purpose: 'password' },
        ],
      }),
      'run-unknown',
    );
    const formId = (created.details as { formId: string }).formId;
    vi.mocked(f.sessionManager.fillSecureForm).mockResolvedValueOnce({
      ok: false,
      code: 'FORM_OUTCOME_UNKNOWN',
      message: 'Secure form fill did not finish cleanly.',
    });

    const res = await f.app.request(`/api/browser/input-forms/${formId}/submit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': randomUUID(),
      },
      body: JSON.stringify({
        mode: 'direct',
        values: { f0: '18200000000', f1: 'Secret123!' },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { payload: { state: string; view: { status: string; outcome: string } } };
    expect(body.payload.state).toBe('not_filled');
    expect(body.payload.view.status).toBe('invalid');
    expect(body.payload.view.outcome).toBe('not_filled');
  });
});
