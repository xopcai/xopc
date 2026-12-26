import { revalidateGatewayConfig } from '@/features/gateway/gateway-config-swr';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export type BrowserDriverKindSetting =
  | 'managed_chrome'
  | 'chrome_attach'
  | 'extension'
  | 'electron'
  | 'playwright'
  | 'cdp';

export type ManagedChromeChannelSetting =
  | 'auto'
  | 'chrome'
  | 'chrome-for-testing'
  | 'edge'
  | 'brave'
  | 'chromium';

export type ChromeAttachChannelSetting = 'auto' | 'chrome' | 'edge' | 'brave' | 'chromium';

export interface BrowserSettingsState {
  enabled: boolean;
  driverKind: BrowserDriverKindSetting;
  windowMode: 'headed' | 'headless';
  startMinimized: boolean;
  chromeChannel: ManagedChromeChannelSetting;
  attachChannel: ChromeAttachChannelSetting;
  attachUserDataDir: string;
  attachPort: string;
  headless: boolean;
  executablePath: string;
  profileStorage: 'existing' | 'temporary' | 'named';
  profileName: string;
  cdpEndpoint: string;
  maxNodes: number;
  maxCharacters: number;
  visualFallback: boolean;
  actionTimeoutMs: number;
  sessionTimeoutMs: number;
  allowedPrivateHosts: string;
  crossDomainNavigation: 'allow' | 'ask' | 'deny';
  uploads: 'allow' | 'ask' | 'deny';
  consequentialActions: 'allow' | 'ask' | 'deny';
}

const defaults: BrowserSettingsState = {
  enabled: true,
  driverKind: 'managed_chrome',
  windowMode: 'headed',
  startMinimized: true,
  chromeChannel: 'auto',
  attachChannel: 'auto',
  attachUserDataDir: '',
  attachPort: '',
  headless: true,
  executablePath: '',
  profileStorage: 'existing',
  profileName: '',
  cdpEndpoint: 'http://127.0.0.1:9222',
  maxNodes: 180,
  maxCharacters: 12_000,
  visualFallback: true,
  actionTimeoutMs: 30_000,
  sessionTimeoutMs: 900_000,
  allowedPrivateHosts: '',
  crossDomainNavigation: 'allow',
  uploads: 'ask',
  consequentialActions: 'ask',
};

const VALID_DRIVER_KINDS = new Set<BrowserDriverKindSetting>([
  'managed_chrome',
  'chrome_attach',
  'extension',
  'electron',
  'playwright',
  'cdp',
]);

const VALID_CHROME_CHANNELS = new Set<ManagedChromeChannelSetting>([
  'auto',
  'chrome',
  'chrome-for-testing',
  'edge',
  'brave',
  'chromium',
]);

const VALID_ATTACH_CHANNELS = new Set<ChromeAttachChannelSetting>([
  'auto',
  'chrome',
  'edge',
  'brave',
  'chromium',
]);

export function parseBrowserSettings(config: unknown): BrowserSettingsState {
  const root = record(config);
  const browser = record(root.browser);
  const driver = record(browser.driver);
  const profile = record(browser.profile);
  const observation = record(browser.observation);
  const limits = record(browser.limits);
  const security = record(browser.security);
  const kind = typeof driver.kind === 'string' && VALID_DRIVER_KINDS.has(driver.kind as BrowserDriverKindSetting)
    ? driver.kind as BrowserDriverKindSetting
    : defaults.driverKind;
  const rawChannel = typeof driver.channel === 'string' ? driver.channel : '';
  return {
    ...defaults,
    enabled: browser.enabled !== false,
    driverKind: kind,
    windowMode: driver.windowMode === 'headless' ? 'headless' : 'headed',
    startMinimized: driver.startMinimized !== false,
    chromeChannel: VALID_CHROME_CHANNELS.has(rawChannel as ManagedChromeChannelSetting)
      ? rawChannel as ManagedChromeChannelSetting
      : defaults.chromeChannel,
    attachChannel: VALID_ATTACH_CHANNELS.has(rawChannel as ChromeAttachChannelSetting)
      ? rawChannel as ChromeAttachChannelSetting
      : defaults.attachChannel,
    attachUserDataDir: stringValue(driver.userDataDir, ''),
    attachPort: typeof driver.port === 'number' && Number.isInteger(driver.port) ? String(driver.port) : '',
    headless: driver.headless !== false,
    executablePath: stringValue(driver.executablePath, ''),
    profileStorage: profile.storage === 'temporary' || profile.storage === 'named' ? profile.storage : 'existing',
    profileName: profile.name === 'ephemeral' ? '' : stringValue(profile.name, ''),
    cdpEndpoint: stringValue(driver.endpoint, defaults.cdpEndpoint),
    maxNodes: numberValue(observation.maxNodes, defaults.maxNodes),
    maxCharacters: numberValue(observation.maxCharacters, defaults.maxCharacters),
    visualFallback: observation.visualFallback !== false,
    actionTimeoutMs: numberValue(limits.actionTimeoutMs, defaults.actionTimeoutMs),
    sessionTimeoutMs: numberValue(limits.sessionTimeoutMs, defaults.sessionTimeoutMs),
    allowedPrivateHosts: Array.isArray(security.allowedPrivateHosts)
      ? security.allowedPrivateHosts.filter((value): value is string => typeof value === 'string').join('\n')
      : '',
    crossDomainNavigation: policy(security.crossDomainNavigation, defaults.crossDomainNavigation),
    uploads: policy(security.uploads, defaults.uploads),
    consequentialActions: policy(security.consequentialActions, defaults.consequentialActions),
  };
}

export function buildBrowserConfig(state: BrowserSettingsState): Record<string, unknown> {
  let driver: Record<string, unknown>;
  switch (state.driverKind) {
    case 'managed_chrome':
      driver = {
        kind: 'managed_chrome',
        windowMode: state.windowMode,
        startMinimized: state.startMinimized,
        channel: state.chromeChannel,
        ...(state.executablePath.trim() ? { executablePath: state.executablePath.trim() } : {}),
      };
      break;
    case 'chrome_attach': {
      const parsedPort = state.attachPort.trim() ? Number.parseInt(state.attachPort.trim(), 10) : undefined;
      driver = {
        kind: 'chrome_attach',
        channel: state.attachChannel,
        ...(state.attachUserDataDir.trim() ? { userDataDir: state.attachUserDataDir.trim() } : {}),
        ...(parsedPort && Number.isInteger(parsedPort) ? { port: parsedPort } : {}),
      };
      break;
    }
    case 'electron':
      driver = { kind: 'electron' };
      break;
    case 'extension':
      driver = { kind: 'extension' };
      break;
    case 'playwright':
      driver = {
        kind: 'playwright',
        headless: state.headless,
        ...(state.executablePath.trim() ? { executablePath: state.executablePath.trim() } : {}),
      };
      break;
    case 'cdp':
      driver = { kind: 'cdp', endpoint: state.cdpEndpoint.trim() };
      break;
  }

  const includeProfile = state.driverKind === 'managed_chrome' || state.driverKind === 'playwright';
  return {
    enabled: state.enabled,
    driver,
    ...(includeProfile ? {
      profile: {
        storage: state.profileStorage,
        ...(state.profileName.trim() ? { name: state.profileName.trim() } : {}),
      },
    } : {}),
    observation: { maxNodes: state.maxNodes, maxCharacters: state.maxCharacters, visualFallback: state.visualFallback },
    limits: { actionTimeoutMs: state.actionTimeoutMs, sessionTimeoutMs: state.sessionTimeoutMs },
    security: {
      privateNetworks: 'deny',
      allowedPrivateHosts: state.allowedPrivateHosts.split('\n').map((host) => host.trim()).filter(Boolean),
      crossDomainNavigation: state.crossDomainNavigation,
      uploads: state.uploads,
      consequentialActions: state.consequentialActions,
    },
  };
}

export function validateBrowserSettings(state: BrowserSettingsState): string | null {
  if ((state.driverKind === 'managed_chrome' || state.driverKind === 'playwright')
    && state.profileStorage === 'named'
    && (!/^[a-z0-9][a-z0-9._-]{0,47}$/i.test(state.profileName.trim()) || state.profileName.trim() === 'ephemeral')) {
    return 'Enter a browser profile name using letters, digits, dots, underscores or hyphens.';
  }
  if (state.driverKind === 'chrome_attach' && state.attachPort.trim()) {
    const port = Number(state.attachPort.trim());
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return 'Attach port must be an integer between 1 and 65535.';
    }
  }
  if (state.driverKind === 'cdp') {
    try {
      const endpoint = new URL(state.cdpEndpoint);
      if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:' && endpoint.protocol !== 'ws:' && endpoint.protocol !== 'wss:') {
        return 'CDP endpoint must use http, https, ws, or wss.';
      }
    } catch {
      return 'Enter a valid CDP endpoint URL.';
    }
  }
  if (!Number.isInteger(state.maxNodes) || state.maxNodes < 20 || state.maxNodes > 500) return 'Max nodes must be between 20 and 500.';
  if (!Number.isInteger(state.maxCharacters) || state.maxCharacters < 1_000 || state.maxCharacters > 50_000) return 'Max characters must be between 1,000 and 50,000.';
  if (!Number.isInteger(state.actionTimeoutMs) || state.actionTimeoutMs < 1_000 || state.actionTimeoutMs > 120_000) return 'Action timeout must be between 1,000 and 120,000 ms.';
  if (!Number.isInteger(state.sessionTimeoutMs) || state.sessionTimeoutMs < 60_000 || state.sessionTimeoutMs > 3_600_000) return 'Session timeout must be between 60,000 and 3,600,000 ms.';
  return null;
}

export async function patchBrowserSettings(state: BrowserSettingsState): Promise<void> {
  await fetchJson(apiUrl('/api/config'), { method: 'PATCH', body: JSON.stringify({ browser: buildBrowserConfig(state) }) });
  void revalidateGatewayConfig();
}

function record(value: unknown): Record<string, unknown> { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function stringValue(value: unknown, fallback: string): string { return typeof value === 'string' ? value : fallback; }
function numberValue(value: unknown, fallback: number): number { return typeof value === 'number' && Number.isFinite(value) ? value : fallback; }
function policy(value: unknown, fallback: 'allow' | 'ask' | 'deny'): 'allow' | 'ask' | 'deny' {
  return value === 'allow' || value === 'ask' || value === 'deny' ? value : fallback;
}
