import { describe, expect, it, vi } from 'vitest';

import type { BrowserActionInput, BrowserControlResult, BrowserObservation } from '@xopcai/browser-control-contract';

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
});
