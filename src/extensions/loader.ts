/**
 * Extension Loader and Registry
 * 
 * Supports three-tier extension storage:
 * 1. Workspace level (workspace/.extensions/) - highest priority
 * 2. Global level (~/.xopc/extensions/) - shared across workspaces
 * 3. Bundled level (xopc/extensions/) - shipped with xopc
 */

import { existsSync, lstatSync, readFileSync } from 'fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LOCAL_APP_RUNTIME_ENTRY, LOCAL_APP_RUNTIME_SOURCE } from '../local-apps/runtime-entry.js';
import { resolveDefaultAgentId } from '../agent/agent-scope.js';
import {
  resolveAgentWorkspaceDir,
  resolveExtensionsDir,
  resolveWorkspaceExtensionsDir,
  resolveBundledExtensionsDir,
} from '../config/paths.js';
import type { Config } from '../config/config-surface.js';
import type { MessageBus } from '../infra/bus/index.js';
import type { SessionIndex } from '../session/manager.js';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type {
  ExtensionApi,
  ExtensionModule,
  ExtensionManifest,
  ResolvedExtensionConfig,
  DiscoveredExtension,
} from './types/index.js';
import type { ActivationContext } from './activation-planner.js';
import { ActivationPlanner, type ActivationLoadPhase } from './activation-planner.js';
import { mergeActivationContext } from './activation-context.js';
import {
  areExtensionsGloballyDisabled,
  discoverExtensionsFromDisk,
  type DiscoverConfig,
  type ExtensionLoaderOptions,
  type ExtensionSourceOrigin,
} from './discover-extensions.js';
import type { ExtensionMetadataSnapshot } from './extension-metadata-snapshot.js';
import { ManifestRegistry } from './manifest-registry.js';
import { normalizeExtensionManifest } from './normalize-manifest.js';
import { checkEngineCompatibility } from './engine-check.js';
import { ensureExtensionProdDependencies, needsExtensionProdDependencies } from './install.js';
import { containedPath } from './agent-plugins/contained-path.js';
import { PACKAGE_VERSION } from '../package-version.js';
import { ExtensionApiImpl, createExtensionLogger, createPathResolver } from './api.js';
import { validateSpeechProviderContracts } from './speech-provider-contracts.js';
import { validateMediaUnderstandingProviderContracts } from './media-provider-contracts.js';
import { createLogger, createServiceLogger } from '../utils/logger.js';
import { validateExtensionConfig } from './config-validation.js';
import { loadBundledStartupModule } from './bundled-startup-modules.js';
import {
  checkExtensionApiCompatibility,
  EXTENSION_API_VERSION,
  EXTENSION_UI_API_VERSION,
} from './api-version.js';

//  Security imports
import {
  checkExtensionPathSafety,
  checkExtensionDirSafety,
  isExtensionAllowed,
  provenanceTracker,
  logSecurityIssue,
  DEFAULT_SECURITY_CONFIG,
  type SecurityConfig,
  // Note: ExtensionSourceOrigin is defined locally in this file
} from './security.js';

//  Provider imports
import { getProviderRegistry, type ProviderPluginRegistry } from '../providers/plugin-registry.js';

//  Slot imports
import {
  getSlotRegistry,
  type SlotRegistry,
  type SlotKey,
} from './slots.js';

//  Diagnostics imports
import {
  getExtensionCache,
  getExtensionDiagnostics,
  type ExtensionLoaderCache,
  type ExtensionDiagnostics,
} from './diagnostics.js';

const EXTENSION_MANIFEST_FILE = 'xopc.extension.json';
const DEFAULT_LIFECYCLE_TIMEOUT_MS = 20_000;

const log = createLogger('ExtensionLoader');

function withExtensionTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (timeoutMs <= 0 || !Number.isFinite(timeoutMs)) return promise;
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      rejectPromise(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolvePromise(val);
      },
      (err) => {
        clearTimeout(timer);
        rejectPromise(err);
      },
    );
  });
}

const DEFAULT_EXTENSION_LOAD_CONCURRENCY = 4;

async function mapWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) {
    return;
  }
  const queue = [...items];
  const workerCount = Math.min(Math.max(1, concurrency), queue.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (queue.length > 0) {
        const item = queue.shift();
        if (item === undefined) {
          break;
        }
        await fn(item);
      }
    }),
  );
}

export type { ExtensionLoaderOptions, ExtensionSourceOrigin } from './discover-extensions.js';
export { areExtensionsGloballyDisabled } from './discover-extensions.js';

import { ExtensionRegistryImpl } from './extension-registry-impl.js';
export { ExtensionRegistryImpl } from './extension-registry-impl.js';

// ============================================================================
// Extension Loader
// ============================================================================

export interface ActivationPlanLoadOptions extends Partial<ActivationContext> {
  phase?: ActivationLoadPhase | 'all';
}

export class ExtensionLoader {
  private registry: ExtensionRegistryImpl;
  private options: ExtensionLoaderOptions;
  private extensionInstances: Map<string, ExtensionApi> = new Map();
  private startedServiceIds = new Set<string>();
  private _appConfig?: Config;
  private _runtimeContext?: {
    bus?: MessageBus;
    sessionManager?: SessionIndex;
    scheduleWebchatContinuation?: (conversationId: string, message: string) => void;
    setLabel?: (entryId: string, label: string | undefined) => void;
    sendUserMessage?: import('./types/index.js').ExtensionRuntime['sendUserMessage'];
    appendEntry?: import('./types/index.js').ExtensionRuntime['appendEntry'];
    sendMessage?: import('./types/index.js').ExtensionRuntime['sendMessage'];
  };
  
  //  Security
  private securityConfig: SecurityConfig;
  
  //  Provider Registry
  private providerRegistry: ProviderPluginRegistry;
  
  //  Slot Registry & Config
  private slotRegistry: SlotRegistry;
  private slotsConfig: Partial<Record<SlotKey, string>> = {};
  private reloadNonces = new Map<string, number>();
  
  //  Cache and Diagnostics
  private cache: ExtensionLoaderCache;
  private diagnostics: ExtensionDiagnostics;

  /** Manifest-only registry cache (no runtime module load). */
  private manifestRegistry: ManifestRegistry | null = null;
  private manifestSnapshot: ExtensionMetadataSnapshot | null = null;

  constructor(options?: ExtensionLoaderOptions) {
    this.registry = new ExtensionRegistryImpl();
    this.options = options || (() => {
      const aid = resolveDefaultAgentId();
      return {
        workspaceDir: resolveAgentWorkspaceDir(aid),
        extensionsDir: resolveWorkspaceExtensionsDir(aid),
      };
    })();

    // Initialize security config
    this.securityConfig = DEFAULT_SECURITY_CONFIG;
    
    // Initialize provider registry
    this.providerRegistry = getProviderRegistry();
    
    // Initialize slot registry
    this.slotRegistry = getSlotRegistry();
    
    // Initialize cache and diagnostics 
    this.cache = getExtensionCache();
    this.diagnostics = getExtensionDiagnostics();
  }

  /**
   * Reuse a pre-built metadata snapshot (avoids duplicate filesystem discovery).
   */
  setManifestSnapshot(snapshot: ExtensionMetadataSnapshot | null): void {
    this.manifestSnapshot = snapshot;
    this.manifestRegistry = snapshot?.manifestRegistry ?? null;
  }

  getManifestSnapshot(): ExtensionMetadataSnapshot | null {
    return this.manifestSnapshot;
  }

  /**
   * Set security configuration 
   */
  setSecurityConfig(config: Partial<SecurityConfig>): void {
    this.securityConfig = { ...this.securityConfig, ...config };
  }

  /**
   * Get security configuration 
   */
  getSecurityConfig(): SecurityConfig {
    return this.securityConfig;
  }

  /**
   * Get provider registry 
   */
  getProviderRegistry(): ProviderPluginRegistry {
    return this.providerRegistry;
  }

  /**
   * Get slot registry 
   */
  getSlotRegistry(): SlotRegistry {
    return this.slotRegistry;
  }

  /**
   * Get diagnostics 
   */
  getDiagnostics(): ExtensionDiagnostics {
    return this.diagnostics;
  }

  /**
   * Set configuration from main Config object 
   */
  setConfig(config: Config): void {
    this._appConfig = config;
    const rawExt = (config.extensions ?? {}) as Record<string, unknown>;
    const slots = (rawExt.slots && typeof rawExt.slots === 'object' ? rawExt.slots : {}) as Record<string, unknown>;
    if (typeof slots.memory === 'string' && slots.memory.trim()) {
      log.warn({ configuredMemorySlot: slots.memory }, 'Ignoring extensions.slots.memory because memory plugins are not supported');
      this.diagnostics.warn('config', 'extensions.slots.memory is ignored because memory plugins are not supported');
    }
    this.slotsConfig = {
      tts: typeof slots.tts === 'string' ? slots.tts : undefined,
      imageGeneration: typeof slots.imageGeneration === 'string' ? slots.imageGeneration : undefined,
      webSearch: typeof slots.webSearch === 'string' ? slots.webSearch : undefined,
    };

    const security = (rawExt.security && typeof rawExt.security === 'object' ? rawExt.security : undefined) as
      | Partial<SecurityConfig>
      | undefined;
    const topLevelAllow = Array.isArray(rawExt.allow)
      ? rawExt.allow.filter((x): x is string => typeof x === 'string')
      : [];
    const securityAllow = Array.isArray(security?.allow)
      ? security.allow.filter((x): x is string => typeof x === 'string')
      : [];
    this.securityConfig = {
      checkPermissions: security?.checkPermissions ?? DEFAULT_SECURITY_CONFIG.checkPermissions,
      allowUntrusted: security?.allowUntrusted ?? DEFAULT_SECURITY_CONFIG.allowUntrusted,
      allow: [...new Set([...topLevelAllow, ...securityAllow])],
      trackProvenance: security?.trackProvenance ?? DEFAULT_SECURITY_CONFIG.trackProvenance,
      allowPromptInjection: security?.allowPromptInjection ?? DEFAULT_SECURITY_CONFIG.allowPromptInjection,
    };
  }

  /**
   * Inject MessageBus and optional SessionManager for ExtensionApi.runtime (Gateway).
   */
  setRuntimeContext(ctx: {
    bus?: MessageBus;
    sessionManager?: SessionIndex;
    scheduleWebchatContinuation?: (conversationId: string, message: string) => void;
    setLabel?: (entryId: string, label: string | undefined) => void;
    sendUserMessage?: import('./types/index.js').ExtensionRuntime['sendUserMessage'];
    appendEntry?: import('./types/index.js').ExtensionRuntime['appendEntry'];
    sendMessage?: import('./types/index.js').ExtensionRuntime['sendMessage'];
  }): void {
    this._runtimeContext = ctx;
    // ExtensionApi snapshots `runtime` at construction and is tied to this loader's registry.
    // CLI startup loads extensions with `{ bus }` first; a global cache hit would reuse that
    // api for the gateway loader (no sessionManager, wrong registry) — breaks extensions that need SessionManager.
    this.cache.invalidate();
  }

  getRegistry(): ExtensionRegistryImpl {
    return this.registry;
  }

  /**
   * Build the manifest registry from filesystem manifests without loading extension code.
   */
  buildManifestRegistry(): ManifestRegistry {
    if (this.manifestRegistry) {
      return this.manifestRegistry;
    }
    const discovered = this.discoverExtensions();
    this.manifestRegistry = ManifestRegistry.fromDiscovered(discovered);
    return this.manifestRegistry;
  }

  /**
   * Plan activation from manifest metadata with pure logic.
   */
  planActivation(_context?: Partial<ActivationContext>): ActivationPlanner {
    return new ActivationPlanner(this.buildManifestRegistry());
  }

  /**
   * Load only extensions selected by the activation plan.
   */
  async loadByActivationPlan(context?: ActivationPlanLoadOptions): Promise<void> {
    if (areExtensionsGloballyDisabled(this._appConfig as DiscoverConfig | undefined)) {
      log.debug('Extension loading skipped (extensions globally disabled)');
      return;
    }

    const registry = this.buildManifestRegistry();
    const planner = new ActivationPlanner(registry);
    // Resolving provider credentials can touch disk; only do it for provider-triggered manifests.
    const needsProviderIds = registry.getAllEntries().some(({ manifest }) =>
      manifest.autoEnableWhenConfiguredProviders?.length || manifest.activation?.onProviders?.length,
    );
    const fullContext = mergeActivationContext(this._appConfig, needsProviderIds
      ? context
      : { ...context, configuredProviderIds: [] });
    const decisions = planner.plan(fullContext);
    let activatedIds = decisions
      .filter((d) => d.activated)
      .map((d) => d.extensionId)
      .sort((a, b) => a.localeCompare(b));

    const phase = context?.phase ?? 'all';
    if (phase === 'startup' || phase === 'deferred') {
      const phaseIds = new Set(planner.filterActivatedIdsByLoadPhase(activatedIds, phase, decisions));
      // Never block HTTP/readiness startup with network npm/pnpm self-healing for cold-restored
      // non-bundled extensions; shift them to the post-readiness `deferred` phase instead.
      for (const extensionId of activatedIds) {
        const entry = registry.getEntry(extensionId);
        if (!entry || entry.source === 'bundled') continue;
        if (!needsExtensionProdDependencies(entry.path)) continue;
        if (phase === 'startup') {
          if (phaseIds.delete(extensionId)) {
            log.info(
              { extensionId, extensionPath: entry.path },
              'Deferring extension with missing node_modules to post-readiness phase',
            );
          }
        } else {
          phaseIds.add(extensionId);
        }
      }
      activatedIds = activatedIds.filter((id) => phaseIds.has(id));
    }

    const concurrency = Number.parseInt(
      process.env.XOPC_EXTENSION_LOAD_CONCURRENCY ?? '',
      10,
    );
    const loadConcurrency = Number.isFinite(concurrency) && concurrency > 0
      ? concurrency
      : DEFAULT_EXTENSION_LOAD_CONCURRENCY;

    await mapWithConcurrency(activatedIds, loadConcurrency, async (extensionId) => {
      if (this.extensionInstances.has(extensionId)) {
        return;
      }
      const entry = registry.getEntry(extensionId);
      if (!entry) {
        log.debug(
          { extensionId },
          'Activation plan references extension id that was not discovered on disk',
        );
        return;
      }

      const config: ResolvedExtensionConfig = {
        id: extensionId,
        name: entry.manifest.name || extensionId,
        source: entry.source,
        path: entry.path,
        enabled: true,
        config: this.resolveExtensionConfig(extensionId),
      };

      await this.loadExtension(config);
    });
  }

  getManifestRegistry(): ManifestRegistry {
    return this.buildManifestRegistry();
  }

  invalidateManifestCache(): void {
    this.manifestSnapshot = null;
    this.manifestRegistry = null;
  }

  private resolveExtensionConfig(extensionId: string): Record<string, unknown> {
    if (!this._appConfig) return {};
    const extensionsConfig = (this._appConfig as Record<string, unknown>).extensions as
      | Record<string, unknown>
      | undefined;
    if (!extensionsConfig || typeof extensionsConfig !== 'object') return {};
    const raw = extensionsConfig[extensionId];
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return raw as Record<string, unknown>;
    }
    return {};
  }

  /**
   * Discover extensions from all three tiers:
   * 1. Workspace (.extensions/) - highest priority
   * 2. Global (~/.xopc/extensions/) - shared
   * 3. Bundled (xopc/extensions/) - lowest priority
   */
  discoverExtensions(): DiscoveredExtension[] {
    if (this.manifestSnapshot) {
      return this.manifestSnapshot.discovered;
    }
    return discoverExtensionsFromDisk(this.options, this._appConfig as DiscoverConfig | undefined);
  }

  /**
   * Load all discovered extensions
   */
  async loadAllExtensions(enabledIds?: string[]): Promise<void> {
    const extensions = this.discoverExtensions();

    for (const extension of extensions) {
      // If enabledIds specified, only load those
      if (enabledIds && !enabledIds.includes(extension.id)) {
        continue;
      }

      const config: ResolvedExtensionConfig = {
        id: extension.id,
        name: extension.manifest.name || extension.id,
        source: extension.source,
        path: extension.path,
        enabled: true,
        config: {},
      };

      await this.loadExtension(config);
    }
  }

  async loadExtensions(configs: ResolvedExtensionConfig[]): Promise<void> {
    for (const extensionConfig of configs) {
      if (extensionConfig.enabled) {
        await this.loadExtension(extensionConfig);
      }
    }
  }

  async loadExtension(config: ResolvedExtensionConfig): Promise<ExtensionApi | null> {
    try {
      // Resolve extension path using resolveExtensionPath
      let extensionPath: string | null;
      if (isAbsolute(config.path)) {
        extensionPath = config.path;
      } else {
        // Try to resolve extension ID to actual path
        extensionPath = resolveExtensionPath(config.path, this.options) ||
                     resolveExtensionPath(config.id, this.options);
      }
      
      if (!extensionPath) {
        log.error({ extensionId: config.id, path: config.path }, `Could not resolve extension path`);
        this.diagnostics.error(config.id, `Could not resolve extension path: ${config.path}`);
        return null;
      }

      log.debug({ extensionId: config.id, extensionPath }, 'Resolved extension path');

      // Security check: validate the extension directory against its parent tier root
      // so a top-level symlink cannot escape outside the extensions root.
      const source = config.source || 'bundled';
      const parentTierDir = dirname(resolve(extensionPath));
      const safetyResult = checkExtensionPathSafety(extensionPath, parentTierDir, source);

      if (this.securityConfig.checkPermissions && !safetyResult.safe) {
        logSecurityIssue(config.id, safetyResult);
        this.diagnostics.error(config.id, `Unsafe extension path: ${safetyResult.detail}`);
        log.error(
          { extensionId: config.id, reason: safetyResult.reason },
          'Extension blocked because its path is unsafe',
        );
        return null;
      }
      if (this.securityConfig.checkPermissions) {
        const directorySafety = checkExtensionDirSafety(extensionPath, extensionPath, source);
        if (!directorySafety.safe) {
          const firstIssue = directorySafety.issues[0];
          if (firstIssue) logSecurityIssue(config.id, firstIssue);
          const detail = firstIssue?.detail ?? 'Unsafe file in extension directory';
          this.diagnostics.error(config.id, detail);
          log.error({ extensionId: config.id, detail }, 'Extension directory safety check failed');
          return null;
        }
      }

      // Filesystem safety and publisher trust are independent boundaries. A safely-owned
      // directory must not bypass allowUntrusted=false for non-bundled code, except for
      // host-scaffolded Local UI Apps whose runtime entry matches xopc's inert stub byte-for-byte.
      if (
        source !== 'bundled' &&
        !isExtensionAllowed(config.id, this.securityConfig) &&
        !this.isVerifiedLocalUiApp(extensionPath, config.id, source)
      ) {
        if (this.extensionInstances.has(config.id)) {
          await this.unloadExtension(config.id);
        }
        this.diagnostics.error(config.id, 'Extension is not present in extensions.security.allow');
        log.error(
          { extensionId: config.id, source },
          'Extension blocked because it is not trusted by security policy',
        );
        return null;
      }

      // Trust checks must run before returning an active instance on this loader so a policy
      // change cannot keep previously-loaded third-party code authorized.
      if (this.extensionInstances.has(config.id)) {
        return this.extensionInstances.get(config.id)!;
      }

      // Track provenance 
      provenanceTracker.track(config.id, source);

      const manifest = this.loadManifest(extensionPath);
      if (!manifest) {
        log.error({ extensionId: config.id, extensionPath }, `Failed to load manifest for extension`);
        this.diagnostics.error(config.id, `Failed to load manifest`);
        return null;
      }

      if ((manifest.kind as string | undefined) === 'memory') {
        const reason = 'Memory extensions (kind: "memory") are not supported by xopc';
        log.warn({ extensionId: config.id }, reason);
        this.diagnostics.error(config.id, reason);
        return null;
      }

      if (!manifest.main || !/\.(js|mjs|cjs)$/i.test(manifest.main)) {
        const reason = `Extension manifest main must point at built JavaScript (.js/.mjs/.cjs): ${manifest.main ?? '(missing)'}`;
        log.warn({ extensionId: config.id, main: manifest.main }, reason);
        this.diagnostics.error(config.id, reason);
        return null;
      }

      if (!manifest.engines?.xopc) {
        const reason = 'Extension manifest must declare engines.xopc';
        log.warn({ extensionId: config.id }, reason);
        this.diagnostics.error(config.id, reason);
        return null;
      }
      const range = manifest.engines.xopc;
      const engineResult = checkEngineCompatibility(PACKAGE_VERSION, range);
      if (engineResult.parseWarning) {
        const reason = engineResult.reason ?? `Could not parse engines.xopc: ${range}`;
        log.warn({ extensionId: config.id, range, reason }, 'Extension engine range parse failure — skipping load');
        this.diagnostics.error(config.id, reason);
        return null;
      }
      if (!engineResult.compatible) {
        log.warn(
          { extensionId: config.id, range, currentVersion: PACKAGE_VERSION },
          'Extension engine requirement not met (engines.xopc) — skipping load',
        );
        this.diagnostics.error(
          config.id,
          engineResult.reason ?? 'Incompatible xopc version (engines.xopc)',
        );
        return null;
      }
      for (const [engineName, requiredRange, currentVersion] of [
        ['extensionApi', manifest.engines.extensionApi, EXTENSION_API_VERSION],
        ['extensionUiApi', manifest.engines.extensionUiApi, EXTENSION_UI_API_VERSION],
      ] as const) {
        const result = checkExtensionApiCompatibility(requiredRange, currentVersion, engineName);
        if (result.parseWarning || !result.compatible) {
          const reason = result.reason ?? `Incompatible engines.${engineName}`;
          log.warn({ extensionId: config.id, requiredRange, currentVersion }, reason);
          this.diagnostics.error(config.id, reason);
          return null;
        }
      }

      // Validate extension config against the complete JSON Schema.
      if (manifest.configSchema) {
        const result = validateExtensionConfig(
          manifest.configSchema,
          config.config ?? {},
        );
        if (result.valid === false) {
          log.error(
            { extensionId: config.id, validationErrors: result.errors },
            `Extension config validation failed: ${result.reason}`,
          );
          this.diagnostics.error(config.id, `Extension config validation failed: ${result.reason}`);
          return null;
        }
        log.debug({ extensionId: config.id }, 'Extension config validated');
      }

      // Self-heal missing production node_modules for restored non-bundled extensions
      // (e.g. Cloud Cell empty-volume restore or cross-machine backup restore).
      if (source !== 'bundled') {
        const depsResult = await ensureExtensionProdDependencies(extensionPath);
        if (!depsResult.ok) {
          log.error(
            { extensionId: config.id, extensionPath, errorMessage: depsResult.error },
            `Failed to restore extension dependencies: ${depsResult.error}`,
          );
          this.diagnostics.error(config.id, `Failed to restore extension dependencies: ${depsResult.error}`);
          return null;
        }
      }

      // Create extension API
      const extensionDir = extensionPath;
      const api = this.createExtensionApi(manifest, config, extensionDir);

      const timeoutMs = this.options.lifecycleTimeoutMs ?? DEFAULT_LIFECYCLE_TIMEOUT_MS;

      // Load extension module
      const module = await withExtensionTimeout(
        this.loadModule(extensionPath, manifest, source),
        timeoutMs,
        `Extension "${config.id}" module import`,
      );
      if (!module) {
        log.error({ extensionId: config.id }, `Failed to load module for extension`);
        this.diagnostics.error(config.id, `Failed to load module`);
        return null;
      }

      //  Check and claim slots
      const slotClaimed = this.claimExtensionSlots(config.id, manifest);
      if (!slotClaimed) {
        log.warn({ extensionId: config.id }, 'Skipping extension load because required slot is unavailable');
        return null;
      }

      // Initialize extension transactionally so a failed activation leaves no registrations behind.
      try {
        await withExtensionTimeout(
          this.initializeExtension(module, api, manifest),
          timeoutMs,
          `Extension "${config.id}" initialization`,
        );

        validateSpeechProviderContracts({
          extensionId: config.id,
          manifest,
          registeredProviderIds: (api as ExtensionApiImpl).getRegisteredSpeechProviderIds(),
          logger: api.logger,
        });

        validateMediaUnderstandingProviderContracts({
          extensionId: config.id,
          manifest,
          registeredProviderIds: (api as ExtensionApiImpl).getRegisteredMediaUnderstandingProviderIds(),
          logger: api.logger,
        });

        const apiImpl = api as unknown as { _getTools: () => Map<string, AgentTool> };
        for (const tool of apiImpl._getTools().values()) {
          this.registry.addTool(tool, config.id);
        }
      } catch (error) {
        (api as ExtensionApiImpl)._cleanup();
        this.registry.removeExtensionContributions(config.id);
        this.releaseExtensionSlots(config.id);
        throw error;
      }

      // Register to registry
      this.registry.addExtension({
        id: config.id,
        name: manifest.name,
        version: manifest.version,
        path: extensionPath,
        module,
        config: config.config,
        enabled: true,
        source: config.source,
      });

      this.extensionInstances.set(config.id, api);

      this.diagnostics.info(config.id, `Loaded extension: ${manifest.name}`);
      log.info({ name: manifest.name, id: manifest.id, source: config.source }, `Loaded extension`);

      return api;
    } catch (error) {
      log.error({ err: error, extensionId: config.id }, `Error loading extension`);
      this.diagnostics.error(config.id, `Error loading extension: ${error}`);
      return null;
    }
  }

  /**
   *  Claim extension slots based on manifest kind
   * Respects configured preferred plugin from config.extensions.slots
   */
  private claimExtensionSlots(extensionId: string, manifest: ExtensionManifest): boolean {
    const kind = manifest.kind as string;
    
    // Map extension kind to slot
    const slotMap: Record<string, SlotKey> = {
      'tts': 'tts',
      'speech-provider': 'tts',
      'web-search': 'webSearch',
    };
    
    const slotKey = slotMap[kind];
    if (!slotKey) {
      return true; // No slot required
    }
    
    // Check if slot is reserved for a different plugin in config
    const preferredPlugin = this.slotsConfig[slotKey];
    if (preferredPlugin && preferredPlugin !== extensionId) {
      log.info(
        { extensionId, slotKey, preferredPlugin },
        `Skipping slot claim: slot "${slotKey}" is reserved for "${preferredPlugin}"`
      );
      this.diagnostics.info(
        extensionId,
        `Slot "${slotKey}" is reserved for "${preferredPlugin}", skipping claim`
      );
      return false;
    }
    
    const claimed = this.slotRegistry.claim(slotKey, extensionId, null);
    if (!claimed) {
      this.diagnostics.warn(extensionId, `Slot "${slotKey}" already claimed by another extension`);
    }
    return claimed;
  }

  private releaseExtensionSlots(extensionId: string): void {
    for (const [key, claim] of this.slotRegistry.getAllClaims()) {
      if (claim.pluginId === extensionId) this.slotRegistry.release(key, extensionId);
    }
  }

  loadManifest(extensionPath: string): ExtensionManifest | null {
    const manifestPath = join(extensionPath, EXTENSION_MANIFEST_FILE);

    // First try to load xopc.extension.json
    if (existsSync(manifestPath)) {
      try {
        const raw = JSON.parse(readFileSync(manifestPath, 'utf-8'));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          log.error({ manifestPath }, 'Manifest root must be a JSON object');
          return null;
        }
        return normalizeExtensionManifest(raw as Record<string, unknown>);
      } catch (error) {
        log.error({ err: error, manifestPath }, `Failed to parse manifest`);
        return null;
      }
    }

    return null;
  }

  private isVerifiedLocalUiApp(
    extensionPath: string,
    extensionId: string,
    source: ExtensionSourceOrigin,
  ): boolean {
    if (source !== 'global' || !extensionId.startsWith('local-')) {
      return false;
    }
    const manifest = this.loadManifest(extensionPath);
    if (!manifest || manifest.id !== extensionId || manifest.main !== LOCAL_APP_RUNTIME_ENTRY || !manifest.ui?.main) {
      return false;
    }
    return this.hasIntactLocalAppRuntimeStub(extensionPath);
  }

  private hasIntactLocalAppRuntimeStub(extensionPath: string): boolean {
    const resolvedRoot = resolve(extensionPath);
    const runtimeEntryPath = resolve(extensionPath, LOCAL_APP_RUNTIME_ENTRY);
    if (!runtimeEntryPath.startsWith(`${resolvedRoot}${sep}`) || !existsSync(runtimeEntryPath)) {
      return false;
    }
    try {
      const stat = lstatSync(runtimeEntryPath);
      return stat.isFile() && readFileSync(runtimeEntryPath, 'utf8') === LOCAL_APP_RUNTIME_SOURCE;
    } catch {
      return false;
    }
  }

  private moduleEntryCandidates(
    extensionPath: string,
    manifest: ExtensionManifest,
    source: ExtensionSourceOrigin,
  ): string[] {
    if (!manifest.main) return [];
    if (isAbsolute(manifest.main)) {
      log.warn({ extensionId: manifest.id, main: manifest.main }, 'Blocked absolute manifest.main path');
      return [];
    }
    const primary = resolve(extensionPath, manifest.main);
    if (source !== 'bundled') {
      try {
        return [containedPath(extensionPath, primary)];
      } catch (error) {
        log.warn(
          { err: error, extensionId: manifest.id, main: manifest.main },
          'Blocked manifest.main path escaping extension directory',
        );
        return [];
      }
    }
    const extDirName = basename(extensionPath);
    const distFallback = resolve(extensionPath, '..', '..', 'dist', 'extensions', extDirName, manifest.main);
    const tsFallback = join(extensionPath, manifest.main.replace(/\.(m|c)?js$/i, '.$1ts'));
    const isTsSource = /\.(m|c)?ts$/i.test(fileURLToPath(import.meta.url));
    return isTsSource
      ? [...new Set([primary, tsFallback, distFallback])]
      : [...new Set([primary, distFallback, tsFallback])];
  }

  private async loadModule(
    extensionPath: string,
    manifest: ExtensionManifest,
    source: ExtensionSourceOrigin,
  ): Promise<ExtensionModule | null> {
    if (source === 'global' && manifest.main === LOCAL_APP_RUNTIME_ENTRY) {
      return this.hasIntactLocalAppRuntimeStub(extensionPath)
        ? (Object.freeze({}) as ExtensionModule)
        : null;
    }

    const candidates = this.moduleEntryCandidates(extensionPath, manifest, source);

    for (const fullPath of candidates) {
      const bundled = source === 'bundled' ? loadBundledStartupModule(fullPath, manifest.id) : undefined;
      if (bundled || existsSync(fullPath)) {
        try {
          if (!bundled) {
            const allowedExt = source === 'bundled' ? /\.(js|mjs|cjs|ts|mts|cts)$/i : /\.(js|mjs|cjs)$/i;
            if (!allowedExt.test(fullPath)) {
              throw new Error(`Extension runtime entry must be built JavaScript: ${manifest.main}`);
            }
          }
          const nonce = source !== 'bundled' ? this.reloadNonces.get(manifest.id) : undefined;
          const fileUrl = pathToFileURL(fullPath).href;
          const importUrl = nonce ? `${fileUrl}?reload=${nonce}` : fileUrl;
          const mod = await (bundled ?? import(importUrl));
          return mod.default || mod;
        } catch (error) {
          log.warn({ err: error, path: fullPath }, `Failed to load module`);
        }
      }
    }

    return null;
  }

  private createExtensionApi(
    manifest: ExtensionManifest,
    resolved: ResolvedExtensionConfig,
    extensionDir: string,
  ): ExtensionApi {
    const logger = createExtensionLogger(`[${manifest.id}]`);
    const resolvePath = createPathResolver(extensionDir, this.options.workspaceDir || '');

    const appConfig = this._appConfig ?? ({} as Config);
    const extensionOnly = (resolved.config ?? {}) as Record<string, unknown>;

    const runtime =
      this._appConfig && this._runtimeContext
        ? {
            config: this._appConfig,
            bus: this._runtimeContext.bus,
            log: logger,
            sessionManager: this._runtimeContext.sessionManager,
            scheduleWebchatContinuation: this._runtimeContext.scheduleWebchatContinuation,
            setLabel: this._runtimeContext.setLabel,
            sendUserMessage: this._runtimeContext.sendUserMessage,
            appendEntry: this._runtimeContext.appendEntry,
            sendMessage: this._runtimeContext.sendMessage,
          }
        : this._appConfig
          ? {
              config: this._appConfig,
              log: logger,
            }
          : undefined;

    const api = new ExtensionApiImpl(
      manifest.id,
      manifest.name,
      manifest.version,
      extensionDir,
      appConfig,
      extensionOnly,
      logger,
      resolvePath,
      this.registry,
      manifest.contracts ?? {},
      runtime,
    );
    if (manifest.reload?.configPrefixes?.length) {
      api._setReloadConfigPrefixes(manifest.reload.configPrefixes);
    }
    const manifestCommands = manifest.ui?.contributions?.commands;
    if (manifestCommands?.length) {
      (api as ExtensionApiImpl)._setManifestCommands(manifestCommands);
    }
    return api;
  }

  private async initializeExtension(
    module: ExtensionModule,
    api: ExtensionApi,
    _manifest: ExtensionManifest,
  ): Promise<void> {
    if (typeof module === 'function') {
      // Module is a function that receives the API
      await module(api);
    } else if (typeof module === 'object' && module.register) {
      // Module is a ExtensionDefinition with register method
      await module.register(api);
    }
    if (typeof module === 'object' && module.activate) {
      await module.activate(api);
    }
  }

  async startServices(): Promise<void> {
    const services = Array.from(this.registry.services.values());
    const timeoutMs = this.options.lifecycleTimeoutMs ?? DEFAULT_LIFECYCLE_TIMEOUT_MS;

    for (const service of services) {
      if (this.startedServiceIds.has(service.id)) continue;
      const serviceLog = createServiceLogger(service.id);
      try {
        if (service.start) {
          await withExtensionTimeout(
            Promise.resolve().then(() => service.start!()),
            timeoutMs,
            `Extension service "${service.id}" start`,
          );
        }
        this.startedServiceIds.add(service.id);
        serviceLog.info(`Started service`);
      } catch (error) {
        serviceLog.error({ err: error }, `Failed to start service`);
      }
    }
  }

  async stopServices(): Promise<void> {
    const services = Array.from(this.registry.services.values()).reverse();
    const timeoutMs = this.options.lifecycleTimeoutMs ?? DEFAULT_LIFECYCLE_TIMEOUT_MS;

    for (const service of services) {
      if (!this.startedServiceIds.has(service.id)) continue;
      const serviceLog = createServiceLogger(service.id);
      try {
        if (service.stop) {
          await withExtensionTimeout(
            Promise.resolve().then(() => service.stop!()),
            timeoutMs,
            `Extension service "${service.id}" stop`,
          );
          serviceLog.info(`Stopped service`);
        }
      } catch (error) {
        serviceLog.error({ err: error }, `Failed to stop service`);
      } finally {
        this.startedServiceIds.delete(service.id);
      }
    }
  }

  async unloadExtension(extensionId: string): Promise<boolean> {
    const api = this.extensionInstances.get(extensionId);
    const record = this.registry.getExtension(extensionId);
    if (!api || !record) return false;

    const timeoutMs = this.options.lifecycleTimeoutMs ?? DEFAULT_LIFECYCLE_TIMEOUT_MS;
    for (const service of this.registry.getServicesForExtension(extensionId).reverse()) {
      if (!this.startedServiceIds.has(service.id)) continue;
      try {
        if (service.stop) {
          await withExtensionTimeout(
            Promise.resolve().then(() => service.stop!()),
            timeoutMs,
            `Extension service "${service.id}" stop`,
          );
        }
      } catch (error) {
        log.error({ err: error, extensionId, serviceId: service.id }, 'Extension service stop failed');
      } finally {
        this.startedServiceIds.delete(service.id);
      }
    }

    const module = record.module;
    try {
      if (module && typeof module === 'object' && module.deactivate) {
        await withExtensionTimeout(
          Promise.resolve().then(() => module.deactivate!(api)),
          timeoutMs,
          `Extension "${extensionId}" deactivate`,
        );
      }
    } catch (error) {
      log.error({ err: error, extensionId }, 'Extension deactivation failed');
    } finally {
      (api as ExtensionApiImpl)._cleanup();
      this.registry.removeExtensionContributions(extensionId);
      this.releaseExtensionSlots(extensionId);
      this.extensionInstances.delete(extensionId);
      this.reloadNonces.set(extensionId, (this.reloadNonces.get(extensionId) ?? 0) + 1);
      this.cache.invalidate();
    }
    this.diagnostics.info(extensionId, 'Unloaded extension');
    return true;
  }

  async reloadExtension(extensionId: string): Promise<ExtensionApi | null> {
    const existing = this.registry.getExtension(extensionId);
    await this.unloadExtension(extensionId);
    this.invalidateManifestCache();
    const discovered = this.discoverExtensions().find((ext) => ext.id === extensionId);
    if (!discovered) {
      return null;
    }
    const rawExt = (this._appConfig?.extensions ?? {}) as Record<string, unknown>;
    const extCfg = (rawExt[extensionId] && typeof rawExt[extensionId] === 'object'
      ? rawExt[extensionId]
      : existing?.config ?? {}) as Record<string, unknown>;
    const api = await this.loadExtension({
      id: discovered.id,
      name: discovered.manifest.name || discovered.id,
      path: discovered.path,
      enabled: true,
      config: extCfg,
      source: discovered.source,
    });
    if (api) {
      await this.startServices();
    }
    return api;
  }

  async unloadAll(): Promise<void> {
    for (const extensionId of [...this.extensionInstances.keys()].reverse()) {
      await this.unloadExtension(extensionId);
    }
  }

  async shutdown(): Promise<void> {
    await this.stopServices();
    await this.unloadAll();
  }
}

// ============================================================================
// Utility Functions
// ============================================================================

export function resolveExtensionPath(id: string, _options: ExtensionLoaderOptions): string | null {
  const aid = resolveDefaultAgentId();
  // Priority 1: Workspace
  const workspacePath = join(resolveWorkspaceExtensionsDir(aid), id);
  if (existsSync(workspacePath)) return workspacePath;

  // Priority 2: Global
  const globalPath = join(resolveExtensionsDir(), id);
  if (existsSync(globalPath)) return globalPath;

  // Priority 3: Bundled
  const bundledDir = resolveBundledExtensionsDir();
  if (bundledDir) {
    const bundledPath = join(bundledDir, id);
    if (existsSync(bundledPath)) return bundledPath;
  }

  return null;
}

export function normalizeExtensionConfig(
  rawConfig: Record<string, unknown>,
): ResolvedExtensionConfig[] {
  const extensions: ResolvedExtensionConfig[] = [];

  const enabled = (rawConfig.enabled as string[]) || [];
  const disabled = (rawConfig.disabled as string[]) || [];

  // Parse enabled extensions
  for (const id of enabled) {
    const config = (rawConfig[id] as Record<string, unknown>) || {};
    extensions.push({
      id,
      name: id,
      source: 'config',
      path: id,
      enabled: true,
      config,
    });
  }

  // Parse disabled extensions
  for (const id of disabled) {
    if (!extensions.find((p) => p.id === id)) {
      const config = (rawConfig[id] as Record<string, unknown>) || {};
      extensions.push({
        id,
        name: id,
        source: 'config',
        path: id,
        enabled: false,
        config,
      });
    }
  }

  return extensions;
}
