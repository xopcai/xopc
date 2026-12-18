import type { Tab } from '@/i18n/messages';
import type { SettingsMode } from '@/stores/settings-mode-store';

/** Settings rail tabs hidden when `mode === 'simple'`. */
export const SIMPLE_MODE_HIDDEN_SETTINGS_TABS = new Set<Tab>([
  'settingsGateway',
  'settingsDevices',
  'settingsTunnel',
  'settingsMcpServer',
  'settingsAgentDefaults',
  'settingsAgentBrowser',
  'settingsDesktopApp',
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
  '/settings/desktop-app',
  '/settings/runtimes',
  '/settings/usage',
  '/settings/logs',
  '/settings/tracing',
] as const;

export function isSettingsTabVisibleInMode(tab: Tab, mode: SettingsMode): boolean {
  if (mode === 'advanced') {
    return true;
  }
  return !SIMPLE_MODE_HIDDEN_SETTINGS_TABS.has(tab);
}

export function isSettingsPathVisibleInMode(pathname: string, mode: SettingsMode): boolean {
  if (mode === 'advanced') {
    return true;
  }
  return !SIMPLE_MODE_HIDDEN_SETTINGS_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`),
  );
}
