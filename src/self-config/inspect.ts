import { createHash } from 'node:crypto';

import { AgentCatalogRepository } from '../agent-catalog/repository.js';
import { resolveWebSearchConfig } from '../agent/tools/search/resolve-config.js';
import { buildCapabilityPlansForConfig } from '../capabilities/readiness/from-config.js';
import {
  buildChannelCatalogForConfig,
  getChannelSetupStatus,
} from '../channels/catalog/channel-catalog-service.js';
import { inspectWeixinChannelState } from '../channels/weixin/outbound-targets.js';
import type { Config } from '../config/schema.js';
import { getAssistant } from '../assistant/repository.js';
import {
  getConfiguredProviders,
  getProviderAuthState,
  isProviderConfiguredSync,
} from '../providers/index.js';
import { getModelCatalogStore } from '../providers/model-catalog-store.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/index.js';
import { readUserAvatar } from '../user-context/user-avatar.js';
import type { DesktopPowerSnapshot } from '../gateway/desktop-power-state.js';
import type {
  SelfConfigDomain,
  SelfConfigDomainStatus,
  SelfConfigInspectResult,
} from './types.js';

export interface InspectSelfConfigOptions {
  domain?: SelfConfigDomain;
  ownerId?: string;
  desktopPower?: DesktopPowerSnapshot;
}

const ALL_DOMAINS: readonly Exclude<SelfConfigDomain, 'all'>[] = [
  'models',
  'voice',
  'web_search',
  'channels',
  'browser',
  'computer',
  'profile',
  'appearance',
  'compaction',
  'system',
];

function safeAgentCatalogSnapshot(): ReturnType<AgentCatalogRepository['snapshot']> | null {
  try {
    if (!isXopcDatabaseOpen()) return null;
    return new AgentCatalogRepository().snapshot();
  } catch {
    return null;
  }
}

function safeCapabilityPlans(config: Config, xopcCloudConnected: boolean) {
  try {
    return buildCapabilityPlansForConfig(config, {
      providerReady: (providerId) => (
        providerId === 'xopc-cloud'
          ? xopcCloudConnected
          : isProviderConfiguredSync(providerId)
      ),
    });
  } catch {
    return null;
  }
}

function summarizeChannel(raw: unknown): {
  enabled: boolean;
  accountCount: number;
  dmPolicy?: string;
  groupPolicy?: string;
  hasCredential: boolean;
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: false, accountCount: 0, hasCredential: false };
  }
  const channel = raw as Record<string, unknown>;
  const enabled = channel.enabled === true;
  const accounts = channel.accounts && typeof channel.accounts === 'object' && !Array.isArray(channel.accounts)
    ? Object.values(channel.accounts as Record<string, Record<string, unknown>>)
    : [];
  const hasTopToken = typeof channel.botToken === 'string' && channel.botToken.trim().length > 0;
  const hasAccountToken = accounts.some(
    (acc) => typeof acc?.botToken === 'string' && acc.botToken.trim().length > 0,
  );
  const firstAcc = accounts[0];
  return {
    enabled,
    accountCount: accounts.length,
    dmPolicy: typeof firstAcc?.dmPolicy === 'string'
      ? firstAcc.dmPolicy
      : typeof channel.dmPolicy === 'string'
        ? channel.dmPolicy
        : undefined,
    groupPolicy: typeof firstAcc?.groupPolicy === 'string'
      ? firstAcc.groupPolicy
      : typeof channel.groupPolicy === 'string'
        ? channel.groupPolicy
        : undefined,
    hasCredential: hasTopToken || hasAccountToken,
  };
}

/**
 * Produces a strictly redacted, non-secret self-inspection snapshot across xopc settings domains.
 * Never returns API keys, tokens, passwords, or raw credential bytes.
 */
export async function inspectSelfConfig(
  config: Config,
  options: InspectSelfConfigOptions = {},
): Promise<SelfConfigInspectResult> {
  const requestedDomain: SelfConfigDomain = options.domain ?? 'all';
  const catalog = safeAgentCatalogSnapshot();
  const [configuredProviders, xopcCloudAuth] = await Promise.all([
    (async (): Promise<string[]> => {
      try {
        return await getConfiguredProviders();
      } catch {
        return [];
      }
    })(),
    (async () => {
      try {
        return await getProviderAuthState('xopc-cloud');
      } catch {
        return null;
      }
    })(),
  ]);
  const xopcCloudConnected = xopcCloudAuth?.authStatus === 'connected';
  const cloudSearchAvailable = (() => {
    if (!xopcCloudConnected) return false;
    try {
      return Boolean(getModelCatalogStore().getSource('xopc-cloud')?.search);
    } catch {
      return false;
    }
  })();
  const plans = safeCapabilityPlans(config, xopcCloudConnected);

  const userAvatar = await readUserAvatar();
  const personalRecord = (() => {
    try {
      return isXopcDatabaseOpen() ? getAssistant(options.ownerId ?? 'local-owner') : null;
    } catch {
      return null;
    }
  })();

  const buildDomain = (domain: Exclude<SelfConfigDomain, 'all'>): SelfConfigDomainStatus => {
    switch (domain) {
      case 'models': {
        const models = catalog?.defaults.models;
        const chatPrimary = models?.chat?.primary;
        const imageGenPlan = plans?.['image-generation'];
        const visionPlan = plans?.vision;
        const blockers: string[] = [];
        if (configuredProviders.length === 0) {
          blockers.push('No LLM provider credentials configured.');
        }
        if (!chatPrimary) {
          blockers.push('Default chat model is not configured.');
        }
        if (imageGenPlan && imageGenPlan.status !== 'ready') {
          blockers.push('Image generation model is not ready.');
        }
        return {
          domain: 'models',
          configured: configuredProviders.length > 0 || Boolean(chatPrimary),
          ready: configuredProviders.length > 0 && Boolean(chatPrimary),
          blockers,
          summary: chatPrimary
            ? `Default chat model: ${chatPrimary}; configured providers: ${configuredProviders.length}.`
            : `No default chat model set; configured providers: ${configuredProviders.length}.`,
          details: {
            configuredProviders,
            defaults: {
              chat: models?.chat?.primary ?? null,
              fast: models?.intents?.fast?.primary ?? null,
              vision: models?.intents?.vision?.primary ?? null,
              imageGeneration: models?.imageGeneration?.primary ?? null,
              computerUse: models?.computerUse?.primary ?? null,
              computerGrounding: models?.computerGrounding?.primary ?? null,
            },
            readiness: {
              vision: visionPlan?.status ?? 'unknown',
              imageGeneration: imageGenPlan?.status ?? 'unknown',
            },
          },
          settingsSection: 'capabilities/models',
          settingsPath: '/settings/capabilities/models',
          setupScene: 'models',
          ...(blockers.length > 0
            ? { nextAction: 'Direct the user to [Models & capabilities](/settings/capabilities/models) to connect a provider or select a default model.' }
            : {}),
        };
      }

      case 'voice': {
        const tts = config.messages?.tts;
        const stt = config.tools?.media?.audio;
        const ttsPlan = plans?.tts;
        const sttPlan = plans?.stt;
        const ttsEnabled = tts?.enabled !== false;
        const sttEnabled = stt?.enabled === true;
        const blockers: string[] = [];
        if (ttsPlan && ttsEnabled && ttsPlan.status !== 'ready') {
          blockers.push(`TTS provider (${tts?.provider ?? 'edge'}) is not ready.`);
        }
        if (sttPlan && sttEnabled && sttPlan.status !== 'ready') {
          blockers.push(`STT provider (${stt?.provider ?? 'openai'}) is not ready.`);
        }
        const ready = (ttsEnabled && (ttsPlan?.status === 'ready' || (tts?.provider ?? 'edge') === 'edge'))
          || (sttEnabled && sttPlan?.status === 'ready');
        return {
          domain: 'voice',
          configured: ttsEnabled || sttEnabled,
          ready,
          blockers,
          summary: `TTS ${ttsEnabled ? `enabled (${tts?.provider ?? 'edge'}, trigger=${tts?.trigger ?? 'off'})` : 'disabled'}; STT ${sttEnabled ? `enabled (${stt?.provider ?? 'openai'})` : 'disabled'}.`,
          details: {
            tts: {
              enabled: ttsEnabled,
              provider: tts?.provider ?? 'edge',
              trigger: tts?.trigger ?? 'off',
              maxTextLength: tts?.maxTextLength ?? 512,
              voice: tts?.providers?.[tts?.provider ?? 'edge']?.voice ?? null,
              readiness: ttsPlan?.status ?? 'unknown',
            },
            stt: {
              enabled: sttEnabled,
              provider: stt?.provider ?? 'openai',
              readiness: sttPlan?.status ?? 'unknown',
            },
          },
          settingsSection: 'capabilities/models',
          settingsPath: '/settings/capabilities/models?configure=speech',
          setupScene: 'voice',
          ...(blockers.length > 0
            ? { nextAction: 'Direct the user to [Voice settings](/settings/capabilities/models?configure=speech) (or /settings/capabilities/models?configure=transcription for STT) to configure voice providers.' }
            : {}),
        };
      }

      case 'web_search': {
        const web = config.tools?.web;
        const resolved = resolveWebSearchConfig(web);
        const providers = resolved.providers.map((entry) => ({
          type: entry.type,
          disabled: entry.disabled === true,
          hasApiKey: typeof entry.apiKey === 'string' && entry.apiKey.trim().length > 0,
          hasUrl: typeof entry.url === 'string' && entry.url.trim().length > 0,
        }));
        const activeManual = providers.filter(
          (p) => !p.disabled && (p.type === 'searxng' ? p.hasUrl : p.hasApiKey),
        );
        const configured = activeManual.length > 0 || cloudSearchAvailable;
        const effectiveSource = activeManual.length > 0
          ? 'manual'
          : cloudSearchAvailable
            ? 'xopc-cloud'
            : 'html-fallback';
        const blockers: string[] = [];
        if (!configured) {
          blockers.push('No manual search provider API key configured (falling back to HTML search).');
        }
        return {
          domain: 'web_search',
          configured,
          ready: true,
          blockers,
          summary: activeManual.length > 0
            ? `Configured search providers: ${activeManual.map((p) => p.type).join(', ')} (maxResults=${resolved.maxResults}).`
            : cloudSearchAvailable
              ? `Using XOPC Cloud automatic web search (region=${resolved.region}, maxResults=${resolved.maxResults}).`
              : `No dedicated search API configured; using region=${resolved.region} HTML fallback.`,
          details: {
            region: resolved.region,
            maxResults: resolved.maxResults,
            providers,
            cloudSearchAvailable,
            effectiveSource,
          },
          settingsSection: 'capabilities/search',
          settingsPath: '/settings/capabilities/search',
          setupScene: 'web_search',
          ...(blockers.length > 0
            ? { nextAction: 'Direct the user to [Web Search settings](/settings/capabilities/search) to add a Brave, Tavily, Bing, DeepSeek, or SearXNG search provider.' }
            : {}),
        };
      }

      case 'channels': {
        const telegram = summarizeChannel(config.channels?.telegram);
        const weixin = inspectWeixinChannelState(config);
        const otherReadyChannels = (() => {
          try {
            return buildChannelCatalogForConfig(config).entries
              .filter((entry) => entry.id !== 'telegram' && entry.id !== 'weixin')
              .filter((entry) => {
                const status = getChannelSetupStatus(config, entry.id, entry);
                return status.enabled && status.ready;
              })
              .map((entry) => entry.id);
          } catch {
            return [] as string[];
          }
        })();
        const configured = telegram.enabled || weixin.enabled || otherReadyChannels.length > 0;
        const blockers: string[] = [];
        if (telegram.enabled && !telegram.hasCredential && !process.env.TELEGRAM_BOT_TOKEN) {
          blockers.push('Telegram is enabled without a bot token.');
        }
        if (weixin.enabled && !weixin.hasCredential) {
          blockers.push('Weixin is enabled without a logged-in account.');
        }
        const ready = (
          (telegram.enabled && (telegram.hasCredential || Boolean(process.env.TELEGRAM_BOT_TOKEN)))
          || (weixin.enabled && weixin.hasCredential)
          || otherReadyChannels.length > 0
        ) && blockers.length === 0;
        return {
          domain: 'channels',
          configured,
          ready,
          blockers,
          summary: `Telegram: ${telegram.enabled ? 'enabled' : 'disabled'}; Weixin: ${weixin.enabled ? `enabled (${weixin.deliverableRecipientCount} deliverable recipient(s))` : 'disabled'}${otherReadyChannels.length > 0 ? `; other ready: ${otherReadyChannels.join(', ')}` : ''}.`,
          details: { telegram, weixin, otherReadyChannels },
          settingsSection: 'capabilities/channels',
          settingsPath: '/capabilities/channels',
          setupScene: 'channels',
          ...(!configured || blockers.length > 0
            ? { nextAction: 'Direct the user to [Channels](/capabilities/channels) (or /capabilities/channels/weixin for WeChat QR scan, /capabilities/channels/telegram for Telegram, /capabilities/channels/feishu for Feishu) instead of running in-chat setup.' }
            : {}),
        };
      }

      case 'browser': {
        const enabled = config.browser?.enabled === true;
        const driverKind = config.browser?.driver?.kind ?? 'extension';
        const blockers = enabled ? [] : ['Browser Use is disabled in configuration.'];
        return {
          domain: 'browser',
          configured: enabled,
          ready: enabled,
          blockers,
          summary: `Browser Use ${enabled ? `enabled (driver=${driverKind})` : 'disabled'}.`,
          details: {
            enabled,
            driverKind,
          },
          settingsSection: 'agent-browser',
          settingsPath: '/settings/agent-browser',
          setupScene: 'browser',
          ...(blockers.length > 0
            ? { nextAction: 'Direct the user to [Browser settings](/settings/agent-browser) or run xopc_use({ mode: "browser_setup", command: "inspect" }) when they explicitly want guided Chrome extension setup.' }
            : {}),
        };
      }

      case 'computer': {
        const enabled = config.computer?.enabled === true;
        const plan = plans?.['computer-use'];
        const blockers: string[] = [];
        if (!enabled) blockers.push('Computer Use is disabled in configuration.');
        if (enabled && plan && plan.status !== 'ready') {
          blockers.push('Computer Use model is not ready.');
        }
        return {
          domain: 'computer',
          configured: enabled,
          ready: enabled && (plan?.status === 'ready' || Boolean(catalog?.defaults.models.computerUse?.primary)),
          blockers,
          summary: `Computer Use ${enabled ? 'enabled' : 'disabled'}; model=${catalog?.defaults.models.computerUse?.primary ?? 'none'}.`,
          details: {
            enabled,
            model: catalog?.defaults.models.computerUse?.primary ?? null,
            readiness: plan?.status ?? 'unknown',
          },
          settingsSection: 'computer-use',
          settingsPath: '/settings/computer-use',
          setupScene: 'computer',
          ...(blockers.length > 0
            ? { nextAction: 'Direct the user to [Computer Use settings](/settings/computer-use) to enable Computer Use and check OS permissions.' }
            : {}),
        };
      }

      case 'profile': {
        return {
          domain: 'profile',
          configured: userAvatar.ok || Boolean(personalRecord),
          ready: true,
          blockers: [],
          summary: `User avatar: ${userAvatar.ok ? `set (${userAvatar.data.contentType})` : 'not set'}; Assistant: ${personalRecord ? `${personalRecord.displayName} (${personalRecord.appearance})` : 'not initialized'}.`,
          details: {
            userAvatar: {
              configured: userAvatar.ok,
              contentType: userAvatar.ok ? userAvatar.data.contentType : null,
            },
            defaultAgentId: catalog?.defaultAgentId ?? 'main',
            assistant: personalRecord
              ? {
                  agentId: personalRecord.agentId,
                  displayName: personalRecord.displayName,
                  appearance: personalRecord.appearance,
                  state: personalRecord.state,
                  revision: personalRecord.revision,
                  messageReactionsEnabled: personalRecord.messageReactionsEnabled ?? null,
                }
              : null,
          },
          settingsSection: 'assistant',
          settingsPath: '/settings/assistant',
        };
      }

      case 'appearance': {
        const activityDetailDefault = config.gateway?.webchat?.activityDetailDefault ?? 'on';
        return {
          domain: 'appearance',
          configured: true,
          ready: true,
          blockers: [],
          summary: `Webchat activity detail default: ${activityDetailDefault}.`,
          details: {
            activityDetailDefault,
            userAvatarConfigured: userAvatar.ok,
          },
          settingsSection: 'appearance',
          settingsPath: '/settings/appearance',
        };
      }

      case 'compaction': {
        const compaction = config.userContext?.contextPlanning?.compaction;
        const enabled = compaction?.enabled !== false;
        return {
          domain: 'compaction',
          configured: true,
          ready: true,
          blockers: [],
          summary: `Context compaction ${enabled ? `enabled (trigger=${compaction?.triggerThreshold ?? 0.8}, preserve=${compaction?.recentTurnsPreserve ?? 3} turns)` : 'disabled'}.`,
          details: {
            enabled,
            triggerThreshold: compaction?.triggerThreshold ?? 0.8,
            recentTurnsPreserve: compaction?.recentTurnsPreserve ?? 3,
            keepRecentTokens: compaction?.keepRecentTokens ?? 20_000,
            qualityGuard: compaction?.qualityGuard ?? true,
          },
          settingsSection: 'sessions',
          settingsPath: '/settings/sessions',
        };
      }

      case 'system': {
        const power = options.desktopPower;
        if (!power || !power.connected) {
          return {
            domain: 'system',
            configured: false,
            ready: false,
            blockers: [],
            summary: 'Desktop power controls are unavailable because no local xopc desktop app is connected.',
            details: {
              connected: false,
              keepAwakePreferred: false,
              keepAwakeEnabled: false,
              lidAwake: {
                supported: false,
                preferred: false,
                active: false,
                onBattery: false,
                helperInstalled: false,
                reason: 'unsupported',
              },
            },
            settingsSection: 'system',
            settingsPath: '/settings/system',
          };
        }

        const { lidAwake, platform } = power;
        const blockers: string[] = [];
        let nextAction: string | undefined;

        if (lidAwake.preferred && lidAwake.reason === 'paused-on-battery') {
          blockers.push('Lid-closed keep-awake is paused because the laptop is running on battery power.');
          nextAction = 'Plug in AC power so lid-closed keep-awake resumes automatically.';
        } else if (lidAwake.preferred && lidAwake.reason === 'helper-not-installed') {
          blockers.push('macOS sleep helper is not installed yet; one-time administrator authorization is required.');
          nextAction = 'Direct the user to /settings/system so they can enable "Keep running when lid closed" and approve the one-time macOS administrator prompt.';
        } else if (lidAwake.reason === 'access-denied') {
          blockers.push('Windows power policy blocked changing the AC lid-close action.');
          nextAction = 'Direct the user to /settings/system or Windows Power Options to allow "Do nothing" when closing the lid on AC power.';
        } else if (lidAwake.reason === 'helper-missing') {
          blockers.push('Native sleep helper binary is missing from this desktop build.');
        } else if (lidAwake.reason === 'error' && lidAwake.errorMessage) {
          blockers.push(`Desktop sleep helper error: ${lidAwake.errorMessage}`);
        }

        const canToggleLidAwakeInChat = lidAwake.supported && (platform === 'win32' || lidAwake.helperInstalled);
        const lidSummary = !lidAwake.supported
          ? 'lid-closed keep-awake unsupported on this OS'
          : lidAwake.active
            ? 'lid-closed keep-awake active (AC power)'
            : lidAwake.preferred && lidAwake.reason === 'paused-on-battery'
              ? 'lid-closed keep-awake enabled (paused on battery — resumes on AC)'
              : lidAwake.preferred && lidAwake.reason === 'helper-not-installed'
                ? 'lid-closed keep-awake requires macOS administrator authorization in /settings/system'
                : 'lid-closed keep-awake off';

        const powerSource = lidAwake.onBattery ? 'battery' : 'AC';
        return {
          domain: 'system',
          configured: power.keepAwakePreferred || lidAwake.preferred,
          ready: blockers.length === 0,
          blockers,
          summary: `Desktop (${platform}, on ${powerSource}): idle keep-awake ${power.keepAwakePreferred ? 'on' : 'off'}; ${lidSummary}.`,
          details: {
            connected: true,
            platform,
            keepAwakePreferred: power.keepAwakePreferred,
            keepAwakeEnabled: power.keepAwakeEnabled,
            lidAwake,
            canToggleLidAwakeInChat,
            lidClosedCaveat: 'Closing the laptop lid turns off the internal display, which may affect GUI screen capture or computer_use.',
          },
          settingsSection: 'system',
          settingsPath: '/settings/system',
          ...(nextAction ? { nextAction } : {}),
        };
      }
    }
  };

  const targetDomains = requestedDomain === 'all' ? ALL_DOMAINS : [requestedDomain];
  const domains = targetDomains.map(buildDomain);
  const blockers = domains.flatMap((entry) =>
    entry.blockers.map((reason) => ({
      domain: entry.domain,
      reason,
      ...(entry.setupScene ? { setupScene: entry.setupScene } : {}),
      settingsPath: entry.settingsPath,
      ...(entry.nextAction ? { nextAction: entry.nextAction } : {}),
    })),
  );
  const revision = createHash('sha256')
    .update(JSON.stringify(domains))
    .digest('hex');

  return {
    ok: true,
    revision,
    domain: requestedDomain,
    domains,
    blockers,
    summary: blockers.length === 0
      ? `Inspected ${domains.length} domain(s): all ready.`
      : `Inspected ${domains.length} domain(s): ${blockers.length} item(s) need attention.`,
  };
}
