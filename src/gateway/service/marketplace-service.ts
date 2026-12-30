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
import { resolveStateDir } from '../../config/paths.js';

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
      catalog: snapshot.catalog,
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
    return this.opts.getAgentService().getSkillMarkdownSource(skillName);
  }

  deleteSkill(skillId: string, target?: SkillInstallTarget): void {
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
  ): Promise<UnifiedMarketplaceListResponse> {
    const { listMarketplacePackages } = await import('../../agent/skills/skills-marketplace.js');
    return listMarketplacePackages(this.opts.getConfig(), params);
  }

  async fetchSkillsCategories(
    locale?: string,
  ): Promise<{ items: MarketplaceCategoryOption[] }> {
    const { listMarketplaceCategories } = await import('../../agent/skills/skills-marketplace.js');
    return listMarketplaceCategories(this.opts.getConfig(), locale);
  }

  async fetchSkillsPackageDetail(
    packageName: string,
  ): Promise<UnifiedMarketplacePackageDetail> {
    const { getMarketplacePackageDetail } = await import('../../agent/skills/skills-marketplace.js');
    return getMarketplacePackageDetail(this.opts.getConfig(), packageName);
  }

  async installSkill(opts: {
    name: string;
    version?: string;
    overwrite?: boolean;
    target?: SkillInstallTarget;
  }): Promise<SkillInstallResultPayload> {
    const { downloadFromMarketplace } = await import('../../agent/skills/skills-marketplace.js');
    const { buffer, skillId } = await downloadFromMarketplace(
      this.opts.getConfig(),
      opts.name,
      opts.version,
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
}
