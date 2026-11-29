/**
 * GatewayConfigCoordinator — owns config persistence, hot-reload, and the
 * per-section reload handlers.
 *
 * Was 350 lines of `GatewayService` covering nine concerns:
 *   - manual `reloadConfig()` (CLI/UI trigger)
 *   - `saveConfig()` / `updateConfig()` (PATCH /api/config)
 *   - `setExtensionActivationTarget` (extension lifecycle)
 *   - `afterWeixinCredentialsPersisted` / `afterFeishuCredentialsPersisted`
 *     (QR-login follow-ups that bypass the watcher)
 *   - `ConfigHotReloader` (fs.watch → debounced per-section dispatch)
 *   - Section reload handlers (models / agents / channels /
 *     tools / mcp / extensions)
 *   - `scheduleChannelPluginsAfterPersist` (coalesces rapid saves so
 *     Telegram/Weixin do not stop/start repeatedly)
 *
 * Pulled out so the gateway composition root stays focused on lifecycle, and
 * each handler is reachable from one place when adding a new config section.
 *
 * **Config state ownership.** `GatewayService.config` is still the single
 * source of truth — this coordinator reads it via `getConfig()` and writes it
 * back via `setConfig()` after every reload / persist. We pass through rather
 * than holding our own copy so other coordinators (sessions, marketplace,
 * agent runner) see the latest config the moment a reload commits.
 */
import { isDeepStrictEqual } from 'node:util';

import { configureTracing } from '../../observability/runtime.js';
import type { Config } from '../../config/schema.js';
import type { Config as SurfaceConfig } from '../../config/config-surface.js';
import type { AgentService } from '../../agent/service.js';
import type { ChannelManager } from '../../channels/manager.js';
import type { ExtensionLoader } from '../../extensions/loader.js';
import type { MessageBus } from '../../infra/bus/index.js';
import { ConfigHotReloader } from '../../config/reload.js';
import { loadConfig, saveConfig as writeConfigToDisk } from '../../config/index.js';
import { sanitizeTunnelConfig } from '../../tunnel/tunnel-config.js';
import { getModelRegistry } from '../../providers/index.js';
import { evictAllEmbeddedSessionRunners } from '../../agent/embedded/session-runner.js';
import { reloadImageGenerationProviders } from '../../agent/image/generation/provider-registry.js';
import { computeExtensionActivationPatch } from '../../extensions/bundled-extension-activation.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('GatewayConfigCoordinator');

export interface GatewayConfigCoordinatorOptions {
  configPath: string;
  bus: MessageBus;
  /** Hot reload (fs.watch) — disabled in tests / certain CLI modes. */
  enableHotReload: boolean;
  getConfig: () => Config;
  /** Writes the new config back into `GatewayService.config`. */
  setConfig: (next: Config) => void;
  getAgentService: () => AgentService;
  getChannelManager: () => ChannelManager;
  getExtensionLoader: () => ExtensionLoader | null;
  /** Sync deterministic user-model maintenance automations after config changes. */
  reconcileMemoryMaintenanceAutomations: () => Promise<void>;
  /** Latest channel status snapshot for the `channels.status` event. */
  getChannelsStatus: () => unknown;
  /** Realtime emit used for `config.reload` and `channels.status`. */
  emit: (type: string, payload: unknown) => void;
}

export class GatewayConfigCoordinator {
  private readonly opts: GatewayConfigCoordinatorOptions;
  private configReloader: ConfigHotReloader | null = null;
  private channelReloadFlushPromise: Promise<void> | null = null;
  private channelReloadPending = false;
  private configWrite: Promise<unknown> = Promise.resolve();

  constructor(opts: GatewayConfigCoordinatorOptions) {
    this.opts = opts;
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────

  /** Start the fs.watch-based reloader (idempotent — only starts once). */
  startHotReloader(): void {
    if (this.configReloader) return;
    this.configReloader = new ConfigHotReloader(
      this.opts.configPath,
      this.opts.getConfig(),
      {
        onConfigApplied: async (next, plan) => {
          this.opts.setConfig(next);
          if (sanitizeTunnelConfig(next)) {
            await writeConfigToDisk(next, this.opts.configPath);
          }
          this.opts.getAgentService().applyRuntimeConfiguration(next);
          await this.opts.reconcileMemoryMaintenanceAutomations().catch((err) => {
            const em = err instanceof Error ? err.message : String(err);
            log.warn({ err, errorMessage: em }, `Memory maintenance automation refresh after hot reload failed: ${em}`);
          });
          this.opts.emit('config.reload', {
            section: 'hot',
            requiresRestart: false,
            changedPaths: plan.hotPaths,
          });
        },
        onTracingReload: async (next) => { await configureTracing(next.observability?.tracing); },
        onModelsReload: (newConfig) => this.handleModelsReload(newConfig),
        onChannelsReload: (newConfig) => this.handleChannelsReload(newConfig),
        onToolsReload: (newConfig) => this.handleToolsReload(newConfig),
        onMcpReload: (newConfig) => this.handleMcpReload(newConfig),
        onExtensionsReload: async (newConfig, changedPaths) => {
          await this.handleExtensionsReload(newConfig, changedPaths);
        },
        onFullRestart: (newConfig) => {
          log.warn(
            { requiresProcessRestart: true, hint: 'Restart the gateway process (hot reload cannot apply this change).' },
            'Config reload: full gateway restart required — see prior "restartPaths" info log',
          );
          this.opts.setConfig(newConfig);
          this.opts.emit('config.reload', { section: 'full', requiresRestart: true });
        },
      },
      {
        debounceMs: 300,
        enabled: this.opts.enableHotReload,
      }
    );
    this.configReloader.start();
  }

  async stopHotReloader(): Promise<void> {
    if (this.configReloader) {
      await this.configReloader.stop();
      this.configReloader = null;
    }
  }

  // ── Manual reload (UI trigger) ─────────────────────────────────────────

  async reloadConfig(): Promise<{ reloaded: boolean; error?: string }> {
    if (!this.configReloader) {
      return { reloaded: false, error: 'Config reloader not initialized' };
    }
    const result = await this.configReloader.triggerReload();
    return { reloaded: result.success, error: result.error };
  }

  // ── Persist (PATCH /api/config, marketplace install, etc.) ─────────────

  async saveConfig(config: Config, expectedConfig = this.opts.getConfig(), beforeCommit?: () => void): Promise<{ saved: boolean; error?: string; persisted?: boolean; conflict?: boolean }> {
    const candidate = structuredClone(config), expected = structuredClone(expectedConfig);
    return this.queueConfigWrite(async () => {
      if (!isDeepStrictEqual(this.opts.getConfig(), expected)) return { saved: false, conflict: true, error: 'Configuration changed before saving. Please retry.' };
      beforeCommit?.();
      return this.persistConfig(candidate);
    });
  }

  private async queueConfigWrite<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.configWrite.catch(() => {}).then(operation);
    this.configWrite = next;
    return next;
  }

  private async persistConfig(config: Config): Promise<{ saved: boolean; error?: string; persisted?: boolean }> {
    let persisted = false;
    try {
      await this.writeConfigAndReloadFromDisk(config, () => { persisted = true; });
      this.scheduleChannelPluginsAfterPersist();
      return { saved: true };
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.error({ err, errorMessage: em, phase: 'infra.config' }, `Failed to save config: ${em}`);
      return { saved: false, error: em, persisted };
    }
  }

  /** Merge partial updates into `currentConfig` and persist. */
  async updateConfig(updates: Partial<Config>): Promise<{ updated: boolean; error?: string }> {
    const patch = structuredClone(updates);
    return this.queueConfigWrite(async () => {
      const result = await this.persistConfig({ ...this.opts.getConfig(), ...patch });
      return { updated: result.saved, ...(result.error ? { error: result.error } : {}) };
    });
  }

  /**
   * Persist `extensions.enabled` / `extensions.disabled` for a discovered extension.
   * Extensions hot-load on enable;
   * disable still needs a gateway restart to unload.
   */
  async setExtensionActivationTarget(
    extensionId: string,
    wanted: boolean,
  ): Promise<{ ok: boolean; error?: string; requiresGatewayRestart: boolean }> {
    const loader = this.opts.getExtensionLoader();
    if (!loader) {
      return { ok: false, error: 'Extension loader unavailable', requiresGatewayRestart: false };
    }
    const id = extensionId.trim();
    if (!id) {
      return { ok: false, error: 'Invalid extension id', requiresGatewayRestart: false };
    }
    const previousConfig = this.opts.getConfig();
    const discovered = loader.discoverExtensions().find((ext) => ext.id === id);
    const patch = computeExtensionActivationPatch(loader, previousConfig, id, wanted);
    if (patch.ok === false) {
      return { ok: false, error: patch.error, requiresGatewayRestart: false };
    }
    const nextExtensions: Record<string, unknown> = { ...patch.extensions };
    if (wanted && discovered && discovered.source !== 'bundled') {
      const sec =
        nextExtensions.security && typeof nextExtensions.security === 'object' && !Array.isArray(nextExtensions.security)
          ? { ...(nextExtensions.security as Record<string, unknown>) }
          : {};
      const allow = Array.isArray(sec.allow)
        ? [...sec.allow.filter((x): x is string => typeof x === 'string')]
        : [];
      if (!allow.includes(id)) {
        allow.push(id);
      }
      nextExtensions.security = { ...sec, allow };
    }
    const newConfig = { ...previousConfig, extensions: nextExtensions } as Config;
    const saved = await this.saveConfig(newConfig);
    if (!saved.saved) {
      return { ok: false, error: saved.error ?? 'Failed to save config', requiresGatewayRestart: false };
    }
    loader.setConfig(this.opts.getConfig() as unknown as SurfaceConfig);

    const declaresChannels = Boolean(
      discovered?.manifest.kind === 'channel' ||
      discovered?.manifest.contracts?.channels?.length ||
      Object.keys(discovered?.manifest.channelContributions ?? {}).length,
    );
    let requiresGatewayRestart = declaresChannels;
    if (wanted) {
      try {
        loader.invalidateManifestCache();
        await loader.loadByActivationPlan();
        await loader.startServices();
        if (!loader.getRegistry().extensions.has(id)) {
          const lastError = loader
            .getDiagnostics()
            .getForExtension(id)
            .filter((entry) => entry.level === 'error')
            .at(-1)?.message;
          await this.saveConfig(previousConfig);
          loader.setConfig(this.opts.getConfig() as unknown as SurfaceConfig);
          return {
            ok: false,
            error: lastError ?? `Extension "${id}" failed to activate`,
            requiresGatewayRestart: false,
          };
        }
      } catch (err) {
        const em = err instanceof Error ? err.message : String(err);
        log.warn(
          { err, extensionId: id, errorMessage: em },
          `Extension hot-load after activation failed: ${em}`,
        );
        requiresGatewayRestart = true;
      }
    } else if (!declaresChannels) {
      await loader.unloadExtension(id);
    }

    this.opts.emit('config.reload', { section: 'extensions', source: 'extension-activation' });
    return { ok: true, requiresGatewayRestart };
  }

  // ── QR-login follow-ups (bypass fs watcher) ────────────────────────────

  async afterWeixinCredentialsPersisted(): Promise<void> {
    const next = loadConfig(this.opts.configPath);
    this.opts.setConfig(next);
    this.opts.getAgentService().applyRuntimeConfiguration(next);
    this.configReloader?.syncCurrentConfig(next);
    await this.handleChannelsReload(next);
    const { weixinPlugin } = await import('../../channels/weixin/index.js');
    await weixinPlugin.reloadMonitorsWithConfig(this.opts.getConfig(), this.opts.bus);
    log.info('Weixin monitors restarted after credential login');
  }

  async afterFeishuCredentialsPersisted(): Promise<void> {
    const next = loadConfig(this.opts.configPath);
    this.opts.setConfig(next);
    this.opts.getAgentService().applyRuntimeConfiguration(next);
    this.configReloader?.syncCurrentConfig(next);
    await this.handleChannelsReload(next);
    log.info('Feishu config applied after QR setup');
  }

  // ── Section reload handlers (also used by manual triggers) ─────────────

  /**
   * Apply `latest.channels` to every registered channel plugin (Telegram,
   * Weixin, extensions). Single runtime path for: file watcher hot reload, API
   * saves, and Weixin QR follow-up.
   */
  async handleChannelsReload(newConfig: Config): Promise<void> {
    log.debug('Reloading channels config...');
    this.opts.setConfig(newConfig);
    await this.opts.getChannelManager().updateConfig(newConfig);
    this.opts.emit('config.reload', { section: 'channels' });
    this.opts.emit('channels.status', { channels: this.opts.getChannelsStatus() });
    log.debug('Channels config reloaded');
  }

  // ── Internals ──────────────────────────────────────────────────────────

  private handleModelsReload(newConfig: Config): void {
    log.debug('Reloading models config...');
    this.opts.setConfig(newConfig);
    getModelRegistry().refresh();
    reloadImageGenerationProviders();
    this.opts.emit('config.reload', { section: 'models' });
    log.debug('Models config reloaded');
  }

  isChannelReloadInFlight(): boolean {
    return this.channelReloadPending || this.channelReloadFlushPromise !== null;
  }

  /**
   * Coalesces rapid saves so Telegram/Weixin do not stop/start repeatedly.
   * The persist path schedules the channel apply; the same coalescer absorbs
   * follow-up saves until the first flush settles.
   */
  private scheduleChannelPluginsAfterPersist(): void {
    this.channelReloadPending = true;
    if (this.channelReloadFlushPromise) return;
    this.channelReloadFlushPromise = (async () => {
      try {
        while (this.channelReloadPending) {
          this.channelReloadPending = false;
          await this.handleChannelsReload(this.opts.getConfig());
        }
      } catch (err) {
        const em = err instanceof Error ? err.message : String(err);
        log.error({ err, errorMessage: em }, `Channel reload after persist failed: ${em}`);
      } finally {
        this.channelReloadFlushPromise = null;
        if (this.channelReloadPending) {
          this.scheduleChannelPluginsAfterPersist();
        }
      }
    })();
  }

  private handleToolsReload(newConfig: Config): void {
    log.debug('Reloading tools config...');
    this.opts.setConfig(newConfig);
    this.opts.emit('config.reload', { section: 'tools' });
    log.debug('Tools config reloaded');
  }

  private handleMcpReload(newConfig: Config): void {
    log.debug('Reloading MCP config...');
    this.opts.setConfig(newConfig);
    evictAllEmbeddedSessionRunners('mcp_config_reload');
    this.opts.emit('config.reload', { section: 'mcp' });
    log.debug('MCP config reloaded');
  }

  /** Dispatch config hot reload to extensions that registered `registerReload`. */
  private async handleExtensionsReload(
    newConfig: Config,
    changedPaths: string[],
  ): Promise<void> {
    this.opts.setConfig(newConfig);
    const loader = this.opts.getExtensionLoader();
    loader?.setConfig(newConfig as unknown as SurfaceConfig);

    if (!loader) {
      this.opts.emit('config.reload', {
        section: 'extensions',
        source: 'extension-reload',
        changedPaths,
      });
      return;
    }

    const registry = loader.getRegistry();
    const matchingRegs = registry.getMatchingReloadRegistrations(changedPaths);

    if (matchingRegs.length === 0) {
      log.debug({ changedPaths }, 'No extension reload handlers matched');
      this.opts.emit('config.reload', {
        section: 'extensions',
        source: 'extension-reload',
        changedPaths,
      });
      return;
    }

    for (const reg of matchingRegs) {
      const relevantPaths = changedPaths.filter(
        (p) =>
          reg.configPrefixes.length === 0 ||
          reg.configPrefixes.some(
            (prefix) => p === prefix || p.startsWith(`${prefix}.`),
          ),
      );

      log.info(
        { extensionId: reg.extensionId, relevantPaths },
        'Calling extension reload handler',
      );

      try {
        const result = await reg.handler(newConfig, relevantPaths);
        if (result.success) {
          log.info({ extensionId: reg.extensionId }, 'Extension reload succeeded');
        } else {
          log.warn(
            { extensionId: reg.extensionId, error: result.error },
            `Extension reload reported failure: ${result.error ?? 'unknown'}`,
          );
        }
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        log.error(
          { err, extensionId: reg.extensionId, errorMessage },
          `Extension reload handler threw: ${errorMessage}`,
        );
      }
    }

    this.opts.emit('config.reload', {
      section: 'extensions',
      source: 'extension-reload',
      changedPaths,
    });
  }

  /**
   * Persist and replace `currentConfig` with the validated file contents so
   * runtime matches disk (PATCH merge objects can drift from Zod-normalized
   * output).
   */
  private async writeConfigAndReloadFromDisk(configToWrite: Config, onPersisted?: () => void): Promise<void> {
    await writeConfigToDisk(configToWrite, this.opts.configPath);
    onPersisted?.();
    // Keep subsequent writes based on the committed file even if reload fails.
    this.opts.setConfig(structuredClone(configToWrite));
    const reloaded = loadConfig(this.opts.configPath);
    this.opts.setConfig(reloaded);
    await configureTracing(reloaded.observability?.tracing);
    if (sanitizeTunnelConfig(reloaded)) {
      await writeConfigToDisk(reloaded, this.opts.configPath);
    }
    this.opts.getAgentService().applyRuntimeConfiguration(reloaded);
    await this.opts.reconcileMemoryMaintenanceAutomations().catch((err) => {
      const em = err instanceof Error ? err.message : String(err);
      log.warn({ err, errorMessage: em }, `Memory maintenance automation refresh after save failed: ${em}`);
    });
    // Align watcher baseline before channel hooks run so fs `change` does not
    // re-apply the same diff concurrently.
    this.configReloader?.syncCurrentConfig(reloaded);
  }
}
