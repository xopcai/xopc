import { basename, resolve, sep } from 'node:path';

import type { EffectiveAgentProfile } from '../../config/agent-profile.js';
import { resolveStateDir } from '../../config/paths.js';
import {
  hasTrustRequiringProjectResources,
  isProjectWorkspaceTrusted,
  ProjectTrustStore,
} from '../../projects/trust/trust-store.js';
import { createLogger } from '../../utils/logger.js';
import { listAgentEntries, resolveAgentProfileDir } from '../agent-scope.js';
import type { AgentToolsFactory } from '../tools/factory.js';
import type { WorkspaceRuntime, WorkspaceRuntimeRegistry } from '../workspace-runtime/registry.js';
import { createSkillConfigManager, isSkillEnabled, resolveSkillConfig } from './config.js';
import { SkillFilesystemWatcher } from './filesystem-watcher.js';
import { loadSkillsLock, type SkillHubLockEntry, type SkillsLockFile } from './hub-lock.js';
import { isUnderManagedSkillsDir } from './managed-store.js';
import type {
  Skill,
  SkillDiagnostic,
  SkillMarkdownPreviewPayload,
  SkillRuntimeStatus,
} from './types.js';
import { resolveWorkspaceSkillsDir, resolveWorkspaceSkillsLockPath } from './workspace-skills-dir.js';

const log = createLogger('SkillCatalogCoordinator');

export interface SkillCatalogEntry {
  plugin?: { id: string; name: string; title?: string; authorizationStatus: string; active: boolean; readiness: string };
  directoryId: string;
  name: string;
  description: string;
  localizations?: Skill['localizations'];
  category?: string;
  source: Skill['source'];
  origin: Skill['origin']['id'];
  path: string;
  managed: boolean;
  writable: boolean;
  /** User toggle in ~/.xopc/skills.json (`entries[name].enabled`). Default true. */
  enabled: boolean;
  /** When true, skill is never injected into `<available_skills>` (SKILL.md frontmatter). */
  disableModelInvocation: boolean;
  /** Hub install provenance when under ~/.xopc/skills and listed in skills-lock.json. */
  hub?: SkillHubLockEntry;
}

export interface SkillCatalogRuntimeMeta {
  version: string;
  loadedAt: number;
  diagnostics: SkillDiagnostic[];
  status: SkillRuntimeStatus;
}

export interface SkillCatalogSnapshot extends SkillCatalogRuntimeMeta {
  catalog: SkillCatalogEntry[];
}

export type AgentSkillUnavailableReason =
  | 'agent-denied'
  | 'disabled'
  | 'requirements-unmet'
  | 'model-invocation-disabled'
  | 'tool-gated';

export interface AgentSkillAvailabilityEntry extends SkillCatalogEntry {
  availableForCurrentAgent: boolean;
  unavailableReason: AgentSkillUnavailableReason | null;
}

export interface AgentSkillAvailabilityPayload {
  agentId: string;
  workspacePath: string;
  version: string;
  loadedAt: number;
  diagnostics: SkillDiagnostic[];
  status: SkillRuntimeStatus;
  defaultsAllowlist?: string[];
  agentAllowlist?: string[];
  effectiveAllowlist?: string[];
  skills: AgentSkillAvailabilityEntry[];
}

export interface WorkspaceTrustState {
  workspacePath: string;
  required: boolean;
  decision: boolean | null;
  trusted: boolean;
}

export function materializeSkillAllowlist(
  profile: EffectiveAgentProfile,
  runtime: WorkspaceRuntime,
): EffectiveAgentProfile {
  if (profile.skillsAllowlist !== undefined || profile.skillsDenylist.length === 0) return profile;
  const denied = new Set(profile.skillsDenylist.map((name) => name.toLowerCase()));
  return {
    ...profile,
    skillsAllowlist: runtime.skillManager
      .getSkills()
      .map((skill) => skill.name)
      .filter((name) => !denied.has(name.toLowerCase())),
  };
}

export interface SkillCatalogCoordinatorDeps {
  getBaseWorkspacePath: () => string;
  getWorkspaceRuntimes: () => WorkspaceRuntimeRegistry;
  getCurrentWorkspaceRuntime: () => WorkspaceRuntime;
  getToolsFactory: () => AgentToolsFactory;
  getCurrentConversationId: () => string | undefined;
  getResolvedWorkspaceForSession: (conversationId: string) => string;
  projectIdForSession: (conversationId?: string) => string | undefined;
  isWorkspaceTrustedOverride?: (workspaceDir: string) => boolean | null | undefined;
  onSkillsConfigRefreshed: () => void;
  onSkillsDiskRefreshed: (reason: 'disk' | 'trust') => void;
  onSkillsUpdated?: (payload: { reason: 'disk' | 'config' }) => void;
}

/**
 * Owns skill catalog snapshotting, per-agent skill availability calculation,
 * project workspace trust state, and the debounced re-entrant filesystem watcher.
 */
export class SkillCatalogCoordinator {
  private readonly projectTrustStore = new ProjectTrustStore();
  private readonly skillFilesystemWatcher: SkillFilesystemWatcher;
  private skillDiskRefreshInProgress = false;
  private skillDiskRefreshPending = false;
  private lastExplicitSkillDiskRefreshAt = 0;
  private skillsUpdatedTimer: NodeJS.Timeout | undefined;
  private pendingSkillsUpdatedReason: 'disk' | 'config' | undefined;

  constructor(private readonly deps: SkillCatalogCoordinatorDeps) {
    this.skillFilesystemWatcher = new SkillFilesystemWatcher({
      onChange: (event) => {
        log.info({ changedPath: event.changedPath }, 'Skill filesystem changed; refreshing skills');
        this.refreshSkillsAfterDiskChange('watch');
      },
    });
    this.skillFilesystemWatcher.refreshPrimaryWorkspace(this.deps.getBaseWorkspacePath());
  }

  refreshPrimaryWorkspace(): void {
    this.skillFilesystemWatcher.refreshPrimaryWorkspace(this.deps.getBaseWorkspacePath());
  }

  watchWorkspace(resolvedPath: string): void {
    this.skillFilesystemWatcher.watchWorkspace(resolvedPath);
  }

  dispose(): void {
    if (this.skillsUpdatedTimer) clearTimeout(this.skillsUpdatedTimer);
    this.skillsUpdatedTimer = undefined;
    this.skillFilesystemWatcher.dispose();
  }

  isProjectWorkspaceTrusted(workspaceDir: string): boolean {
    try {
      return isProjectWorkspaceTrusted(workspaceDir, {
        trustStore: this.projectTrustStore,
        isWorkspaceTrusted: this.deps.isWorkspaceTrustedOverride,
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      log.warn({ err, workspaceDir, errorMessage }, `Workspace trust override failed: ${errorMessage}`);
      return false;
    }
  }

  getWorkspaceTrust(workspacePath: string): WorkspaceTrustState {
    const required = hasTrustRequiringProjectResources(workspacePath);
    const decision = required ? this.projectTrustStore.get(workspacePath) : null;
    return {
      workspacePath,
      required,
      decision,
      trusted: required && this.isProjectWorkspaceTrusted(workspacePath),
    };
  }

  setWorkspaceTrust(workspacePath: string, trusted: boolean): WorkspaceTrustState {
    if (!hasTrustRequiringProjectResources(workspacePath)) {
      return { workspacePath, required: false, decision: null, trusted: false };
    }
    this.projectTrustStore.set(workspacePath, trusted);
    this.refreshSkillsAfterDiskChange('trust');
    return this.getWorkspaceTrust(workspacePath);
  }

  getSkillMarkdownSource(skillName: string): SkillMarkdownPreviewPayload | null {
    const skill = this.deps.getCurrentWorkspaceRuntime().skillManager.findSkill(skillName);
    if (!skill) return null;

    return {
      name: skill.name,
      description: skill.description,
      bodyMarkdown: skill.content,
      disableModelInvocation: skill.disableModelInvocation,
      metadata: skill.metadata,
      toolConditions: skill.toolConditions,
      requiredEnvVarNames: skill.requiredEnvVarNames,
    };
  }

  private skillCatalogEntryFromSkill(
    s: Skill,
    skillsConfig = createSkillConfigManager(resolveStateDir()).load(),
    lock = loadSkillsLock(),
    workspaceLock?: SkillsLockFile,
    workspaceDir?: string,
  ): SkillCatalogEntry {
    const base = resolve(s.baseDir);
    const workspaceRoot = workspaceDir ? resolveWorkspaceSkillsDir(workspaceDir) : '';
    const workspaceManaged = workspaceRoot ? s.source === 'workspace' && base.startsWith(resolve(workspaceRoot) + sep) : false;
    const globalManaged = isUnderManagedSkillsDir(s.baseDir);
    const managed = s.origin.managed && (globalManaged || workspaceManaged);
    const writable = managed && s.origin.writable;
    const directoryId = base.split(sep).filter(Boolean).pop() || s.name;
    const enabled = !(skillsConfig.entries?.[s.name]?.enabled === false);
    const hubKey = managed ? basename(base) : '';
    const sourceLock = workspaceManaged ? workspaceLock : lock;
    const hub = managed && hubKey ? sourceLock?.entries[hubKey] : undefined;

    return {
      directoryId,
      name: s.name,
      description: s.description,
      ...(s.localizations ? { localizations: s.localizations } : {}),
      category: s.category,
      source: s.source,
      origin: s.origin.id,
      path: s.baseDir,
      managed,
      writable,
      enabled,
      disableModelInvocation: s.disableModelInvocation,
      ...(hub ? { hub } : {}),
    };
  }

  getSkillCatalogSnapshot(): SkillCatalogSnapshot {
    const skillsConfig = createSkillConfigManager(resolveStateDir()).load();
    const lock = loadSkillsLock();
    const conversationId = this.deps.getCurrentConversationId();
    const workspaceDir = conversationId
      ? this.deps.getResolvedWorkspaceForSession(conversationId)
      : this.deps.getBaseWorkspacePath();
    const workspaceLock = loadSkillsLock(resolveWorkspaceSkillsLockPath(workspaceDir));
    const rt = this.deps.getCurrentWorkspaceRuntime();
    return {
      catalog: rt.skillManager
        .getSkills()
        .map((s) => this.skillCatalogEntryFromSkill(s, skillsConfig, lock, workspaceLock, workspaceDir)),
      version: rt.skillManager.getVersion(),
      loadedAt: rt.skillManager.getLoadedAt(),
      diagnostics: rt.skillManager.getDiagnostics(),
      status: rt.skillManager.getStatus(),
    };
  }

  buildAgentSkillAvailability(
    unresolvedProfile: EffectiveAgentProfile,
    workspaceDir: string,
    registeredToolNames?: string[],
    conversationId?: string,
    projectId = this.deps.projectIdForSession(conversationId),
  ): AgentSkillAvailabilityPayload {
    const rt = this.deps.getWorkspaceRuntimes().getOrCreate(workspaceDir, unresolvedProfile.agentId, projectId);
    const profile = materializeSkillAllowlist(unresolvedProfile, rt);
    const entry = listAgentEntries().find(
      (agent) => agent.enabled !== false && agent.id.toLowerCase() === profile.agentId.toLowerCase(),
    );
    const skillsConfig = createSkillConfigManager(resolveStateDir()).load();
    const lock = loadSkillsLock();
    const workspaceLock = loadSkillsLock(resolveWorkspaceSkillsLockPath(workspaceDir));
    const allow = profile.skillsAllowlist === undefined ? undefined : new Set(profile.skillsAllowlist.map((s) => s.toLowerCase()));
    const tools = registeredToolNames ?? this.deps.getToolsFactory().createAllTools({
      conversationId,
      workspace: workspaceDir,
      profileMarkdownRoot: resolveAgentProfileDir(profile.agentId),
      agentId: profile.agentId,
      disabledTools: profile.tools.denied,
      toolAllowlist: profile.config.toolAllowlist,
      inspectOnly: true,
      getSkillManager: () => rt.skillManager,
    }).map((tool) => tool.name);
    const visibleSkillNames = new Set(rt.skillManager.selectSkillsForAgentIndexing({
      skillAllowlist: profile.skillsAllowlist,
      registeredToolNames: tools,
    }).map((skill) => skill.name));

    const skills = rt.skillManager.getSkills().map((s) => {
      let unavailableReason: AgentSkillUnavailableReason | null = null;
      const skillConfig = resolveSkillConfig(s, skillsConfig);
      if (skillConfig.enabled === false) {
        unavailableReason = 'disabled';
      } else if (s.disableModelInvocation) {
        unavailableReason = 'model-invocation-disabled';
      } else if (!isSkillEnabled(s, skillsConfig)) {
        unavailableReason = 'requirements-unmet';
      } else if (allow !== undefined && !allow.has(s.name.toLowerCase())) {
        unavailableReason = 'agent-denied';
      } else if (!visibleSkillNames.has(s.name)) {
        unavailableReason = 'tool-gated';
      }

      return {
        ...this.skillCatalogEntryFromSkill(s, skillsConfig, lock, workspaceLock, workspaceDir),
        availableForCurrentAgent: unavailableReason === null,
        unavailableReason,
      };
    });

    return {
      agentId: profile.agentId,
      workspacePath: workspaceDir,
      version: rt.skillManager.getVersion(),
      loadedAt: rt.skillManager.getLoadedAt(),
      diagnostics: rt.skillManager.getDiagnostics(),
      status: rt.skillManager.getStatus(),
      ...(entry?.skills?.mode === 'replace' ? { agentAllowlist: [...entry.skills.include] } : {}),
      ...(profile.skillsAllowlist !== undefined ? { effectiveAllowlist: [...profile.skillsAllowlist] } : {}),
      skills,
    };
  }

  refreshSkillsAfterSkillConfigChange(): void {
    for (const rt of this.deps.getWorkspaceRuntimes().values()) {
      rt.skillManager.refreshPromptFromConfig();
    }
    this.deps.onSkillsConfigRefreshed();
    this.scheduleSkillsUpdated('config');
  }

  refreshSkillsAfterDiskChange(source: 'explicit' | 'watch' | 'trust' = 'explicit'): void {
    const now = Date.now();
    if (source === 'watch' && now - this.lastExplicitSkillDiskRefreshAt < 2500) {
      log.debug({ changedWithinMs: now - this.lastExplicitSkillDiskRefreshAt }, 'Ignoring skill watcher echo after explicit refresh');
      return;
    }
    if (source === 'explicit') {
      this.lastExplicitSkillDiskRefreshAt = now;
    }

    this.skillFilesystemWatcher.refreshPrimaryWorkspace(this.deps.getBaseWorkspacePath());

    if (this.skillDiskRefreshInProgress) {
      this.skillDiskRefreshPending = true;
      return;
    }

    this.skillDiskRefreshInProgress = true;
    let refreshed = false;
    try {
      do {
        this.skillDiskRefreshPending = false;
        const reason = source === 'trust' ? 'trust' : 'disk';
        for (const rt of this.deps.getWorkspaceRuntimes().values()) {
          rt.skillManager.reload(reason);
        }
        this.deps.onSkillsDiskRefreshed(reason);
        refreshed = true;
      } while (this.skillDiskRefreshPending);
    } finally {
      this.skillDiskRefreshInProgress = false;
    }

    if (refreshed) {
      this.scheduleSkillsUpdated('disk');
    }
  }

  private scheduleSkillsUpdated(reason: 'disk' | 'config'): void {
    this.pendingSkillsUpdatedReason = reason === 'disk' ? 'disk' : this.pendingSkillsUpdatedReason ?? 'config';
    if (this.skillsUpdatedTimer) clearTimeout(this.skillsUpdatedTimer);
    this.skillsUpdatedTimer = setTimeout(() => {
      const nextReason = this.pendingSkillsUpdatedReason ?? reason;
      this.pendingSkillsUpdatedReason = undefined;
      this.skillsUpdatedTimer = undefined;
      this.deps.onSkillsUpdated?.({ reason: nextReason });
    }, 250);
  }
}
