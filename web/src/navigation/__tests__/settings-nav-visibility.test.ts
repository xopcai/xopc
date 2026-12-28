// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { buildRouteSeeds } from '@/features/search/global-command-palette/routes-provider';
import { buildSettingsFieldHits } from '@/features/search/global-command-palette/settings-fields-provider';
import { getVisibleProviderPresetOptions } from '@/features/settings/models-hub/models-settings-lib';
import { buildSetupStatusSnapshot } from '@/features/settings/setup-checklist/setup-checklist-state';
import {
  isGatewaySettingsTabVisibleInMode,
} from '@/navigation/settings-field-visibility';
import {
  isAppPathBlockedByCloudMode,
  isSettingsPathBlockedByCloudMode,
  isSettingsPathVisibleInMode,
  isSettingsTabVisibleInMode,
} from '@/navigation/settings-nav-visibility';

describe('settings-nav-visibility', () => {
  afterEach(() => {
    delete window.__XOPC_CLOUD_MODE__;
  });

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

  it('hides local/self-hosted tabs and diagnostics in cloud mode while keeping security/notifications reachable', () => {
    window.__XOPC_CLOUD_MODE__ = true;

    expect(isSettingsTabVisibleInMode('settingsSystem', 'simple')).toBe(true);
    expect(isSettingsTabVisibleInMode('settingsSystem', 'advanced')).toBe(true);
    expect(isSettingsPathBlockedByCloudMode('/settings/system')).toBe(false);

    for (const tab of [
      'settingsGateway',
      'settingsTunnel',
      'settingsUpdates',
      'settingsDevices',
      'settingsRuntimes',
      'settingsAgentBrowser',
      'settingsImports',
      'settingsMcpServer',
      'logs',
      'tracing',
    ] as const) {
      expect(isSettingsTabVisibleInMode(tab, 'advanced'), `${tab} should be hidden in cloud mode`).toBe(false);
    }

    expect(isAppPathBlockedByCloudMode('/debug')).toBe(true);
    expect(isAppPathBlockedByCloudMode('/configuration/browser/setup-1')).toBe(true);
    expect(isAppPathBlockedByCloudMode('/settings/runtimes')).toBe(true);
    expect(isAppPathBlockedByCloudMode('/settings/overview')).toBe(false);

    const routeIds = buildRouteSeeds('en').map((seed) => seed.id);
    expect(routeIds).not.toContain('route:agents:external');
    expect(routeIds).not.toContain('route:debug-workbench');
    expect(routeIds).not.toContain('route:logs');

    const fieldHitIds = buildSettingsFieldHits('en', () => {}, () => {}, 'Settings').map((hit) => hit.id);
    expect(fieldHitIds).not.toContain('field:updates:channel');
    expect(fieldHitIds).not.toContain('field:tunnel:enabled');
    expect(fieldHitIds).not.toContain('field:gateway:port');
    expect(fieldHitIds).not.toContain('field:agent:browser');

    const presetKeys = getVisibleProviderPresetOptions().map((option) => option.key);
    expect(presetKeys).not.toContain('ollama');
    expect(presetKeys).not.toContain('lmstudio');

    const snapshot = buildSetupStatusSnapshot({
      isCloudMode: true,
      hasToken: true,
      realtimeConnected: true,
      config: {},
      skillCount: 0,
      doctorChecks: [
        { id: 'gateway-service', label: 'Gateway service', status: 'warn', message: 'Not installed', hints: [], fixed: false },
        { id: 'version-check', label: 'Version', status: 'warn', message: 'Update available', hints: [], fixed: false },
        { id: 'tool-runtimes', label: 'Tool runtimes', status: 'warn', message: 'Missing uv', hints: [], fixed: false },
        { id: 'security-audit', label: 'Security audit', status: 'warn', message: 'Audit', hints: [], fixed: false },
      ],
      labels: {
        gatewayOnline: 'Online',
        gatewayOffline: 'Offline',
        providersConfigured: (c) => `${c}`,
        providersMetaReady: (c, t) => `${c}/${t}`,
        providersMissing: 'Missing',
        modelConfigured: (m) => m,
        modelMissing: 'Missing',
        channelConfigured: 'Configured',
        channelMissing: 'Missing',
        skillsConfigured: (c) => `${c}`,
        skillsMissing: 'Missing',
        readyToChat: 'Ready',
      },
    });
    expect(snapshot.issues).toEqual([]);
    expect(snapshot.readiness.find((item) => item.id === 'gateway')?.path).toBeUndefined();
  });
});
