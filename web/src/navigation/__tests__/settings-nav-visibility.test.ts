// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import {
  isGatewaySettingsTabVisibleInMode,
} from '@/navigation/settings-field-visibility';
import {
  isSettingsPathVisibleInMode,
  isSettingsTabVisibleInMode,
} from '@/navigation/settings-nav-visibility';

describe('settings-nav-visibility', () => {
  it('hides power-user tabs in simple mode', () => {
    expect(isSettingsTabVisibleInMode('settingsOverview', 'simple')).toBe(true);
    expect(isSettingsTabVisibleInMode('settingsModels', 'simple')).toBe(true);
    expect(isSettingsTabVisibleInMode('settingsSearch', 'simple')).toBe(true);
    expect(isSettingsTabVisibleInMode('settingsShares', 'simple')).toBe(true);
    expect(isSettingsTabVisibleInMode('settingsUpdates', 'simple')).toBe(true);
    expect(isSettingsTabVisibleInMode('settingsTunnel', 'simple')).toBe(false);
    expect(isSettingsTabVisibleInMode('settingsDevices', 'simple')).toBe(false);
    expect(isSettingsTabVisibleInMode('settingsGateway', 'simple')).toBe(false);
    expect(isSettingsTabVisibleInMode('settingsMcpServer', 'simple')).toBe(false);
    expect(isSettingsTabVisibleInMode('settingsAgentDefaults', 'simple')).toBe(false);
    expect(isSettingsTabVisibleInMode('usage', 'simple')).toBe(false);
    expect(isSettingsTabVisibleInMode('logs', 'simple')).toBe(false);
    expect(isSettingsTabVisibleInMode('tracing', 'simple')).toBe(false);
    expect(isSettingsTabVisibleInMode('settingsRuntimes', 'simple')).toBe(false);
    expect(isSettingsTabVisibleInMode('settingsGateway', 'advanced')).toBe(true);
    expect(isSettingsTabVisibleInMode('settingsMcpServer', 'advanced')).toBe(true);
  });

  it('blocks advanced settings paths in simple mode', () => {
    expect(isSettingsPathVisibleInMode('/settings/overview', 'simple')).toBe(true);
    expect(isSettingsPathVisibleInMode('/settings/shares', 'simple')).toBe(true);
    expect(isSettingsPathVisibleInMode('/settings/ext/foo', 'simple')).toBe(true);
    expect(isSettingsPathVisibleInMode('/settings/remote-access', 'simple')).toBe(false);
    expect(isSettingsPathVisibleInMode('/settings/gateway', 'simple')).toBe(false);
    expect(isSettingsPathVisibleInMode('/settings/devices', 'simple')).toBe(false);
    expect(isSettingsPathVisibleInMode('/settings/devices', 'advanced')).toBe(true);
    expect(isSettingsPathVisibleInMode('/settings/mcp-server', 'simple')).toBe(false);
    expect(isSettingsPathVisibleInMode('/settings/logs', 'advanced')).toBe(true);
    expect(isSettingsPathVisibleInMode('/settings/runtimes', 'simple')).toBe(false);
    expect(isSettingsPathVisibleInMode('/settings/tracing', 'simple')).toBe(false);
    expect(isSettingsPathVisibleInMode('/settings/tracing-more', 'simple')).toBe(true);
    expect(isSettingsPathVisibleInMode('/settings/runtimes', 'advanced')).toBe(true);
  });

  it('keeps both core gateway tabs visible in simple mode', () => {
    expect(isGatewaySettingsTabVisibleInMode('network', 'simple')).toBe(true);
    expect(isGatewaySettingsTabVisibleInMode('security', 'simple')).toBe(true);
    expect(isGatewaySettingsTabVisibleInMode('network', 'advanced')).toBe(true);
    expect(isGatewaySettingsTabVisibleInMode('security', 'advanced')).toBe(true);
  });
});
