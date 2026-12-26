import type { Tab } from '@/i18n/messages';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import type { SettingsMode } from '@/stores/settings-mode-store';

/** Local/self-hosted settings tabs that do not apply inside hosted XOPC Cloud Cells. */
export const CLOUD_MODE_HIDDEN_SETTINGS_TABS = new Set<Tab>([
  'settingsGateway',
  'settingsTunnel',
  'settingsUpdates',
  'settingsSystem',
  'settingsDevices',
]);

const CLOUD_MODE_HIDDEN_SETTINGS_PATH_PREFIXES = [
  '/settings/gateway',
  '/settings/remote-access',
  '/settings/updates',
  '/settings/system',
  '/settings/devices',
] as const;

/** Settings rail tabs hidden when `mode === 'simple'`. */
export const SIMPLE_MODE_HIDDEN_SETTINGS_TABS = new Set<Tab>([
  'settingsGateway',
  'settingsDevices',
  'settingsTunnel',
  'settingsMcpServer',
  'settingsAgentDefaults',
  'settingsAgentBrowser',
  'settingsRuntimes',
  'usage',
  'logs',
  'tracing',
]);

const SIMPLE_MODE_HIDDEN_SETTINGS_PATH_PREFIXES = [
  '/settings/gateway',
  '/settings/devices',
  '/settings/remote-access',
  '/settings/mcp-server',
  '/settings/agent-defaults',
  '/settings/agent-browser',
  '/settings/runtimes',
  '/settings/usage',
  '/settings/logs',
  '/settings/tracing',
] as const;

export function isSettingsTabVisibleInMode(tab: Tab, mode: SettingsMode): boolean {
  if (isCloudModeEnabled() && CLOUD_MODE_HIDDEN_SETTINGS_TABS.has(tab)) {
    return false;
  }
  if (mode === 'advanced') {
    return true;
  }
  return !SIMPLE_MODE_HIDDEN_SETTINGS_TABS.has(tab);
}

export function isSettingsPathVisibleInMode(pathname: string, mode: SettingsMode): boolean {
  if (
    isCloudModeEnabled()
    && CLOUD_MODE_HIDDEN_SETTINGS_PATH_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`),
    )
  ) {
    return false;
  }
  if (mode === 'advanced') {
    return true;
  }
  return !SIMPLE_MODE_HIDDEN_SETTINGS_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`),
  );
}
