import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CredentialResolver } from '../../auth/credentials.js';
import {
  closeXopcDatabase,
  listConnectorAccounts,
  listConnectorConnections,
  listConnectorExecutionAudit,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
  upsertConnectorConnection,
  upsertConnectorInstallation,
} from '../../storage/sqlite/index.js';
import {
  ComposioSessionsAdapter,
  createComposioPrincipalId,
  type ComposioSessionLike,
  type ComposioSessionsClient,
} from '../composio-sessions.js';

const directRuntime = vi.hoisted(() => ({
  construct: vi.fn(),
  createSession: vi.fn(),
}));

vi.mock('@composio/core', () => ({
  Composio: class MockComposio {
    readonly sessions = { create: directRuntime.createSession };

    constructor(options: unknown) {
      directRuntime.construct(options);
    }
  },
}));

describe('ComposioSessionsAdapter', () => {
  let stateDir: string;
  let session: ComposioSessionLike;
  let client: ComposioSessionsClient;

  beforeEach(() => {
    directRuntime.construct.mockReset();
    directRuntime.createSession.mockReset();
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-composio-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    session = {
      sessionId: 'session-1',
      toolkits: vi.fn(async () => ({
        items: [{
          slug: 'gmail',
          name: 'Gmail',
          logo: 'https://logos.composio.dev/api/gmail',
          isNoAuth: false,
          connection: { isActive: false },
        }],
      })),
      authorize: vi.fn(async () => ({
        id: 'ca_pending',
        status: 'INITIATED',
        redirectUrl: 'https://connect.example.test/gmail',
      })),
      search: vi.fn(async () => ({ items: [] })),
      execute: vi.fn(async () => ({ successful: true })),
    };
    client = {
      sessions: { create: vi.fn(async () => session) },
      connectedAccounts: {
        list: vi.fn(async () => ({ items: [] })),
        delete: vi.fn(async () => ({})),
        refresh: vi.fn(async () => ({})),
      },
      authConfigs: {
        list: vi.fn(async () => ({ items: [] })),
      },
      toolkits: {
        get: vi.fn(async () => ({ composioManagedAuthSchemes: ['OAUTH2'], authConfigDetails: [{}] })),
      },
    };
    directRuntime.createSession.mockResolvedValue(session);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('uses stable opaque provider identities', () => {
    const first = createComposioPrincipalId('owner@example.com', stateDir);
    expect(first).toBe(createComposioPrincipalId('owner@example.com', stateDir));
    expect(first).not.toContain('owner@example.com');
    expect(first).not.toBe(createComposioPrincipalId('other@example.com', stateDir));
  });

  it('retrieves every account page and rejects repeating cursors', async () => {
    const list = vi.mocked(client.connectedAccounts.list);
    list.mockResolvedValueOnce({ items: [{ id: 'page-one', toolkit: { slug: 'gmail' }, status: 'ACTIVE', connectionData: { email: 'one@example.test' } }], nextCursor: 'next' })
      .mockResolvedValueOnce({ items: [{ id: 'page-two', toolkit: { slug: 'gmail' }, status: 'ACTIVE', connectionData: { email: 'two@example.test' } }] });
    const adapter = new ComposioSessionsAdapter({ clientFactory: async () => client });
    expect(await adapter.syncConnections({ principalId: 'local-owner' })).toHaveLength(2);
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'next' }));
    list.mockResolvedValue({ items: [], nextCursor: 'loop' });
    await expect(adapter.syncConnections({ principalId: 'local-owner' })).rejects.toThrow('complete connected account list');
  });

  it('verifies project access through read-only account listing without creating a session', async () => {
    const adapter = new ComposioSessionsAdapter({ clientFactory: async () => client });

    await expect(adapter.verifyProjectAccess({
      principalId: 'local-owner',
      installationScope: stateDir,
    })).resolves.toBeUndefined();

    expect(client.connectedAccounts.list).toHaveBeenCalledWith({
      userIds: [expect.stringMatching(/^xopc_/)],
    });
    expect(client.sessions.create).not.toHaveBeenCalled();
  });

  it('keeps BYOK priority when XOPC Cloud OAuth is also available', async () => {
    const resolveApiKey = vi.fn(async (provider: string) => {
      if (provider === 'connector-composio-api-key') return 'user-composio-key';
      if (provider === 'xopc-cloud') return 'cloud-access-token';
      return null;
    });
    const cloudFetch = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', cloudFetch);
    const adapter = new ComposioSessionsAdapter({
      resolver: { resolveApiKey } as unknown as CredentialResolver,
    });

    await expect(resolveApiKey('xopc-cloud')).resolves.toBe('cloud-access-token');
    await adapter.createSession({
      principalId: 'owner',
      installationScope: stateDir,
      toolkits: ['gmail'],
    });

    expect(directRuntime.construct).toHaveBeenCalledWith(expect.objectContaining({
      apiKey: 'user-composio-key',
      host: 'xopc',
    }));
    expect(resolveApiKey).toHaveBeenCalledWith('connector-composio-api-key');
    expect(directRuntime.createSession).toHaveBeenCalledOnce();
    expect(cloudFetch).not.toHaveBeenCalled();
  });

  it('hydrates BYOK search results with catalog schemas and effect tags within the toolkit', async () => {
    vi.mocked(session.search).mockResolvedValue({ toolSchemas: {
      GMAIL_MATERIALIZE_MESSAGE: { toolSlug: 'GMAIL_MATERIALIZE_MESSAGE', toolkit: 'gmail', hasFullSchema: false },
      GMAIL_GET_PROFILE: { toolSlug: 'GMAIL_GET_PROFILE', inputSchema: { type: 'object' } },
      SLACK_OPEN_DM: { toolSlug: 'SLACK_OPEN_DM', toolkit: 'slack' },
    } });
    const lookup = vi.fn(async (slug: string) => {
      if (slug === 'GMAIL_GET_PROFILE') throw new Error('Catalog access denied');
      return { slug, toolkit: { slug: 'gmail' }, inputParameters: { type: 'object' }, tags: ['createHint'] };
    });
    client.tools = { getRawComposioToolBySlug: lookup };
    const adapter = new ComposioSessionsAdapter({ clientFactory: async () => client });
    const connectedSession = await adapter.createSession({ principalId: 'owner', toolkits: ['gmail'],
      connectedAccounts: { gmail: ['ca_selected'] } });
    const result = await connectedSession.search({ query: 'create a message' });
    expect(result).toMatchObject({ toolSchemas: {
      GMAIL_MATERIALIZE_MESSAGE: { hasFullSchema: true, inputSchema: { type: 'object' }, tags: ['createHint'] },
      GMAIL_GET_PROFILE: { inputSchema: { type: 'object' } },
    } });
    expect(lookup.mock.calls.map(([slug]) => slug)).toEqual(['GMAIL_MATERIALIZE_MESSAGE', 'GMAIL_GET_PROFILE']);
    expect(client.sessions.create).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      connectedAccounts: { gmail: ['ca_selected'] },
    }));
  });

  it('persists pending authorization with explicit connectorId', async () => {
    const adapter = new ComposioSessionsAdapter({ clientFactory: async () => client });
    const authorization = await adapter.authorize({
      principalId: 'owner',
      installationScope: stateDir,
      connectorId: 'gmail',
      toolkit: 'gmail',
      installationId: 'install-1',
      alias: 'Work',
    });
    expect(authorization.connectUrl).toBe('https://connect.example.test/gmail');
    expect(listConnectorConnections({ principalId: 'owner' })[0]).toMatchObject({
      connectorId: 'gmail',
      providerConnectionId: 'ca_pending',
      alias: 'Work',
      status: 'pending',
    });
  });

  it('discovers custom auth requirements and passes an explicit auth config to the session', async () => {
    client.toolkits!.get = vi.fn(async () => ({ composioManagedAuthSchemes: [], authConfigDetails: [{}] }));
    client.authConfigs!.list = vi.fn(async () => ({
      items: [{
        id: 'ac_twitter',
        name: 'Twitter OAuth',
        status: 'ENABLED',
        authScheme: 'OAUTH2',
        isComposioManaged: false,
        isEnabledForToolRouter: true,
      }],
    }));
    const adapter = new ComposioSessionsAdapter({ clientFactory: async () => client });

    await expect(adapter.getToolkitAuthState('Twitter')).resolves.toEqual({
      toolkit: 'twitter',
      managedAuthAvailable: false,
      requiresCustomAuthConfig: true,
      authConfigs: [expect.objectContaining({ id: 'ac_twitter', isEnabledForToolRouter: true })],
    });
    await adapter.authorize({
      principalId: 'owner',
      installationScope: stateDir,
      toolkit: 'twitter',
      authConfigId: 'ac_twitter',
    });

    expect(client.sessions.create).toHaveBeenLastCalledWith(
      expect.stringMatching(/^xopc_/),
      expect.objectContaining({
        toolkits: { enable: ['twitter'] },
        authConfigs: { twitter: 'ac_twitter' },
      }),
    );
    expect(listConnectorConnections({ principalId: 'owner' })[0]?.metadata).toMatchObject({
      authConfigId: 'ac_twitter',
    });
  });

  it('turns Tool Router missing-auth failures into an actionable connector error', async () => {
    client.sessions.create = vi.fn(async () => {
      throw new Error('The following toolkits require auth configs but none exist and cannot be auto-created: twitter.');
    });
    const adapter = new ComposioSessionsAdapter({ clientFactory: async () => client });

    await expect(adapter.authorize({
      principalId: 'owner',
      installationScope: stateDir,
      toolkit: 'twitter',
    })).rejects.toThrow('requires a custom auth config');
  });

  it('does not execute managed profile tools for unrelated historical accounts', async () => {
    client.mode = 'managed';
    vi.mocked(client.connectedAccounts.list).mockResolvedValue({ items: [
      { id: 'ca_new', toolkit: { slug: 'slack' }, status: 'ACTIVE' },
      { id: 'ca_old', toolkit: { slug: 'gmail' }, status: 'ACTIVE' },
    ] });
    upsertConnectorConnection({ id: 'composio-ca_new', connectorId: 'slack', principalId: 'owner',
      provider: 'composio', providerConnectionId: 'ca_new', status: 'pending', identity: {}, isDefault: false, metadata: { toolkit: 'slack' } });
    const adapter = new ComposioSessionsAdapter({ clientFactory: async () => client });
    const selected = await adapter.syncConnections({ principalId: 'owner', onlyConnectionIds: ['composio-ca_new'] });
    expect(selected.map(item => item.connectorId)).toEqual(['slack']);
    await adapter.syncConnections({ principalId: 'owner' });
    expect(session.execute).toHaveBeenCalledTimes(1);
    expect(session.execute).toHaveBeenCalledWith('SLACK_TEST_AUTH', {}, { account: 'ca_new' });
  });

  it('groups provider authorizations that resolve to the same account identity', async () => {
    client.connectedAccounts.list = vi.fn(async () => ({
      items: [
        {
          id: 'ca_old',
          status: 'ACTIVE',
          createdAt: '2026-08-01T00:00:00.000Z',
          toolkit: { slug: 'gmail' },
          connectionData: { emailAddress: 'owner@example.com' },
        },
        {
          id: 'ca_new',
          status: 'ACTIVE',
          createdAt: '2026-08-02T00:00:00.000Z',
          toolkit: { slug: 'gmail' },
          connectionData: { emailAddress: 'OWNER@example.com' },
        },
      ],
    }));
    const adapter = new ComposioSessionsAdapter({ clientFactory: async () => client });

    const connections = await adapter.syncConnections({ principalId: 'owner', installationScope: stateDir });

    expect(new Set(connections.map((connection) => connection.accountId)).size).toBe(1);
    expect(listConnectorAccounts({ principalId: 'owner', connectorId: 'gmail' })).toEqual([
      expect.objectContaining({
        identityKey: 'gmail:owner@example.com',
        currentConnectionId: 'composio-ca_new',
      }),
    ]);
  });

  it('recognizes an existing authorization when its account backend is missing', async () => {
    client.backendId = 'managed-backend';
    const original = upsertConnectorConnection({ id: 'old-local-id', connectorId: 'composio-gmail', provider: 'composio',
      principalId: 'owner', providerConnectionId: 'ca_existing', identity: { email: 'owner@example.test' },
      status: 'active', isDefault: false, metadata: { toolkit: 'gmail', backendId: client.backendId } });
    client.connectedAccounts.list = vi.fn(async () => ({ items: [{ id: 'ca_existing', status: 'ACTIVE', toolkit: { slug: 'gmail' }, connectionData: { email: 'owner@example.test' } }] }));
    const adapter = new ComposioSessionsAdapter({ clientFactory: async () => client });
    const result = await adapter.syncConnections({ principalId: 'owner', backendId: client.backendId });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: original.id, accountId: original.accountId });
    expect(listConnectorAccounts({ principalId: 'owner' })[0]).toMatchObject({ backendId: client.backendId });
    await expect(adapter.syncConnections({ principalId: 'owner', backendId: client.backendId })).resolves.toHaveLength(1);
  });

  it('does not execute writes before confirmation and audits both decisions', async () => {
    const connection = upsertConnectorConnection({ id: 'write-account', connectorId: 'composio-gmail', provider: 'composio',
      principalId: 'owner', providerConnectionId: 'ca_write', status: 'active', identity: {}, isDefault: false,
      metadata: { providerPrincipalId: 'provider-owner' } });
    const installation = upsertConnectorInstallation({
      id: 'install-1',
      connectorId: 'composio-gmail',
      principalId: 'owner',
      enabled: true,
      allowedAgentIds: ['main'],
      maxScope: 'write',
      confirmationPolicy: 'writes',
      selectedAccountIds: null,
    });
    const adapter = new ComposioSessionsAdapter({ clientFactory: async () => client });
    const action = {
      connectorId: 'composio-gmail',
      actionId: 'GMAIL_SEND_EMAIL',
      toolkit: 'gmail',
      scope: 'write' as const,
      curated: true,
      cachedAt: new Date().toISOString(),
    };

    await expect(adapter.executeWithPolicy({
      context: { principalId: 'owner', installationScope: stateDir },
      installation,
      action,
      agentId: 'main',
      connection,
    })).resolves.toMatchObject({ decision: 'confirmation_required' });
    expect(session.execute).not.toHaveBeenCalled();

    await expect(adapter.executeWithPolicy({
      context: { principalId: 'owner', installationScope: stateDir },
      installation,
      action,
      agentId: 'main',
      confirmed: true,
      connection,
    })).resolves.toMatchObject({ decision: 'allowed' });
    expect(session.execute).toHaveBeenCalledWith('GMAIL_SEND_EMAIL', {}, { account: 'ca_write' });
    expect(listConnectorExecutionAudit({ principalId: 'owner' }).map((row) => row.decision)).toEqual([
      'allowed',
      'confirmation_required',
    ]);
  });

  it('executes a connection with the provider identity that owns the account', async () => {
    const installation = upsertConnectorInstallation({
      id: 'install-1',
      connectorId: 'composio-gmail',
      principalId: 'owner',
      enabled: true,
      allowedAgentIds: ['main'],
      maxScope: 'read',
      confirmationPolicy: 'never',
      selectedAccountIds: null,
    });
    const connection = upsertConnectorConnection({
      id: 'gmail-work',
      installationId: installation.id,
      connectorId: installation.connectorId,
      provider: 'composio',
      principalId: 'owner',
      providerConnectionId: 'ca_work',
      identity: {},
      status: 'active',
      isDefault: true,
      metadata: { toolkit: 'gmail', providerPrincipalId: 'xopc_provider_owner' },
    });
    const adapter = new ComposioSessionsAdapter({ clientFactory: async () => client });

    await expect(adapter.executeWithPolicy({
      context: { principalId: 'owner', installationScope: stateDir },
      installation,
      connection,
      args: { verbose: true, include_payload: true },
      action: {
        connectorId: installation.connectorId,
        actionId: 'GMAIL_FETCH_EMAILS',
        toolkit: 'gmail',
        scope: 'read',
        curated: true,
        cachedAt: new Date().toISOString(),
      },
      agentId: 'main',
      confirmed: true,
    })).resolves.toMatchObject({ decision: 'allowed' });

    expect(client.sessions.create).toHaveBeenCalledWith('xopc_provider_owner', expect.any(Object));
    expect(session.execute).toHaveBeenCalledWith('GMAIL_FETCH_EMAILS', { verbose: false, include_payload: false }, { account: 'ca_work' });
  });

  it.each(['session', 'authorization', 'request'])('discards a read aborted during %s without a late audit write', async (phase) => {
    const installation = upsertConnectorInstallation({ id: 'read-install', connectorId: 'composio-gmail', principalId: 'owner',
      enabled: true, allowedAgentIds: [], maxScope: 'read', confirmationPolicy: 'never', selectedAccountIds: null });
    const connection = upsertConnectorConnection({ id: 'read-account', installationId: installation.id, connectorId: installation.connectorId,
      provider: 'composio', principalId: 'owner', providerConnectionId: 'ca_work', identity: {}, status: 'active', isDefault: true,
      metadata: { toolkit: 'gmail', providerPrincipalId: 'xopc_provider_owner' } });
    const controller = new AbortController();
    const abort = async () => { controller.abort(new Error('Gateway stopped')); return session; };
    if (phase === 'session') vi.mocked(client.sessions.create).mockImplementationOnce(abort);
    else if (phase === 'request') vi.mocked(session.execute).mockImplementationOnce(async () => { await abort(); return { successful: true }; });
    const adapter = new ComposioSessionsAdapter({ clientFactory: async () => client });
    await expect(adapter.executeWithPolicy({ signal: controller.signal, context: { principalId: 'owner' }, installation, connection,
      beforeExecute: phase === 'authorization' ? () => {
        expect(client.sessions.create).toHaveBeenCalledTimes(1);
        controller.abort(new Error('Gateway stopped'));
        controller.signal.throwIfAborted();
      } : undefined,
      action: { connectorId: installation.connectorId, toolkit: 'gmail', actionId: 'GMAIL_FETCH_MESSAGE_BY_THREAD_ID',
        scope: 'read', curated: true, cachedAt: new Date().toISOString() }, args: { user_id: 'me', thread_id: 'abc' },
    })).rejects.toThrow('Gateway stopped');
    expect(listConnectorExecutionAudit()).toEqual([]);
    if (phase !== 'request') expect(session.execute).not.toHaveBeenCalled();
  });
});
