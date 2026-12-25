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
import { seedComposioCatalog } from './composio-catalog-fixture.js';

describe('native channel / Composio overlap suppression', () => {
  beforeEach(() => {
    openXopcDatabase({ path: ':memory:' });
    seedComposioCatalog(['slack', 'discord', 'telegram', 'microsoft_teams']);
  });
  afterEach(closeXopcDatabase);
  it('maps overlapping Composio connectors to their native xopc channel ids', () => {
    expect(resolveNativeChannelIdForConnector('composio-slack')).toBe('slack');
    expect(resolveNativeChannelIdForConnector('composio-discord')).toBe('discord');
    expect(resolveNativeChannelIdForConnector('composio-telegram')).toBe('telegram');
    expect(resolveNativeChannelIdForConnector('composio-gmail')).toBeUndefined();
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
    expect([...suppressed].sort()).toEqual(['composio-discord', 'composio-slack']);

    const withExistingComposio = suppressedComposioConnectorIdsForChannels({
      config,
      activeConnectorIds: new Set(['composio-slack']),
    });
    expect(withExistingComposio.has('composio-slack')).toBe(false);
  });

  it('filters preferred=false (Telegram), suppressed native channels, and explicit WeChat/Telegram queries in connectionCandidates', () => {
    expect(connectionCandidates('Telegram list messages')).toEqual([]);
    expect(connectionCandidates('帮我查一下微信消息')).toEqual([]);
    expect(connectionCandidates('查一下电报群消息')).toEqual([]);

    const suppressed = new Set(['composio-slack', 'composio-discord']);
    expect(connectionCandidates('read recent slack messages', { suppressedConnectorIds: suppressed })).toEqual([]);
    expect(connectionCandidates('discord channels', { suppressedConnectorIds: suppressed })).toEqual([]);

    // Generic messaging query still returns non-suppressed messaging options (e.g. Microsoft Teams), not suppressed Slack/Discord
    const generic = connectionCandidates('查看群聊消息', { suppressedConnectorIds: suppressed }).map(c => c.candidateRef);
    expect(generic).not.toContain('composio-slack');
    expect(generic).not.toContain('composio-discord');

    // Explicitly mentioning "composio" overrides suppression
    const explicit = connectionCandidates('connect composio slack', { suppressedConnectorIds: suppressed }).map(c => c.candidateRef);
    expect(explicit).toContain('composio-slack');
  });

  it('builds actionable guidance including userToken note for Slack search when userToken is absent', () => {
    const withoutUserToken = buildNativeChannelCoverageResult('slack', 'composio-slack', {
      channels: { slack: { enabled: true, botToken: 'xoxb-test' } },
    } as unknown as Config);
    expect(withoutUserToken.status).toBe('covered_by_native_channel');
    expect(withoutUserToken.channelId).toBe('slack');
    expect(withoutUserToken.suggestedTools).toContain('slack_send_message');
    expect(withoutUserToken.instruction).toContain('channels.slack.userToken');

    const withUserToken = buildNativeChannelCoverageResult('slack', 'composio-slack', {
      channels: { slack: { enabled: true, botToken: 'xoxb-test', userToken: 'xoxp-test' } },
    } as unknown as Config);
    expect(withUserToken.instruction).not.toContain('channels.slack.userToken');
  });
});
