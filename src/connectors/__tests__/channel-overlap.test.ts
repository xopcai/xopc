import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Config } from '../../config/schema.js';
import {
  buildNativeChannelCoverageResult,
  isNativeChannelConfiguredAndEnabled,
  resolveNativeChannelIdForConnector,
  suppressedComposioConnectorIdsForChannels,
} from '../channel-overlap.js';
import { connectionCandidates } from '../connection-candidates.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/index.js';
import { attachStoreComposioToConfig, makeStoreComposioDefinition } from './test-connector-fixtures.js';

describe('native channel / Composio overlap suppression', () => {
  let configWithConnectors: Config;

  beforeEach(() => {
    openXopcDatabase({ path: ':memory:' });
    configWithConnectors = attachStoreComposioToConfig({} as Config, [
      makeStoreComposioDefinition('slack', 'slack', { displayName: 'Slack' }),
      makeStoreComposioDefinition('discord', 'discord', { displayName: 'Discord' }),
      makeStoreComposioDefinition('microsoft-teams', 'microsoft_teams', { displayName: 'Microsoft Teams' }),
    ]);
  });
  afterEach(closeXopcDatabase);
  it('maps overlapping connectors to their native xopc channel ids', () => {
    expect(resolveNativeChannelIdForConnector('slack')).toBe('slack');
    expect(resolveNativeChannelIdForConnector('discord')).toBe('discord');
    expect(resolveNativeChannelIdForConnector('telegram')).toBe('telegram');
    expect(resolveNativeChannelIdForConnector('gmail')).toBeUndefined();
  });

  it('requires enabled=true and credentials before marking a native channel active', () => {
    const enabledRoot = {
      channels: {
        slack: { enabled: true, botToken: 'xoxb-test' },
        discord: { enabled: true, accounts: { main: { enabled: true, botToken: 'disc-token' } } },
      },
    } as unknown as Config;
    expect(isNativeChannelConfiguredAndEnabled(enabledRoot, 'slack')).toBe(true);
    expect(isNativeChannelConfiguredAndEnabled(enabledRoot, 'discord')).toBe(true);

    const disabledOrEmpty = {
      channels: {
        slack: { enabled: false, botToken: 'xoxb-test' },
        discord: { enabled: true },
      },
    } as unknown as Config;
    expect(isNativeChannelConfiguredAndEnabled(disabledOrEmpty, 'slack')).toBe(false);
    expect(isNativeChannelConfiguredAndEnabled(disabledOrEmpty, 'discord')).toBe(false);
  });

  it('suppresses Composio candidates when native channel is enabled or extension tools exist, unless Composio is already connected', () => {
    const config = {
      channels: {
        slack: { enabled: true, botToken: 'xoxb-test' },
      },
    } as unknown as Config;

    const suppressed = suppressedComposioConnectorIdsForChannels({
      config,
      availableExtensionNamespaces: new Set(['discord']),
    });
    expect([...suppressed].sort()).toEqual(['discord', 'slack']);

    const withExistingComposio = suppressedComposioConnectorIdsForChannels({
      config,
      activeConnectorIds: new Set(['slack']),
    });
    expect(withExistingComposio.has('slack')).toBe(false);
  });

  it('filters suppressed native channels and explicit WeChat/Telegram queries in connectionCandidates', () => {
    expect(connectionCandidates('Telegram list messages', { config: configWithConnectors })).toEqual([]);
    expect(connectionCandidates('帮我查一下微信消息', { config: configWithConnectors })).toEqual([]);
    expect(connectionCandidates('查一下电报群消息', { config: configWithConnectors })).toEqual([]);

    const suppressed = new Set(['slack', 'discord']);
    expect(connectionCandidates('read recent slack messages', { config: configWithConnectors, suppressedConnectorIds: suppressed })).toEqual([]);
    expect(connectionCandidates('discord channels', { config: configWithConnectors, suppressedConnectorIds: suppressed })).toEqual([]);

    const generic = connectionCandidates('查看群聊消息', { config: configWithConnectors, suppressedConnectorIds: suppressed }).map(c => c.candidateRef);
    expect(generic).toContain('microsoft-teams');
    expect(generic).not.toContain('slack');
    expect(generic).not.toContain('discord');

    const explicit = connectionCandidates('connect composio slack', { config: configWithConnectors, suppressedConnectorIds: suppressed }).map(c => c.candidateRef);
    expect(explicit).toContain('slack');
  });

  it('builds actionable guidance including userToken note for Slack search when userToken is absent', () => {
    const withoutUserToken = buildNativeChannelCoverageResult('slack', 'slack', {
      channels: { slack: { enabled: true, botToken: 'xoxb-test' } },
    } as unknown as Config);
    expect(withoutUserToken.status).toBe('covered_by_native_channel');
    expect(withoutUserToken.channelId).toBe('slack');
    expect(withoutUserToken.suggestedTools).toContain('slack_send_message');
    expect(withoutUserToken.instruction).toContain('channels.slack.userToken');

    const withUserToken = buildNativeChannelCoverageResult('slack', 'slack', {
      channels: { slack: { enabled: true, botToken: 'xoxb-test', userToken: 'xoxp-test' } },
    } as unknown as Config);
    expect(withUserToken.instruction).not.toContain('channels.slack.userToken');
  });
});
