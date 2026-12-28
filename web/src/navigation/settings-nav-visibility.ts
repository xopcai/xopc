import type { Tab } from '@/i18n/messages';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import type { SettingsMode } from '@/stores/ui-preferences-store';

/** Local/self-hosted settings tabs that do not apply inside hosted XOPC Cloud Cells. */
export const CLOUD_MODE_HIDDEN_SETTINGS_TABS = new Set<Tab>([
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
]);

const CLOUD_MODE_HIDDEN_SETTINGS_PATH_PREFIXES = [
  '/settings/gateway',
  '/settings/remote-access',
  '/settings/updates',
  '/settings/devices',
  '/settings/runtimes',
  '/settings/agent-browser',
  '/settings/imports',
  '/settings/mcp-server',
  '/settings/logs',
  '/settings/tracing',
  '/settings/desktop-app',
] as const;

const CLOUD_MODE_HIDDEN_APP_PATH_PREFIXES = [
  '/debug',
  '/configuration/browser',
] as const;

function matchesPathPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`),
  );
}

export function isSettingsTabBlockedByCloudMode(tab: Tab): boolean {
  return isCloudModeEnabled() && CLOUD_MODE_HIDDEN_SETTINGS_TABS.has(tab);
}

export function isSettingsPathBlockedByCloudMode(pathname: string): boolean {
  return isCloudModeEnabled() && matchesPathPrefix(pathname, CLOUD_MODE_HIDDEN_SETTINGS_PATH_PREFIXES);
}

export function isAppPathBlockedByCloudMode(pathname: string): boolean {
  return isCloudModeEnabled() && (
    matchesPathPrefix(pathname, CLOUD_MODE_HIDDEN_SETTINGS_PATH_PREFIXES)
    || matchesPathPrefix(pathname, CLOUD_MODE_HIDDEN_APP_PATH_PREFIXES)
  );
}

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
  if (isSettingsTabBlockedByCloudMode(tab)) {
    return false;
  }
  if (mode === 'advanced') {
    return true;
  }
  return !SIMPLE_MODE_HIDDEN_SETTINGS_TABS.has(tab);
}

export function isSettingsPathVisibleInMode(pathname: string, mode: SettingsMode): boolean {
  if (isSettingsPathBlockedByCloudMode(pathname)) {
    return false;
  }
  if (mode === 'advanced') {
    return true;
  }
  return !matchesPathPrefix(pathname, SIMPLE_MODE_HIDDEN_SETTINGS_PATH_PREFIXES);
}
