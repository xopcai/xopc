/**
 * Configuration hot reload manager
 */

import { watch, type FSWatcher } from 'fs';

import { logger as log } from '../utils/logger.js';
import { diffConfigPaths } from './diff.js';
import { loadConfig } from './loader.js';
import { resolveModelsJsonPath } from './paths.js';
import { buildReloadPlan, type ReloadPlan } from './rules.js';
import type { Config } from './schema.js';

export interface HotReloadConfig {
  debounceMs: number;
  enabled: boolean;
}

export interface ReloadResult {
  success: boolean;
  plan?: ReloadPlan;
  error?: string;
}

export type ReloadCallback = (newConfig: Config) => void | Promise<void>;

export interface ReloadCallbacks {
  /** Invoked first on every non-restart hot reload so host config & runtime policies never drift. */
  onConfigApplied?: (newConfig: Config, plan: ReloadPlan) => void | Promise<void>;
  onTracingReload?: ReloadCallback;
  onModelsReload?: ReloadCallback;
  onChannelsReload?: ReloadCallback;
  onToolsReload?: ReloadCallback;
  onMcpReload?: ReloadCallback;
  onExtensionsReload?: (
    newConfig: Config,
    changedPaths: string[],
  ) => void | Promise<void>;
  onFullRestart?: ReloadCallback;
}

export class ConfigHotReloader {
  private configPath: string;
  private callbacks: ReloadCallbacks;
  private watcher: FSWatcher | null = null;
  private modelsJsonWatcher: FSWatcher | null = null;
  private configDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private modelsDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private currentConfig: Config;
  private debounceMs: number;
  private enabled: boolean;

  constructor(
    configPath: string,
    initialConfig: Config,
    callbacks: ReloadCallbacks,
    options: HotReloadConfig = { debounceMs: 300, enabled: true },
  ) {
    this.configPath = configPath;
    this.currentConfig = initialConfig;
    this.callbacks = callbacks;
    this.debounceMs = options.debounceMs;
    this.enabled = options.enabled;
  }

  start(): void {
    if (!this.enabled) {
      log.info('Config hot reload disabled');
      return;
    }

    try {
      this.watcher = watch(this.configPath, (eventType) => {
        if (eventType === 'change') {
          this.scheduleReload();
        }
      });
      log.info({ path: this.configPath }, 'Config hot reload enabled');
    } catch (err) {
      log.error({ err }, 'Failed to setup config watcher');
    }

    this.startModelsJsonWatcher();
  }

  async stop(): Promise<void> {
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
    if (this.modelsJsonWatcher) {
      this.modelsJsonWatcher.close();
      this.modelsJsonWatcher = null;
    }
    if (this.configDebounceTimer) {
      clearTimeout(this.configDebounceTimer);
      this.configDebounceTimer = null;
    }
    if (this.modelsDebounceTimer) {
      clearTimeout(this.modelsDebounceTimer);
      this.modelsDebounceTimer = null;
    }
    log.info('Config hot reload stopped');
  }

  private scheduleReload(): void {
    if (this.configDebounceTimer) {
      clearTimeout(this.configDebounceTimer);
    }
    this.configDebounceTimer = setTimeout(() => {
      this.configDebounceTimer = null;
      void this.reload();
    }, this.debounceMs);
  }

  private startModelsJsonWatcher(): void {
    const modelsJsonPath = resolveModelsJsonPath();
    try {
      this.modelsJsonWatcher = watch(modelsJsonPath, (eventType) => {
        if (eventType === 'change') {
          this.scheduleModelsJsonReload();
        }
      });
      log.info({ path: modelsJsonPath }, 'models.json hot reload enabled');
    } catch {
      log.debug({ path: modelsJsonPath }, 'models.json not found, skipping watcher');
    }
  }

  private scheduleModelsJsonReload(): void {
    if (this.modelsDebounceTimer) {
      clearTimeout(this.modelsDebounceTimer);
    }
    this.modelsDebounceTimer = setTimeout(() => {
      this.modelsDebounceTimer = null;
      log.info('models.json changed on disk — refreshing ModelRegistry');
      if (this.callbacks.onModelsReload) {
        void Promise.resolve(this.callbacks.onModelsReload(this.currentConfig));
      }
    }, this.debounceMs);
  }

  async reload(): Promise<ReloadResult> {
    try {
      log.info('Reloading configuration...');
      const newConfig = loadConfig(this.configPath);
      const changedPaths = diffConfigPaths(this.currentConfig, newConfig);

      if (changedPaths.length === 0) {
        log.debug('No config changes detected');
        return { success: true };
      }

      log.info({ changedPaths }, 'Config changes detected');
      const plan = buildReloadPlan(changedPaths);
      await this.applyReload(plan, newConfig);
      this.currentConfig = newConfig;

      return { success: true, plan };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log.error({ err, configPath: this.configPath, errorMessage: error }, `Config hot reload failed: ${error}`);
      return { success: false, error };
    }
  }

  private async applyReload(plan: ReloadPlan, newConfig: Config): Promise<void> {
    if (plan.requiresRestart) {
      log.info(
        { restartPaths: plan.restartPaths },
        'Config changes require gateway restart',
      );
      if (this.callbacks.onFullRestart) {
        await Promise.resolve(this.callbacks.onFullRestart(newConfig));
      }
      return;
    }

    if (!plan.requiresHotReload) {
      log.info({ plan }, 'Config hot reload completed');
      return;
    }

    // Always commit the new config snapshot into the host before running section hooks.
    await Promise.resolve(this.callbacks.onConfigApplied?.(newConfig, plan));

    const matchesRoot = (p: string, root: string) => p === root || p.startsWith(`${root}.`);
    const extensionPaths = plan.hotPaths.filter((p) => matchesRoot(p, 'extensions'));
    const hasSection = (...roots: string[]) =>
      plan.hotPaths.some((p) => roots.some((root) => matchesRoot(p, root)));

    if (hasSection('observability')) {
      await Promise.resolve(this.callbacks.onTracingReload?.(newConfig));
    }
    if (hasSection('providers', 'modelsDev', 'modelCatalog')) {
      await Promise.resolve(this.callbacks.onModelsReload?.(newConfig));
    }
    if (hasSection('channels')) {
      await Promise.resolve(this.callbacks.onChannelsReload?.(newConfig));
    }
    if (hasSection('tools')) {
      await Promise.resolve(this.callbacks.onToolsReload?.(newConfig));
    }
    if (hasSection('mcp', 'connectors')) {
      await Promise.resolve(this.callbacks.onMcpReload?.(newConfig));
    }
    if (extensionPaths.length > 0 && this.callbacks.onExtensionsReload) {
      await Promise.resolve(this.callbacks.onExtensionsReload(newConfig, extensionPaths));
    }

    log.info({ plan }, 'Config hot reload completed');
  }

  async triggerReload(): Promise<ReloadResult> {
    return this.reload();
  }

  syncCurrentConfig(config: Config): void {
    this.currentConfig = config;
  }

  getConfig(): Config {
    return this.currentConfig;
  }

  isEnabled(): boolean {
    return this.enabled;
  }
}

export { diffConfigPaths } from './diff.js';
export { buildReloadPlan, matchReloadRule, BASE_RELOAD_RULES } from './rules.js';
