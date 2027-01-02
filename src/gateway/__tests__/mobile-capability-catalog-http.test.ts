import { attachStoreComposioToConfig, makeStoreComposioDefinition } from '../../connectors/__tests__/test-connector-fixtures.js';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { serve } from '@hono/node-server';
import { expect, it, vi } from 'vitest';

import { initializeTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { getMcpAuthorization, probeMcpConnection, startMcpAuthorization } from '../../agent/mcp/connection-setup.js';
import { CredentialResolver } from '../../auth/credentials.js';
import { buildChannelCatalogForConfig, getChannelSetupStatus } from '../../channels/catalog/channel-catalog-service.js';
import { ConfigSchema } from '../../config/schema.js';
import { resolveStateDir } from '../../config/paths.js';
import { validateChannelPluginConfigs } from '../../config/validate-channel-configs.js';
import { startConnectorAuthorization } from '../../connectors/auth-provider-registry.js';
import { listComposioConnections } from '../../connectors/composio.js';
import { assertComposioAccessConfigured } from '../../connectors/composio-sessions.js';
import { listConnectorInstances } from '../../connectors/instances.js';
import { installConnectorDefinition } from '../../connectors/install.js';
import type { ConnectorDefinition } from '../../connectors/types.js';
import { assistantAgentId } from '../../assistant/repository.js';
import { closeXopcDatabase } from '../../storage/sqlite/connection.js';
import { createDevice, issueDeviceTokenPair } from '../../storage/sqlite/device-access-repository.js';
import { upsertConnectorConnection } from '../../storage/sqlite/connector-repository.js';
import { getOrCreateGatewayIdentity } from '../../storage/sqlite/gateway-identity-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { createHonoApp } from '../hono/app.js';
import { proofDigest, requestProofMessage } from '../security/device-request-proof.js';
import { DEFAULT_MOBILE_SCOPES } from '../security/gateway-scopes.js';
import type { GatewayService } from '../service.js';

vi.mock('../../connectors/auth-provider-registry.js', () => ({
  startConnectorAuthorization: vi.fn(async () => ({
    connectorId: 'gmail', provider: 'composio', status: 'pending', authorizationUrl: 'https://example.com/authorize',
    connectionId: 'fixture-provider-account',
  })),
}));

vi.mock('../../connectors/composio.js', async importActual => ({
  ...await importActual<typeof import('../../connectors/composio.js')>(),
  listComposioConnections: vi.fn(async () => []),
}));

vi.mock('../../connectors/composio-sessions.js', async importActual => ({
  ...await importActual<typeof import('../../connectors/composio-sessions.js')>(),
  assertComposioAccessConfigured: vi.fn(async () => 'managed'),
}));

vi.mock('../../agent/mcp/connection-setup.js', async importActual => ({
  ...await importActual<typeof import('../../agent/mcp/connection-setup.js')>(),
  probeMcpConnection: vi.fn(async () => ({ state: 'connected', toolCount: 1 })),
  startMcpAuthorization: vi.fn((_config, _workspace, serverId: string) => ({ id: 'test-authorization', serverId, state: 'starting' })),
  getMcpAuthorization: vi.fn(() => ({ id: 'test-authorization', serverId: 'test', state: 'authorizing',
    authorizationUrl: 'https://example.com/plugin-sign-in', acceptsRedirect: true })),
}));

vi.mock('../../agent/skills/marketplace/search.js', () => ({
  searchSkillMarketplaces: async ({ query, page }: { query: string; page?: number }) => {
    if (query === 'offline') return { sources: [{ ok: false }], results: [] };
    if (query === 'paged') {
      const current = page ?? 1;
      return {
        totalPages: 2,
        sources: [{ ok: true }],
        results: current === 1
          ? [{
            id: 'skill-page-1', name: 'Page 1 Skill', provider: 'store', description: 'First page', author: 'owner',
            category: 'from-store', install: { reference: 'skill-page-1', version: '1.0.0' }, security: { status: 'pass' },
          }]
          : [{
            id: 'skill-page-1', name: 'Page 1 Skill Dup', provider: 'store', description: 'Duplicate', author: 'owner',
            category: 'from-store', install: { reference: 'skill-page-1', version: '1.0.0' }, security: { status: 'pass' },
          }, {
            id: 'skill-page-2', name: 'Page 2 Skill', provider: 'store', description: 'Second page', author: 'owner',
            category: 'other-cat', install: { reference: 'skill-page-2', version: '1.0.0' }, security: { status: 'pass' },
          }],
      };
    }
    return {
      sources: [{ ok: true }],
      results: [{ id: 'safe-test-skill', name: 'Sample skill',
        provider: 'store', description: 'A test fixture', author: 'owner', category: 'from-store', iconUrl: 'https://example.com/skill.svg',
        install: { reference: 'safe-test-skill', version: '1.2.3' }, security: { status: 'pass' } }],
    };
  },
}));

vi.mock('../../capabilities/store-connector.js', async (importActual) => {
  const actual = await importActual<typeof import('../../capabilities/store-connector.js')>();
  const definition: ConnectorDefinition = {
    id: 'sample-service', version: '1.0.0', displayName: 'Sample service', description: 'Example service',
    source: 'store', kind: 'mcp', category: 'data', capabilities: ['tools', 'auth.oauth'],
    auth: { mode: 'oauth' }, setup: {
      links: [{ label: 'Open account settings', href: 'https://example.com/account' }],
      instructions: { en: 'Ask your administrator for an approved client ID.', 'zh-CN': '请向管理员获取已批准的客户端 ID。' },
    },
    provenance: { packageName: 'sample-service', sha256: 'fixture-sha' },
    runtime: { type: 'mcp', serverId: 'sample_service', serverTemplate: {
      type: 'http', url: 'https://example.com/sample', oauth: {}, headers: { 'X-Workspace': 'sample-workspace' },
    } },
  };
  const plan = { packageName: definition.id, version: definition.version, definition, permissions: {},
    requiresRestart: false, reviewHash: 'fixture-review' } as const;
  return {
    ...actual,
    getStoreConnectorInstallPlan: async () => plan,
    installStoreConnector: (async config => ({ plan, instance: await installConnectorDefinition(config, definition, {}) })) as typeof actual.installStoreConnector,
    storeConnectorCategoryLabels: async () => new Map([['commerce', '电商零售'], ['custom', '其他'], ['activities', '休闲活动']]),
    storeRecommendedConnectionNames: vi.fn(async () => ['sample-service']),
    listStoreConnectorCatalog: vi.fn(async () => [
      { name: 'cuqu', category: 'activities', description: 'CUQU' },
      { name: 'gmail', category: 'productivity', description: 'Gmail' },
      { name: 'sample-service', category: 'commerce', description: 'Example service', localizations: { 'zh-CN': { displayName: '示例服务' } },
        branding: { iconUrl: 'https://example.com/connector.svg', iconSha256: 'fixture-hash' } },
    ]),
  };
});

it.each(['dingtalk', 'wecom', 'slack', 'discord'])('saves disabled %s preferences while preserving activation requirements', id => {
  initializeTestAgentCatalog();
  vi.stubEnv('XOPC_BUNDLED_EXTENSIONS_ROOT', fileURLToPath(new URL('../../../extensions', import.meta.url)));
  try {
    const preferences = { enabled: false, groupPolicy: 'allowlist' as const, groupAllowFrom: ['112233445566778899'] };
    const config = ConfigSchema.parse({ channels: { [id]: preferences } });
    expect(validateChannelPluginConfigs(config)).toEqual([]);
    const entry = buildChannelCatalogForConfig(config).byId.get(id);
    expect(getChannelSetupStatus(config, id, entry)).toMatchObject({ enabled: false, ready: false });
    const active = ConfigSchema.parse({ channels: { [id]: { ...preferences, enabled: true } } });
    expect(validateChannelPluginConfigs(active)).toContainEqual(expect.stringContaining('required credentials'));
  } finally {
    vi.unstubAllEnvs();
    closeXopcDatabase();
  }
});

it('serves only category metadata to a signed mobile device through the authenticated Gateway', async () => {
  initializeTestAgentCatalog({ agents: [
    { id: 'main', enabled: true },
    { id: 'coder', enabled: true, profile: { name: 'Coding Expert' } },
    { id: 'writer', enabled: true, profile: { name: 'Writing Helper' } },
    { id: 'disabled', enabled: false },
    { id: assistantAgentId('local-owner'), enabled: true, profile: { name: 'Ada' } },
  ] });
  const ownerToken = 'mobile-catalog-owner-token';
  const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const device = createDevice({ displayName: 'Test mobile', platform: 'ios',
    publicKeyJwk: keys.publicKey.export({ format: 'jwk' }), scopes: DEFAULT_MOBILE_SCOPES.filter(scope => scope !== 'gateway.admin') });
  getSqliteDatabase().prepare('UPDATE devices SET request_proof_version = 1 WHERE device_id = ?').run(device.id);
  const credential = issueDeviceTokenPair(device.id).accessToken;
  const gatewayId = getOrCreateGatewayIdentity().id;
  let config = attachStoreComposioToConfig(ConfigSchema.parse({ gateway: { auth: { mode: 'token', token: ownerToken } },
    mcp: { servers: {
      calendar: { type: 'http', url: 'https://calendar.example/mcp', headers: { Authorization: 'private-secret' } },
      setup: { type: 'http', url: 'https://example.com/setup', enabled: false },
    } },
    channels: { telegram: { enabled: true, defaultAccount: 'default',
      accounts: { default: { botToken: 'fixture-bot-secret', groupPolicy: 'allowlist' } } } },
  }), [makeStoreComposioDefinition('gmail', 'gmail', { displayName: 'Gmail' })]);
  const fetchSkillsCategories = vi.fn(async (_locale: string) => ({
    items: [{ id: 'from-store', label: 'Live category' }, { id: '', label: 'Empty' }],
  }));
  const installSkill = vi.fn(async () => ({ skillId: 'safe-test-skill' }));
  const enabledSkills = new Map<string, boolean>();
  const patchSkillEnabled = vi.fn((id: string, enabled: boolean) => { enabledSkills.set(id, enabled); });
  const setupConversation = '9970c1da-a50e-4ca3-ad8f-ebe31b35f532';
  const setupGoal = { setupId: 'native-conversation-mcp', conversationId: setupConversation,
    displayName: 'Test service', serverId: 'test-service', version: 3, phase: 'approval_required', approveWithToken: true,
    planApproval: { endpoint: 'https://example.com/mcp', sources: [{ url: 'https://example.com/setup' }] },
    secretFields: [{ id: 'token', label: 'Access key' }] };
  const mcpInteract = vi.fn(async (_id: string, action: string) =>
    action === 'token' ? { ...setupGoal, phase: 'ready', version: 4 } : setupGoal);
  let setupAvailable = true;
  const enterprisePending = new Set<string>();
  const persistWeChat = vi.fn(() => {
    const accountsDir = join(resolveStateDir(), 'weixin', 'accounts');
    mkdirSync(accountsDir, { recursive: true });
    writeFileSync(join(accountsDir, 'fixture-wechat.json'), JSON.stringify({ token: 'fixture-wechat-token' }));
  });
  const app = createHonoApp({ service: {
    get currentConfig() { return config; },
    saveConfig: async (next: typeof config, _previous: typeof config, beforeSave?: () => void) => {
      beforeSave?.();
      config = next;
      return { saved: true };
    },
    getResolvedAuth: () => ({ mode: 'token', token: ownerToken }), getAuthToken: () => ownerToken, isGatewayReady: () => true,
    getExtensionLoader: () => null, getRunningChannelIds: () => [], refreshAgentCatalog: vi.fn(),
    mcpSetup: { currentForConversation: (id: string) => ({ setup: id === setupConversation && setupAvailable ? setupGoal : null }), interact: mcpInteract },
    ensureChannelRuntimePlugin: async (channel: string) => ({ runtimeActions: { runAction: async ({ actionId, input }: {
      actionId: string; input?: Record<string, string>;
    }) => {
      if (channel === 'telegram') return { ok: false, message: 'Could not verify bot token' };
      if (['dingtalk', 'wecom'].includes(channel) && actionId === 'setup.start') return { ok: true, payload: {
        type: 'qr', conversationId: channel + '-pair', qrPayload: 'https://example.com/' + channel,
        ...(channel === 'dingtalk' ? { deviceVerification: { url: 'https://example.com/verify', userCode: 'ABCD-1234' } } : {}),
      } };
      if (actionId === 'setup.status' && enterprisePending.delete(channel)) {
        return { ok: true, payload: { type: 'poll', phase: 'pending' } };
      }
      if (['dingtalk', 'wecom'].includes(channel) && actionId === 'setup.status') return { ok: true,
        nextConfig: { ...config, channels: { ...config.channels, [channel]: channel === 'dingtalk'
          ? { enabled: true, clientId: 'test-client', clientSecret: 'test-enterprise-secret' }
          : { enabled: true, botId: 'test-bot', secret: 'test-enterprise-secret' } } },
      };
      if (['slack', 'discord'].includes(channel) && actionId === 'setup.manual') {
        if (input?.botToken !== 'test-bot-token' || (channel === 'slack' && input.appToken !== 'test-app-token')) {
          return { ok: false, message: 'Invalid credentials' };
        }
        return { ok: true, nextConfig: { ...config, channels: { ...config.channels, [channel]: { enabled: true, ...input } } } };
      }
      if (channel === 'feishu' && actionId === 'setup.start') return { ok: true, payload: {
        type: 'qr', conversationId: 'feishu-pair', qrPayload: 'https://example.com/feishu',
      } };
      if (channel === 'feishu' && actionId === 'setup.status') return { ok: true,
        nextConfig: { ...config, channels: { ...config.channels, feishu: { enabled: true, appId: 'fixture', appSecret: 'fixture-private' } } },
      };
      if (actionId === 'login.start') return { ok: true, payload: {
        type: 'qr', conversationId: 'wechat-pair', qrcodeUrl: 'https://example.com/pair',
      } };
      if (actionId === 'login.status') return { ok: true, payload: { type: 'poll', phase: 'pending', pinAction: 'login.verify-code' } };
      if (actionId === 'login.verify-code' && input?.code === '123456') return { ok: true,
        nextConfig: { ...config, channels: { ...config.channels, weixin: { enabled: true,
          accounts: { 'fixture-wechat': { enabled: true, dmPolicy: 'allowlist', allowFrom: ['fixture-owner'] } },
        } } },
        beforeConfigSaved: persistWeChat };
      return { ok: false, message: 'Invalid verification code' };
    } } }),
    marketplace: {
      installSkill, patchSkillEnabled, fetchSkillsCategories, reloadSkills: vi.fn(),
      getSkillsApi: () => ({ catalog: [{ directoryId: 'meeting-skill', name: 'Meeting Skill',
        description: 'Summarize meetings', enabled: true, path: '/private/workspace/SKILL.md' },
      { directoryId: 'retired-skill', name: 'Retired Skill', enabled: false },
      { directoryId: '阅读清单', name: '阅读清单', enabled: enabledSkills.get('阅读清单') ?? true },
      ...(installSkill.mock.calls.length > 1
        ? [{ directoryId: 'safe-test-skill', name: 'safe-test-skill', enabled: true }] : [])] }),
    },
  } as unknown as GatewayService });
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  try {
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing catalog test server address');
    const origin = `http://127.0.0.1:${address.port}`;
    const signed = (target: string, method = 'GET', input?: object) => {
      const body = input ? JSON.stringify(input) : undefined;
      const contentType = body ? 'application/json' : undefined;
      const proof = { timestamp: Date.now(), nonce: randomBytes(24).toString('base64url'), digest: proofDigest(body ?? '') };
      const message = requestProofMessage({ gatewayId, credential, method, target, headers: name => name.toLowerCase() === 'content-type' ? contentType : undefined, proof });
      const signature = sign('sha256', Buffer.from(message), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      return fetch(origin + target, { method, body, headers: {
        Authorization: `Bearer ${credential}`, 'X-Xopc-Proof': `${proof.timestamp}.${proof.nonce}.${proof.digest}.${signature}`,
        ...(contentType ? { 'Content-Type': contentType } : {}),
      } });
    };

    const path = '/api/capabilities/mobile-catalog';
    expect((await fetch(origin + path)).status).toBe(401);
    const skills = await signed(path + '?category=skills');
    expect(skills.status).toBe(200);
    expect(await skills.json()).toEqual({ ok: true, payload: { items: [
      { id: 'meeting-skill', name: 'Meeting Skill', description: 'Summarize meetings', group: 'installed', status: 'ready' },
      { id: 'retired-skill', name: 'Retired Skill', group: 'disabled', status: 'disabled' },
      { id: '阅读清单', name: '阅读清单', group: 'installed', status: 'ready' },
    ] } });
    const connections = await signed(path + '?category=connections&locale=zh-CN');
    expect(connections.status).toBe(200);
    const connectionBody = await connections.json();
    expect(connectionBody.payload.items).toContainEqual({
      id: 'sample-service', storeCategory: 'commerce', storeCategoryLabel: '电商零售', name: '示例服务', description: 'Example service', group: 'available', status: 'not_installed', iconUrl: 'https://example.com/connector.svg',
    });
    expect(connectionBody.payload.items).toContainEqual(expect.objectContaining({ id: 'gmail', storeCategory: 'productivity', storeCategoryLabel: '效率工具' }));
    expect(connectionBody.payload.items).toContainEqual(expect.objectContaining({ id: 'filesystem', storeCategory: 'docs', storeCategoryLabel: '知识文档' }));
    expect(connectionBody.payload.items).toContainEqual({ id: 'mcp:calendar', storeCategory: 'custom', storeCategoryLabel: '其他', targetId: 'calendar', name: 'calendar', group: 'configured', status: 'account_missing' });
    expect(connectionBody.payload.items).toContainEqual({ id: 'mcp:server:setup', storeCategory: 'custom', storeCategoryLabel: '其他', targetId: 'setup', name: 'setup', group: 'disabled', status: 'disabled' });
    const orderedIds = connectionBody.payload.items.map((item: { id: string }) => item.id);
    expect(orderedIds[0]).toBe('sample-service');
    expect(orderedIds.indexOf('gmail')).toBeLessThan(orderedIds.indexOf('cuqu'));
    expect(orderedIds.indexOf('cuqu')).toBeLessThan(orderedIds.indexOf('mcp:calendar'));
    expect(JSON.stringify(connectionBody)).not.toMatch(/private-secret|calendar\.example/);
    const { listStoreConnectorCatalog } = await import('../../capabilities/store-connector.js');
    vi.mocked(listStoreConnectorCatalog).mockRejectedValueOnce(new Error('Store unavailable'));
    const partial = (await (await signed(path + '?category=connections&locale=zh-CN')).json()).payload;
    expect(partial.incomplete).toBe(true);
    expect(partial.items).toContainEqual(expect.objectContaining({ id: 'mcp:calendar', storeCategory: 'custom', storeCategoryLabel: '其他' }));
    expect(partial.items).toContainEqual(expect.objectContaining({ id: 'filesystem', storeCategory: 'docs' }));
    expect(partial.items).not.toContainEqual(expect.objectContaining({ id: 'sample-service' }));
    const channels = await signed(path + '?category=channels');
    expect(channels.status).toBe(200);
    expect((await channels.json()).payload.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'telegram', iconUrl: '/channel-icons/telegram.svg' }),
    ]));
    const agents = await signed(path + '?category=agents');
    expect(agents.status).toBe(200);
    expect((await agents.json()).payload.items).toEqual([
      { id: 'coder', name: 'Coding Expert', group: 'expert' },
      { id: 'disabled', name: 'disabled', group: 'disabled' },
      { id: 'main', name: 'main', group: 'assistant' },
      { id: 'writer', name: 'Writing Helper', group: 'expert' },
    ]);
    expect((await signed(path + '?category=invalid')).status).toBe(400);
    expect((await signed(path, 'POST')).status).toBe(403);
    expect((await signed('/api/connectors/installed')).status).toBe(403);
    const actions = '/api/capabilities/mobile-actions';
    expect((await signed(actions + '/skills', 'POST', { selection: 'ffffffff-ffff-4fff-bfff-ffffffffffff' })).status).toBe(409);
    const search = await signed(actions + '/skills?q=sample');
    expect(search.status).toBe(200);
    const [{ selection }] = (await search.json()).payload.items;
    expect((await signed(actions + '/skills', 'POST', { selection })).status).toBe(200);
    expect(installSkill).toHaveBeenCalledExactlyOnceWith({ name: 'safe-test-skill', target: 'global', overwrite: false });
    expect((await signed(actions + '/skills', 'POST', { selection })).status).toBe(409);
    expect((await signed('/api/mcp/servers')).status).toBe(403);
    expect((await signed(actions + '/agent/coder')).status).toBe(403);
    expect((await signed(actions + '/agent/main')).status).toBe(403);
    const editAgent = actions + '/agent/writer';
    const editable = await signed(editAgent);
    expect(editable.status).toBe(200);
    const profile = (await editable.json()).payload;
    expect(profile).toEqual({ revision: expect.any(Number), name: 'Writing Helper', description: '' });
    expect((await signed(editAgent, 'POST', { expectedRevision: profile.revision + 1, name: 'New', description: '' })).status).toBe(409);
    expect((await signed(editAgent, 'POST', { expectedRevision: profile.revision, name: 'New', description: '', workspace: '/tmp' })).status).toBe(400);
    expect((await signed(actions + '/agent/' + assistantAgentId('local-owner'))).status).toBe(404);

    const panel = (category: string, id: string) => actions + '/panel/' + category + '?id=' + encodeURIComponent(id);
    const chatMcp = panel('connections', 'conversation:' + setupConversation);
    expect((await (await signed(chatMcp)).json()).payload).toMatchObject({
      available: true, flow: setupGoal.setupId, revision: 3, fields: [{ id: 'token', type: 'secret', value: '' }],
      details: 'https://example.com/mcp\nhttps://example.com/setup', message: expect.stringContaining('example.com'),
      actions: [expect.objectContaining({ id: 'token', confirmation: 'Test service\nhttps://example.com/mcp\nhttps://example.com/setup', inlineReview: true }),
        expect.objectContaining({ id: 'cancel' })],
    });
    expect((await signed(chatMcp, 'POST', { action: 'token', revision: 3, flow: 'other-flow', values: { token: 'invalid' } })).status).toBe(409);
    const verification = Promise.withResolvers<void>();
    mcpInteract.mockImplementationOnce(async () => {
      await verification.promise;
      return { ...setupGoal, phase: 'ready', version: 4 };
    });
    const verifying = await signed(chatMcp, 'POST', { action: 'token', revision: 3, flow: setupGoal.setupId, values: { token: 'test-credential' } });
    expect(verifying.status).toBe(200);
    expect((await verifying.json()).payload).toMatchObject({ pollAction: 'check', flow: setupGoal.setupId });
    expect((await (await signed(chatMcp, 'POST', { action: 'check', flow: setupGoal.setupId })).json()).payload).toMatchObject({ pollAction: 'check' });
    expect(mcpInteract).toHaveBeenCalledWith(setupGoal.setupId, 'token', { token: 'test-credential' }, 3, expect.any(String));
    setupAvailable = false;
    verification.resolve();
    mcpInteract.mockImplementationOnce(async () => ({ ...setupGoal, phase: 'ready', version: 4 }));
    expect((await (await signed(chatMcp, 'POST', { action: 'check', flow: setupGoal.setupId })).json()).payload)
      .toMatchObject({ message: 'Connection complete.', chatPrompt: 'Use “Test service (test-service)” to help me with:' });
    expect((await signed(panel('connections', 'conversation:ef1832d4-35ec-47e0-995f-e5ca5a8d6b26'), 'POST',
      { action: 'check', flow: setupGoal.setupId })).status).toBe(404);
    setupAvailable = true;
    mcpInteract.mockImplementationOnce(async () => ({ ...setupGoal, phase: 'token_required', approveWithToken: false,
      version: 5, errorCode: 'credential_rejected' }));
    expect((await (await signed(chatMcp)).json()).payload).toMatchObject({ revision: 5,
      message: 'Test service · The service rejected the access key. Check it and try again.',
      fields: [{ id: 'token', type: 'secret', value: '' }],
    });
    const skillPanel = panel('skills', 'meeting-skill');
    expect((await signed(skillPanel)).status).toBe(200);
    expect((await signed(skillPanel, 'POST', { action: 'save', values: { enabled: 'false' } })).status).toBe(200);
    expect((await signed(skillPanel, 'POST', { action: 'save', values: {} })).status).toBe(400);
    expect((await signed(skillPanel, 'POST', { action: 'save', values: { enabled: 'no' } })).status).toBe(400);
    expect(patchSkillEnabled).toHaveBeenCalledExactlyOnceWith('meeting-skill', false);
    const localizedSkill = panel('skills', '阅读清单');
    expect((await (await signed(localizedSkill)).json()).payload.chatPrompt).toBe('Use “阅读清单” to help me with:');
    expect((await signed(localizedSkill, 'POST', { action: 'save', values: { enabled: 'false' } })).status).toBe(200);
    expect((await (await signed(localizedSkill)).json()).payload.chatPrompt).toBeUndefined();
    const browse = panel('skills', 'marketplace:browse');
    expect((await signed(browse, 'POST', { action: 'browse', values: { query: 'offline' } })).status).toBe(500);
    const page = (await (await signed(browse, 'POST', {
      action: 'browse', values: { category: 'from-store', page: '1' },
    })).json()).payload;
    expect(page.categories).toEqual([{ id: 'from-store', label: 'Live category' }]);
    expect(page.items[0]).toMatchObject({ storeCategory: 'from-store', storeCategoryLabel: 'Live category' });
    const prefetched = (await (await signed(browse, 'POST', {
      action: 'browse', values: { query: 'paged', page: '1' },
    })).json()).payload;
    expect(prefetched.totalPages).toBe(1);
    expect(prefetched.items.map((row: { id: string; storeCategory?: string }) => [row.id, row.storeCategory])).toEqual([
      ['skill-page-1', 'from-store'],
      ['skill-page-2', 'other-cat'],
    ]);
    const skillPreview = panel('skills', page.items[0].targetId);
    expect((await (await signed(skillPreview)).json()).payload.actions[0]).toMatchObject({
      id: 'install', confirmation: expect.stringContaining('Sample skill\nXOPC Store · safe-test-skill · 1.2.3'),
    });
    expect((await signed(browse, 'POST', { action: 'browse', values: { page: '-1' } })).status).toBe(400);
    const market = panel('skills', 'marketplace:search');
    const marketResult = await signed(market, 'POST', { action: 'search', values: { query: 'sample' } });
    const marketplace = (await marketResult.json()).payload;
    expect(marketplace.actions.map((item: { id: string }) => item.id)).toEqual(['search']);
    expect(marketplace.results[0]).toMatchObject({
      name: 'Sample skill', source: 'Skill store', iconUrl: 'https://example.com/skill.svg', action: { label: 'Install' },
    });
    const installation = marketplace.results[0].action;
    expect((await (await signed(market, 'POST', { action: installation.id, values: { query: 'sample' } })).json()).payload)
      .toMatchObject({ fields: [{ id: 'query', value: 'sample' }], message: 'Skill installed', chatPrompt: '/skill:safe-test-skill ' });
    expect((await signed(market, 'POST', { action: installation.id })).status).toBe(409);
    expect((await (await signed(skillPreview, 'POST', { action: 'install' })).json()).payload)
      .toMatchObject({ message: 'Skill installed', chatPrompt: '/skill:safe-test-skill ' });
    expect(installSkill).toHaveBeenLastCalledWith({
      name: 'safe-test-skill', version: '1.2.3', target: 'global', overwrite: false,
    });
    expect((await signed(skillPreview, 'POST', { action: 'install' })).status).toBe(409);
    fetchSkillsCategories.mockRejectedValueOnce(new Error('Offline'));
    const installedPage = (await (await signed(browse, 'POST', { action: 'browse' })).json()).payload;
    expect(installedPage).toMatchObject({ incomplete: true, categories: [] });
    expect(installedPage.items[0]).toMatchObject({ group: 'installed', targetId: 'safe-test-skill' });
    const builtInPanel = panel('agents', 'coder');
    const builtInPayload = (await (await signed(builtInPanel)).json()).payload;
    expect(builtInPayload).toMatchObject({ fields: [], actions: [] });
    expect((await signed(builtInPanel, 'POST', { action: 'save', revision: builtInPayload.revision,
      values: { name: 'Blocked', description: 'Blocked' } })).status).toBe(403);
    const agentPanel = panel('agents', 'writer');
    const editablePanel = (await (await signed(agentPanel)).json()).payload;
    expect((await signed(agentPanel, 'POST', { action: 'save', revision: editablePanel.revision,
      values: { name: 'Mobile Expert', description: 'Mobile configuration' } })).status).toBe(200);
    expect((await (await signed(agentPanel)).json()).payload.fields).toContainEqual({
      id: 'name', label: 'Name', type: 'text', value: 'Mobile Expert',
    });
    const connection = panel('connections', 'mcp:calendar');
    config.mcp!.servers!.calendar.xopcPrivateNetwork = true;
    expect(await (await signed(connection)).text()).not.toMatch(/private-secret|calendar\.example/);
    expect((await (await signed(connection)).json()).payload.chatPrompt).toBeUndefined();
    vi.mocked(probeMcpConnection).mockResolvedValueOnce({ state: 'token_required' });
    const rejectedCalendarText = await (await signed(connection, 'POST', { action: 'configure-mcp' })).text();
    expect(rejectedCalendarText).not.toMatch(/private-secret|calendar\.example/);
    const rejectedCalendar = JSON.parse(rejectedCalendarText).payload;
    expect((await signed(connection, 'POST', { action: 'edit', flow: rejectedCalendar.flow, revision: rejectedCalendar.revision })).status).toBe(200);
    const checkedCalendar = (await (await signed(connection, 'POST', { action: 'configure-mcp' })).json()).payload;
    expect(checkedCalendar).toMatchObject({ tone: 'success', chatPrompt: 'Use “calendar” to help me with:' });
    expect((await (await signed(connection)).json()).payload.chatPrompt).toBe('Use “calendar” to help me with:');
    expect((await signed(connection, 'POST', { action: 'save', values: { enabled: 'false' } })).status).toBe(200);
    expect(config.mcp?.servers?.calendar?.enabled).toBe(false);
    expect((await signed(connection, 'POST', { action: 'status', flow: checkedCalendar.flow, revision: checkedCalendar.revision })).status).toBe(409);
    expect((await (await signed(connection)).json()).payload.chatPrompt).toBeUndefined();
    expect((await (await signed(panel('connections', 'mcp:server:setup'))).json()).payload.fields)
      .toContainEqual(expect.objectContaining({ id: 'enabled', value: 'false' }));
    const custom = panel('connections', 'mcp:setup');
    const setupMcp = (action: string, flow?: { flow: string; revision: number }, values?: Record<string, string>) =>
      signed(custom, 'POST', { action, ...(flow ? { flow: flow.flow, revision: flow.revision } : {}), values });
    const mcpByName = (name: string) => Object.values(config.mcp?.servers ?? {}).find(server => server.displayName === name);
    const entryPanel = (await (await signed(custom)).json()).payload;
    expect(entryPanel.fields.filter((field: { advanced?: boolean }) => !field.advanced).map((f: { id: string }) => f.id)).toEqual(['target']);
    expect(entryPanel).toMatchObject({
      fields: expect.arrayContaining([
        expect.objectContaining({ id: 'target', format: 'url', pasteable: true, retain: true }),
        expect.objectContaining({ id: 'authMethod', value: 'auto', advanced: true,
          options: ['auto', 'oauth', 'bearer', 'apiKey', 'headers', 'none'].map(id => expect.objectContaining({ id })) }),
      ]),
      actions: [expect.objectContaining({ id: 'connect' })],
    });
    for (const url of ['http://8.8.8.8/mcp', 'http://169.254.169.254/mcp', 'http://metadata.google.internal./mcp']) {
      expect((await setupMcp('connect', undefined, { target: url })).status).toBe(400);
    }
    const probesBeforeLan = vi.mocked(probeMcpConnection).mock.calls.length;
    const lan = (await (await setupMcp('connect', undefined, {
      target: 'http://127.0.0.1:53231/sse', id: 'Local SSE', transport: 'sse',
    })).json()).payload;
    expect(lan).toMatchObject({ subtitle: expect.stringContaining('Legacy SSE'),
      actions: [expect.objectContaining({ id: 'confirm-check' }), expect.objectContaining({ id: 'edit' })] });
    expect((await setupMcp('save', lan)).status).toBe(409);
    expect(vi.mocked(probeMcpConnection).mock.calls).toHaveLength(probesBeforeLan);
    const lanConnected = (await (await setupMcp('confirm-check', lan)).json()).payload;
    const [lanConfig, , lanId] = vi.mocked(probeMcpConnection).mock.lastCall!;
    expect(lanConfig.mcp?.servers?.[lanId]).toMatchObject({ type: 'sse', xopcPrivateNetwork: true, xopcPublicOnly: false });
    expect(lanConnected).toMatchObject({ tone: 'success', chatPrompt: expect.stringContaining('Local SSE') });
    expect(mcpByName('Local SSE')).toMatchObject({ type: 'sse', xopcPrivateNetwork: true });

    const commandInput = { command: 'node', args: 'fixture MCP.mjs\n--quiet', commandName: 'Local fixture',
      'mcp-env': JSON.stringify([['FIXTURE_API_KEY', '  fixture-secret-value  ']]) };
    expect((await setupMcp('review-command', undefined, commandInput)).status).toBe(409);
    config.gateway.mobileMcpAllowStdio = true;
    const beforeCommand = vi.mocked(probeMcpConnection).mock.calls.length;
    const commandReview = (await (await setupMcp('review-command', undefined, commandInput)).json()).payload;
    expect(commandReview.reviewText).toContain('["node","fixture MCP.mjs","--quiet"]');
    expect(commandReview.reviewText).toContain('FIXTURE_API_KEY');
    expect(JSON.stringify(commandReview)).not.toContain('fixture-secret-value');
    expect(vi.mocked(probeMcpConnection).mock.calls).toHaveLength(beforeCommand);
    config.gateway.mobileMcpAllowStdio = false;
    expect((await setupMcp('confirm-check', commandReview)).status).toBe(409);
    config.gateway.mobileMcpAllowStdio = true;
    const commandConnected = (await (await setupMcp('confirm-check', commandReview)).json()).payload;
    const [commandConfig, , commandId] = vi.mocked(probeMcpConnection).mock.lastCall!;
    expect(commandConfig.mcp?.servers?.[commandId]).toMatchObject({
      type: 'stdio', command: 'node', args: ['fixture MCP.mjs', '--quiet'], xopcManagedStdio: true,
      env: { FIXTURE_API_KEY: '  fixture-secret-value  ' },
    });
    expect(commandConnected).toMatchObject({ tone: 'success', chatPrompt: expect.stringContaining('Local fixture') });
    const commandEnv = mcpByName('Local fixture')?.env?.FIXTURE_API_KEY;
    if (!commandEnv || typeof commandEnv === 'string') throw new Error('Missing stdio credential reference');
    expect(await new CredentialResolver().resolveApiKey(commandEnv.xopcSecretRef.provider)).toBe('  fixture-secret-value  ');

    // One-step connect auto-saves and enables when probe succeeds
    const quickConnected = (await (await setupMcp('connect', undefined, {
      target: 'https://example.com/mcp', id: 'Calendar notes',
    })).json()).payload;
    expect(quickConnected).toMatchObject({
      headline: 'Calendar notes', tone: 'success', chatPrompt: expect.stringContaining('Calendar notes'),
      actions: [expect.objectContaining({ id: 'done', dismiss: true })],
    });
    expect(mcpByName('Calendar notes')).toMatchObject({
      url: 'https://example.com/mcp', enabled: true, displayName: 'Calendar notes', xopcPublicOnly: true,
    });

    vi.mocked(probeMcpConnection).mockResolvedValueOnce({ state: 'auth_unknown' });
    const credentials = (await (await setupMcp('connect', undefined, {
      target: 'https://example.com/bearer', id: 'Token service',
    })).json()).payload;
    expect(credentials).toMatchObject({
      fields: expect.arrayContaining([
        expect.objectContaining({ id: 'method', value: 'bearer' }),
        expect.objectContaining({ id: 'token', type: 'secret', pasteable: true }),
      ]),
    });
    expect((await setupMcp('save', credentials)).status).toBe(409);
    vi.mocked(probeMcpConnection).mockResolvedValueOnce({ state: 'token_required' });
    const rejected = await setupMcp('verify', credentials, { method: 'bearer', token: 'rejected-fixture-token' });
    const rejectedBody = await rejected.text();
    expect(rejectedBody).not.toContain('rejected-fixture-token');
    const rejectedPanel = JSON.parse(rejectedBody).payload;
    expect(rejectedPanel).toMatchObject({
      fields: expect.arrayContaining([expect.objectContaining({ id: 'token', type: 'secret' })]),
      actions: [expect.objectContaining({ id: 'verify' }), expect.objectContaining({ id: 'edit' })],
    });
    const bearer = (await (await setupMcp('verify', rejectedPanel, {
      method: 'bearer', token: 'Bearer accepted-fixture-token',
    })).json()).payload;
    expect(bearer).toMatchObject({ tone: 'success', chatPrompt: expect.stringContaining('Token service') });
    expect(JSON.stringify(bearer)).not.toContain('accepted-fixture-token');
    const [bearerProbeConfig, , bearerServerId] = vi.mocked(probeMcpConnection).mock.lastCall!;
    expect(bearerProbeConfig.mcp?.servers?.[bearerServerId]?.headers?.Authorization).toBe('Bearer accepted-fixture-token');
    const bearerServer = mcpByName('Token service');
    expect(JSON.stringify(bearerServer)).not.toContain('accepted-fixture-token');
    const header = bearerServer?.headers?.Authorization;
    expect(header).toMatchObject({ xopcSecretRef: { prefix: 'Bearer ' } });
    if (!header || typeof header === 'string') throw new Error('Missing bearer credential reference');
    expect(await new CredentialResolver().resolveApiKey(header.xopcSecretRef.provider)).toBe('accepted-fixture-token');

    const customHeaders = (await (await setupMcp('connect', undefined, {
      target: 'https://example.com/headers', id: 'Headers service', authMethod: 'headers',
    })).json()).payload;
    expect(customHeaders.fields).toContainEqual(expect.objectContaining({ id: 'requestHeaders', type: 'headers' }));
    expect((await setupMcp('verify', customHeaders, {
      method: 'headers', requestHeaders: JSON.stringify([['X-API-Key', 'one'], ['x-api-key', 'two']]),
    })).status).toBe(400);
    const headerSaved = (await (await setupMcp('verify', customHeaders, {
      method: 'headers', requestHeaders: JSON.stringify([['X-API-Key', 'header-fixture-key'], ['X-Team', 'team-fixture-key']]),
    })).json()).payload;
    expect(headerSaved).toMatchObject({ tone: 'success' });
    const customConfig = mcpByName('Headers service');
    expect(JSON.stringify(customConfig)).not.toMatch(/header-fixture-key|team-fixture-key/);
    for (const [name, secret] of [['X-API-Key', 'header-fixture-key'], ['X-Team', 'team-fixture-key']]) {
      const ref = customConfig?.headers?.[name];
      if (!ref || typeof ref === 'string') throw new Error('Missing custom header credential reference');
      expect(await new CredentialResolver().resolveApiKey(ref.xopcSecretRef.provider)).toBe(secret);
    }

    vi.mocked(probeMcpConnection).mockResolvedValueOnce({ state: 'auth_unknown' });
    const apiKeySetup = (await (await setupMcp('connect', undefined, {
      target: 'https://example.com/key', id: 'Key service',
    })).json()).payload;
    expect(apiKeySetup.fields).toContainEqual(expect.objectContaining({
      id: 'method', options: expect.arrayContaining(['apiKey', 'none', 'oauth'].map(id => expect.objectContaining({ id }))),
    }));
    expect(apiKeySetup.fields).toContainEqual(expect.objectContaining({ id: 'apiKeyHeader', value: 'X-API-Key' }));
    expect(apiKeySetup.fields).toContainEqual(expect.objectContaining({
      id: 'apiKey', type: 'secret', visibleWhen: { field: 'method', value: 'apiKey' },
    }));
    expect((await setupMcp('verify', apiKeySetup, {
      method: 'apiKey', apiKeyHeader: 'Host', apiKey: 'fixture-key',
    })).status).toBe(400);
    const apiKeyResult = (await (await setupMcp('verify', apiKeySetup, {
      method: 'apiKey', apiKeyHeader: 'X-Service-Key', apiKey: 'fixture-key', token: 'unused-fixture-token',
    })).json()).payload;
    expect(apiKeyResult.tone).toBe('success');
    expect(JSON.stringify(apiKeyResult)).not.toContain('fixture-key');
    const [apiKeyProbeConfig, , apiKeyServerId] = vi.mocked(probeMcpConnection).mock.lastCall!;
    expect(apiKeyProbeConfig.mcp?.servers?.[apiKeyServerId]?.headers).toEqual({ 'X-Service-Key': 'fixture-key' });
    const savedKey = mcpByName('Key service')?.headers?.['X-Service-Key'];
    if (!savedKey || typeof savedKey === 'string') throw new Error('Missing API Key credential reference');
    expect(await new CredentialResolver().resolveApiKey(savedKey.xopcSecretRef.provider)).toBe('fixture-key');

    const manualAuth = (await (await setupMcp('connect', undefined, {
      target: 'https://example.com/public', id: 'Public service', authMethod: 'apiKey',
    })).json()).payload;
    expect(manualAuth.fields).toContainEqual(expect.objectContaining({ id: 'method', value: 'apiKey' }));
    vi.mocked(probeMcpConnection).mockResolvedValueOnce({ state: 'error', errorCode: 'access_denied' });
    const denied = (await (await setupMcp('verify', manualAuth, {
      method: 'apiKey', apiKeyHeader: 'X-Service-Key', apiKey: 'rejected-key',
    })).json()).payload;
    expect(denied.fields).toContainEqual(expect.objectContaining({ id: 'apiKeyHeader', value: 'X-Service-Key' }));
    expect(JSON.stringify(denied)).not.toContain('rejected-key');
    const publicResult = (await (await setupMcp('verify', denied, {
      method: 'none', apiKey: 'rejected-key', requestHeaders: JSON.stringify([['X-Service-Key', 'rejected-key']]),
    })).json()).payload;
    const [publicProbeConfig, , publicServerId] = vi.mocked(probeMcpConnection).mock.lastCall!;
    expect(publicProbeConfig.mcp?.servers?.[publicServerId]?.headers).toBeUndefined();
    expect(publicResult.tone).toBe('success');
    expect(mcpByName('Public service')).toBeDefined();

    vi.mocked(probeMcpConnection).mockResolvedValueOnce({ state: 'oauth_required' });
    const noAuthDenied = (await (await setupMcp('connect', undefined, {
      target: 'https://example.com/auth-required', authMethod: 'none',
    })).json()).payload;
    expect(noAuthDenied.fields).toContainEqual(expect.objectContaining({ id: 'method', value: 'none' }));
    expect(noAuthDenied.actions).not.toContainEqual(expect.objectContaining({ id: 'authorize' }));

    expect((await setupMcp('connect', undefined, { target: '{' })).status).toBe(400);
    expect((await setupMcp('connect', undefined, { target: JSON.stringify({
      mcpServers: { unsafe: { url: 'https://example.com/mcp', command: 'node' } },
    }) })).status).toBe(400);
    // Single-server JSON pastes connect directly without an extra selection step
    const singleJsonSaved = (await (await setupMcp('connect', undefined, {
      target: JSON.stringify({ mcpServers: { quick: { url: 'https://example.com/quick-json' } } }),
    })).json()).payload;
    expect(singleJsonSaved).toMatchObject({ tone: 'success', headline: 'quick' });
    expect(config.mcp?.servers?.quick).toMatchObject({ url: 'https://example.com/quick-json', enabled: true });

    const probeCalls = vi.mocked(probeMcpConnection).mock.calls.length;
    const imported = await setupMcp('connect', undefined, { target: JSON.stringify({ mcpServers: {
      plain: { url: 'https://example.com/plain' },
      imported: { url: 'https://example.com/import', description: 'Imported service', headers: { 'X-Api-Key': 'import-fixture-key' }, enabled: false },
      skipped: { url: 'https://example.com/unsupported', command: 'node' },
    } }) });
    expect(imported.status).toBe(200);
    const importedBody = await imported.text();
    expect(importedBody).not.toContain('import-fixture-key');
    const preview = JSON.parse(importedBody).payload;
    expect(preview).toMatchObject({
      message: expect.stringContaining('1 other entries'),
      fields: [expect.objectContaining({ id: 'selection', options: [
        { id: '0', label: 'plain · example.com/plain' }, { id: '1', label: 'imported · example.com/import' },
      ] })],
    });
    expect(vi.mocked(probeMcpConnection).mock.calls).toHaveLength(probeCalls);
    expect((await setupMcp('save', preview)).status).toBe(409);
    const importedSaved = (await (await setupMcp('select', preview, { selection: '1' })).json()).payload;
    expect(importedSaved).toMatchObject({ message: 'Connection added · Disabled' });
    expect(config.mcp?.servers?.imported).toMatchObject({ description: 'Imported service', enabled: false });
    expect(JSON.stringify(config.mcp?.servers?.imported)).not.toContain('import-fixture-key');
    expect(config.mcp?.servers?.plain).toBeUndefined();
    expect((await (await setupMcp('add-another', importedSaved)).json()).payload.fields[0].options)
      .toEqual([{ id: '0', label: 'plain · example.com/plain' }]);

    const advancedImport = (await (await setupMcp('preview', undefined, { 'mcp-json': JSON.stringify({ mcpServers: {
      legacy: { url: 'https://legacy.example.com/sse', type: 'sse' },
      lan: { url: 'https://mcp.corp.example.com/mcp', network: 'private' },
      stdio: { command: 'node', args: ['fixture path.mjs'], env: { FIXTURE_API_KEY: 'imported-stdio-secret' } },
    } }) })).json()).payload;
    const importedStdio = (await (await setupMcp('select', advancedImport, { selection: '2' })).json()).payload;
    expect(importedStdio.reviewText).toContain('["node","fixture path.mjs"]');
    expect(JSON.stringify(importedStdio)).not.toContain('imported-stdio-secret');
    const advancedPreview = (await (await setupMcp('edit', importedStdio)).json()).payload;
    const importedLan = (await (await setupMcp('select', advancedPreview, { selection: '1' })).json()).payload;
    expect(importedLan.actions[0].id).toBe('confirm-check');
    const legacyPreview = (await (await setupMcp('edit', importedLan)).json()).payload;
    const importedLegacy = (await (await setupMcp('select', legacyPreview, { selection: '0' })).json()).payload;
    expect(importedLegacy).toMatchObject({ tone: 'success', subtitle: expect.stringContaining('Legacy SSE') });
    expect(config.mcp?.servers?.legacy).toMatchObject({ type: 'sse' });

    // OAuth auto-starts authorization with autoOpen + public callback relay, and auto-saves on completion
    config.gateway.publicUrl = 'https://mobile-gateway.example.com';
    vi.mocked(probeMcpConnection).mockResolvedValueOnce({ state: 'oauth_required' });
    const oauthAuthorizing = (await (await setupMcp('connect', undefined, {
      target: 'https://example.com/oauth', id: 'OAuth service',
    })).json()).payload;
    expect(oauthAuthorizing).toMatchObject({ autoOpen: true, pollAction: 'status' });
    expect(vi.mocked(startMcpAuthorization).mock.lastCall?.[4]).toMatchObject({
      callbackRelayUrl: expect.stringMatching(/^https:\/\/mobile-gateway\.example\.com\/mcp-setup\/callback\/mobile\//),
    });
    const oauthOptions = (await (await setupMcp('oauth-settings', oauthAuthorizing)).json()).payload;
    expect(oauthOptions.fields).toContainEqual(expect.objectContaining({ id: 'requestHeaders', type: 'headers' }));
    expect((await setupMcp('save-oauth-settings', oauthOptions, {
      requestHeaders: JSON.stringify([['authorization', 'Bearer conflict']]),
    })).status).toBe(400);
    const waitingForOAuth = (await (await setupMcp('save-oauth-settings', oauthOptions, {
      requestHeaders: JSON.stringify([['X-Workspace', 'custom-oauth-workspace']]),
    })).json()).payload;
    const customOAuth = Object.values(vi.mocked(startMcpAuthorization).mock.lastCall?.[0].mcp?.servers ?? {});
    expect(customOAuth).toContainEqual(expect.objectContaining({
      displayName: 'OAuth service', oauth: {}, headers: { 'X-Workspace': 'custom-oauth-workspace' },
    }));
    expect(waitingForOAuth).toMatchObject({ autoOpen: true, pollAction: 'status' });
    const connectedOAuth = { id: 'test-authorization', serverId: 'test', state: 'connected' as const, toolCount: 1 };
    vi.mocked(getMcpAuthorization).mockReturnValueOnce(connectedOAuth);
    vi.mocked(getMcpAuthorization).mockReturnValueOnce(connectedOAuth);
    const authorized = (await (await setupMcp('status', waitingForOAuth)).json()).payload;
    expect(authorized).toMatchObject({ tone: 'success', message: expect.stringContaining('Connected') });
    expect(mcpByName('OAuth service')).toBeDefined();
    expect((await (await setupMcp('status', waitingForOAuth)).json()).payload).toEqual(authorized);

    const oauthImport = await setupMcp('connect', undefined, { target: JSON.stringify({ mcp: { servers: {
      confidential: { url: 'https://example.com/confidential', oauth: { clientId: 'fixture-client', clientSecret: 'fixture-client-secret' } },
    } } }) });
    const oauthImportBody = await oauthImport.text();
    expect(oauthImportBody).not.toContain('fixture-client-secret');
    const confidentialWaiting = JSON.parse(oauthImportBody).payload;
    expect(confidentialWaiting).toMatchObject({ autoOpen: true, pollAction: 'status' });
    const connectedConfidential = { id: 'test-authorization', serverId: 'confidential', state: 'connected' as const, toolCount: 1 };
    vi.mocked(getMcpAuthorization).mockReturnValueOnce(connectedConfidential);
    vi.mocked(getMcpAuthorization).mockReturnValueOnce(connectedConfidential);
    const confidentialDone = (await (await setupMcp('status', confidentialWaiting)).json()).payload;
    expect(confidentialDone).toMatchObject({ tone: 'success' });
    const confidentialConfig = config.mcp?.servers?.confidential?.oauth;
    expect(confidentialConfig).toMatchObject({ clientId: 'fixture-client', clientSecret: { xopcSecretRef: {} } });
    const oauthSecret = confidentialConfig?.clientSecret;
    if (!oauthSecret || typeof oauthSecret === 'string') throw new Error('Missing OAuth credential reference');
    expect(await new CredentialResolver().resolveApiKey(oauthSecret.xopcSecretRef.provider)).toBe('fixture-client-secret');

    // Store OAuth MCP connector loads directly on GET and chains install → OAuth authorization → auto-save
    const storeConnector = panel('connections', 'sample-service');
    const storeAction = async (action: string, previous?: { flow: string; revision?: number }, values?: Record<string, string>) => {
      const response = await signed(storeConnector, 'POST', { action, flow: previous?.flow, revision: previous?.revision, values });
      expect(response.status).toBe(200);
      return (await response.json()).payload;
    };
    const storeReview = (await (await signed(storeConnector)).json()).payload;
    expect(storeReview).toMatchObject({ fields: [], actions: [expect.objectContaining({ id: 'install', inlineReview: true })] });
    expect(storeReview.steps).toContain('Ask your administrator for an approved client ID.');
    expect(storeReview.links).toContainEqual({ label: 'Open account settings', url: 'https://example.com/account' });
    const startingAuthorization = await storeAction('install', storeReview);
    expect(startingAuthorization).toMatchObject({ autoOpen: true, pollAction: 'status', links: storeReview.links });
    const originalServer = structuredClone(config.mcp?.servers?.sample_service);
    vi.mocked(getMcpAuthorization).mockReturnValueOnce({ id: 'test-authorization', serverId: 'sample_service',
      state: 'error', errorCode: 'client_registration_failed', error: 'provider body with confidential information' });
    const rejectedRegistration = await storeAction('status', startingAuthorization);
    expect(rejectedRegistration.message).toContain('rejected automatic client registration');
    expect(JSON.stringify(rejectedRegistration)).not.toContain('confidential information');
    expect(config.mcp?.servers?.sample_service).toEqual(originalServer);
    expect((await setupMcp('oauth-settings', rejectedRegistration)).status).toBe(409);
    const clientSettings = await storeAction('oauth-settings', rejectedRegistration);
    expect(clientSettings.links).toEqual(storeReview.links);
    expect(clientSettings.fields).not.toContainEqual(expect.objectContaining({ id: 'requestHeaders' }));
    const providerAuthorization = await storeAction('save-oauth-settings', clientSettings, {
      oauthClientId: 'provider-approved-client', oauthClientSecret: 'managed-oauth-secret', oauthCallbackPort: '8471',
    });
    expect(providerAuthorization).toMatchObject({ autoOpen: true, pollAction: 'status' });
    expect(vi.mocked(startMcpAuthorization).mock.lastCall?.[0].mcp?.servers?.sample_service).toMatchObject({
      oauth: { clientId: 'provider-approved-client', callbackPort: 8471 },
      headers: { 'X-Workspace': 'sample-workspace' },
    });
    const connectedManagedOAuth = { ...connectedConfidential, serverId: 'sample_service', toolCount: 2 };
    vi.mocked(getMcpAuthorization).mockReturnValueOnce(connectedManagedOAuth);
    vi.mocked(getMcpAuthorization).mockReturnValueOnce(connectedManagedOAuth);
    expect(await storeAction('status', providerAuthorization)).toMatchObject({ tone: 'success', message: expect.stringContaining('2 tools') });
    expect(config.mcp?.servers?.sample_service).toMatchObject({
      oauth: { clientId: 'provider-approved-client', callbackPort: 8471, clientSecret: { xopcSecretRef: {} } },
      xopcConnector: { connectorId: 'sample-service', usage: { lastHealthStatus: 'ok', lastToolCount: 2 } },
    });
    expect(JSON.stringify(config.mcp?.servers?.sample_service)).not.toContain('managed-oauth-secret');
    expect(listConnectorInstances(config).find(instance => instance.connectorId === 'sample-service')).toMatchObject({
      authStatus: 'connected', connectionStatus: 'connected',
    });
    expect((await (await signed(storeConnector)).json()).payload.chatPrompt).toContain('sample-service');
    const marker = config.mcp?.servers?.sample_service?.xopcConnector as { definition: ConnectorDefinition };
    marker.definition.setup = {};
    const legacyDetails = (await (await signed(storeConnector)).json()).payload;
    expect(legacyDetails.actions).toContainEqual(expect.objectContaining({ id: 'setup-guide' }));
    expect(await storeAction('setup-guide')).toMatchObject({ links: storeReview.links, steps: storeReview.steps });
    expect(marker.definition.setup).toEqual({});
    const signIn = panel('connections', 'gmail');
    expect((await (await signed(signIn)).json()).payload.actions).toContainEqual({ id: 'authorize', label: 'Connect account' });
    vi.mocked(assertComposioAccessConfigured).mockRejectedValueOnce(new Error('Missing connection service'));
    const missingService = await signed(signIn, 'POST', { action: 'authorize' });
    expect(missingService.status).toBe(400);
    expect((await missingService.json()).error).toContain('Set up Composio');
    expect(startConnectorAuthorization).not.toHaveBeenCalled();
    const auth = await signed(signIn, 'POST', { action: 'authorize' });
    expect(auth.status).toBe(200);
    const pending = (await auth.json()).payload;
    expect(pending).toMatchObject({
      authorizationUrl: 'https://example.com/authorize', pollAction: 'check',
      actions: [{ id: 'cancel-sign-in', label: 'Cancel sign-in' }],
    });
    expect(startConnectorAuthorization).toHaveBeenCalledWith(expect.objectContaining({ id: 'gmail' }), config);
    expect(listConnectorInstances(config)).toContainEqual(expect.objectContaining({ connectorId: 'gmail', enabled: true }));
    vi.mocked(listComposioConnections).mockImplementationOnce(async () => {
      upsertConnectorConnection({
        id: 'fixture-connection', principalId: 'local-owner', connectorId: 'gmail', provider: 'composio',
        providerConnectionId: 'fixture-provider-account', isDefault: false, status: 'active', identity: {}, metadata: { toolkit: 'gmail' },
      });
      return [];
    });
    const connected = (await (await signed(signIn, 'POST', { action: 'check', flow: pending.flow })).json()).payload;
    expect(connected.message).toBe('Connected');
    expect(connected.pollAction).toBeUndefined();
    expect(connected.chatPrompt).toContain('gmail');
    const afterSignIn = (await (await signed(path + '?category=connections')).json()).payload;
    expect(afterSignIn.items).toContainEqual(expect.objectContaining({ id: 'gmail', group: 'connected', storeCategory: 'productivity', storeCategoryLabel: 'Productivity' }));
    const weChat = panel('channels', 'weixin');
    const qr = (await (await signed(weChat, 'POST', { action: 'pair' })).json()).payload;
    expect(qr).toMatchObject({ qrUrl: 'https://example.com/pair', pollAction: 'pair-status' });
    expect(qr.authorizationUrl).toBeUndefined();
    expect((await (await signed(weChat)).json()).payload).toMatchObject({
      flow: qr.flow, qrUrl: qr.qrUrl, pollAction: 'pair-status',
    });
    const pin = (await (await signed(weChat, 'POST', { action: qr.pollAction, flow: qr.flow })).json()).payload;
    expect(pin.fields[0].id).toBe('code');
    expect(pin.pollAction).toBeUndefined();
    const resumedPin = (await (await signed(weChat)).json()).payload;
    expect(resumedPin).toMatchObject({ flow: qr.flow, fields: [{ id: 'code' }] });
    expect(resumedPin.qrUrl).toBeUndefined();
    expect(resumedPin.pollAction).toBeUndefined();
    expect(persistWeChat).not.toHaveBeenCalled();
    expect((await (await signed(weChat, 'POST', { action: 'pair-code', flow: qr.flow, values: { code: '123456' } })).json()).payload)
      .toMatchObject({ message: 'WeChat paired and saved.' });
    expect(persistWeChat).toHaveBeenCalledOnce();
    const configuredWeChat = (await (await signed(weChat)).json()).payload;
    expect(configuredWeChat.flow).toBeUndefined();
    expect(configuredWeChat.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'enabled', value: 'true' }), expect.objectContaining({ id: 'scope', value: 'saved' }),
    ]));
    expect(JSON.stringify(configuredWeChat)).not.toContain('fixture-wechat-token');
    expect((await signed(weChat, 'POST', { action: 'save', values: { enabled: 'true', scope: 'pairing' } })).status).toBe(200);
    expect((await (await signed(weChat)).json()).payload.fields).toContainEqual(expect.objectContaining({
      id: 'scope', value: 'pairing',
    }));
    const feishu = panel('channels', 'feishu');
    const feishuStart = (await (await signed(feishu)).json()).payload;
    expect(feishuStart.actions[0]).toEqual({ id: 'pair', label: 'Start connection' });
    expect(feishuStart.fields.every((field: { advanced?: boolean }) => field.advanced)).toBe(true);
    expect((await (await signed(feishu, 'POST', { action: 'manual' })).json()).payload.fields)
      .toContainEqual(expect.objectContaining({ id: 'appId', advanced: false }));
    const feishuQR = (await (await signed(feishu, 'POST', { action: 'pair' })).json()).payload;
    expect(feishuQR).toMatchObject({ qrUrl: 'https://example.com/feishu', pollAction: 'pair-status' });
    expect((await (await signed(feishu, 'POST', { action: feishuQR.pollAction, flow: feishuQR.flow })).json()).payload)
      .toMatchObject({ message: 'Feishu authorization saved.' });
    expect(await (await signed(feishu)).text()).not.toContain('fixture-private');
    const telegram = panel('channels', 'telegram');
    expect(await (await signed(telegram)).text()).not.toContain('fixture-bot-secret');
    expect((await signed(telegram, 'POST', { action: 'save', values: { enabled: 'true', token: 'unverified' } })).status).toBe(400);
    expect((await signed(telegram, 'POST', { action: 'save', values: { enabled: 'true', scope: 'private' } })).status).toBe(200);
    expect(config.channels?.telegram).toMatchObject({ enabled: true,
      accounts: { default: { botToken: 'fixture-bot-secret', groupPolicy: 'disabled' } } });
    expect((await signed(telegram, 'POST', { action: 'save', values: { enabled: 'true', scope: 'groups',
      groupAllowFrom: '-10042' } })).status).toBe(200);
    expect((await (await signed(telegram)).json()).payload.fields).toContainEqual(expect.objectContaining({
      id: 'groupAllowFrom', type: 'list', value: '-10042', visibleWhen: { field: 'scope', value: 'groups' },
    }));
    for (const id of ['dingtalk', 'wecom']) {
      const route = panel('channels', id);
      const beforePair = (await (await signed(route)).json()).payload;
      expect(beforePair.actions).toContainEqual({ id: 'pair', label: 'Start connection' });
      const qr = (await (await signed(route, 'POST', { action: 'pair' })).json()).payload;
      expect(qr).toMatchObject({ qrUrl: 'https://example.com/' + id, pollAction: 'pair-status' });
      if (id === 'dingtalk') {
        const verification = { authorizationUrl: 'https://example.com/verify', deviceVerificationCode: 'ABCD-1234' };
        expect(qr).toMatchObject(verification);
        expect(qr.expiresAt).toBeGreaterThan(Date.now());
        expect((await (await signed(route)).json()).payload).toMatchObject({ ...verification, flow: qr.flow });
        enterprisePending.add(id);
        expect((await (await signed(route, 'POST', { action: 'pair-status', flow: qr.flow })).json()).payload)
          .toMatchObject({ ...verification, flow: qr.flow, qrUrl: qr.qrUrl, expiresAt: qr.expiresAt });
      } else {
        expect(qr.authorizationUrl).toBeUndefined();
      }
      expect((await (await signed(route, 'POST', { action: 'pair-status', flow: qr.flow })).json()).payload)
        .toMatchObject({ message: 'Channel paired and saved.' });
      const reloaded = await (await signed(route)).text();
      expect(reloaded).not.toContain('test-enterprise-secret');
      expect(JSON.parse(reloaded).payload.message).toBe('Configured');
    }
    const discord = panel('channels', 'discord');
    expect((await signed(discord, 'POST', { action: 'save', values: { enabled: 'false', scope: 'groups' } })).status).toBe(200);
    const discordSettings = (await (await signed(discord)).json()).payload;
    expect(discordSettings.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'enabled', value: 'false' }), expect.objectContaining({ id: 'scope', value: 'groups' }),
    ]));
    expect(discordSettings.actions).toContainEqual({ id: 'save', label: 'Save', advanced: true });
    for (const id of ['slack', 'discord']) {
      const route = panel('channels', id);
      const options = (await (await signed(route)).json()).payload;
      expect(options.fields).toContainEqual(expect.objectContaining({ id: 'botToken', type: 'secret', value: '', advanced: false }));
      expect(options.fields).toContainEqual(expect.objectContaining({ id: 'scope', advanced: true }));
      const values = { enabled: 'true', scope: 'groups', botToken: 'test-bot-token',
        ...(id === 'slack' ? { appToken: 'test-app-token' } : {}), dmPolicy: 'allowlist', allowFrom: 'U1\nU2', groupAllowFrom: 'C1' };
      const credentialValues = { botToken: values.botToken, ...(values.appToken ? { appToken: values.appToken } : {}) };
      expect((await signed(route, 'POST', { action: 'connect', values: { ...credentialValues, botToken: 'invalid' } })).status).toBe(400);
      const connectResult = (await (await signed(route, 'POST', { action: 'connect', values: credentialValues })).json()).payload;
      expect(connectResult.message).toContain('Channel connected');
      expect(connectResult.fields).toContainEqual(expect.objectContaining({ id: 'scope', value: id === 'slack' ? 'private' : 'groups' }));
      expect((await signed(route, 'POST', { action: 'save', values: { enabled: values.enabled, scope: values.scope,
        dmPolicy: values.dmPolicy, allowFrom: values.allowFrom, groupAllowFrom: values.groupAllowFrom } })).status).toBe(200);
      expect(config.channels?.[id]).toMatchObject({ enabled: true, botToken: 'test-bot-token',
        dmPolicy: 'allowlist', groupPolicy: 'allowlist', allowFrom: ['U1', 'U2'], groupAllowFrom: ['C1'] });
      const reloaded = await (await signed(route)).text();
      expect(reloaded).not.toContain('test-bot-token');
      expect(reloaded).not.toContain('test-app-token');
      expect(JSON.parse(reloaded).payload.fields).toContainEqual(expect.objectContaining({ id: 'allowFrom', value: 'U1\nU2' }));
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeXopcDatabase();
  }
});
