import { randomUUID } from 'node:crypto';

import { BROWSER_CONTROL_ENDPOINT_TOOL_NAME } from '@xopcai/browser-control-contract';
import { DEFAULT_BROWSER_EXTENSION_SCOPES } from '@xopcai/gateway-contract';
import { REMOTE_BROWSER_DESCRIPTOR } from '@xopcai/browser-control-contract/remote';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { checkBrowserReadiness } from '../../../browser/index.js';
import { createBrowserDriver } from '../../../browser/drivers/create-driver.js';
import { invokeRemoteBrowserCommand } from '../../../browser/remote/endpoint-transport.js';
import { ConfigSchema } from '../../../config/schema.js';
import { EndpointTaskTargetService } from '../../../endpoint-tools/task-targets.js';
import { closeXopcDatabase } from '../../../storage/sqlite/connection.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import { createDevice } from '../../../storage/sqlite/device-access-repository.js';
import { setBrowserTabBinding, deleteBrowserTabBinding } from '../../../storage/sqlite/browser-tab-binding-repository.js';
import { hasVerifiedDesktopExecutionStop } from '../../../storage/sqlite/desktop-execution-stop-repository.js';
import { runWithEmbeddedExecutionSession } from '../../embedded/execution-context.js';
import { AgentToolsFactory } from '../factory.js';

vi.mock('../../../browser/index.js', async original => ({ ...await original<object>(), checkBrowserReadiness: vi.fn() }));
vi.mock('../../../browser/drivers/create-driver.js', () => ({ createBrowserDriver: vi.fn() }));
vi.mock('../../../browser/remote/endpoint-transport.js', () => ({ invokeRemoteBrowserCommand: vi.fn() }));
vi.mock('../../../storage/sqlite/desktop-execution-stop-repository.js', () => ({ hasVerifiedDesktopExecutionStop: vi.fn(() => false) }));
beforeAll(() => initializeTestAgentCatalog());
afterAll(() => closeXopcDatabase());
it('does not switch browsers when an embedded tab grant expires during the run', async () => {
  const conversationId = randomUUID();
  let granted = true;
  const factory = new AgentToolsFactory({
    workspace: '/tmp', bus: {} as never, getCurrentContext: () => null,
    getConfig: () => ConfigSchema.parse({}), endpointTools: { registry: { list: () => [] }, targets: new EndpointTaskTargetService({} as never) } as never,
    embeddedBrowserGrants: { getActiveForRun: () => granted ? { grantId: 'grant-1', origin: 'https://example.org' } : undefined } as never,
  });
  const browser = factory.createCoreTools({ conversationId }).find(tool => tool.name === 'browser_use')!;
  vi.mocked(checkBrowserReadiness).mockResolvedValue(null);
  await runWithEmbeddedExecutionSession(conversationId, async () => {
    const conflict = await browser.execute('conflict', { action: 'observe', browserTarget: 'chrome' });
    expect(JSON.stringify(conflict.content)).toContain('bound to an Electron tab');
    granted = false;
    const expired = await browser.execute('expired', { action: 'observe', browserTarget: 'builtin' });
    expect(JSON.stringify(expired.content)).toContain('grant expired');
  }, 'embedded-run');
  vi.mocked(checkBrowserReadiness).mockReset();
});

it('routes the public browser_use tool to its explicit independent device without server readiness, setup or driver launch', async () => {
  const owner = randomUUID(), endpointId = randomUUID(), deviceId = randomUUID();
  const endpoint = { endpointId, kind: 'desktop', principalId: deviceId, availability: 'foreground', connectionId: randomUUID(),
    executionAuthority: { gatewayId: randomUUID(), deviceId, grantId: randomUUID(), authorizationRevision: 1,
      connectionInstanceId: randomUUID(), expiresAt: Date.now() + 60000 } };
  const browserTool = { descriptor: REMOTE_BROWSER_DESCRIPTOR, revision: 'a'.repeat(64) };
  const registry = {
    get: () => endpoint,
    list: () => [{ ...endpoint, tools: [browserTool] }],
    getTool: () => browserTool,
  };
  const endpoints = { registry, targets: new EndpointTaskTargetService(registry as never) };
  const setup = vi.fn();
  let originEndpoint = endpointId;
  vi.mocked(invokeRemoteBrowserCommand).mockImplementation(async (_runtime, _id, command) => ({ content: [{ type: 'json', value: {
    version: 1, dispatch: 'completed', result: { ok: true, receipt: { action: command.input.action, risk: 'read', durationMs: 0, verified: true,
      ...(command.input.action === 'close' ? {} : { observation: { sessionId: command.sessionId, tabId: 'tab', revision: 1,
        documentId: 'doc', url: 'https://example.com/', title: 'Device fixture', nodes: [], changes: { added: [], changed: [], removed: [] } } }),
    } },
  } }] }));
  const factory = new AgentToolsFactory({ workspace: '/tmp/xopc-device-browser-factory', bus: {} as never, endpointTools: endpoints as never,
    getCurrentContext: () => ({ conversationId: owner, origin: { type: 'endpoint', endpointId: originEndpoint } }) as never,
    getConfig: () => ConfigSchema.parse({ browser: { enabled: true } }), getBrowserSetupService: setup });
  const tool = factory.createCoreTools({ conversationId: owner }).find(tool => tool.name === 'browser_use')!;
  const result = await tool.execute('observe', { action: 'observe', visual: 'never' });
  expect(result.details).toMatchObject({ ok: true, receipt: { observation: { title: 'Device fixture' } } });
  expect(invokeRemoteBrowserCommand).toHaveBeenCalledWith(endpoints, endpointId, expect.objectContaining({ owner }), undefined);
  expect(createBrowserDriver).not.toHaveBeenCalled(); expect(checkBrowserReadiness).not.toHaveBeenCalled(); expect(setup).not.toHaveBeenCalled();
  expect(factory.hasBrowserSessions()).toBe(true);
  const before = vi.mocked(invokeRemoteBrowserCommand).mock.calls.length;
  const handoff = await tool.execute('handoff', { action: 'request_user', reason: 'Finish login' });
  expect(handoff.details).toMatchObject({ ok: false, kind: 'browser_error', error: { code: 'UNSUPPORTED_PAGE' } });
  expect(invokeRemoteBrowserCommand).toHaveBeenCalledTimes(before);
  originEndpoint = randomUUID();
  expect((await tool.execute('other-device', { action: 'observe' })).details).toMatchObject({ ok: true });
  expect(invokeRemoteBrowserCommand).toHaveBeenCalledTimes(before + 1); expect(createBrowserDriver).not.toHaveBeenCalled();
  vi.mocked(hasVerifiedDesktopExecutionStop).mockReturnValue(true);
  endpoint.endpointId = originEndpoint; endpoint.connectionId = randomUUID(); endpoint.executionAuthority.grantId = randomUUID(); endpoint.executionAuthority.authorizationRevision++;
  await expect(tool.execute('new-explicit-device', { action: 'observe' })).rejects.toThrow('BROWSER_TARGET_OFFLINE');
  expect(invokeRemoteBrowserCommand).toHaveBeenCalledTimes(before + 1);
  expect(createBrowserDriver).not.toHaveBeenCalled();
  await factory.closeBrowserPageForSession(owner);
  expect(factory.hasBrowserSessions()).toBe(false);
});

it('routes both an attached Chrome tab and a selected Chrome endpoint to the extension driver', async () => {
  vi.mocked(createBrowserDriver).mockReset();
  vi.mocked(checkBrowserReadiness).mockReset();
  vi.mocked(checkBrowserReadiness).mockResolvedValue(null);

  const attachedConv = randomUUID();
  const defaultConv = randomUUID();
  const endpointConv = randomUUID();
  createConversation({ agentId: 'main', channel: 'webchat', chatId: 'attached' }, '/tmp/xopc-attached-tab-factory', attachedConv);
  const device = createDevice({
    displayName: 'Local Chrome',
    platform: 'chrome',
    extensionId: 'a'.repeat(32),
    publicKeyJwk: { kty: 'EC', crv: 'P-256', x: 'test-x', y: 'test-y' },
    scopes: DEFAULT_BROWSER_EXTENSION_SCOPES,
  });
  const endpointId = randomUUID();
  const endpoint = { endpointId, kind: 'browser', principalId: device.id, connectionId: 'chrome-session',
    tools: [{ descriptor: { name: BROWSER_CONTROL_ENDPOINT_TOOL_NAME }, revision: 'rev-1' }] };
  const registry = {
    get: () => endpoint,
    list: () => [endpoint],
    getTool: () => undefined,
  };
  const endpoints = { registry, targets: new EndpointTaskTargetService(registry as never) };
  endpoints.targets.select(endpointConv, endpointId);
  setBrowserTabBinding({
    conversationId: attachedConv,
    endpointId,
    principalId: device.id,
    tabId: '7',
    windowId: '1',
    documentId: 'doc-7',
    urlOrigin: 'https://mail.example.com',
    mode: 'act',
  });

  const makeMockDriver = (kind: 'playwright' | 'extension') => ({
    kind,
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    createSession: vi.fn(async () => {}),
    closeSession: vi.fn(async () => {}),
    navigate: vi.fn(),
    observe: vi.fn(async () => ({
      sessionId: 'sess',
      tabId: '7',
      revision: 1,
      documentId: 'doc',
      url: 'https://mail.example.com/',
      title: `via-${kind}`,
      nodes: [],
      changes: { added: [], changed: [], removed: [] },
    })),
    perform: vi.fn(),
    tabs: vi.fn(),
  });
  const extension = makeMockDriver('extension');
  vi.mocked(createBrowserDriver).mockImplementation(async (cfg) => (cfg.driver.kind === 'extension' ? extension : makeMockDriver('playwright')) as never);

  let currentConv = defaultConv;
  const defaultConfig = ConfigSchema.parse(undefined);
  expect(defaultConfig.browser.driver).toEqual({ kind: 'playwright', headless: true });

  const factory = new AgentToolsFactory({
    workspace: '/tmp/xopc-attached-tab-factory',
    bus: {} as never,
    endpointTools: endpoints as never,
    getCurrentContext: () => ({ conversationId: currentConv, origin: { type: 'gateway' } }) as never,
    getConfig: () => defaultConfig,
  });

  // 1. Conversation without explicit tab binding uses default built-in Playwright.
  const defaultTool = factory.createCoreTools({ conversationId: defaultConv }).find((t) => t.name === 'browser_use')!;
  const r1 = await defaultTool.execute('call-default', { action: 'observe', visual: 'never' });
  expect(r1.details).toMatchObject({ ok: true, receipt: { observation: { title: 'via-playwright' } } });

  // 2. Conversation with explicit Chrome tab binding routes to ExtensionDriver without changing global config.
  currentConv = attachedConv;
  const attachedTool = factory.createCoreTools({ conversationId: attachedConv }).find((t) => t.name === 'browser_use')!;
  const r2 = await attachedTool.execute('call-attached', { action: 'observe', visual: 'never' });
  expect(r2.details).toMatchObject({ ok: true, receipt: { observation: { title: 'via-extension' } } });
  expect(extension.observe).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ target: { kind: 'attached_tab', bindingId: expect.any(String) } }), undefined);

  currentConv = endpointConv;
  const endpointTool = factory.createCoreTools({ conversationId: endpointConv }).find((t) => t.name === 'browser_use')!;
  const r3 = await endpointTool.execute('call-endpoint', { action: 'observe', visual: 'never' });
  expect(r3.details).toMatchObject({ ok: true, receipt: { observation: { title: 'via-extension' } } });
  expect(extension.observe).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ target: { kind: 'endpoint', endpointId } }), undefined);
  expect(vi.mocked(createBrowserDriver).mock.calls.map(([cfg]) => cfg.driver.kind)).toEqual(['playwright', 'extension']);

  currentConv = attachedConv;
  expect(factory.getBrowserRuntimeContext(currentConv)).toContain('chrome_attached_tab');
  deleteBrowserTabBinding(attachedConv);
  const stale = await attachedTool.execute('removed', { action: 'observe', visual: 'never' });
  expect(stale.details).toMatchObject({ ok: false, error: { code: 'SESSION_NOT_FOUND' } });

  currentConv = randomUUID();
  const tool = factory.createCoreTools({ conversationId: currentConv }).find(t => t.name === 'browser_use')!;
  for (const browserTarget of ['chrome', undefined] as const) {
    const result = await tool.execute('follow-up', { action: 'observe', visual: 'never', browserTarget });
    expect(result.details).toMatchObject({ ok: true, receipt: { observation: { title: 'via-extension' } } });
  }
  await factory.closeBrowserPageForSession(currentConv);
  const reset = await tool.execute('reset', { action: 'observe', visual: 'never' });
  expect(reset.details).toMatchObject({ ok: true, receipt: { observation: { title: 'via-playwright' } } });
  await factory.shutdownBrowser();
});

it('enables Electron fallback on default extension runtime and switches back to extension when Chrome connects while idle', async () => {
  vi.mocked(createBrowserDriver).mockReset();
  vi.mocked(checkBrowserReadiness).mockReset();
  vi.mocked(checkBrowserReadiness).mockResolvedValue(null);

  const convId = randomUUID();
  let chromeConnected = false;
  const chromeEndpoint = {
    endpointId: randomUUID(),
    kind: 'browser' as const,
    lastHeartbeatAt: Date.now(),
    tools: [{ descriptor: { name: BROWSER_CONTROL_ENDPOINT_TOOL_NAME }, revision: 'rev-1' }],
  };
  const registry = {
    get: (id: string) => (chromeConnected && id === chromeEndpoint.endpointId ? chromeEndpoint : undefined),
    list: () => (chromeConnected ? [chromeEndpoint] : []),
    getTool: () => undefined,
  };
  const endpoints = { registry, targets: new EndpointTaskTargetService(registry as never) };

  const makeMockDriver = (kind: 'desktop' | 'extension') => ({
    kind,
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    createSession: vi.fn(async () => {}),
    closeSession: vi.fn(async () => {}),
    navigate: vi.fn(),
    observe: vi.fn(async () => ({
      sessionId: 'sess',
      tabId: 'tab-1',
      revision: 1,
      documentId: 'doc',
      url: 'https://example.com/',
      title: `via-${kind}`,
      nodes: [],
      changes: { added: [], changed: [], removed: [] },
    })),
    perform: vi.fn(),
    tabs: vi.fn(),
  });
  vi.mocked(createBrowserDriver).mockImplementation(async (_cfg, _endpoints, options) => (
    makeMockDriver(options?.extensionConnected ? 'extension' : 'desktop') as never
  ));

  const extensionConfig = ConfigSchema.parse({ browser: { enabled: true, driver: { kind: 'extension' } } });
  const factory = new AgentToolsFactory({
    workspace: '/tmp/xopc-extension-fallback-factory',
    bus: {} as never,
    endpointTools: endpoints as never,
    getCurrentContext: () => ({ conversationId: convId, origin: { type: 'gateway' } }) as never,
    getConfig: () => extensionConfig,
  });

  const tool = factory.createCoreTools({ conversationId: convId }).find((t) => t.name === 'browser_use')!;
  const r1 = await tool.execute('call-fallback', { action: 'observe', visual: 'never' });
  expect(r1.details).toMatchObject({ ok: true, receipt: { observation: { title: 'via-desktop' } } });
  expect(checkBrowserReadiness).toHaveBeenCalledWith(extensionConfig, expect.objectContaining({
    extensionConnected: false,
    allowElectronFallback: true,
  }));
  expect(createBrowserDriver).toHaveBeenLastCalledWith(
    extensionConfig.browser,
    endpoints,
    expect.objectContaining({
      allowElectronFallback: true,
      extensionConnected: false,
    }),
  );

  // Close the idle fallback session, then connect Chrome extension; the next turn should switch to ExtensionDriver.
  await factory.closeBrowserPageForSession(convId);
  chromeConnected = true;

  const r2 = await tool.execute('call-extension', { action: 'observe', visual: 'never' });
  expect(r2.details).toMatchObject({ ok: true, receipt: { observation: { title: 'via-extension' } } });
  expect(createBrowserDriver).toHaveBeenLastCalledWith(
    extensionConfig.browser,
    endpoints,
    expect.objectContaining({
      allowElectronFallback: true,
      extensionConnected: true,
    }),
  );

  await factory.closeBrowserPageForSession(convId);
  for (const browserTarget of ['builtin', undefined] as const) {
    const result = await tool.execute('force-builtin', { action: 'observe', visual: 'never', browserTarget });
    expect(result.details).toMatchObject({ ok: true, receipt: { observation: { title: 'via-desktop' } } });
  }
  expect(vi.mocked(createBrowserDriver).mock.calls.at(-1)?.[0].driver.kind).toBe('playwright');
  await factory.shutdownBrowser();
});

it('does not inject a non-browser mobile endpoint target into browser_use', async () => {
  vi.mocked(createBrowserDriver).mockReset();
  vi.mocked(checkBrowserReadiness).mockReset();
  vi.mocked(checkBrowserReadiness).mockResolvedValue(null);

  const convId = randomUUID();
  const mobileEndpoint = {
    endpointId: 'mobile:android-1',
    principalId: 'device-android-1',
    connectionId: 'conn-mobile-1',
    kind: 'mobile' as const,
    lastHeartbeatAt: Date.now(),
    tools: [],
  };
  const chromeEndpoint = {
    endpointId: 'browser:chrome-1',
    principalId: 'device-chrome-1',
    connectionId: 'conn-chrome-1',
    kind: 'browser' as const,
    lastHeartbeatAt: Date.now(),
    tools: [{ descriptor: { name: BROWSER_CONTROL_ENDPOINT_TOOL_NAME }, revision: 'rev-1' }],
  };
  const all = [mobileEndpoint, chromeEndpoint];
  const registry = {
    get: (id: string) => all.find((ep) => ep.endpointId === id),
    list: () => all,
    getTool: () => undefined,
  };
  const targets = new EndpointTaskTargetService(registry as never);
  targets.select(convId, mobileEndpoint.endpointId);
  const endpoints = { registry, targets };

  const observe = vi.fn(async () => ({
    sessionId: 'sess',
    tabId: 'tab-1',
    revision: 1,
    documentId: 'doc',
    url: 'https://zh.wikipedia.org/wiki/%E4%B8%8A%E6%B5%B7%E5%B8%82',
    title: '上海市',
    nodes: [],
    changes: { added: [], changed: [], removed: [] },
  }));
  const perform = vi.fn(async () => ({
    ok: true as const,
    receipt: {
      action: 'scroll' as const,
      risk: 'read' as const,
      durationMs: 10,
      verified: true,
    },
  }));
  vi.mocked(createBrowserDriver).mockResolvedValue({
    kind: 'extension',
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    createSession: vi.fn(async () => {}),
    closeSession: vi.fn(async () => {}),
    navigate: vi.fn(),
    observe,
    perform,
    tabs: vi.fn(),
  } as never);

  const extensionConfig = ConfigSchema.parse({ browser: { enabled: true, driver: { kind: 'extension' } } });
  const factory = new AgentToolsFactory({
    workspace: '/tmp/xopc-mobile-target-browser',
    bus: {} as never,
    endpointTools: endpoints as never,
    getCurrentContext: () => undefined,
    getConfig: () => extensionConfig,
  });

  const tool = factory.createCoreTools({ conversationId: convId }).find((t) => t.name === 'browser_use')!;
  await tool.execute('call-1', { action: 'observe', visual: 'never' });
  await tool.execute('call-2', { action: 'scroll', revision: 1, deltaY: 600 });

  expect(observe).toHaveBeenCalledWith(expect.any(String), expect.not.objectContaining({ target: expect.anything() }), undefined);
  expect(perform).toHaveBeenCalledWith(expect.any(String), expect.not.objectContaining({ target: expect.anything() }), undefined);

  await factory.shutdownBrowser();
});

it('reuses an active default built-in session on browserTarget=builtin and blocks switching until closed', async () => {
  vi.mocked(createBrowserDriver).mockReset();
  vi.mocked(checkBrowserReadiness).mockReset();
  vi.mocked(checkBrowserReadiness).mockResolvedValue(null);

  const convId = randomUUID();
  const chromeEndpoint = {
    endpointId: randomUUID(),
    kind: 'browser' as const,
    lastHeartbeatAt: Date.now(),
    tools: [{ descriptor: { name: BROWSER_CONTROL_ENDPOINT_TOOL_NAME }, revision: 'rev-1' }],
  };
  const registry = {
    get: (id: string) => (id === chromeEndpoint.endpointId ? chromeEndpoint : undefined),
    list: () => [chromeEndpoint],
    getTool: () => undefined,
  };
  const endpoints = { registry, targets: new EndpointTaskTargetService(registry as never) };
  const makeMockDriver = (kind: 'playwright' | 'extension') => ({
    kind,
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    createSession: vi.fn(async () => {}),
    closeSession: vi.fn(async () => {}),
    navigate: vi.fn(),
    observe: vi.fn(async (sessionId: string) => ({
      sessionId,
      tabId: 'tab-1',
      revision: 1,
      documentId: 'doc',
      url: 'https://example.com/',
      title: `via-${kind}`,
      nodes: [],
      changes: { added: [], changed: [], removed: [] },
    })),
    perform: vi.fn(),
    tabs: vi.fn(),
  });
  vi.mocked(createBrowserDriver).mockImplementation(async (cfg) => makeMockDriver(cfg.driver.kind === 'extension' ? 'extension' : 'playwright') as never);

  const defaultConfig = ConfigSchema.parse(undefined);
  const factory = new AgentToolsFactory({
    workspace: '/tmp/xopc-builtin-reuse-factory',
    bus: {} as never,
    endpointTools: endpoints as never,
    getCurrentContext: () => ({ conversationId: convId, origin: { type: 'gateway' } }) as never,
    getConfig: () => defaultConfig,
  });

  const tool = factory.createCoreTools({ conversationId: convId }).find((t) => t.name === 'browser_use')!;
  const first = await tool.execute('call-auto', { action: 'observe', visual: 'never' });
  const firstSessionId = (first.details as { receipt?: { observation?: { sessionId?: string } } }).receipt?.observation?.sessionId;
  expect(firstSessionId).toBeTruthy();

  const second = await tool.execute('call-builtin', { action: 'observe', visual: 'never', browserTarget: 'builtin' });
  const secondSessionId = (second.details as { receipt?: { observation?: { sessionId?: string } } }).receipt?.observation?.sessionId;
  expect(secondSessionId).toBe(firstSessionId);
  expect(vi.mocked(createBrowserDriver)).toHaveBeenCalledTimes(1);

  const blockedSwitch = await tool.execute('call-chrome', { action: 'observe', visual: 'never', browserTarget: 'chrome' });
  expect(JSON.stringify(blockedSwitch.content)).toContain('Close the built-in session before switching to Chrome');

  createConversation({ agentId: 'main', channel: 'webchat', chatId: 'late' }, '/tmp/xopc-builtin-reuse-factory', convId);
  const device = createDevice({
    displayName: 'Chrome', platform: 'chrome', extensionId: 'b'.repeat(32),
    publicKeyJwk: { kty: 'EC', crv: 'P-256', x: 'test-x', y: 'test-y' },
    scopes: DEFAULT_BROWSER_EXTENSION_SCOPES,
  });
  setBrowserTabBinding({
    conversationId: convId, endpointId: chromeEndpoint.endpointId, principalId: device.id,
    tabId: '7', windowId: '1', documentId: 'doc', urlOrigin: 'https://example.com', mode: 'act',
  });
  const closed = await tool.execute('close', { action: 'close', sessionId: firstSessionId });
  expect(closed.details).toMatchObject({ ok: true });
  expect(factory.hasBrowserSessions()).toBe(false);
  const afterClose = await tool.execute('call-chrome-after-close', { action: 'observe', visual: 'never', browserTarget: 'chrome' });
  expect(afterClose.details).toMatchObject({ ok: true, receipt: { observation: { title: 'via-extension' } } });

  await factory.shutdownBrowser();
});

it.each(['cdp', 'remote'] as const)('never reuses an active %s session as builtin', async kind => {
  vi.mocked(createBrowserDriver).mockReset().mockImplementation(async () => ({
    kind: 'playwright', activityDriver: kind,
    connect: vi.fn(), disconnect: vi.fn(), createSession: vi.fn(), closeSession: vi.fn(),
    observe: vi.fn(async (sessionId: string) => ({
      sessionId, tabId: '7', revision: 1, documentId: 'doc', url: 'https://example.com/', title: kind,
      nodes: [], changes: { added: [], changed: [], removed: [] },
    })),
  }) as never);
  vi.mocked(checkBrowserReadiness).mockReset().mockResolvedValue(null);
  const driver = kind === 'cdp' ? { kind, endpoint: 'ws://127.0.0.1:9222' } : { kind, provider: 'browserbase' };
  const config = ConfigSchema.parse({ browser: { enabled: true, driver } });
  const conversationId = randomUUID();
  const factory = new AgentToolsFactory({
    workspace: '/tmp/xopc-remote-browser', bus: {} as never, getConfig: () => config,
    getCurrentContext: () => ({ conversationId, origin: { type: 'gateway' } }) as never,
  });
  try {
    const tool = factory.createCoreTools({ conversationId }).find(tool => tool.name === 'browser_use')!;
    const first = await tool.execute('observe', { action: 'observe', visual: 'never' });
    expect(first.details).toMatchObject({ ok: true });
    const blocked = await tool.execute('builtin', { action: 'observe', visual: 'never', browserTarget: 'builtin' });
    expect(JSON.stringify(blocked.content)).toContain('Close the current remote or CDP');
    expect(createBrowserDriver).toHaveBeenCalledTimes(1);
    expect((await tool.execute('close', { action: 'close' })).details).toMatchObject({ ok: true });
    expect(factory.hasBrowserSessions()).toBe(false);
    const driverInstance = await vi.mocked(createBrowserDriver).mock.results[0]!.value;
    expect((await tool.execute('close-again', { action: 'close' })).details).toMatchObject({ ok: true });
    expect(driverInstance.createSession).toHaveBeenCalledTimes(1);
  } finally {
    await factory.shutdownBrowser();
  }
});

it('blocks switching from an active default Chrome extension session to builtin until closed', async () => {
  vi.mocked(createBrowserDriver).mockReset();
  vi.mocked(checkBrowserReadiness).mockReset();
  vi.mocked(checkBrowserReadiness).mockResolvedValue(null);

  const convId = randomUUID();
  const chromeEndpoint = {
    endpointId: randomUUID(),
    kind: 'browser' as const,
    lastHeartbeatAt: Date.now(),
    tools: [{ descriptor: { name: BROWSER_CONTROL_ENDPOINT_TOOL_NAME }, revision: 'rev-1' }],
  };
  const registry = {
    get: (id: string) => (id === chromeEndpoint.endpointId ? chromeEndpoint : undefined),
    list: () => [chromeEndpoint],
    getTool: () => undefined,
  };
  const endpoints = { registry, targets: new EndpointTaskTargetService(registry as never) };
  vi.mocked(createBrowserDriver).mockImplementation(async (_cfg, _endpoints, options) => ({
    kind: options?.extensionConnected ? 'extension' : 'playwright',
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    createSession: vi.fn(async () => {}),
    closeSession: vi.fn(async () => {}),
    navigate: vi.fn(),
    observe: vi.fn(async (sessionId: string) => ({
      sessionId,
      tabId: 'tab-1',
      revision: 1,
      documentId: 'doc',
      url: 'https://example.com/',
      title: options?.extensionConnected ? 'via-extension' : 'via-playwright',
      nodes: [],
      changes: { added: [], changed: [], removed: [] },
    })),
    perform: vi.fn(),
    tabs: vi.fn(),
  }) as never);

  const extensionConfig = ConfigSchema.parse({ browser: { enabled: true, driver: { kind: 'extension' } } });
  const factory = new AgentToolsFactory({
    workspace: '/tmp/xopc-extension-switch-guard',
    bus: {} as never,
    endpointTools: endpoints as never,
    getCurrentContext: () => ({ conversationId: convId, origin: { type: 'gateway' } }) as never,
    getConfig: () => extensionConfig,
  });

  const tool = factory.createCoreTools({ conversationId: convId }).find((t) => t.name === 'browser_use')!;
  const first = await tool.execute('call-ext', { action: 'observe', visual: 'never' });
  expect(first.details).toMatchObject({ ok: true, receipt: { observation: { title: 'via-extension' } } });

  const blocked = await tool.execute('call-builtin', { action: 'observe', visual: 'never', browserTarget: 'builtin' });
  expect(JSON.stringify(blocked.content)).toContain('Release the active Chrome binding or session before switching to the built-in browser');

  await factory.shutdownBrowser();
});
