import type { StoredLanguage } from '@/lib/storage';

import type { EnMessageBundle } from './locales/en-bundle';

export type Tab =
  | 'sessions'
  | 'usage'
  | 'logs'
  | 'tracing'
  | 'settingsImports'
  | 'settingsOverview'
  | 'settingsAppearance'
  | 'settingsModels'
  | 'settingsSearch'
  | 'settingsGateway'
  | 'settingsMcpServer'
  | 'settingsUpdates'
  | 'settingsRuntimes'
  | 'settingsDevices'
  | 'settingsTunnel'
  | 'settingsShares'
  | 'settingsAgentBrowser'
  | 'settingsComputerUse'
  | 'settingsAgentDefaults'
  | 'settingsKeyboardShortcuts'
  | 'settingsAssistant'
  | 'settingsSystem'
  | 'settingsDesktopPet'
  | 'settingsDesktopApp';

export type SettingsSectionId =
  | 'imports'
  | 'overview'
  | 'appearance'
  | 'agent'
  | 'agent-browser'
  | 'computer-use'
  | 'agent-defaults'
  | 'gateway'
  | 'mcp-server'
  | 'updates'
  | 'runtimes'
  | 'devices'
  | 'tunnel'
  | 'remote-access'
  | 'shares'
  | 'keyboard-shortcuts'
  | 'assistant'
  | 'system'
  | 'desktop-pet'
  | 'desktop-app';

export type MessageBundle = EnMessageBundle;

const loadedBundles: Partial<Record<StoredLanguage, MessageBundle>> = {};
const inflightLoads: Partial<Record<StoredLanguage, Promise<MessageBundle>>> = {};

export function isLocaleLoaded(lang: StoredLanguage): boolean {
  return Boolean(loadedBundles[lang]);
}

export function ensureLocaleLoaded(lang: StoredLanguage): Promise<MessageBundle> {
  const cached = loadedBundles[lang];
  if (cached) return Promise.resolve(cached);
  const existing = inflightLoads[lang];
  if (existing) return existing;

  const loader = lang === 'zh'
    ? import('./locales/zh-bundle').then((mod) => mod.zh)
    : import('./locales/en-bundle').then((mod) => mod.en);

  const pending = loader.then((bundle) => {
    loadedBundles[lang] = bundle;
    delete inflightLoads[lang];
    return bundle;
  }).catch((err) => {
    delete inflightLoads[lang];
    throw err;
  });

  inflightLoads[lang] = pending;
  return pending;
}

export type ProvidersSettingsMessages = MessageBundle['providersSettings'];
export type ModelsSettingsMessages = MessageBundle['modelsSettings'];
export type ChannelsSettingsMessages = MessageBundle['channelsSettings'];
export type VoiceSettingsMessages = MessageBundle['voiceSettings'];
export type GatewaySettingsMessages = MessageBundle['gatewaySettings'];
export type TunnelSettingsMessages = MessageBundle['tunnelSettings'];
export type SharesSettingsMessages = MessageBundle['sharesSettings'];
export type WebSearchSettingsMessages = MessageBundle['webSearchSettings'];
export type McpSettingsMessages = MessageBundle['mcpSettings'];
export type ConnectorsSettingsMessages = MessageBundle['connectorsSettings'];
export type AgentsSettingsMessages = MessageBundle['agentsSettings'];
export type ChatMessages = MessageBundle['chat'];
export type SideChatMessages = MessageBundle['sideChat'];
export type LogsMessages = MessageBundle['logs'];

export function messages(lang: StoredLanguage): MessageBundle {
  const selected = loadedBundles[lang] ?? loadedBundles.en ?? loadedBundles.zh;
  if (!selected) {
    throw new Error(`Locale bundle "${lang}" was accessed before ensureLocaleLoaded() completed.`);
  }
  return selected;
}

export function tabLabel(lang: StoredLanguage, tab: Tab): string {
  const m = messages(lang);
  return m.nav[tab];
}
