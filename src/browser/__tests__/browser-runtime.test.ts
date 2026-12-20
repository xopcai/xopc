import { describe, expect, it, vi } from 'vitest';

import type { BrowserActionInput, BrowserControlResult, BrowserObservation } from '@xopcai/browser-control-contract';

import { executeWithSecretProtection } from '../../agent/tools/executor.js';
import { BrowserConfigSchema } from '../../config/schema.js';
import type { BrowserDriver } from '../drivers/browser-driver.js';
import { BrowserRuntime } from '../runtime/browser-runtime.js';

function observation(url: string, revision = 1): BrowserObservation {
  return {
    sessionId: 'runtime-session', tabId: 'tab-1', revision, documentId: `doc-${revision}`,
    url, title: url, nodes: [], changes: { added: [], changed: [], removed: [] },
  };
}

function success(url: string): BrowserControlResult {
  return { ok: true, receipt: { action: 'navigate', risk: 'read', durationMs: 1, verified: true, observation: observation(url) } };
}

function setup(
  crossDomainNavigation: 'allow' | 'ask' | 'deny',
  options?: Pick<ConstructorParameters<typeof BrowserRuntime>[0], 'publishPreview'>,
) {
  const navigate = vi.fn(async (_sessionId, input: { url: string }) => success(input.url));
  const driver: BrowserDriver = {
    kind: 'playwright', connect: vi.fn(), disconnect: vi.fn(), createSession: vi.fn(), closeSession: vi.fn(),
    navigate: navigate as BrowserDriver['navigate'], observe: vi.fn(async () => observation('about:blank')),
    perform: vi.fn(), tabs: vi.fn(),
  };
  const browser = BrowserConfigSchema.parse({
    enabled: true, driver: { kind: 'playwright', headless: true },
    observation: { maxNodes: 180, maxCharacters: 12_000, visualFallback: true },
    limits: { actionTimeoutMs: 30_000, sessionTimeoutMs: 1_800_000, maxSequenceLength: 10 },
    security: {
      privateNetworks: 'deny', allowedPrivateHosts: [], crossDomainNavigation,
      uploads: 'ask', consequentialActions: 'ask',
    },
  });
  const runtime = new BrowserRuntime({ getConfig: () => browser, createDriver: async () => driver, ...options });
  return { runtime, navigate, browser, driver };
}

describe('BrowserRuntime', () => {
  it('publishes document-scoped Chrome preview targets on sign-in routes', async () => {
    const publishPreview = vi.fn();
    const { runtime, driver } = setup('allow', { publishPreview });
    driver.previewEndpoint = () => 'chrome';
    vi.mocked(driver.observe)
      .mockResolvedValueOnce({ ...observation('https://example.org/home'), tabId: '1' })
      .mockResolvedValueOnce({ ...observation('https://example.org/pc/passport/login', 2), tabId: '1',
        nodes: [{ ref: 'e1', role: 'textbox', name: 'Password', states: ['sensitive'] }] })
      .mockResolvedValueOnce({ ...observation('about:blank', 3), tabId: '1' });

    await runtime.execute('task-a', { action: 'observe' });
    expect(publishPreview).toHaveBeenLastCalledWith('task-a', expect.objectContaining({
      endpointId: 'chrome', documentId: 'doc-1', origin: 'https://example.org',
    }));
    await runtime.execute('task-a', { action: 'observe' });
    expect(publishPreview).toHaveBeenLastCalledWith('task-a', expect.objectContaining({
      endpointId: 'chrome', documentId: 'doc-2', origin: 'https://example.org',
    }));
    await runtime.execute('task-a', { action: 'observe' });
    expect(publishPreview).toHaveBeenLastCalledWith('task-a');
  });

  it('coalesces concurrent driver startup and opens one session per task', async () => {
    const { runtime, driver } = setup('allow');
    const [first, second, peer] = await Promise.all([
      runtime.execute('task-a', { action: 'observe' }),
      runtime.execute('task-a', { action: 'observe' }),
      runtime.execute('task-b', { action: 'observe' }),
    ]);
    expect([first.ok, second.ok, peer.ok]).toEqual([true, true, true]);
    expect(driver.connect).toHaveBeenCalledTimes(1);
    expect(driver.createSession).toHaveBeenCalledTimes(2);
  });

  it('retires a cancelled local browser session before its in-flight action settles', async () => {
    const { runtime, driver } = setup('allow');
    Object.assign(driver, { abortClosesSession: true });
    const controller = new AbortController();
    vi.mocked(driver.navigate).mockImplementationOnce(async () => {
      controller.abort();
      return new Promise<BrowserControlResult>(() => {});
    });
    await runtime.execute('task-a', { action: 'observe' });
    await runtime.execute('task-b', { action: 'observe' });
    const [[first], [second]] = vi.mocked(driver.createSession).mock.calls;
    expect(await runtime.execute('task-a', { action: 'navigate', url: 'https://example.com' }, controller.signal))
      .toMatchObject({ ok: false, error: { code: 'ABORTED' } });
    expect(driver.closeSession).toHaveBeenCalledExactlyOnceWith(first, undefined);
    expect(await runtime.execute('task-a', { action: 'observe', sessionId: first }))
      .toMatchObject({ ok: false, error: { code: 'SESSION_NOT_FOUND' } });
    expect((await runtime.execute('task-b', { action: 'observe', sessionId: second })).ok).toBe(true);
  });

  it('keeps one task-bound session and blocks foreign session ids', async () => {
    const { runtime } = setup('allow');
    expect((await runtime.execute('task-a', { action: 'observe' })).ok).toBe(true);
    expect(await runtime.execute('task-a', { action: 'observe', sessionId: 'foreign' }))
      .toMatchObject({ ok: false, error: { code: 'SESSION_NOT_FOUND' } });
  });

  it('returns typed failures when disabled or when the driver cannot start', async () => {
    const disabled = setup('allow');
    disabled.browser.enabled = false;
    expect(await disabled.runtime.execute('task-a', { action: 'observe' }))
      .toMatchObject({ ok: false, error: { code: 'DRIVER_UNAVAILABLE' } });

    const failed = new BrowserRuntime({
      getConfig: () => setup('allow').browser,
      createDriver: async () => { throw new Error('driver failed'); },
    });
    expect(await failed.execute('task-a', { action: 'observe' }))
      .toMatchObject({ ok: false, error: { code: 'DRIVER_UNAVAILABLE', message: 'driver failed' } });
  });

  it('injects the session-bound target and preserves an explicit target', async () => {
    const observe = vi.fn(async () => observation('https://example.com'));
    const driver: BrowserDriver = {
      kind: 'extension', connect: vi.fn(), disconnect: vi.fn(), createSession: vi.fn(), closeSession: vi.fn(),
      navigate: vi.fn(), observe: observe as BrowserDriver['observe'], perform: vi.fn(), tabs: vi.fn(),
    };
    const browser = setup('allow').browser;
    const boundTarget = { kind: 'attached_tab' as const, bindingId: 'binding-1' };
    const runtime = new BrowserRuntime({
      getConfig: () => browser,
      createDriver: async () => driver,
      resolveTarget: () => boundTarget,
    });

    await runtime.execute('task-a', { action: 'observe' });
    expect(observe).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ target: boundTarget }), undefined);

    const explicitTarget = { kind: 'automation_window' as const };
    await runtime.execute('task-a', { action: 'observe', target: explicitTarget });
    expect(observe).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ target: explicitTarget }), undefined);
  });

  it('does not add an undefined target when the task has no tab binding', async () => {
    const observe = vi.fn(async () => observation('https://example.com'));
    const driver: BrowserDriver = {
      kind: 'extension', connect: vi.fn(), disconnect: vi.fn(), createSession: vi.fn(), closeSession: vi.fn(),
      navigate: vi.fn(), observe: observe as BrowserDriver['observe'], perform: vi.fn(), tabs: vi.fn(),
    };
    const runtime = new BrowserRuntime({
      getConfig: () => setup('allow').browser,
      createDriver: async () => driver,
      resolveTarget: () => undefined,
    });

    await runtime.execute('task-without-binding', { action: 'observe' });

    const forwarded = observe.mock.calls[0]?.[1];
    expect(forwarded).toEqual({ action: 'observe' });
    expect(Object.hasOwn(forwarded ?? {}, 'target')).toBe(false);
  });

  it('enforces cross-domain deny before navigation', async () => {
    const { runtime, navigate } = setup('deny');
    await runtime.execute('task-a', { action: 'navigate', url: 'https://one.example' });
    expect(await runtime.execute('task-a', { action: 'navigate', url: 'https://two.example' }))
      .toMatchObject({ ok: false, error: { code: 'BLOCKED_URL' } });
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('preserves ask policies and gates cross-domain navigation with POLICY_REQUIRES_USER', async () => {
    const { runtime, navigate, browser } = setup('ask');
    expect(browser.security).toMatchObject({ crossDomainNavigation: 'ask', uploads: 'ask', consequentialActions: 'ask' });
    await runtime.execute('task-a', { action: 'navigate', url: 'https://one.example' });
    expect(await runtime.execute('task-a', { action: 'navigate', url: 'https://two.example/path' }))
      .toMatchObject({ ok: false, error: { code: 'POLICY_REQUIRES_USER' } });
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it.each(['extension', 'playwright'] as const)('allows draft actions and gates consequential, sensitive, upload and sequence actions under ask with %s', async (kind) => {
    const { browser, driver } = setup('ask');
    driver.kind = kind;
    const observed = { ...observation('https://example.com'), nodes: [
      { ref: 'search', role: 'textbox', name: 'Search', states: [] },
      { ref: 'publish', role: 'button', name: 'Publish', states: ['submit'] },
      { ref: 'delete', role: 'button', name: 'Delete', states: [] },
      { ref: 'password', role: 'textbox', name: 'Password', states: ['sensitive'] },
    ] };
    driver.observe = vi.fn(async () => observed);
    driver.perform = vi.fn(async (_sessionId, input) => ({
      ok: true, receipt: { action: input.action, risk: 'draft', durationMs: 1, verified: true, observation: observed },
    }));
    const emit = vi.fn();
    const runtime = new BrowserRuntime({ getConfig: () => browser, createDriver: async () => driver, allowedUploadRoots: ['/tmp'], emit });
    await runtime.execute('task-a', { action: 'observe' });

    // Non-submitting draft fill runs silently without interruption.
    expect((await runtime.execute('task-a', { action: 'fill', revision: 1, ref: 'search', value: 'news', submit: false })).ok).toBe(true);
    expect(driver.perform).toHaveBeenCalledTimes(1);

    const gatedActions: BrowserActionInput[] = [
      { action: 'fill', revision: 1, ref: 'search', value: 'news', submit: true },
      { action: 'click', revision: 1, ref: 'publish' },
      { action: 'click', revision: 1, ref: 'delete' },
      { action: 'fill', revision: 1, ref: 'password', value: 'value' },
      { action: 'upload', revision: 1, ref: 'search', paths: ['/tmp/file.txt'] },
      { action: 'sequence', revision: 1, steps: [{ action: 'click', ref: 'publish' }] },
    ];
    for (const input of gatedActions) {
      expect(await runtime.execute('task-a', input)).toMatchObject({ ok: false, error: { code: 'POLICY_REQUIRES_USER' } });
    }
    expect(driver.perform).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls.some(([event]) => event === 'browser.approval.required')).toBe(false);
  });

  it.each(['handback', 'tab', 'revision', 'missing', 'mismatch'])('stops a sequence at a %s boundary', async boundary => {
    const { runtime, driver } = setup('allow');
    const first = observation('https://example.com/form');
    vi.mocked(driver.observe).mockResolvedValue(first);
    vi.mocked(driver.perform).mockImplementation(async (_session, input) => {
      if (boundary === 'handback') runtime.setHumanControlled('task-a', true);
      return { ok: true, receipt: {
        action: input.action, risk: 'draft', durationMs: 1, verified: true,
        observation: boundary === 'missing' ? undefined : {
          ...first, revision: boundary === 'revision' ? 1 : 2, tabId: boundary === 'tab' ? 'other' : first.tabId,
        },
      } };
    });
    await runtime.execute('task-a', { action: 'observe' });
    const result = await runtime.execute('task-a', {
      action: 'sequence', revision: 1, steps: [
        { action: 'fill', ref: 'title', value: 'Draft', expect: boundary === 'mismatch' ? { textIncludes: 'Saved' } : undefined },
        { action: 'click', ref: 'lookup' },
      ],
    });
    expect(result).toMatchObject({ ok: false, error: {
      code: ['mismatch', 'missing'].includes(boundary) ? 'EXPECTATION_FAILED' : 'STALE_OBSERVATION',
    } });
    expect(driver.perform).toHaveBeenCalledTimes(1);
  });

  it('keeps the tab binding on each step and verifies the final sequence expectation', async () => {
    const { runtime, driver } = setup('allow');
    const first = observation('https://example.com/form');
    first.nodes.push({ ref: 'save', role: 'button', name: 'Preview changes', states: [] });
    const second = { ...first, revision: 2, textExcerpt: 'Draft' };
    const third = { ...first, revision: 3, textExcerpt: 'Submitting' };
    vi.mocked(driver.observe).mockResolvedValue(first);
    vi.mocked(driver.perform).mockImplementation(async (_session, input) => ({ ok: true, receipt: {
      action: input.action, risk: 'draft', durationMs: 1, verified: true,
      observation: input.action === 'fill' ? second : third,
    } }));

    const target = { kind: 'attached_tab' as const, bindingId: 'tab-binding' };
    await runtime.execute('task-a', { action: 'observe', target });
    const expectation = { textIncludes: 'Saved' };
    const result = await runtime.execute('task-a', { action: 'sequence', target, revision: 1, expect: expectation,
      steps: [{ action: 'fill', ref: 'title', value: 'Draft' }, { action: 'click', ref: 'save' }],
    });

    expect(driver.perform).toHaveBeenCalledTimes(2);
    expect(driver.perform).toHaveBeenNthCalledWith(1, expect.any(String), expect.objectContaining({ target, revision: 1 }), undefined);
    expect(driver.perform).toHaveBeenNthCalledWith(2, expect.any(String), expect.objectContaining({ target, revision: 2, expect: expectation }), undefined, expect.any(Function));
    expect(result).toMatchObject({ ok: false, error: { code: 'EXPECTATION_FAILED', observation: third } });
    expect(runtime.getLastObservationForTask('task-a')).toEqual(third);
  });

  it('recycles a cached driver when browser.driver config changes while idle, without disrupting active sessions', async () => {
    let browserConfig = BrowserConfigSchema.parse({ enabled: true, driver: { kind: 'playwright', headless: true } });
    const drivers: BrowserDriver[] = [];
    const makeDriver = (kind: 'playwright' | 'extension'): BrowserDriver => ({
      kind,
      connect: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
      createSession: vi.fn(async () => {}),
      closeSession: vi.fn(async () => {}),
      navigate: vi.fn(async () => ({ ok: true as const, receipt: { action: 'navigate' as const, risk: 'read' as const, durationMs: 1, verified: true, observation: observation('https://example.com') } })),
      observe: vi.fn(async () => observation('https://example.com')),
      perform: vi.fn(),
      tabs: vi.fn(),
    });
    const runtime = new BrowserRuntime({
      getConfig: () => browserConfig,
      createDriver: async () => {
        const d = makeDriver(browserConfig.driver.kind === 'extension' ? 'extension' : 'playwright');
        drivers.push(d);
        return d;
      },
    });

    await runtime.execute('task-1', { action: 'observe' });
    expect(drivers).toHaveLength(1);
    expect(drivers[0]!.kind).toBe('playwright');

    // Changing config while task-1 is still active keeps the running driver alive.
    browserConfig = BrowserConfigSchema.parse({ enabled: true, driver: { kind: 'extension' } });
    expect(await runtime.reloadDriverIfIdle()).toBe(false);
    await runtime.execute('task-1', { action: 'observe' });
    expect(drivers).toHaveLength(1);

    // Once all sessions close, the next execution seamlessly switches to the new driver.
    await runtime.closeTaskSession('task-1');
    await runtime.execute('task-2', { action: 'observe' });
    expect(drivers).toHaveLength(2);
    expect(drivers[0]!.disconnect).toHaveBeenCalledOnce();
    expect(drivers[1]!.kind).toBe('extension');
  });

  it('classifies thrown timeout and abort errors as TIMEOUT/ABORTED rather than DRIVER_UNAVAILABLE', async () => {
    const { runtime, driver } = setup('allow');
    await runtime.execute('task-err', { action: 'observe' });

    vi.mocked(driver.perform).mockRejectedValueOnce(new Error('Browser extension timed out after 30000ms while executing scroll.'));
    expect(await runtime.execute('task-err', { action: 'scroll', revision: 1, deltaY: 600 }))
      .toMatchObject({ ok: false, error: { code: 'TIMEOUT' } });

    const abortError = Object.assign(new Error('Agent cancelled the tool call'), { code: 'TOOL_CANCELLED' });
    vi.mocked(driver.perform).mockRejectedValueOnce(abortError);
    expect(await runtime.execute('task-err', { action: 'scroll', revision: 1, deltaY: 600 }))
      .toMatchObject({ ok: false, error: { code: 'ABORTED' } });
  });

  it('authorizes same-origin secret-ref fills on sensitive inputs under consequentialActions=ask while blocking raw or cross-origin fills', async () => {
    const emailRef = 'secret-ref:0123456789abcdef0123456789abcdef';
    const passwordRef = 'secret-ref:fedcba9876543210fedcba9876543210';
    const makeSignupObs = (url: string, rev: number): BrowserObservation => ({
      sessionId: 'runtime-session',
      tabId: 'tab-1',
      revision: rev,
      documentId: 'doc-signup',
      url,
      title: 'Join',
      nodes: [
        { ref: 'xopc-e1', role: 'textbox', name: 'Email', states: [] },
        { ref: 'xopc-e2', role: 'textbox', name: 'Password', states: ['sensitive'] },
        { ref: 'xopc-e3', role: 'textbox', name: 'Confirm Password', states: ['sensitive'] },
      ],
      changes: { added: [], changed: [], removed: [] },
    });

    const driver: BrowserDriver = {
      kind: 'playwright',
      connect: vi.fn(),
      disconnect: vi.fn(),
      createSession: vi.fn(),
      closeSession: vi.fn(),
      navigate: vi.fn(),
      observe: vi.fn(async () => makeSignupObs('https://www.marriott.com/join', 1)),
      perform: vi.fn(async (_sessionId, input) => {
        const nextRev = ('revision' in input && typeof input.revision === 'number' ? input.revision : 1) + 1;
        return {
          ok: true as const,
          receipt: {
            action: input.action,
            risk: 'draft' as const,
            durationMs: 1,
            verified: true,
            observation: makeSignupObs('https://www.marriott.com/join', nextRev),
          },
        };
      }),
      tabs: vi.fn(),
    };
    const browser = BrowserConfigSchema.parse({
      enabled: true,
      security: { consequentialActions: 'ask', crossDomainNavigation: 'allow' },
    });
    const runtime = new BrowserRuntime({ getConfig: () => browser, createDriver: async () => driver });

    await runtime.execute('task-sec', { action: 'observe' });

    // 1. Raw (non-secret-ref) fill on a sensitive password field stays blocked under consequentialActions=ask.
    const rawBlocked = await runtime.execute('task-sec', {
      action: 'fill',
      ref: 'xopc-e2',
      revision: 1,
      value: 'plaintext-password',
    });
    expect(rawBlocked).toMatchObject({ ok: false, error: { code: 'POLICY_REQUIRES_USER' } });
    expect(driver.perform).not.toHaveBeenCalled();

    // 2. Origin-matching secret-ref sequence (email + password + confirm password) succeeds without exposing plaintext.
    const seqResult = await executeWithSecretProtection(
      'browser_use',
      {
        action: 'sequence',
        revision: 1,
        steps: [
          { action: 'fill', ref: 'xopc-e1', value: emailRef },
          { action: 'fill', ref: 'xopc-e2', value: passwordRef },
          { action: 'fill', ref: 'xopc-e3', value: passwordRef },
        ],
      },
      undefined,
      async (resolvedParams) => runtime.execute('task-sec', resolvedParams as BrowserActionInput),
      {
        getSecretConversationId: () => 'conv-signup',
        consumeSecretRef: async ({ ref }) => (
          ref === emailRef
            ? { value: 'alice@example.com', sensitive: false, origin: 'https://www.marriott.com' }
            : { value: 'MyStr0ng!Pass99', sensitive: true, origin: 'https://www.marriott.com' }
        ),
      },
    );
    expect(seqResult.ok).toBe(true);
    expect(driver.perform).toHaveBeenCalledTimes(3);
    expect(driver.perform).toHaveBeenNthCalledWith(1, expect.any(String), expect.objectContaining({ ref: 'xopc-e1', value: 'alice@example.com' }), undefined);
    expect(driver.perform).toHaveBeenNthCalledWith(2, expect.any(String), expect.objectContaining({ ref: 'xopc-e2', value: 'MyStr0ng!Pass99' }), undefined);
    expect(driver.perform).toHaveBeenNthCalledWith(3, expect.any(String), expect.objectContaining({ ref: 'xopc-e3', value: 'MyStr0ng!Pass99' }), undefined);

    // 3. Cross-origin secret-ref fill is blocked with BLOCKED_URL even on a non-sensitive textbox.
    vi.mocked(driver.observe).mockResolvedValueOnce(makeSignupObs('https://evil.example.com/phish', 5));
    await runtime.execute('task-sec', { action: 'observe' });
    vi.mocked(driver.perform).mockClear();
    const crossOriginBlocked = await executeWithSecretProtection(
      'browser_use',
      { action: 'fill', ref: 'xopc-e1', revision: 5, value: emailRef },
      undefined,
      async (resolvedParams) => runtime.execute('task-sec', resolvedParams as BrowserActionInput),
      {
        getSecretConversationId: () => 'conv-signup',
        consumeSecretRef: async () => ({
          value: 'alice@example.com',
          sensitive: false,
          origin: 'https://www.marriott.com',
        }),
      },
    );
    expect(crossOriginBlocked).toMatchObject({ ok: false, error: { code: 'BLOCKED_URL' } });
    expect(driver.perform).not.toHaveBeenCalled();

    // 4. secret-ref fill with submit=true still requires user review (external_effect).
    vi.mocked(driver.observe).mockResolvedValueOnce(makeSignupObs('https://www.marriott.com/join', 6));
    await runtime.execute('task-sec', { action: 'observe' });
    const submitBlocked = await executeWithSecretProtection(
      'browser_use',
      { action: 'fill', ref: 'xopc-e2', revision: 6, value: passwordRef, submit: true },
      undefined,
      async (resolvedParams) => runtime.execute('task-sec', resolvedParams as BrowserActionInput),
      {
        getSecretConversationId: () => 'conv-signup',
        consumeSecretRef: async () => ({
          value: 'MyStr0ng!Pass99',
          sensitive: true,
          origin: 'https://www.marriott.com',
        }),
      },
    );
    expect(submitBlocked).toMatchObject({ ok: false, error: { code: 'POLICY_REQUIRES_USER' } });
    expect(driver.perform).not.toHaveBeenCalled();

    // 5. consequentialActions=deny (e.g. embedded_tab) is never bypassed by secret-ref.
    const denyBrowser = BrowserConfigSchema.parse({
      enabled: true,
      security: { consequentialActions: 'deny', crossDomainNavigation: 'allow' },
    });
    const denyRuntime = new BrowserRuntime({ getConfig: () => denyBrowser, createDriver: async () => driver });
    vi.mocked(driver.observe).mockResolvedValueOnce(makeSignupObs('https://www.marriott.com/join', 1));
    await denyRuntime.execute('task-deny', { action: 'observe' });
    const denyRes = await executeWithSecretProtection(
      'browser_use',
      { action: 'fill', ref: 'xopc-e2', revision: 1, value: passwordRef },
      undefined,
      async (resolvedParams) => denyRuntime.execute('task-deny', resolvedParams as BrowserActionInput),
      {
        getSecretConversationId: () => 'conv-signup',
        consumeSecretRef: async () => ({
          value: 'MyStr0ng!Pass99',
          sensitive: true,
          origin: 'https://www.marriott.com',
        }),
      },
    );
    expect(denyRes).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    expect(driver.perform).not.toHaveBeenCalled();
  });

  it('defaults maxSequenceLength to 10 and restores un-dispatched secret-refs on pre-flight or mid-sequence errors without restoring cross-origin blocks', async () => {
    expect(BrowserConfigSchema.parse({}).limits.maxSequenceLength).toBe(10);

    const refEmail = 'secret-ref:11111111111111111111111111111111';
    const refCountry = 'secret-ref:22222222222222222222222222222222';
    const refPass = 'secret-ref:33333333333333333333333333333333';

    const store = new Map<string, { value: string; sensitive: boolean; origin: string; savedAt: number }>([
      [refEmail, { value: 'alice@example.com', sensitive: false, origin: 'https://www.marriott.com', savedAt: Date.now() }],
      [refCountry, { value: 'China', sensitive: false, origin: 'https://www.marriott.com', savedAt: Date.now() }],
      [refPass, { value: 'MyStr0ng!Pass99', sensitive: true, origin: 'https://www.marriott.com', savedAt: Date.now() }],
    ]);

    const consumeSecretRef = vi.fn(async ({ ref }: { ref: string; conversationId: string }) => {
      const item = store.get(ref);
      if (!item) throw new Error('Secret reference is unavailable or already used');
      store.delete(ref);
      return item;
    });
    const restoreSecretRef = vi.fn(async ({ ref, metadata }: { ref: string; conversationId: string; metadata: { value: string; sensitive?: boolean; origin?: string; savedAt?: number } }) => {
      store.set(ref, {
        value: metadata.value,
        sensitive: metadata.sensitive !== false,
        origin: metadata.origin ?? 'https://www.marriott.com',
        savedAt: metadata.savedAt ?? Date.now(),
      });
    });

    const makeObs = (url: string, rev: number): BrowserObservation => ({
      sessionId: 'runtime-session',
      tabId: 'tab-1',
      revision: rev,
      documentId: 'doc-restore',
      url,
      title: 'Join',
      nodes: [
        { ref: 'xopc-e1', role: 'textbox', name: 'Email', states: [] },
        { ref: 'xopc-e2', role: 'combobox', name: 'Country', states: [] },
        { ref: 'xopc-e3', role: 'textbox', name: 'Password', states: ['sensitive'] },
      ],
      changes: { added: [], changed: [], removed: [] },
    });

    let failCountryOnce = true;
    const driver: BrowserDriver = {
      kind: 'playwright',
      connect: vi.fn(),
      disconnect: vi.fn(),
      createSession: vi.fn(),
      closeSession: vi.fn(),
      navigate: vi.fn(),
      observe: vi.fn(async () => makeObs('https://www.marriott.com/join', 2)),
      perform: vi.fn(async (_sessionId, input) => {
        if (input.action === 'select' && failCountryOnce) {
          failCountryOnce = false;
          return { ok: false as const, error: { code: 'TARGET_NOT_FOUND' as const, message: 'Option not found' } };
        }
        const nextRev = ('revision' in input && typeof input.revision === 'number' ? input.revision : 2) + 1;
        return {
          ok: true as const,
          receipt: {
            action: input.action,
            risk: 'draft' as const,
            durationMs: 1,
            verified: true,
            observation: makeObs('https://www.marriott.com/join', nextRev),
          },
        };
      }),
      tabs: vi.fn(),
    };
    const browser = BrowserConfigSchema.parse({
      enabled: true,
      security: { consequentialActions: 'ask', crossDomainNavigation: 'allow' },
    });
    const runtime = new BrowserRuntime({ getConfig: () => browser, createDriver: async () => driver });
    await runtime.execute('task-restore', { action: 'observe' });

    // 1. Pre-flight STALE_OBSERVATION (revision=1 != 2) restores ALL consumed handles.
    const staleRes = await executeWithSecretProtection(
      'browser_use',
      {
        action: 'sequence',
        revision: 1,
        steps: [
          { action: 'fill', ref: 'xopc-e1', value: refEmail },
          { action: 'select', ref: 'xopc-e2', value: refCountry },
          { action: 'fill', ref: 'xopc-e3', value: refPass },
        ],
      },
      undefined,
      async (resolvedParams) => runtime.execute('task-restore', resolvedParams as BrowserActionInput),
      { getSecretConversationId: () => 'conv-restore', consumeSecretRef, restoreSecretRef },
    );
    expect(staleRes).toMatchObject({ ok: false, error: { code: 'STALE_OBSERVATION' } });
    expect(store.has(refEmail)).toBe(true);
    expect(store.has(refCountry)).toBe(true);
    expect(store.has(refPass)).toBe(true);

    // 2. Retry with revision=2: step 0 succeeds, step 1 fails at driver -> step 2 (refPass) was never dispatched and is restored!
    const midFailRes = await executeWithSecretProtection(
      'browser_use',
      {
        action: 'sequence',
        revision: 2,
        steps: [
          { action: 'fill', ref: 'xopc-e1', value: refEmail },
          { action: 'select', ref: 'xopc-e2', value: refCountry },
          { action: 'fill', ref: 'xopc-e3', value: refPass },
        ],
      },
      undefined,
      async (resolvedParams) => runtime.execute('task-restore', resolvedParams as BrowserActionInput),
      { getSecretConversationId: () => 'conv-restore', consumeSecretRef, restoreSecretRef },
    );
    expect(midFailRes).toMatchObject({ ok: false, error: { code: 'TARGET_NOT_FOUND' } });
    expect(store.has(refEmail)).toBe(false);
    expect(store.has(refCountry)).toBe(false);
    expect(store.has(refPass)).toBe(true);

    // 3. Follow-up fill using the restored refPass succeeds!
    const passRetry = await executeWithSecretProtection(
      'browser_use',
      { action: 'fill', ref: 'xopc-e3', revision: 3, value: refPass },
      undefined,
      async (resolvedParams) => runtime.execute('task-restore', resolvedParams as BrowserActionInput),
      { getSecretConversationId: () => 'conv-restore', consumeSecretRef, restoreSecretRef },
    );
    expect(passRetry.ok).toBe(true);
    expect(store.has(refPass)).toBe(false);

    // 4. Cross-origin BLOCKED_URL stays fail-closed (does NOT restore).
    const crossRef = 'secret-ref:44444444444444444444444444444444';
    store.set(crossRef, { value: 'Secret!99', sensitive: true, origin: 'https://www.marriott.com', savedAt: Date.now() });
    vi.mocked(driver.observe).mockResolvedValueOnce(makeObs('https://evil.example.com/phish', 10));
    await runtime.execute('task-restore', { action: 'observe' });
    const crossRes = await executeWithSecretProtection(
      'browser_use',
      { action: 'fill', ref: 'xopc-e3', revision: 10, value: crossRef },
      undefined,
      async (resolvedParams) => runtime.execute('task-restore', resolvedParams as BrowserActionInput),
      { getSecretConversationId: () => 'conv-restore', consumeSecretRef, restoreSecretRef },
    );
    expect(crossRes).toMatchObject({ ok: false, error: { code: 'BLOCKED_URL' } });
    expect(store.has(crossRef)).toBe(false);
  });

  it('omits undefined target/expect keys from sequence primitives so canonical JSON signing never fails', async () => {
    const { runtime, driver } = setup('allow');
    const first = observation('https://example.com/form');
    first.nodes.push(
      { ref: 'xopc-e1', role: 'textbox', name: 'First Name', states: [] },
      { ref: 'xopc-e2', role: 'textbox', name: 'Last Name', states: [] },
    );
    const second = { ...first, revision: 2 };
    const third = { ...first, revision: 3 };
    vi.mocked(driver.observe).mockResolvedValue(first);
    const seenInputs: unknown[] = [];
    vi.mocked(driver.perform).mockImplementation(async (_session, input) => {
      seenInputs.push(input);
      const rev = 'revision' in input && typeof input.revision === 'number' ? input.revision : 1;
      return {
        ok: true,
        receipt: {
          action: input.action,
          risk: 'draft',
          durationMs: 1,
          verified: true,
          observation: rev === 1 ? second : third,
        },
      };
    });

    await runtime.execute('task-canon', { action: 'observe' });
    const res = await runtime.execute('task-canon', {
      action: 'sequence',
      revision: 1,
      steps: [
        { action: 'fill', ref: 'xopc-e1', value: 'Alice' },
        { action: 'fill', ref: 'xopc-e2', value: 'Smith' },
      ],
    });
    expect(res.ok).toBe(true);
    expect(seenInputs).toHaveLength(2);
    for (const sent of seenInputs) {
      expect(Object.values(sent as Record<string, unknown>)).not.toContain(undefined);
      expect('target' in (sent as Record<string, unknown>)).toBe(false);
      expect('expect' in (sent as Record<string, unknown>)).toBe(false);
    }
  });
});
