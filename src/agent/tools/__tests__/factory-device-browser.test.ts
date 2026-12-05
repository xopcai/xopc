import { randomUUID } from 'node:crypto';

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
import { AgentToolsFactory } from '../factory.js';

vi.mock('../../../browser/index.js', async original => ({ ...await original<object>(), checkBrowserReadiness: vi.fn() }));
vi.mock('../../../browser/drivers/create-driver.js', () => ({ createBrowserDriver: vi.fn() }));
vi.mock('../../../browser/remote/endpoint-transport.js', () => ({ invokeRemoteBrowserCommand: vi.fn() }));
vi.mock('../../../storage/sqlite/desktop-execution-stop-repository.js', () => ({ hasVerifiedDesktopExecutionStop: vi.fn(() => false) }));
beforeAll(() => initializeTestAgentCatalog());
afterAll(() => closeXopcDatabase());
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

it('routes an explicitly attached Chrome tab to the extension driver even when default driver is built-in Playwright', async () => {
  vi.mocked(createBrowserDriver).mockReset();
  vi.mocked(checkBrowserReadiness).mockReset();
  vi.mocked(checkBrowserReadiness).mockResolvedValue(null);

  const attachedConv = randomUUID();
  const defaultConv = randomUUID();
  createConversation({ agentId: 'main', channel: 'webchat', chatId: 'attached' }, '/tmp/xopc-attached-tab-factory', attachedConv);
  const device = createDevice({
    displayName: 'Local Chrome',
    platform: 'chrome',
    extensionId: 'a'.repeat(32),
    publicKeyJwk: { kty: 'EC', crv: 'P-256', x: 'test-x', y: 'test-y' },
    scopes: DEFAULT_BROWSER_EXTENSION_SCOPES,
  });
  const endpointId = randomUUID();
  const registry = {
    get: () => ({ endpointId, kind: 'browser', tools: [] }),
    list: () => [],
    getTool: () => undefined,
  };
  const endpoints = { registry, targets: new EndpointTaskTargetService(registry as never) };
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
  vi.mocked(createBrowserDriver).mockImplementation(async (cfg) => makeMockDriver(cfg.driver.kind === 'extension' ? 'extension' : 'playwright') as never);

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
  expect(vi.mocked(createBrowserDriver).mock.calls.map(([cfg]) => cfg.driver.kind)).toEqual(['playwright', 'extension']);

  deleteBrowserTabBinding(attachedConv);
  await factory.shutdownBrowser();
});
