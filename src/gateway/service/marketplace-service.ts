import { withPluginSkillCatalog, pluginSkillPreview } from '../../extensions/agent-plugins/skill-catalog.js';
/**
 * GatewayMarketplaceService — install / browse / remove for the two marketplaces
 * the gateway exposes:
 *
 *   • **Skills** (`~/.xopc/skills/managed/<id>`) — zip-bundled markdown skills
 *     pulled from a provider catalog (`agent/skills/skills-marketplace.ts`).
 *   • **Extensions** (`~/.xopc/extensions/<id>`) — full extension packages from
 *     the xopc-store.
 *
 * Owns the install/uninstall composite operations:
 *   - download zip → unpack → upsert lockfile → refresh loader → emit reload
 *   - rm dir → remove from `extensions.enabled` → refresh loader → emit reload
 *
 * Local-only skill management (install-from-zip, delete, enable/disable, list)
 * lives here too so callers (commands-skills routes) depend on a single narrow
 * service instead of the full `GatewayService`.
 */
import { existsSync, rmSync } from 'node:fs';

import { resolveDefaultAgentId } from '../../agent/agent-scope.js';
import type { Config } from '../../config/schema.js';
import type { AgentService } from '../../agent/service.js';
import type { ChannelManager } from '../../channels/manager.js';
import type { ExtensionLoader } from '../../extensions/loader.js';
import type {
  AgentSkillAvailabilityEntry,
  AgentSkillAvailabilityPayload,
  SkillCatalogEntry,
  SkillCatalogRuntimeMeta,
  WorkspaceTrustState,
} from '../../agent/agent-manager.js';
import type {
  ManagedSkillListItem,
} from '../../agent/skills/managed-store.js';
import type { SkillMarkdownPreviewPayload } from '../../agent/skills/types.js';
import type {
  MarketplaceCategoryOption,
  SkillsStoreListParams,
  UnifiedMarketplaceListResponse,
  UnifiedMarketplacePackageDetail,
} from '../../agent/skills/skills-marketplace.js';
import type { MarketplacePackageDetail } from '../../agent/skills/marketplace/adapters/store/store-api-client.js';
import {
  deleteManagedSkill as deleteManagedSkillDir,
  installSkillFromZip,
  listManagedSkillDirs,
} from '../../agent/skills/managed-store.js';
import { createSkillConfigManager } from '../../agent/skills/config.js';
import { removeSkillsLockEntry } from '../../agent/skills/hub-lock.js';
import type { HubPullResult } from '../../agent/skills/hub-pull.js';
import {
  normalizeSkillInstallTarget,
  type SkillInstallTarget,
} from '../../agent/skills/install-target.js';
import {
  resolveWorkspaceSkillsDir,
  resolveWorkspaceSkillsLockPath,
} from '../../agent/skills/workspace-skills-dir.js';
import { getExtensionLockfileManager } from '../../extensions/lockfile.js';
import { resolveExtensionsDir, resolveStateDir } from '../../config/paths.js';
import { createLogger } from '../../utils/logger.js';
import { AgentPluginStore } from '../../extensions/agent-plugins/store.js';
import { isAgentPluginArchive, withAgentPluginArchive } from '../../extensions/agent-plugins/sources.js';

const log = createLogger('Gateway:Marketplace');

export interface GatewayMarketplaceServiceOptions {
  getConfig: () => Config;
  getAgentService: () => AgentService;
  getExtensionLoader: () => ExtensionLoader | null;
  getChannelManager: () => ChannelManager;
  getWorkspacePath: () => string;
  saveConfig: (config: Config) => Promise<{ saved: boolean; error?: string }>;
  emit: (type: string, payload: unknown) => void;
  onStateMutated?: (reason: string) => void;
}

export interface SkillInstallAvailability {
  skillId: string;
  skillName?: string;
  loaded: boolean;
  enabled?: boolean;
  defaultAgentId: string;
  availableForDefaultAgent?: boolean;
  unavailableReason?: AgentSkillAvailabilityEntry['unavailableReason'];
  diagnostics: SkillCatalogRuntimeMeta['diagnostics'];
}

export interface SkillInstallResultPayload {
  skillId: string;
  path: string;
  target?: SkillInstallTarget;
  availability: SkillInstallAvailability;
}

export interface SkillSourceInstallOptions {
  source: string;
  ref?: string;
  path?: string;
  skillId?: string;
  target?: SkillInstallTarget;
  force?: boolean;
  strictScan?: boolean;
}

export interface SkillSourceInstallResultPayload extends SkillInstallResultPayload {
  source: string;
  kind: HubPullResult['kind'];
  contentHash: string;
}

export interface ExtensionMarketplacePackageDetailPayload extends MarketplacePackageDetail {
  format?: 'native-extension' | 'agent-plugin';
  installability: {
    available: boolean;
    reason?: string;
    sha256?: string;
  };
  manifest?: Record<string, unknown>;
  packageSummary?: {
    dependencyCount: number;
    lifecycleScripts: string[];
  };
}

export class GatewayMarketplaceService {
  private readonly opts: GatewayMarketplaceServiceOptions;

  constructor(opts: GatewayMarketplaceServiceOptions) {
    this.opts = opts;
  }

  private resolveInstallTarget(target: unknown): {
    target: SkillInstallTarget;
    rootDir?: string;
    lockPath?: string;
  } {
    const normalized = normalizeSkillInstallTarget(target);
    if (normalized === 'global') {
      return { target: normalized };
    }
    const workspace = this.opts.getWorkspacePath();
    return {
      target: normalized,
      rootDir: resolveWorkspaceSkillsDir(workspace),
      lockPath: resolveWorkspaceSkillsLockPath(workspace),
    };
  }

  // ── Local skills (managed dir) ────────────────────────────────────────

  getSkillsApi(): {
    catalog: SkillCatalogEntry[];
    managed: ManagedSkillListItem[];
  } & SkillCatalogRuntimeMeta {
    const snapshot = this.opts.getAgentService().getSkillCatalogSnapshot();
    return {
      catalog: withPluginSkillCatalog(snapshot.catalog),
      managed: listManagedSkillDirs(),
      version: snapshot.version,
      loadedAt: snapshot.loadedAt,
      diagnostics: snapshot.diagnostics,
      status: snapshot.status,
    };
  }

  getSkillsStatusApi(): SkillCatalogRuntimeMeta {
    const snapshot = this.opts.getAgentService().getSkillCatalogSnapshot();
    return {
      version: snapshot.version,
      loadedAt: snapshot.loadedAt,
      diagnostics: snapshot.diagnostics,
      status: snapshot.status,
    };
  }

  getAgentSkillsApi(agentId: string): AgentSkillAvailabilityPayload {
    return this.opts.getAgentService().getAgentSkillAvailability(agentId);
  }

  getSessionSkillsApi(conversationId: string): Promise<AgentSkillAvailabilityPayload> {
    return this.opts.getAgentService().getSessionSkillAvailability(conversationId);
  }

  getSessionWorkspaceTrustApi(conversationId: string): Promise<WorkspaceTrustState> {
    return this.opts.getAgentService().getSessionWorkspaceTrust(conversationId);
  }

  setSessionWorkspaceTrustApi(conversationId: string, trusted: boolean): Promise<WorkspaceTrustState> {
    return this.opts.getAgentService().setSessionWorkspaceTrust(conversationId, trusted);
  }

  getSkillMarkdownSource(skillName: string): SkillMarkdownPreviewPayload | null {
    return this.opts.getAgentService().getSkillMarkdownSource(skillName) ?? pluginSkillPreview(skillName);
  }

  deleteSkill(skillId: string, target?: SkillInstallTarget): void {
    const row = this.getSkillsApi().catalog.find(row => row.name === skillId);
    if (row?.origin.startsWith('plugin:')) throw new Error('This skill belongs to a plugin. Manage or uninstall the owning plugin instead.');
    const requestedTarget = target ? this.resolveInstallTarget(target) : undefined;
    const workspaceTarget = requestedTarget ?? this.resolveInstallTarget('workspace');
    try {
      removeSkillsLockEntry(skillId, workspaceTarget.lockPath);
      deleteManagedSkillDir(skillId, workspaceTarget.rootDir);
      this.opts.getAgentService().refreshSkillsAfterDiskChange();
      this.opts.onStateMutated?.('skill_delete');
      return;
    } catch (err) {
      if (requestedTarget || !(err instanceof Error) || !err.message.includes('Skill not found')) {
        throw err;
      }
    }

    removeSkillsLockEntry(skillId);
    deleteManagedSkillDir(skillId);
    this.opts.getAgentService().refreshSkillsAfterDiskChange();
    this.opts.onStateMutated?.('skill_delete');
  }

  installSkillZip(
    buffer: Buffer,
    opts: { skillId?: string; overwrite?: boolean; target?: SkillInstallTarget },
  ): SkillInstallResultPayload {
    const target = this.resolveInstallTarget(opts.target);
    const result = installSkillFromZip(buffer, {
      skillId: opts.skillId,
      overwrite: opts.overwrite,
      rootDir: target.rootDir,
    });
    removeSkillsLockEntry(result.skillId, target.lockPath);
    this.opts.getAgentService().refreshSkillsAfterDiskChange();
    this.opts.onStateMutated?.('skill_install');
    return {
      ...result,
      target: target.target,
      availability: this.getInstallAvailability(result.skillId),
    };
  }

  reloadSkills(): void {
    this.opts.getAgentService().refreshSkillsAfterDiskChange();
  }

  patchSkillEnabled(skillName: string, enabled: boolean): void {
    createSkillConfigManager(resolveStateDir()).setSkillEnabled(skillName, enabled);
    this.opts.getAgentService().refreshSkillsAfterSkillConfigChange();
    this.opts.onStateMutated?.('skill_config');
  }

  // ── Skills marketplace catalog ────────────────────────────────────────

  async fetchSkillsCatalog(
    params: SkillsStoreListParams,
    provider?: string,
  ): Promise<UnifiedMarketplaceListResponse> {
    const { listMarketplacePackages } = await import('../../agent/skills/skills-marketplace.js');
    return listMarketplacePackages(this.opts.getConfig(), params, provider);
  }

  async fetchSkillsCategories(
    provider?: string,
    locale?: string,
  ): Promise<{ items: MarketplaceCategoryOption[] }> {
    const { listMarketplaceCategories } = await import('../../agent/skills/skills-marketplace.js');
    return listMarketplaceCategories(this.opts.getConfig(), provider, locale);
  }

  async fetchSkillsPackageDetail(
    packageName: string,
    provider?: string,
  ): Promise<UnifiedMarketplacePackageDetail> {
    const { getMarketplacePackageDetail } = await import('../../agent/skills/skills-marketplace.js');
    return getMarketplacePackageDetail(this.opts.getConfig(), packageName, provider);
  }

  async installSkill(opts: {
    name: string;
    version?: string;
    overwrite?: boolean;
    provider?: string;
    target?: SkillInstallTarget;
  }): Promise<SkillInstallResultPayload> {
    const { downloadFromMarketplace } = await import('../../agent/skills/skills-marketplace.js');
    const { buffer, skillId } = await downloadFromMarketplace(
      this.opts.getConfig(),
      opts.name,
      opts.version,
      opts.provider,
    );
    return this.installSkillZip(buffer, {
      skillId,
      overwrite: opts.overwrite ?? false,
      target: opts.target,
    });
  }

  async installSkillFromSource(
    opts: SkillSourceInstallOptions,
  ): Promise<SkillSourceInstallResultPayload> {
    const result = await this.opts.getAgentService().installSkillFromSource({
      source: opts.source,
      ref: opts.ref,
      path: opts.path,
      skillId: opts.skillId,
      target: opts.target,
      workspace: this.opts.getWorkspacePath(),
      force: opts.force ?? false,
      strictScan: opts.strictScan ?? false,
    });
    this.opts.onStateMutated?.('skill_source_install');
    return {
      skillId: result.skillId,
      path: result.path,
      target: result.target,
      source: result.source,
      kind: result.kind,
      contentHash: result.contentHash,
      availability: this.getInstallAvailability(result.skillId),
    };
  }

  async getSkillsProvider(): Promise<{ provider: string; displayName: string }> {
    const {
      getMarketplaceProviderDisplayName,
      resolveSkillsMarketplaceProvider,
    } = await import('../../agent/skills/skills-marketplace.js');
    const provider = resolveSkillsMarketplaceProvider(this.opts.getConfig());
    return {
      provider,
      displayName: getMarketplaceProviderDisplayName(provider),
    };
  }

  /** All registered marketplace providers (built-in + extension-contributed). */
  async getSkillsProviders(): Promise<Array<{ id: string; displayName: string }>> {
    const { listRegisteredProviders } = await import('../../agent/skills/skills-marketplace.js');
    return listRegisteredProviders();
  }

  private getDefaultAgentId(): string {
    return resolveDefaultAgentId();
  }

  private getInstallAvailability(skillId: string): SkillInstallAvailability {
    const snapshot = this.opts.getAgentService().getSkillCatalogSnapshot();
    const catalogEntry =
      snapshot.catalog.find((s) => s.directoryId === skillId) ??
      snapshot.catalog.find((s) => s.name === skillId);
    const defaultAgentId = this.getDefaultAgentId();
    const agentSkills = this.getAgentSkillsApi(defaultAgentId);
    const agentEntry = catalogEntry
      ? agentSkills.skills.find((s) => s.name === catalogEntry.name)
      : undefined;
    const relevantDiagnostics = snapshot.diagnostics.filter((diag) => {
      if (!catalogEntry) return diag.path?.includes(skillId) || diag.skillName === skillId;
      return diag.skillName === catalogEntry.name || diag.path?.startsWith(catalogEntry.path);
    });
    return {
      skillId,
      ...(catalogEntry ? { skillName: catalogEntry.name } : {}),
      loaded: Boolean(catalogEntry),
      ...(catalogEntry ? { enabled: catalogEntry.enabled } : {}),
      defaultAgentId,
      ...(agentEntry ? { availableForDefaultAgent: agentEntry.availableForCurrentAgent } : {}),
      ...(agentEntry?.unavailableReason ? { unavailableReason: agentEntry.unavailableReason } : {}),
      diagnostics: relevantDiagnostics,
    };
  }

  // ── Extension marketplace ─────────────────────────────────────────────

  /** xopc-store portable Agent Plugin or native extension package preview. */
  async fetchExtensionPackageDetail(
    packageName: string,
  ): Promise<ExtensionMarketplacePackageDetailPayload> {
    const {
      downloadExtensionStoreZipBuffer,
      fetchMarketplacePackageDetail,
      resolveExtensionZipDownloadUrl,
      resolveExtensionsStoreBaseUrl,
      verifyStoreArtifactSha256,
    } = await import('../../agent/skills/marketplace/adapters/store/store-api-client.js');
    const base = resolveExtensionsStoreBaseUrl(this.opts.getConfig());
    const detail = await fetchMarketplacePackageDetail(base, packageName.trim());
    if (detail.type !== 'extension' && detail.type !== 'plugin') {
      throw new Error(
        `Package "${packageName}" is not a plugin or extension (store type: ${detail.type}).`,
      );
    }

    try {
      const resolved = await resolveExtensionZipDownloadUrl(base, packageName.trim());
      const buffer = await downloadExtensionStoreZipBuffer(base, resolved.downloadUrl);
      verifyStoreArtifactSha256(buffer, resolved.sha256);
      if (isAgentPluginArchive(buffer)) {
        const plan = withAgentPluginArchive(buffer, path => new AgentPluginStore().inspect(path));
        return { ...detail, format: 'agent-plugin', manifest: plan.manifest,
          installability: { available: true, sha256: resolved.sha256 } };
      }
      if (detail.type === 'plugin') throw new Error('Store plugin artifact is not an Agent Plugins package');
      const {
        peekExtensionManifestFromStoreZip,
        peekExtensionPackageJsonFromStoreZip,
      } = await import('../../extensions/install.js');
      const manifest = peekExtensionManifestFromStoreZip(buffer);
      if ((manifest as { kind?: unknown } | undefined)?.kind === 'memory') {
        return {
          ...detail,
          ...(manifest ? { manifest } : {}),
          installability: { available: false, reason: 'Memory extensions (kind: "memory") are not supported by xopc.' },
        };
      }
      const packageJson = peekExtensionPackageJsonFromStoreZip(buffer);
      const dependencies = packageJson?.dependencies;
      const dependencyCount = dependencies && typeof dependencies === 'object' && !Array.isArray(dependencies)
        ? Object.keys(dependencies).length
        : 0;
      const scripts = packageJson?.scripts;
      const lifecycleNames = new Set(['preinstall', 'install', 'postinstall', 'prepare']);
      const lifecycleScripts = scripts && typeof scripts === 'object' && !Array.isArray(scripts)
        ? Object.keys(scripts).filter((name) => lifecycleNames.has(name))
        : [];

      return {
        ...detail,
        installability: { available: true, sha256: resolved.sha256 },
        ...(manifest ? { manifest } : {}),
        packageSummary: { dependencyCount, lifecycleScripts },
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return {
        ...detail,
        installability: { available: false, reason },
      };
    }
  }

  /**
   * Install an extension from xopc-store into `~/.xopc/extensions`, append id
   * to `extensions.enabled`, refresh the loader, and emit `config.reload`.
   * Returns `requiresGatewayRestart=true` when a new channel plugin would have
   * to wire into the running gateway (channel registration cannot hot-patch).
   */
  async installExtension(opts: {
    name: string;
    version?: string;
    overwrite?: boolean;
  }): Promise<{ extensionId: string; version: string; requiresGatewayRestart: boolean }> {
    const packageName = opts.name.trim();
    if (!packageName) {
      throw new Error('Package name is required');
    }
    const cfg = this.opts.getConfig();
    const {
      downloadExtensionStoreZipBuffer,
      resolveExtensionZipDownloadUrl,
      resolveExtensionsStoreBaseUrl,
      verifyStoreArtifactSha256,
    } = await import('../../agent/skills/marketplace/adapters/store/store-api-client.js');
    const {
      commitStagedExtensionInstall,
      finalizeStagedExtensionInstall,
      rollbackStagedExtensionInstall,
      stageExtensionStoreZip,
    } = await import('../../extensions/install-transaction.js');
    const storeBase = resolveExtensionsStoreBaseUrl(cfg);
    const targetDir = resolveExtensionsDir();

    const { downloadUrl, version, sha256 } = await resolveExtensionZipDownloadUrl(
      storeBase,
      packageName,
      opts.version,
    );
    const buf = await downloadExtensionStoreZipBuffer(storeBase, downloadUrl);
    verifyStoreArtifactSha256(buf, sha256);

    const transaction = await stageExtensionStoreZip(buf, targetDir);
    const lock = getExtensionLockfileManager();
    const lockSnapshot = await lock.load();
    let configSaved = false;
    let lockWriteStarted = false;
    try {
      commitStagedExtensionInstall(transaction, opts.overwrite ?? false);

      const nextConfig = this.mergeExtensionEnabledIntoConfig(cfg, transaction.extensionId);
      const saved = await this.opts.saveConfig(nextConfig);
      if (!saved.saved) {
        throw new Error(saved.error ?? 'Failed to save config after extension install');
      }
      configSaved = true;

      const { createHash } = await import('node:crypto');
      const { existsSync, readFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      const { computeExtensionDirectoryIntegrity } = await import('../../extensions/lockfile.js');
      const readJsonSnapshot = (filePath: string): Record<string, unknown> | undefined => {
        if (!existsSync(filePath)) return undefined;
        try {
          const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : undefined;
        } catch {
          return undefined;
        }
      };

      lockWriteStarted = true;
      await lock.upsert(transaction.extensionId, {
        name: transaction.extensionId,
        version,
        resolved: packageName,
        artifactUrl: downloadUrl,
        source: 'store',
        integrity: `sha256-${createHash('sha256').update(buf).digest('base64')}`,
        installedIntegrity: computeExtensionDirectoryIntegrity(transaction.targetDir),
        manifest: readJsonSnapshot(join(transaction.targetDir, 'xopc.extension.json')),
        packageJson: readJsonSnapshot(join(transaction.targetDir, 'package.json')),
      });
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      const rollbackErrors: string[] = [];

      try {
        rollbackStagedExtensionInstall(transaction);
      } catch (rollbackErr) {
        rollbackErrors.push(`files: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`);
      }
      if (configSaved) {
        try {
          const restored = await this.opts.saveConfig(cfg);
          if (!restored.saved) {
            rollbackErrors.push(`config: ${restored.error ?? 'restore failed'}`);
          }
        } catch (rollbackErr) {
          rollbackErrors.push(`config: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`);
        }
      }
      if (lockWriteStarted) {
        try {
          await lock.save(lockSnapshot);
        } catch (rollbackErr) {
          rollbackErrors.push(`lockfile: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`);
        }
      }

      const rollbackSuffix = rollbackErrors.length > 0
        ? ` Rollback incomplete (${rollbackErrors.join('; ')}).`
        : '';
      log.error(
        { err, errorMessage: em, extensionId: transaction.extensionId, rollbackErrors },
        `Marketplace extension install failed: ${em}${rollbackSuffix}`,
      );
      throw new Error(`${em}${rollbackSuffix}`, { cause: err });
    }

    try {
      finalizeStagedExtensionInstall(transaction);
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.warn(
        { err, errorMessage: em, extensionId: transaction.extensionId },
        `Installed extension but temporary backup cleanup failed: ${em}`,
      );
    }

    const loader = this.opts.getExtensionLoader();
    let requiresGatewayRestart = true;
    if (loader) {
      try {
        loader.setConfig(this.opts.getConfig() as unknown as Parameters<typeof loader.setConfig>[0]);
        loader.invalidateManifestCache();
        const discovered = loader.discoverExtensions().find((e) => e.id === transaction.extensionId);
        const declaresChannels = Boolean(
          discovered?.manifest.kind === 'channel' ||
          discovered?.manifest.contracts?.channels?.length ||
          Object.keys(discovered?.manifest.channelContributions ?? {}).length,
        );
        if (!declaresChannels) {
          if (opts.overwrite || loader.getRegistry().extensions.has(transaction.extensionId)) {
            await loader.unloadExtension(transaction.extensionId);
          }
          await loader.loadByActivationPlan();
          await loader.startServices();
          requiresGatewayRestart = !loader.getRegistry().extensions.has(transaction.extensionId);
        }
      } catch (err) {
        const em = err instanceof Error ? err.message : String(err);
        log.warn({ err, extensionId: transaction.extensionId, errorMessage: em }, `Extension hot-load after install failed: ${em}`);
      }
    }
    const { evictAllEmbeddedSessionRunners } = await import('../../agent/embedded/session-runner.js');
    evictAllEmbeddedSessionRunners('extensions_changed');
    this.opts.emit('config.reload', { section: 'extensions', source: 'marketplace-install' });
    this.opts.onStateMutated?.('extension_install');
    return { extensionId: transaction.extensionId, version, requiresGatewayRestart };
  }

  /** Remove a user-installed extension (global or per-agent dir) from disk and config. */
  async uninstallExtension(extensionId: string): Promise<{ requiresGatewayRestart: boolean }> {
    const id = extensionId.trim();
    if (!id) {
      throw new Error('extensionId is required');
    }
    const loader = this.opts.getExtensionLoader();
    if (!loader) {
      throw new Error('Extensions unavailable');
    }
    const discovered = loader.discoverExtensions();
    const ext = discovered.find((e) => e.id === id);
    if (!ext) {
      throw new Error(`Extension not found: ${id}`);
    }
    if (ext.source === 'bundled') {
      throw new Error('Built-in extensions cannot be uninstalled from the marketplace UI');
    }
    const declaresChannels = Boolean(
      ext.manifest.kind === 'channel' ||
      ext.manifest.contracts?.channels?.length ||
      Object.keys(ext.manifest.channelContributions ?? {}).length,
    );
    await loader.unloadExtension(id);
    if (existsSync(ext.path)) {
      rmSync(ext.path, { recursive: true, force: true });
    }
    await getExtensionLockfileManager().remove(id);
    const { evictAllEmbeddedSessionRunners } = await import('../../agent/embedded/session-runner.js');
    evictAllEmbeddedSessionRunners('extensions_changed');

    const nextConfig = this.mergeExtensionRemovedFromEnabledConfig(this.opts.getConfig(), id);
    const saved = await this.opts.saveConfig(nextConfig);
    if (!saved.saved) {
      throw new Error(saved.error ?? 'Failed to save config after extension uninstall');
    }
    try {
      loader.setConfig(this.opts.getConfig() as unknown as Parameters<typeof loader.setConfig>[0]);
      loader.invalidateManifestCache();
      await loader.loadByActivationPlan();
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.warn({ err, errorMessage: em }, `Extension loader refresh after uninstall failed: ${em}`);
    }
    this.opts.emit('config.reload', { section: 'extensions', source: 'marketplace-uninstall' });
    this.opts.onStateMutated?.('extension_uninstall');
    return { requiresGatewayRestart: declaresChannels };
  }

  // ── Internals ─────────────────────────────────────────────────────────

  private mergeExtensionEnabledIntoConfig(currentConfig: Config, extensionId: string): Config {
    const id = extensionId.trim();
    const prevExt = currentConfig.extensions;
    const baseExt =
      prevExt && typeof prevExt === 'object' && !Array.isArray(prevExt)
        ? { ...(prevExt as Record<string, unknown>) }
        : {};
    const enabledRaw = baseExt.enabled;
    const enabled = Array.isArray(enabledRaw)
      ? [...enabledRaw.filter((x): x is string => typeof x === 'string')]
      : [];
    if (!enabled.includes(id)) enabled.push(id);

    const prevSecurity =
      baseExt.security && typeof baseExt.security === 'object' && !Array.isArray(baseExt.security)
        ? { ...(baseExt.security as Record<string, unknown>) }
        : {};
    const allowRaw = prevSecurity.allow;
    const allow = Array.isArray(allowRaw)
      ? [...allowRaw.filter((x): x is string => typeof x === 'string')]
      : [];
    if (!allow.includes(id)) allow.push(id);

    const disabledRaw = baseExt.disabled;
    const nextExt: Record<string, unknown> = {
      ...baseExt,
      enabled,
      security: { ...prevSecurity, allow },
    };
    if (Array.isArray(disabledRaw)) {
      const next = disabledRaw.filter((x): x is string => typeof x === 'string' && x !== id);
      if (next.length > 0) nextExt.disabled = next;
      else delete nextExt.disabled;
    }

    return {
      ...currentConfig,
      extensions: nextExt,
    } as Config;
  }

  private mergeExtensionRemovedFromEnabledConfig(currentConfig: Config, extensionId: string): Config {
    const id = extensionId.trim();
    const prevExt = currentConfig.extensions;
    const baseExt =
      prevExt && typeof prevExt === 'object' && !Array.isArray(prevExt)
        ? { ...(prevExt as Record<string, unknown>) }
        : {};
    for (const key of ['enabled', 'disabled', 'allow'] as const) {
      const value = baseExt[key];
      if (!Array.isArray(value)) continue;
      const next = value.filter((x): x is string => typeof x === 'string' && x !== id);
      if (next.length > 0) baseExt[key] = next;
      else delete baseExt[key];
    }
    if (baseExt.security && typeof baseExt.security === 'object' && !Array.isArray(baseExt.security)) {
      const nextSec = { ...(baseExt.security as Record<string, unknown>) };
      if (Array.isArray(nextSec.allow)) {
        const nextAllow = nextSec.allow.filter((x): x is string => typeof x === 'string' && x !== id);
        if (nextAllow.length > 0) nextSec.allow = nextAllow;
        else delete nextSec.allow;
      }
      baseExt.security = nextSec;
    }
    return {
      ...currentConfig,
      extensions: baseExt,
    } as Config;
  }
}
