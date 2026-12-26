import { randomUUID } from 'node:crypto';

import { BROWSER_CONTROL_ENDPOINT_TOOL_NAME } from '@xopcai/browser-control-contract';
import { DEFAULT_BROWSER_EXTENSION_SCOPES } from '@xopcai/gateway-contract';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { checkBrowserReadiness } from '../../../browser/index.js';
import { ConfigSchema } from '../../../config/schema.js';
import { EndpointTaskTargetService } from '../../../endpoint-tools/task-targets.js';
import { closeXopcDatabase } from '../../../storage/sqlite/connection.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import { createDevice } from '../../../storage/sqlite/device-access-repository.js';
import { deleteBrowserTabBinding, setBrowserTabBinding } from '../../../storage/sqlite/browser-tab-binding-repository.js';
import { AgentToolsFactory } from '../factory.js';

vi.mock('../../../browser/index.js', async (original) => ({
  ...(await original<object>()),
  checkBrowserReadiness: vi.fn(),
}));

beforeAll(() => initializeTestAgentCatalog());
afterAll(() => closeXopcDatabase());

it('registers single browser tool and reports attached Chrome tab & runtime profiles accurately', async () => {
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
  const endpoint = {
    endpointId,
    kind: 'browser',
    principalId: device.id,
    connectionId: 'chrome-session',
    tools: [{ descriptor: { name: BROWSER_CONTROL_ENDPOINT_TOOL_NAME }, revision: 'rev-1' }],
  };
  const registry = {
    get: (id: string) => (id === endpointId ? endpoint : undefined),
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

  let currentConv = defaultConv;
  const defaultConfig = ConfigSchema.parse(undefined);
  expect(defaultConfig.browser.driver).toEqual({
    kind: 'managed_chrome',
    windowMode: 'headed',
    startMinimized: true,
    channel: 'auto',
  });

  const factory = new AgentToolsFactory({
    workspace: '/tmp/xopc-attached-tab-factory',
    bus: {} as never,
    endpointTools: endpoints as never,
    getCurrentContext: () => ({ conversationId: currentConv, origin: { type: 'gateway' } }) as never,
    getConfig: () => defaultConfig,
  });

  const coreTools = factory.createCoreTools({ conversationId: defaultConv });
  expect(coreTools.some((t) => t.name === 'browser')).toBe(true);
  expect(coreTools.some((t) => t.name === 'browser_use')).toBe(false);

  // Attached Chrome tab conversation reports chrome_attached_tab profile with origin constraint.
  currentConv = attachedConv;
  const attachedProfile = factory.getBrowserRuntime().describeProfile(attachedConv);
  expect(attachedProfile.driver).toBe('chrome_attached_tab');
  expect(attachedProfile.origin).toBe('https://mail.example.com');
  expect(factory.getBrowserRuntimeContext(attachedConv)).toContain('chrome_attached_tab');

  // After removing the tab binding, profile reverts to default built-in Playwright.
  deleteBrowserTabBinding(attachedConv);
  expect(factory.getBrowserRuntime().describeProfile(attachedConv).driver).toBe('playwright');

  // Conversation with explicit Chrome endpoint selection routes to chrome_extension.
  expect(factory.getBrowserRuntime().describeProfile(endpointConv).driver).toBe('chrome_extension');
});
