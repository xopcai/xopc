import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { openXopcDatabase, closeXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import type { CredentialResolver } from '../../auth/credentials.js';
import type { Config } from '../../config/schema.js';
import { getConnectorDefinition, listConnectorCatalog, listLocalConnectors } from '../catalog.js';
import { BUILTIN_CONNECTORS } from '../builtin-catalog.js';
import { installConnector, installConnectorDefinition, uninstallConnector, updateConnectorConfig } from '../install.js';
import { makeStoreComposioDefinition } from './test-connector-fixtures.js';
import { setConnectorEnabled } from '../lifecycle.js';
import { listConnectorInstances } from '../instances.js';
import {
  canUseComposioAction,
  getConfiguredComposioAuthConfigs,
  getComposioToolkitScope,
  inspectComposioConnectorHealth,
  setComposioToolkitScope,
} from '../composio.js';

beforeEach(() => {
  resetXopcDatabaseSingletonForTest();
  openXopcDatabase({ path: ':memory:' });
  seedTestAgentCatalog();
});
afterEach(() => {
  closeXopcDatabase(); resetXopcDatabaseSingletonForTest();
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete process.env.XOPC_COMPOSIO_API_KEY;
  delete process.env.COMPOSIO_API_KEY;
});

describe('connectors catalog', () => {
  it('exposes only local built-ins in the local catalog without secret values', () => {
    const ids = listConnectorCatalog().map((connector) => connector.id);

    expect(listLocalConnectors().map(item => item.id)).toEqual(['filesystem', 'local-files']);
    expect(ids).toEqual(['filesystem', 'local-files']);
    expect(JSON.stringify(listConnectorCatalog())).not.toContain('ghp_');
  });

  it('resolves an installed Store Composio definition from its saved snapshot in config', () => {
    const definition = makeStoreComposioDefinition('gmail', 'gmail', { displayName: 'Gmail' });
    const config = { connectors: { instances: { gmail: {
      runtime: definition.runtime,
      xopcConnector: { managed: true, connectorId: definition.id, definition },
    } } } } as Config;

    expect(getConnectorDefinition('gmail')).toBeUndefined();
    expect(getConnectorDefinition('gmail', config)).toEqual(definition);
    expect(listConnectorCatalog(config).map(item => item.id)).toContain('gmail');
  });

  it('ships a local logo for every core built-in connector', () => {
    for (const connector of BUILTIN_CONNECTORS) {
      expect(connector.branding).toMatchObject({
        logoUrl: `/connector-icons/${connector.id}.svg`,
        source: 'builtin',
      });
      const logoPath = resolve(process.cwd(), 'web/public', connector.branding!.logoUrl!.slice(1));
      expect(existsSync(logoPath), `missing logo asset for ${connector.id}: ${logoPath}`).toBe(true);
    }
  });
});

describe('connector install and instances', () => {
  it('installs, lists, and uninstalls managed connectors', async () => {
    const config = { mcp: { servers: {} } } as Config;

    const instance = await installConnector(config, 'filesystem', { config: { rootPath: '/tmp/files' } });

    expect(instance).toMatchObject({
      instanceId: 'filesystem',
      connectorId: 'filesystem',
      materialized: { type: 'mcp', serverId: 'filesystem' },
    });
    expect(listConnectorInstances(config)).toHaveLength(1);
    expect(config.mcp?.servers?.filesystem).toMatchObject({
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp/files'],
      xopcConnector: { managed: true, connectorId: 'filesystem' },
    });

    const disabled = setConnectorEnabled(config, 'filesystem', false);
    expect(disabled.enabled).toBe(false);
    expect(disabled.status).toBe('disabled');
    expect(config.mcp?.servers?.filesystem?.xopcConnector?.enabled).toBe(false);

    const removed = uninstallConnector(config, 'filesystem');

    expect(removed.connectorId).toBe('filesystem');
    expect(config.mcp?.servers?.filesystem).toBeUndefined();
  });

  it('updates config-only MCP connectors without reinstalling secrets', async () => {
    const config = { mcp: { servers: {} } } as Config;

    await installConnector(config, 'filesystem', { config: { rootPath: '/tmp/one' } });
    const updated = updateConnectorConfig(config, 'filesystem', { config: { rootPath: '/tmp/two' } });

    expect(updated.config).toEqual({ rootPath: '/tmp/two' });
    expect(config.mcp?.servers?.filesystem).toMatchObject({
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp/two'],
      xopcConnector: {
        managed: true,
        connectorId: 'filesystem',
        config: { rootPath: '/tmp/two' },
      },
    });
  });

  it('keeps an immutable Store definition snapshot for restart-safe lifecycle operations', async () => {
    const config = { mcp: { servers: {} } } as Config;
    const definition = {
      id: 'store-demo',
      version: '1.2.3',
      displayName: 'Store Demo',
      description: 'Store connector snapshot test.',
      category: 'docs',
      kind: 'mcp',
      source: 'store',
      capabilities: ['tools', 'runtime.mcp.streamableHttp'],
      auth: { mode: 'none' },
      setup: {},
      runtime: {
        type: 'mcp',
        serverId: 'store_demo',
        serverTemplate: { url: 'https://mcp.example.com/mcp', type: 'http' },
      },
    } as const;

    await installConnectorDefinition(config, definition, {});
    expect(config.mcp?.servers?.store_demo?.xopcConnector?.definition).toEqual(definition);
    expect(uninstallConnector(config, 'store_demo')).toMatchObject({ connectorId: 'store-demo' });
    expect(config.mcp?.servers?.store_demo).toBeUndefined();
  });

  it('installs and updates the native local-files memory source', async () => {
    const config = {} as Config;

    const installed = await installConnector(config, 'local-files', { config: { rootPath: '/tmp/notes' } });
    expect(installed).toMatchObject({
      connectorId: 'local-files',
      config: { rootPath: '/tmp/notes' },
      materialized: { type: 'memorySource' },
    });

    const updated = updateConnectorConfig(config, 'local-files', { config: { rootPath: '/tmp/vault' } });
    expect(updated.config).toEqual({ rootPath: '/tmp/vault' });
  });

  it('blocks unmanaged MCP server conflicts without listing them as connectors', async () => {
    const config = {
      mcp: {
        servers: {
          filesystem: { command: 'node', args: ['manual-filesystem.js'] },
        },
      },
    } as Config;

    await expect(installConnector(config, 'filesystem', { config: { rootPath: '/tmp/files' } })).rejects.toThrow(/not managed by Connectors/);
    expect(() => uninstallConnector(config, 'filesystem')).toThrow(/not managed by Connectors/);
    expect(listConnectorInstances(config)).toEqual([]);
  });

  it('does not expose the retired credential connector in the application catalog', () => {
    expect(listConnectorCatalog().some(item => item.id === 'composio-api-key')).toBe(false);
  });

  it('installs a Store Composio connector instance with scoped action gates', async () => {
    const config = {} as Config;
    const resolver = { resolveApiKey: vi.fn().mockResolvedValue('composio_test') } as unknown as CredentialResolver;
    const gmail = makeStoreComposioDefinition('gmail', 'gmail', { displayName: 'Gmail' });

    const instance = await installConnectorDefinition(config, gmail, {
      config: { authConfigId: 'ac_gmail' },
    }, resolver);

    expect(instance).toMatchObject({
      instanceId: 'gmail',
      connectorId: 'gmail',
      materialized: { type: 'composio', id: 'gmail', toolkit: 'gmail', role: 'toolkit' },
    });
    expect(config.connectors?.instances?.gmail).toMatchObject({
      runtime: { type: 'composio', toolkit: 'gmail', role: 'toolkit' },
      scope: 'read',
      xopcConnector: {
        managed: true,
        connectorId: 'gmail',
        config: { authConfigId: 'ac_gmail' },
      },
    });
    expect(instance.config).toEqual({ authConfigId: 'ac_gmail' });
    expect(getConfiguredComposioAuthConfigs(config, ['gmail'])).toEqual({ gmail: 'ac_gmail' });
    const updated = updateConnectorConfig(config, instance.instanceId, {
      config: { authConfigId: 'ac_gmail_next' },
    });
    expect(updated.config).toEqual({ authConfigId: 'ac_gmail_next' });
    expect(getConfiguredComposioAuthConfigs(config, ['gmail'])).toEqual({ gmail: 'ac_gmail_next' });
    expect(getComposioToolkitScope(config, 'gmail')).toBe('read');
    expect(canUseComposioAction(config, 'GMAIL_FETCH_EMAILS').ok).toBe(true);
    expect(canUseComposioAction(config, 'GMAIL_SEND_EMAIL').ok).toBe(false);
    setComposioToolkitScope(config, 'gmail', 'write');
    expect(canUseComposioAction(config, 'GMAIL_SEND_EMAIL').ok).toBe(true);
  });

  it('requires the Composio credential before installing a SaaS toolkit', async () => {
    const config = {} as Config;
    const resolver = { resolveApiKey: vi.fn().mockResolvedValue(null) } as unknown as CredentialResolver;
    const gmail = makeStoreComposioDefinition('gmail', 'gmail', { displayName: 'Gmail' });

    await expect(installConnectorDefinition(config, gmail, {}, resolver))
      .rejects.toThrow('Open connection service settings');
    expect(config.connectors?.instances).toBeUndefined();
  });

  it('installs a SaaS toolkit through managed Composio when XOPC Cloud is signed in', async () => {
    const config = {} as Config;
    const resolver = {
      resolveApiKey: vi.fn(async (provider: string) => provider === 'xopc-cloud' ? 'cloud-token' : null),
    } as unknown as CredentialResolver;
    const gmail = makeStoreComposioDefinition('gmail', 'gmail', { displayName: 'Gmail' });

    await expect(installConnectorDefinition(config, gmail, {}, resolver)).resolves.toMatchObject({
      connectorId: 'gmail',
      materialized: { type: 'composio', toolkit: 'gmail', role: 'toolkit' },
    });
    expect(resolver.resolveApiKey).toHaveBeenCalledWith('connector-composio-api-key');
    expect(resolver.resolveApiKey).toHaveBeenCalledWith('xopc-cloud');
  });

  it('rejects installing an unknown connector id', async () => {
    const config = {} as Config;
    const resolver = { saveApiKey: vi.fn() } as unknown as CredentialResolver;

    await expect(installConnector(config, 'composio-api-key', {}, resolver))
      .rejects.toThrow('Unknown connector');
    expect(config.connectors?.instances).toBeUndefined();
  });

  it('classifies a missing Composio credential in connector health', async () => {
    const resolver = { resolveApiKey: vi.fn().mockResolvedValue(null) } as unknown as CredentialResolver;

    await expect(inspectComposioConnectorHealth('slack', resolver)).resolves.toMatchObject({
      status: 'degraded',
      recovery: 'retry',
      errorCode: 'missing_credential',
    });
  });

  it('installs GitHub through Store Composio and enforces scoped actions', async () => {
    const config = {} as Config;
    const resolver = { resolveApiKey: vi.fn().mockResolvedValue('composio-key') } as unknown as CredentialResolver;
    const github = makeStoreComposioDefinition('github', 'github', { displayName: 'GitHub' });

    await expect(installConnectorDefinition(config, github, {}, resolver)).resolves.toMatchObject({
      connectorId: 'github',
      materialized: { type: 'composio', toolkit: 'github', role: 'toolkit' },
    });
    expect(config.connectors?.instances?.github).toMatchObject({
      scope: 'read',
      runtime: { type: 'composio', toolkit: 'github', role: 'toolkit' },
    });
    expect(canUseComposioAction(config, 'GITHUB_GET_AN_ISSUE').ok).toBe(true);
    expect(canUseComposioAction(config, 'GITHUB_CREATE_AN_ISSUE').ok).toBe(false);
    setComposioToolkitScope(config, 'github', 'admin');
    expect(canUseComposioAction(config, 'GITHUB_DELETE_A_REPOSITORY').ok).toBe(true);
    expect(canUseComposioAction(config, 'GITHUB_LIST_WORKFLOWS')).toMatchObject({
      ok: true,
      scope: 'read',
    });
  });

});
