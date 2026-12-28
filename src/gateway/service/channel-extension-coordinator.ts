import {
  buildChannelCatalogForConfig,
  buildChannelCatalogFromSnapshot,
  getChannelSetupStatus,
} from '../../channels/catalog/channel-catalog-service.js';
import type { ChannelConnectionIssue } from '../../channels/channel-domain.js';
import type { ChannelManager } from '../../channels/manager.js';
import { resolveExtensionsDir } from '../../config/paths.js';
import type { Config } from '../../config/schema.js';
import type { ExtensionMetadataSnapshot } from '../../extensions/extension-metadata-snapshot.js';
import {
  areExtensionsGloballyDisabled,
  buildExtensionMetadataSnapshot,
  ExtensionLoader,
} from '../../extensions/index.js';
import type { ManifestRegistryEntry } from '../../extensions/manifest-registry.js';
import type { ResolvedExtensionConfig } from '../../extensions/types/index.js';
import { MessageBusShutdownError, type MessageBus } from '../../infra/bus/index.js';
import { prewarmModelRegistry } from '../../providers/index.js';
import type { ModelCatalogSyncService } from '../../providers/model-catalog-sync-service.js';
import { createLogger } from '../../utils/logger.js';
import { resolveChannelConnectDeferSet } from '../resolve-channel-connect-defer.js';
import { isCloudCellMode } from '../security/cloud-edge-assertion.js';
import type { GatewayStartupTrace } from '../startup-trace.js';
import type {
  GatewayChannelStartupPhase1Metrics,
  GatewayChannelStartupPhase2Metrics,
} from './types.js';

const log = createLogger('Gateway:ChannelExtension');

export interface ChannelStartupDeferState {
  lastDeferredChannelConnectIds: string[];
  lastChannelConnectDeferMode: 'auto' | 'off' | 'explicit';
  lastChannelConnectDeferSource: 'off' | 'explicit' | 'meta';
}

export async function runDeferredChannelStartupAfterHttpListen(input: {
  channelManager: Pick<ChannelManager, 'startDeferredConnects' | 'replayPendingOutboundMessages'>;
  startupTrace: GatewayStartupTrace | null;
  startOutboundProcessor: () => Promise<void>;
  emit: (type: string, payload: unknown) => void;
  getChannelsStatus: () => unknown;
  deferState: ChannelStartupDeferState;
}): Promise<void> {
  const listenStartedAt = performance.now();
  const trace = input.startupTrace;
  try {
    const tDef = performance.now();
    if (trace) {
      await trace.measure('channels.deferred-connect', () => input.channelManager.startDeferredConnects());
    } else {
      await input.channelManager.startDeferredConnects();
    }
    const channelPhase2DeferredMs = performance.now() - tDef;

    const tr = performance.now();
    if (trace) {
      await trace.measure('channels.replay-outbound', () =>
        input.channelManager.replayPendingOutboundMessages());
    } else {
      await input.channelManager.replayPendingOutboundMessages();
    }
    const replayOutboundMs = performance.now() - tr;

    input.startOutboundProcessor().catch((err) => {
      log.error({ err }, 'Outbound processor error');
    });
    input.emit('channels.status', { channels: input.getChannelsStatus() });

    const onHttpListeningTotalMs = performance.now() - listenStartedAt;
    const phase2Metrics: GatewayChannelStartupPhase2Metrics = {
      channelConnectDeferMode: input.deferState.lastChannelConnectDeferMode,
      channelConnectDeferSource: input.deferState.lastChannelConnectDeferSource,
      deferredChannelIds: input.deferState.lastDeferredChannelConnectIds,
      channelPhase2DeferredMs: Math.round(channelPhase2DeferredMs),
      replayOutboundMs: Math.round(replayOutboundMs),
      onHttpListeningTotalMs: Math.round(onHttpListeningTotalMs),
    };
    log.info(
      { phase: 'gateway.channel_startup', stage: 'phase2', ...phase2Metrics },
      'Gateway channel startup phase-2 complete (HTTP listening)',
    );
  } catch (err) {
    const em = err instanceof Error ? err.message : String(err);
    log.error(
      {
        err,
        errorMessage: em,
        phase: 'gateway.channel_startup',
        stage: 'phase2',
        deferredChannelIds: input.deferState.lastDeferredChannelConnectIds,
        elapsedMs: Math.round(performance.now() - listenStartedAt),
      },
      `Deferred channel startup after HTTP listen failed: ${em}`,
    );
  }
}

export interface GatewayChannelExtensionDeps {
  bus: MessageBus;
  channelManager: ChannelManager;
  workspacePath: string;
  getConfig: () => Config;
  isRunning: () => boolean;
  isStopping: () => boolean;
  isChannelReloadInFlight: () => boolean;
  deferChannelConnectUntilAfterHttp: boolean;
  modelCatalogSync: ModelCatalogSyncService;
  getStartupTrace: () => GatewayStartupTrace | null;
  emit: (type: string, payload: unknown) => void;
}

export class GatewayChannelExtensionCoordinator {
  extensionLoader: ExtensionLoader | null = null;
  extensionMetadataSnapshot: ExtensionMetadataSnapshot | null = null;
  private channelsStatusTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: GatewayChannelExtensionDeps) {}

  initializeExtensionLoader(): void {
    try {
      const config = this.deps.getConfig();
      if (areExtensionsGloballyDisabled(config)) {
        log.info('Extensions globally disabled — skipping loader initialization');
        return;
      }

      const loaderOptions = {
        workspaceDir: this.deps.workspacePath,
        extensionsDir: resolveExtensionsDir(),
      };
      this.extensionMetadataSnapshot = buildExtensionMetadataSnapshot(loaderOptions, config);
      this.extensionLoader = new ExtensionLoader(loaderOptions);
      this.extensionLoader.setManifestSnapshot(this.extensionMetadataSnapshot);
      this.extensionLoader.setConfig(config as Parameters<ExtensionLoader['setConfig']>[0]);
    } catch (error) {
      log.warn({ error }, 'Failed to initialize extension loader');
    }
  }

  registerExtensionChannelPlugins(): void {
    if (!this.extensionLoader) {
      return;
    }
    const reg = this.extensionLoader.getRegistry();
    for (const plugin of reg.channelPlugins) {
      this.deps.channelManager.registerPlugin(plugin);
    }
  }

  async loadExtensionsAndRegisterChannels(): Promise<void> {
    if (!this.extensionLoader) {
      return;
    }
    try {
      await this.extensionLoader.loadByActivationPlan({ phase: 'startup' });
      await this.extensionLoader.startServices();
      this.registerExtensionChannelPlugins();
      const reg = this.extensionLoader.getRegistry();
      log.debug(
        {
          extensionRecords: reg.extensions.size,
          channelPlugins: reg.channelPlugins.length,
        },
        'Startup-phase extensions loaded and channel plugins registered',
      );
    } catch (err) {
      log.warn({ err }, 'Failed to load startup-phase extensions');
    }
  }

  private findChannelContributionExtension(channelId: string): ManifestRegistryEntry | undefined {
    const normalized = channelId.trim().toLowerCase();
    const registry = this.extensionLoader?.getManifestRegistry();
    if (!registry) return undefined;
    return registry
      .getAllEntries()
      .find((entry) => Object.keys(entry.manifest.channelContributions ?? {}).some((id) => id.toLowerCase() === normalized));
  }

  async ensureChannelRuntimePlugin(channelId: string) {
    const existing = this.deps.channelManager.getPlugin(channelId);
    if (existing) {
      await this.deps.channelManager.initializeChannel(channelId);
      return this.deps.channelManager.getPlugin(channelId);
    }

    if (!this.extensionLoader || areExtensionsGloballyDisabled(this.deps.getConfig())) {
      return undefined;
    }

    const entry = this.findChannelContributionExtension(channelId);
    if (!entry) {
      return undefined;
    }

    const extensionConfig: ResolvedExtensionConfig = {
      id: entry.id,
      name: entry.manifest.name || entry.id,
      source: entry.source,
      path: entry.path,
      enabled: true,
      config: {},
    };
    await this.extensionLoader.loadExtension(extensionConfig);
    await this.extensionLoader.startServices();
    this.registerExtensionChannelPlugins();
    const plugin = this.deps.channelManager.getPlugin(channelId);
    if (!plugin) {
      return undefined;
    }
    await this.deps.channelManager.initializeChannel(channelId);
    return this.deps.channelManager.getPlugin(channelId);
  }

  async loadDeferredExtensions(): Promise<void> {
    if (!this.extensionLoader) {
      return;
    }
    try {
      await this.extensionLoader.loadByActivationPlan({ phase: 'deferred' });
      await this.extensionLoader.startServices();
      this.registerExtensionChannelPlugins();
      log.debug('Deferred-phase extensions loaded');
    } catch (err) {
      log.warn({ err }, 'Failed to load deferred extensions');
    }
  }

  async runPostReadySidecars(): Promise<void> {
    const config = this.deps.getConfig();
    if (!isCloudCellMode()) {
      void import('../../browser/providers/browser-ext-install.js')
        .then(({ ensureBrowserExtensionOnStartup }) => ensureBrowserExtensionOnStartup(config))
        .catch((err) => log.warn({ err }, 'Browser extension artifact ensure failed'));
    }

    const trace = this.deps.getStartupTrace();
    try {
      if (trace) {
        await trace.measure('sidecars.model-prewarm', () => prewarmModelRegistry());
      } else {
        await prewarmModelRegistry();
      }
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.warn({ err, errorMessage: em, phase: 'sidecars.model_prewarm' }, `Model registry prewarm failed: ${em}`);
    }

    this.deps.modelCatalogSync.start();

    if (!this.extensionLoader || areExtensionsGloballyDisabled(this.deps.getConfig())) {
      return;
    }

    try {
      if (trace) {
        await trace.measure('extensions.deferred-load', () => this.loadDeferredExtensions());
      } else {
        await this.loadDeferredExtensions();
      }
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.warn({ err, errorMessage: em, phase: 'extensions.deferred_load' }, `Deferred extension load failed: ${em}`);
    }
  }

  async startChannelsPhase1(trace: GatewayStartupTrace): Promise<ChannelStartupDeferState> {
    const config = this.deps.getConfig();
    const skipChannels =
      process.env.XOPC_SKIP_CHANNELS === '1'
      || process.env.XOPC_SKIP_CHANNELS === 'true'
      || process.env.XOPC_SKIP_PROVIDERS === '1'
      || process.env.XOPC_SKIP_PROVIDERS === 'true';

    const phase1StartedAt = performance.now();
    let channelInitMs = 0;
    let deferPlanMs = 0;
    let channelPhase1StartMs = 0;
    let replayOutboundMs: number | null = null;
    let deferConnect = new Set<string>();
    const state: ChannelStartupDeferState = {
      lastDeferredChannelConnectIds: [],
      lastChannelConnectDeferMode: 'auto',
      lastChannelConnectDeferSource: 'off',
    };

    if (skipChannels) {
      log.info('Skipping channel startup (XOPC_SKIP_CHANNELS or XOPC_SKIP_PROVIDERS)');
    } else {
      const t0 = performance.now();
      await trace.measure('channels.initialize', () => this.deps.channelManager.initialize());
      channelInitMs = performance.now() - t0;

      const t1 = performance.now();
      const deferResolution = resolveChannelConnectDeferSet({
        config,
        channelManager: this.deps.channelManager,
        deferChannelConnectUntilAfterHttp: this.deps.deferChannelConnectUntilAfterHttp,
      });
      deferConnect = deferResolution.deferPluginIds;
      deferPlanMs = performance.now() - t1;
      state.lastDeferredChannelConnectIds = [...deferConnect];
      state.lastChannelConnectDeferMode = deferResolution.mode;
      state.lastChannelConnectDeferSource = deferResolution.source;

      if (deferConnect.size > 0) {
        log.info({ channels: [...deferConnect] }, 'Deferring channel outbound connect until HTTP listen');
      }

      const t2 = performance.now();
      await trace.measure('channels.start', () =>
        this.deps.channelManager.start(
          deferConnect.size > 0 ? { deferConnectPluginIds: deferConnect } : undefined,
        ));
      channelPhase1StartMs = performance.now() - t2;

      if (!this.deps.deferChannelConnectUntilAfterHttp) {
        const tr = performance.now();
        await trace.measure('channels.replay-outbound', () =>
          this.deps.channelManager.replayPendingOutboundMessages());
        replayOutboundMs = performance.now() - tr;
      }
    }

    const channelStartupPhase1TotalMs = performance.now() - phase1StartedAt;
    const gwDeferMode = config.gateway?.channelConnectDeferMode ?? 'auto';
    const phase1Metrics: GatewayChannelStartupPhase1Metrics = {
      deferChannelConnectUntilAfterHttp: this.deps.deferChannelConnectUntilAfterHttp,
      channelConnectDeferMode: this.deps.deferChannelConnectUntilAfterHttp
        ? state.lastChannelConnectDeferMode
        : gwDeferMode,
      channelConnectDeferSource: state.lastChannelConnectDeferSource,
      deferredChannelIds: state.lastDeferredChannelConnectIds,
      deferredChannelCount: state.lastDeferredChannelConnectIds.length,
      channelInitMs: Math.round(channelInitMs),
      deferPlanMs: Math.round(deferPlanMs),
      channelPhase1StartMs: Math.round(channelPhase1StartMs),
      replayOutboundMs: replayOutboundMs === null ? null : Math.round(replayOutboundMs),
      channelStartupPhase1TotalMs: Math.round(channelStartupPhase1TotalMs),
    };
    log.info(
      { phase: 'gateway.channel_startup', stage: 'phase1', ...phase1Metrics },
      'Gateway channel startup phase-1 complete',
    );

    return state;
  }

  async startOutboundProcessor(): Promise<void> {
    log.debug('Starting outbound message processor');
    while (this.deps.isRunning()) {
      try {
        const msg = await this.deps.bus.consumeOutbound();
        await this.deps.channelManager.sendQueuedOutboundMessage(msg);
      } catch (error) {
        if (error instanceof MessageBusShutdownError) {
          break;
        }
        const em = error instanceof Error ? error.message : String(error);
        log.error(
          { err: error, errorMessage: em, phase: 'outbound_consume' },
          `Outbound pipeline failed (will retry in 1s): ${em}`,
        );
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }

  async sendMessage(channel: string, chatId: string, content: string): Promise<{ sent: boolean; messageId?: string }> {
    try {
      await this.deps.channelManager.send({
        channel,
        chat_id: chatId,
        content,
      });
      const messageId = `msg_${Date.now()}`;
      this.deps.emit('message.sent', { channel, chatId, messageId });
      return { sent: true, messageId };
    } catch (error) {
      log.error({ channel, chatId, error }, 'Failed to send message');
      throw error;
    }
  }

  scheduleChannelsStatusBroadcast(): void {
    if (!this.deps.isRunning() || this.deps.isStopping() || this.channelsStatusTimer) return;
    this.channelsStatusTimer = setTimeout(() => {
      this.channelsStatusTimer = null;
      if (!this.deps.isRunning() || this.deps.isStopping()) return;
      this.deps.emit('channels.status', { channels: this.getChannelsStatus() });
    }, 50);
    this.channelsStatusTimer.unref?.();
  }

  clearChannelsStatusTimer(): void {
    if (this.channelsStatusTimer) {
      clearTimeout(this.channelsStatusTimer);
      this.channelsStatusTimer = null;
    }
  }

  getChannelsStatus(): Array<{
    name: string;
    enabled: boolean;
    connected: boolean;
    connecting?: boolean;
    reconnectRequired?: boolean;
    connectionIssue?: ChannelConnectionIssue;
    connectionIssueAccountId?: string;
  }> {
    const config = this.deps.getConfig();
    const runningChannels = new Set(this.deps.channelManager.getRunningChannels());
    const connectingChannels = new Set(this.deps.channelManager.getConnectingChannels());
    const reloadInFlight = this.deps.isChannelReloadInFlight();
    const channels = config.channels as Record<string, { enabled?: boolean } | undefined> | undefined;
    const catalog = this.extensionMetadataSnapshot
      ? buildChannelCatalogFromSnapshot(this.extensionMetadataSnapshot)
      : buildChannelCatalogForConfig(config);

    return catalog.entries.map((entry) => {
      const enabled = channels?.[entry.id]?.enabled === true;
      const connected = runningChannels.has(entry.id);
      const plugin = !connected && enabled ? this.deps.channelManager.getPlugin(entry.id) : undefined;
      const reconnectRequired = plugin?.channelRequiresReconnect?.(config);
      const connectionProblem = plugin?.channelConnectionProblem?.(config);
      const connecting = !connected && enabled && !reconnectRequired && !connectionProblem && (
        connectingChannels.has(entry.id)
        || (reloadInFlight && getChannelSetupStatus(config, entry.id, entry).ready)
      );
      return {
        name: entry.id,
        enabled,
        connected,
        ...(reconnectRequired ? { reconnectRequired: true } : {}),
        ...(connectionProblem ? { connectionIssue: connectionProblem.issue } : {}),
        ...(connectionProblem?.accountId ? { connectionIssueAccountId: connectionProblem.accountId } : {}),
        ...(connecting ? { connecting: true } : {}),
      };
    });
  }

  getChannelsHubMeta(): Array<{
    id: string;
    label: string;
    description: string;
    manageable: boolean;
    order: number;
  }> {
    const config = this.deps.getConfig();
    const catalog = this.extensionMetadataSnapshot
      ? buildChannelCatalogFromSnapshot(this.extensionMetadataSnapshot)
      : buildChannelCatalogForConfig(config);

    return catalog.entries.map((entry) => ({
      id: entry.id,
      label: entry.label,
      description: entry.description ?? '',
      manageable: true,
      order: entry.order,
    })).toSorted((a, b) => {
      if (a.order !== b.order) return a.order - b.order;
      return a.id.localeCompare(b.id);
    });
  }

  async restartChannel(channelId: string): Promise<void> {
    await this.deps.channelManager.stopChannel(channelId);
    await this.deps.channelManager.startChannel(channelId);
    this.scheduleChannelsStatusBroadcast();
  }

  async invokeGatewayMethod(method: string, params: Record<string, unknown>): Promise<unknown> {
    const registry = this.extensionLoader?.getRegistry();
    if (!registry) {
      throw new Error('Extension registry not available');
    }

    const handler = registry.getGatewayMethod(method);
    if (!handler) {
      throw Object.assign(new Error(`Gateway method not found: ${method}`), { code: 'METHOD_NOT_FOUND' });
    }

    const GATEWAY_METHOD_TIMEOUT_MS = 30_000;
    return await new Promise<unknown>((resolveMethod, rejectMethod) => {
      const timer = setTimeout(() => {
        rejectMethod(Object.assign(new Error(`Gateway method "${method}" timed out after ${GATEWAY_METHOD_TIMEOUT_MS}ms`), { code: 'ETIMEDOUT' }));
      }, GATEWAY_METHOD_TIMEOUT_MS);
      timer.unref?.();
      Promise.resolve()
        .then(() => handler(params))
        .then(
          (res) => {
            clearTimeout(timer);
            resolveMethod(res);
          },
          (err) => {
            clearTimeout(timer);
            rejectMethod(err);
          },
        );
    });
  }
}
