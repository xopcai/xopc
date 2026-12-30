// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { buildRouteSeeds } from '@/features/search/global-command-palette/routes-provider';
import { buildSettingsFieldHits } from '@/features/search/global-command-palette/settings-fields-provider';
import { getVisibleProviderPresetOptions } from '@/features/settings/models-hub/models-settings-lib';
import { buildSetupStatusSnapshot } from '@/features/settings/setup-checklist/setup-checklist-state';
import {
  isAppPathBlockedByCloudMode,
  isSettingsPathBlockedByCloudMode,
  isSettingsTabBlockedByCloudMode,
} from '@/navigation/settings-nav-visibility';

describe('settings-nav-visibility', () => {
  afterEach(() => {
    delete window.__XOPC_CLOUD_MODE__;
  });

  it('keeps all settings tabs and paths visible outside cloud mode', () => {
    expect(isSettingsTabBlockedByCloudMode('settingsOverview')).toBe(false);
    expect(isSettingsTabBlockedByCloudMode('settingsGateway')).toBe(false);
    expect(isSettingsTabBlockedByCloudMode('settingsMcpServer')).toBe(false);
    expect(isSettingsTabBlockedByCloudMode('settingsTunnel')).toBe(false);
    expect(isSettingsTabBlockedByCloudMode('settingsDevices')).toBe(false);
    expect(isSettingsTabBlockedByCloudMode('settingsAgentDefaults')).toBe(false);
    expect(isSettingsTabBlockedByCloudMode('usage')).toBe(false);
    expect(isSettingsTabBlockedByCloudMode('logs')).toBe(false);
    expect(isSettingsTabBlockedByCloudMode('tracing')).toBe(false);
    expect(isSettingsTabBlockedByCloudMode('settingsRuntimes')).toBe(false);
    expect(isSettingsPathBlockedByCloudMode('/settings/gateway')).toBe(false);
    expect(isSettingsPathBlockedByCloudMode('/settings/remote-access')).toBe(false);
    expect(isSettingsPathBlockedByCloudMode('/settings/runtimes')).toBe(false);
  });

  it('hides local/self-hosted tabs and diagnostics in cloud mode while keeping security/notifications reachable', () => {
    window.__XOPC_CLOUD_MODE__ = true;

    expect(isSettingsTabBlockedByCloudMode('settingsSystem')).toBe(false);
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
      expect(isSettingsTabBlockedByCloudMode(tab), `${tab} should be hidden in cloud mode`).toBe(true);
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
