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
  domainPolicyMode: 'open' | 'allowlist';
  domainAllowlist: string;
  domainDenylist: string;
  protectedPaymentPatterns: boolean;
  localChromeDomains: string;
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
  domainPolicyMode: 'open',
  domainAllowlist: '',
  domainDenylist: '',
  protectedPaymentPatterns: true,
  localChromeDomains: '',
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
  const routing = record(browser.routing);
  const security = record(browser.security);
  const domainPolicy = record(security.domainPolicy);
  const stringLines = (value: unknown) => (
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').join('\n') : ''
  );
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
    allowedPrivateHosts: stringLines(security.allowedPrivateHosts),
    domainPolicyMode: domainPolicy.mode === 'allowlist' ? 'allowlist' : 'open',
    domainAllowlist: stringLines(domainPolicy.allowlist),
    domainDenylist: stringLines(domainPolicy.denylist),
    protectedPaymentPatterns: domainPolicy.protectedPaymentPatterns !== false,
    localChromeDomains: stringLines(routing.localChromeDomains),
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

  const parseLines = (text: string) => text.split('\n').map((entry) => entry.trim().toLowerCase()).filter(Boolean);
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
    routing: {
      localChromeDomains: parseLines(state.localChromeDomains),
    },
    security: {
      privateNetworks: 'deny',
      allowedPrivateHosts: parseLines(state.allowedPrivateHosts),
      domainPolicy: {
        mode: state.domainPolicyMode,
        allowlist: parseLines(state.domainAllowlist),
        denylist: parseLines(state.domainDenylist),
        protectedPaymentPatterns: state.protectedPaymentPatterns,
      },
      crossDomainNavigation: state.crossDomainNavigation,
      uploads: state.uploads,
      consequentialActions: state.consequentialActions,
    },
  };
}

function isValidDomainRule(raw: string): boolean {
  const value = raw.trim().toLowerCase();
  if (!value || value.includes('/') || (value.includes(':') && !value.startsWith('['))) {
    return false;
  }
  const host = value.startsWith('*.') ? value.slice(2) : value;
  if (!host || host.includes('*')) return false;
  try {
    return new URL(`http://${host}`).hostname === host;
  } catch {
    return false;
  }
}

function isValidExactHost(raw: string): boolean {
  const value = raw.trim().toLowerCase();
  if (!value || value.includes('*') || value.includes('/') || (value.includes(':') && !value.startsWith('['))) {
    return false;
  }
  try {
    return new URL(`http://${value}`).hostname === value;
  } catch {
    return false;
  }
}

export function validateBrowserSettings(state: BrowserSettingsState, zh = false): string | null {
  if ((state.driverKind === 'managed_chrome' || state.driverKind === 'playwright')
    && state.profileStorage === 'named'
    && (!/^[a-z0-9][a-z0-9._-]{0,47}$/i.test(state.profileName.trim()) || state.profileName.trim() === 'ephemeral')) {
    return zh
      ? '配置名称仅支持字母、数字、点、下划线或连字符，且不能为 ephemeral。'
      : 'Enter a browser profile name using letters, digits, dots, underscores or hyphens.';
  }
  if (state.driverKind === 'chrome_attach' && state.attachPort.trim()) {
    const port = Number(state.attachPort.trim());
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return zh
        ? '远程调试端口必须为 1 到 65535 之间的整数。'
        : 'Attach port must be an integer between 1 and 65535.';
    }
  }
  if (state.driverKind === 'cdp') {
    try {
      const endpoint = new URL(state.cdpEndpoint);
      if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:' && endpoint.protocol !== 'ws:' && endpoint.protocol !== 'wss:') {
        return zh
          ? 'CDP 地址必须使用 http、https、ws 或 wss 协议。'
          : 'CDP endpoint must use http, https, ws, or wss.';
      }
    } catch {
      return zh ? '请输入有效的 CDP 地址。' : 'Enter a valid CDP endpoint URL.';
    }
  }
  for (const host of state.allowedPrivateHosts.split('\n').map((s) => s.trim()).filter(Boolean)) {
    if (!isValidExactHost(host)) {
      return zh
        ? `无效的私网主机「${host}」，请仅填写主机名或 IP（不含协议、端口或通配符）。`
        : `Invalid private host "${host}". Use a hostname or IP without scheme, port, or wildcards.`;
    }
  }
  for (const [labelEn, labelZh, text] of [
    ['allowlist domain', '白名单域名', state.domainAllowlist],
    ['denylist domain', '黑名单域名', state.domainDenylist],
    ['local Chrome domain', '本机 Chrome 路由域名', state.localChromeDomains],
  ] as const) {
    for (const rule of text.split('\n').map((s) => s.trim()).filter(Boolean)) {
      if (!isValidDomainRule(rule)) {
        return zh
          ? `无效的${labelZh}「${rule}」，请填写域名、IP 或 *.example.com（不含协议或路径）。`
          : `Invalid ${labelEn} "${rule}". Use a hostname, IP, or *.example.com wildcard without scheme or path.`;
      }
    }
  }
  if (!Number.isInteger(state.maxNodes) || state.maxNodes < 20 || state.maxNodes > 500) {
    return zh ? '语义节点上限必须在 20 到 500 之间。' : 'Max nodes must be between 20 and 500.';
  }
  if (!Number.isInteger(state.maxCharacters) || state.maxCharacters < 1_000 || state.maxCharacters > 50_000) {
    return zh ? '文本字符上限必须在 1,000 到 50,000 之间。' : 'Max characters must be between 1,000 and 50,000.';
  }
  if (!Number.isInteger(state.actionTimeoutMs) || state.actionTimeoutMs < 1_000 || state.actionTimeoutMs > 120_000) {
    return zh ? '单步操作超时必须在 1 到 120 秒之间。' : 'Action timeout must be between 1 and 120 seconds.';
  }
  if (!Number.isInteger(state.sessionTimeoutMs) || state.sessionTimeoutMs < 60_000 || state.sessionTimeoutMs > 3_600_000) {
    return zh ? '会话空闲超时必须在 1 到 60 分钟之间。' : 'Session timeout must be between 1 and 60 minutes.';
  }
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
