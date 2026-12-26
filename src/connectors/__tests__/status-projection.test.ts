import { describe, expect, it } from 'vitest';

import { projectConnectorInstances } from '../status-projection.js';
import type { ConnectorAccount, ConnectorConnection, ConnectorInstance } from '../types.js';

function makeCliInstance(overrides: Partial<ConnectorInstance> = {}): ConnectorInstance {
  return {
    instanceId: 'dingtalk',
    connectorId: 'dingtalk',
    displayName: 'DingTalk',
    source: 'store',
    kind: 'cli',
    enabled: true,
    status: 'installed',
    connectionStatus: 'disconnected',
    authStatus: 'missing',
    materialized: { type: 'cli', adapterId: 'dingtalk', adapterVersion: '1.0.0', binaryVersion: '1.0.0' },
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeComposioInstance(overrides: Partial<ConnectorInstance> = {}): ConnectorInstance {
  return {
    instanceId: 'composio-gmail',
    connectorId: 'composio-gmail',
    displayName: 'Gmail',
    source: 'registry',
    kind: 'composio',
    enabled: true,
    status: 'installed',
    connectionStatus: 'disconnected',
    authStatus: 'missing',
    materialized: { type: 'composio', role: 'toolkit', toolkit: 'gmail' },
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('projectConnectorInstances', () => {
  it('projects active CLI accounts onto CLI instances and marks disconnected otherwise', () => {
    const cliConnected = makeCliInstance({ instanceId: 'dingtalk-1', connectorId: 'dingtalk' });
    const cliDisconnected = makeCliInstance({ instanceId: 'feishu-1', connectorId: 'feishu' });
    const accounts: ConnectorAccount[] = [
      {
        id: 'acc-1',
        connectorId: 'dingtalk',
        principalId: 'local-owner',
        identity: {},
        currentConnectionId: 'conn-cli-1',
        enabled: true,
        allowedAgentIds: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'acc-2',
        connectorId: 'feishu',
        principalId: 'local-owner',
        identity: {},
        currentConnectionId: 'conn-cli-2',
        enabled: false,
        allowedAgentIds: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    const connections: ConnectorConnection[] = [
      {
        id: 'conn-cli-1',
        connectorId: 'dingtalk',
        principalId: 'local-owner',
        provider: 'cli',
        providerConnectionId: 'ctx-1',
        accountId: 'acc-1',
        status: 'active',
        identity: {},
        metadata: { runtimeInstanceId: 'dingtalk-1' },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'conn-cli-2',
        connectorId: 'feishu',
        principalId: 'local-owner',
        provider: 'cli',
        providerConnectionId: 'ctx-2',
        accountId: 'acc-2',
        status: 'active',
        identity: {},
        metadata: { runtimeInstanceId: 'feishu-1' },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    const projected = projectConnectorInstances([cliConnected, cliDisconnected], connections, accounts);
    expect(projected[0]).toMatchObject({ status: 'connected', authStatus: 'connected', connectionStatus: 'connected' });
    expect(projected[1]).toMatchObject({ status: 'installed', authStatus: 'missing', connectionStatus: 'disconnected' });
  });

  it('projects Composio toolkit instances alongside CLI instances in a single pass', () => {
    const composio = makeComposioInstance();
    const connections: ConnectorConnection[] = [
      {
        id: 'conn-comp-1',
        connectorId: 'composio-gmail',
        principalId: 'local-owner',
        provider: 'composio',
        providerConnectionId: 'ca_123',
        status: 'active',
        identity: {},
        metadata: {},
        connectedAt: '2026-01-02T00:00:00.000Z',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
      },
    ];

    const projected = projectConnectorInstances([composio], connections, []);
    expect(projected[0]).toMatchObject({
      status: 'connected',
      connectionStatus: 'connected',
      authStatus: 'connected',
      lastConnectedAt: '2026-01-02T00:00:00.000Z',
    });
  });
});
