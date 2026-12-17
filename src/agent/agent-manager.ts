import { AgentPluginStore } from '../extensions/agent-plugins/store.js';
import { pluginRuntimeAccessKey } from '../extensions/agent-plugins/capability-access.js';
import { connectorArgumentsPreview } from '../connectors/approval.js';
import { MemoryLearningService } from '../memory-learning/service.js';
import { enqueueConversationLearning } from '../memory-learning/repository.js';
import { runPersistentLearningJob } from './background-review/run-background-review.js';
import { traceTools } from '../observability/runtime.js';
/**
 * Agent Manager - Manages Agent instances per session
 *
 * Each session gets its own Agent instance for true isolation
 * and concurrent processing across sessions.
 */

import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readApprovalRemovalTargets, type ApprovalCommand } from '@xopcai/gateway-contract';

import {
  Agent,
  type AgentTool,
  type AgentMessage,
  type AgentEvent,
  type ThinkingLevel,
} from '@earendil-works/pi-agent-core';
import type { Model, Api } from '@earendil-works/pi-ai';
import type { AgentInstanceGateway } from './agent-instance-gateway.js';
import { type Config, getAgentDefaultModelRef } from '../config/schema.js';
import { applyConfigOverrides } from '../config/runtime-overrides.js';
import { listAgentEntries, resolveAgentProfileDir } from './agent-scope.js';
import {
  type EffectiveAgentProfile,
  resolveEffectiveAgentProfile,
  resolveEffectiveAgentProfileForSession,
} from '../config/agent-profile.js';
import { expandWorkspacePathString } from '../config/workspace-path.js';
import type { ModelManager } from './models/manager.js';
import { createLogger, redactSensitiveOutput } from '../utils/logger.js';
import { resolveProviderApiKeySync } from '../auth/sync-provider-auth.js';
import { resolveModel, getDefaultModelSync, getApiKeySync } from '../providers/index.js';
import { createExtensionAwareStreamFn } from '../providers/extension-stream-bridge.js';
import { continuesAfterTool, trackAiUsageStream } from '../usage/recorder.js';
import { CredentialResolver } from '../auth/credentials.js';
import { resolveBundledSkillsDir, resolveStateDir } from '../config/paths.js';
import { extractTextContent } from './context/workspace.js';
import { AssistantPromptContext } from '../assistant/prompt-context.js';
import { promptToolNames, resolveConfiguredMcpAvailability } from './embedded/tool-availability.js';
import { resolveExecutionToolPolicy } from './embedded/execution-tool-policy.js';
import { isAssistantConversation } from '../assistant/repository.js';
import { buildExecutionScopeContextForPrompt } from './context/execution-scope.js';
import { clearBootstrapSnapshot, resolveBootstrapContextSync } from './bootstrap/bootstrap-files.js';
import type { EmbeddedContextFile } from './bootstrap/types.js';
import { AgentToolsFactory } from './tools/factory.js';
import type {
  SkillInstallToolOptions,
  SkillInstallToolResult,
  MarketplaceSkillInstallToolOptions,
  MarketplaceSkillInstallToolResult,
} from './tools/skill-install-tool.js';
import {
  createAgentCapabilitySessionState,
  resolveAgentCapabilityCatalog,
  type AgentCapabilityCatalogEntry,
  type AgentCapabilitySessionState,
} from './capabilities/index.js';
import { getEmbeddedExecutionRunId, getEmbeddedExecutionSession } from './embedded/execution-context.js';
import { evictAllEmbeddedSessionRunners, evictEmbeddedSessionRunner } from './embedded/session-runner.js';
import { abortEmbeddedRun, isEmbeddedRunActive } from './embedded/runs.js';
import type { GatewayClarifyRequestFn } from './tools/clarify-tool.js';
import type { GatewaySecretRequestFn } from './tools/request-secret-tool.js';
import { consumeClarificationApproval } from '../storage/sqlite/clarification-wait-repository.js';
import type { ExtensionRegistryImpl as ExtensionRegistry } from '../extensions/index.js';
import type { MessageBus } from '../infra/bus/index.js';
import type { AutomationService } from '../automations/index.js';
import type { SessionStore } from '../session/store.js';
import type { NotesService } from '../notes/index.js';
import type { ProjectService } from '../projects/index.js';
import {
  getInteractionState,
  getSessionMetadata,
  isXopcDatabaseOpen,
} from '../storage/sqlite/index.js';
import { isValidSkillEnvVarName } from './skills/required-env-vars.js';
import { sortToolsForPromptCache } from './tools/cache-stability.js';
import type { SessionContext } from './session/session-context.js';
import type {
  Skill,
  SkillDiagnostic,
  SkillMarkdownPreviewPayload,
  SkillRuntimeStatus,
} from './skills/types.js';
import { createSkillConfigManager, isSkillEnabled, resolveSkillConfig } from './skills/config.js';
import { isUnderManagedSkillsDir } from './skills/managed-store.js';
import { loadSkillsLock, type SkillHubLockEntry, type SkillsLockFile } from './skills/hub-lock.js';
import { basename, resolve, sep } from 'node:path';

import { getSessionConfig } from '../storage/sqlite/config-repository.js';
import { createRecallQueryPlanner } from './context/deep-recall.js';
import { ExecutionContextCoordinator, type ExecutionContextPlan } from './context/coordinator.js';
import { resolveUserContextSessionAccess } from '../user-context/access-policy.js';
import {
  looksLikeReviewerDirective,
  resolveFastReviewerModel,
  runAutoReview,
  shouldInvokeAutoReview,
} from './authorization/auto-reviewer.js';
import {
  isSessionApprovalRemembered,
  rememberSessionApproval,
} from './authorization/approval-memory.js';
import {
  classifyToolAction,
  evaluateAuthorizationDecision,
  readShellAction,
  type RiskClassification,
} from './authorization/risk-classifier.js';
import {
  getSessionInteractionPolicy,
  resolveEffectiveApprovalTier,
} from './session/interaction-policy-state.js';
import { evaluateToolGate } from './context/execution-context.js';
import { WorkspaceRuntimeRegistry, type WorkspaceRuntime } from './workspace-runtime/registry.js';
import { maybeRequestChannelExecApproval } from '../channels/exec-approval-runtime.js';
import { SkillFilesystemWatcher } from './skills/filesystem-watcher.js';
import { resolveWorkspaceSkillsDir, resolveWorkspaceSkillsLockPath } from './skills/workspace-skills-dir.js';
import { ProjectTrustStore, hasTrustRequiringProjectResources, isProjectWorkspaceTrusted } from '../project-trust/trust-store.js';
import { replaceAgentSystemPrompt } from './prompt/agent-system-prompt.js';
import type { SystemPromptBuildOptions } from './prompt/service-prompt-builder.js';
import {
  createAgentTurnPolicy as buildAgentTurnPolicy,
  toolPolicyIds,
  type AgentTurnPolicy,
} from './orchestration/agent-turn-policy.js';

const log = createLogger('AgentManager');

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

export interface AgentManagerConfig {
  workspace: string;
  model?: string;
  config?: Config;
  extensionRegistry?: ExtensionRegistry;
  endpointTools?: import('../endpoint-tools/index.js').EndpointToolRuntime;
  hookRunner?: import('../extensions/index.js').ExtensionHookRunner;
  bus: MessageBus;
  getCurrentContext: () => SessionContext | null;
  /** Session persistence (enables `session_search` when set). */
  getSessionStore?: () => SessionStore;
  /** Clears per-session profile default on teardown. */
  getModelManager?: () => ModelManager;
  // Thinking configuration
  thinkingLevel?: ThinkingLevel;
  reasoningLevel?: 'off' | 'on' | 'stream';
  verboseLevel?: 'off' | 'on' | 'full';
  gatewayClarify?: { requestClarification: GatewayClarifyRequestFn };
  gatewaySecretRequest?: {
    requestSecret: GatewaySecretRequestFn;
    savePastedSecret?: (
      context: { conversationId: string; runId: string; toolCallId: string },
      input: { label: string; value: string },
    ) => Promise<{ file: string }>;
    consumeSecretRef?: (input: { ref: string; conversationId: string }) => Promise<string>;
  };
  /** Gateway: exposes AutomationService for the `automation` tool. */
  getAutomationService?: () => AutomationService | undefined;
  getChatScheduleService?: () => import('../chat-schedules/index.js').ChatScheduleService | undefined;
  getCalendarService?: () => import('../calendar/index.js').CalendarService | undefined;
  getProactiveHubService?: () => import('../proactive-hub/triage-service.js').ProactiveHubService | undefined;
  getMatterInvestigator?: () => import('../proactive-hub/matter-investigator.js').MatterInvestigatorService | undefined;
  onMatterMutated?: (info: { matterId: string; kind: 'created' | 'updated' | 'resolved' }) => void;
  canConfigureEndpoint?: (endpointId: string) => boolean;
  deliverOutbound?: (msg: import('../infra/bus/index.js').OutboundMessage) => Promise<void>;
  getBrowserSetupService?: () => import('../browser/setup/service.js').BrowserSetupService | undefined;
  getBrowserVault?: () => import('../browser/vault/browser-vault.js').BrowserVaultService | undefined;
  getMcpSetupService?: () => import('./mcp/conversation-setup.js').McpConversationSetup | undefined;
  getSelfConfigService?: () => import('../self-config/service.js').SelfConfigService | undefined;
  getSetupSceneService?: () => import('../self-config/setup-engine.js').UnifiedSetupSceneService | undefined;
  getCapabilityChannelState?: () => import('../capabilities/capability-catalog.js').CapabilityChannelState;
  emitBrowserEvent?: (type: string, payload: unknown) => void;
  embeddedBrowserGrants?: import('../browser/embedded/grant-registry.js').EmbeddedBrowserGrantRegistry;
  /** Gateway: exposes first-class xopc product objects for the `xopc_use` tool. */
  getNotesService?: () => NotesService | undefined;
  getProjectService?: () => ProjectService | undefined;
  getWorkDiscovery?: () => import('../work-discovery/service.js').WorkDiscoveryService | undefined;
  getLocalAppService?: () => import('../local-apps/index.js').LocalAppService | undefined;
  getChatPreviewService?: () => import('../chat-previews/index.js').ChatPreviewService | undefined;
  dispatchTaskEvents?: () => void;
  dispatchTaskRuns?: () => void;
  retryTask?: import('./service.types.js').AgentServiceConfig['retryTask'];
  onAgentCatalogMutate?: () => void;
  /** Runtime notification for UI/CLI shells that cache skill catalogs. */
  onSkillsUpdated?: (payload: { reason: 'disk' | 'config' }) => void;
  /** Install a managed skill from an explicit source and refresh runtime state. */
  installSkillFromSource?: (opts: SkillInstallToolOptions) => Promise<SkillInstallToolResult>;
  /** Install a managed skill from Store or ClawHub and refresh runtime state. */
  installSkillFromMarketplace?: (
    opts: MarketplaceSkillInstallToolOptions,
  ) => Promise<MarketplaceSkillInstallToolResult>;
  /**
   * Runtime trust override. Persistent "do not trust" entries still take precedence.
   */
  isWorkspaceTrusted?: (workspaceDir: string) => boolean | null | undefined;
}

export interface AgentInstance {
  agent: Agent;
  conversationId: string;
  createdAt: number;
  lastUsedAt: number;
  effectiveProfile: EffectiveAgentProfile;
  resolvedWorkspacePath: string;
  projectId?: string;
  /** Tool names registered on this agent (for skill indexing / tool gating). */
  registeredToolNames: string[];
  /** Capability packs activated by explicit skills or UI entry points in this session. */
  activeCapabilities: Map<string, AgentCapabilitySessionState>;
  activeProjectContext?: string;
  interactionStateVersion?: number;
  userContextAccessVersion: string;
  executionToolPolicyVersion: string;
  toolAvailabilityVersion: string;
  pluginRuntimeAccessVersion?: string;

  /** Declared env var names from skill_view; exec_command reads values from process.env at spawn time. */
  skillEnvPassthroughKeys: Set<string>;
}

export interface PreparedSkillTurn {
  text: string;
  activatedCapabilityNames: string[];
}


export class AgentManager implements AgentInstanceGateway {
  private agents = new Map<string, AgentInstance>();
  private config: AgentManagerConfig;
  private toolsFactory: AgentToolsFactory;

  private mergedConfig(): Config | undefined {
    const base = this.config.config;
    return base ? applyConfigOverrides(base) : undefined;
  }

  private activeCapabilityNames(inst: AgentInstance | undefined): string[] {
    return inst ? [...inst.activeCapabilities.keys()] : [];
  }

  private buildActiveCapabilityContext(
    instance: AgentInstance,
    capabilityNames: readonly string[],
    registeredToolNames: readonly string[],
  ): string | undefined {
    const availableCatalog = this.resolveCapabilityCatalogForInstance(instance, registeredToolNames)
      .filter((definition) => definition.availableTools.length > 0);
    const definitionsById = new Map(availableCatalog.map((definition) => [definition.id, definition]));
    const definitions = [...new Set(capabilityNames)]
      .map((name) => definitionsById.get(name))
      .filter((definition): definition is AgentCapabilityCatalogEntry => Boolean(definition));
    if (definitions.length === 0) return undefined;
    const rows = definitions.map((definition) => {
      const tools = definition.availableTools.join(', ');
      const hint = definition.promptHint?.trim() ? `\n  Guidance: ${definition.promptHint.trim()}` : '';
      return `- ${definition.id} (${definition.label}): ${definition.description}\n  Tools: ${tools}${hint}`;
    });
    return [
      '# Active Capability Packs',
      '',
      'These capability packs are active for the current task. Use their tools only when they directly help satisfy the user request.',
      '',
      ...rows,
    ].join('\n');
  }

  private resolveCapabilityCatalogForInstance(
    instance: AgentInstance | undefined,
    registeredToolNames: readonly string[] = instance?.registeredToolNames ?? [],
  ): AgentCapabilityCatalogEntry[] {
    return resolveAgentCapabilityCatalog({
      registeredToolNames,
      lazyToolNames: this.toolsFactory.getLazyCapabilityToolNames(),
      deniedToolNames: instance ? [...instance.effectiveProfile.tools.denied] : [],
    });
  }
  /** Default agent workspace (effective profile for `getDefaultAgentId`). */
  private baseWorkspacePath: string;
  /** Per-session absolute markdown workspace when `SessionAgentConfig.workingDirectoryOverride` is set. */
  private sessionWorkspaceOverrides = new Map<string, string>();
  private defaultModel: string;
  private credentialCache = new Map<string, string>();
  private credentialResolver: CredentialResolver;
  private workspaceRuntimes: WorkspaceRuntimeRegistry;
  private executionContext: ExecutionContextCoordinator;
  private memoryLearning: MemoryLearningService;
  private skillFilesystemWatcher: SkillFilesystemWatcher;
  private skillDiskRefreshInProgress = false;
  private skillDiskRefreshPending = false;
  private lastExplicitSkillDiskRefreshAt = 0;
  private skillsUpdatedTimer: NodeJS.Timeout | undefined;
  private pendingSkillsUpdatedReason: 'disk' | 'config' | undefined;
  private projectTrustStore = new ProjectTrustStore();

  constructor(config: AgentManagerConfig) {
    this.config = config;
    this.baseWorkspacePath = this.computeBaseWorkspacePath();
    this.skillFilesystemWatcher = new SkillFilesystemWatcher({
      onChange: (event) => {
        log.info({ changedPath: event.changedPath }, 'Skill filesystem changed; refreshing skills');
        this.refreshSkillsAfterDiskChange('watch');
      },
    });
    this.skillFilesystemWatcher.refreshPrimaryWorkspace(this.baseWorkspacePath);
    this.workspaceRuntimes = new WorkspaceRuntimeRegistry({
      getConfig: () => this.config.config!,
      bundledSkillsDir: resolveBundledSkillsDir(),
      isWorkspaceTrusted: (resolvedPath) => this.isProjectWorkspaceTrusted(resolvedPath),
      onRuntimeCreated: (resolvedPath) => {
        this.skillFilesystemWatcher.watchWorkspace(resolvedPath);
      },
    });
    this.executionContext = new ExecutionContextCoordinator({
      getSessionStore: this.config.getSessionStore ? () => this.config.getSessionStore!() : undefined,
      planRecallQueries: id => createRecallQueryPlanner(this.config.getModelManager?.().getResolvedModelForSession(id)
        ?? this.resolveModelStringToModel(this.pickDefaultModelRef()), this.config.config!),
      getConfig: () => this.config.config,
      getAccessForSession: (conversationId) => resolveUserContextSessionAccess(this.config.config, conversationId),
      getWorkspaceIdForSession: (sk) => this.getResolvedWorkspaceForSession(sk),
      getProjectIdForSession: (sk) => getSessionMetadata(sk)?.projectId,
    });
    this.memoryLearning = new MemoryLearningService({ getConfig: () => this.mergedConfig(),
      workspaceForSession: id => this.getResolvedWorkspaceForSession(id),
      execute: job => runPersistentLearningJob(job, () => this.mergedConfig()),
    });
    this.memoryLearning.start();
    this.toolsFactory = new AgentToolsFactory(this.buildToolsFactoryDeps());

    this.defaultModel = config.model || getDefaultModelSync(config.config);

    this.credentialResolver = new CredentialResolver();
    this.warmCredentialCache().catch((err) => {
      const em = err instanceof Error ? err.message : String(err);
      log.warn({ err, errorMessage: em }, `Credential cache pre-warm failed: ${em}`);
    });
  }

  private computeBaseWorkspacePath(): string {
    const cfg = this.config.config;
    if (!cfg) {
      return expandWorkspacePathString(this.config.workspace);
    }
    return resolveEffectiveAgentProfileForSession(null).resolvedWorkspacePath;
  }

  /**
   * Workspace root for inbound attachments / side effects for this session's agent id.
   * Uses in-memory session workspace overrides when the session has a persisted `workingDirectoryOverride`.
   */
  getResolvedWorkspaceForSession(conversationId: string): string {
    const fromMap = this.sessionWorkspaceOverrides.get(conversationId);
    if (fromMap !== undefined) {
      return fromMap;
    }
    const persisted = getSessionConfig(conversationId)?.workingDirectoryOverride;
    return persisted ? expandWorkspacePathString(persisted)
      : resolveEffectiveAgentProfileForSession(conversationId).resolvedWorkspacePath;
  }

  private getWorkspaceRuntimeForSession(conversationId: string | undefined): WorkspaceRuntime {
    const profile = resolveEffectiveAgentProfileForSession(conversationId);
    const resolvedPath = conversationId
      ? this.getResolvedWorkspaceForSession(conversationId)
      : this.baseWorkspacePath;
    return this.workspaceRuntime(resolvedPath, profile.agentId, conversationId);
  }

  private projectIdForSession(conversationId?: string): string | undefined {
    return conversationId && isXopcDatabaseOpen() ? getSessionMetadata(conversationId)?.projectId : undefined;
  }

  private workspaceRuntime(path: string, agentId: string, conversationId?: string): WorkspaceRuntime {
    return this.workspaceRuntimes.getOrCreate(path, agentId, this.projectIdForSession(conversationId));
  }

  private getCurrentWorkspaceRuntime(): WorkspaceRuntime {
    return this.getWorkspaceRuntimeForSession(this.config.getCurrentContext?.()?.conversationId);
  }

  /**
   * Sync in-memory workspace override from session config (after load or PATCH).
   * Pass `null` to clear when the session has no `workingDirectoryOverride` on disk.
   */
  setSessionWorkspaceOverride(conversationId: string, absolutePath: string | null): void {
    if (absolutePath === null || absolutePath === '') {
      this.sessionWorkspaceOverrides.delete(conversationId);
    } else {
      this.sessionWorkspaceOverrides.set(conversationId, absolutePath);
    }
  }

  private pickDefaultModelRef(): string {
    const cfg = this.mergedConfig();
    const ref = getAgentDefaultModelRef();
    return ref?.trim() || getDefaultModelSync(cfg);
  }

  private resolveModelStringToModel(modelRef: string, fallbackModelRef?: string): Model<Api> {
    try {
      return resolveModel(modelRef);
    } catch {
      const fallback = fallbackModelRef?.trim() || getDefaultModelSync(this.mergedConfig());
      log.warn({ modelRef, fallback }, 'Model not found, using default');
      return resolveModel(fallback);
    }
  }

  /**
   * Refresh config-backed services and SQLite-backed Agent defaults after a settings change.
   *
   * The previous implementation rebuilt the entire `AgentToolsFactory` (80+ lines
   * of dependency wiring) on every reload. The factory's deps are now built from
   * a single helper ({@link buildToolsFactoryDeps}) and read `this.*` through
   * closures, so existing instances automatically see the new config without
   * reconstruction. Browser resources are released when their
   * configuration changes or an active agent's tool policy changes.
   */
  updateRuntimeConfiguration(config: Config): void {
    let resetBrowser = !isDeepStrictEqual(this.config.config?.browser, config.browser);
    this.config.config = config;
    for (const instance of this.agents.values()) {
      const before = instance.effectiveProfile.config;
      const after = resolveEffectiveAgentProfileForSession(instance.conversationId).config;
      if (JSON.stringify([before.runtime.codemode, before.tools, before.toolAllowlist])
        !== JSON.stringify([after.runtime.codemode, after.tools, after.toolAllowlist])) {
        resetBrowser = true;
        void abortEmbeddedRun(instance.conversationId);
        evictEmbeddedSessionRunner(instance.conversationId, 'agent_tool_configuration_changed');
      }
    }
    const ref = getAgentDefaultModelRef();
    this.config.model = ref;
    this.defaultModel = ref || getDefaultModelSync(config);
    this.baseWorkspacePath = this.computeBaseWorkspacePath();
    this.skillFilesystemWatcher.refreshPrimaryWorkspace(this.baseWorkspacePath);
    if (resetBrowser) void this.toolsFactory.shutdownBrowser();
    void this.workspaceRuntimes.clearAll();
  }

  getSecretRefConsumer(): ((input: { ref: string; conversationId: string }) => Promise<string>) | undefined {
    return this.config.gatewaySecretRequest?.consumeSecretRef;
  }

  getEndpointTools(): import('../endpoint-tools/index.js').EndpointToolRuntime | undefined {
    return this.config.endpointTools;
  }

  getBrowserRuntime() {
    return this.toolsFactory.getBrowserRuntime();
  }

  /**
   * Construct the dep bag passed to `AgentToolsFactory`. Closures reference
   * `this.*` so they remain valid across hot reloads (no rebuild needed).
   */
  private buildToolsFactoryDeps(): ConstructorParameters<typeof AgentToolsFactory>[0] {
    return {
      isWorkspaceTrusted: (workspaceDir) => this.isProjectWorkspaceTrusted(workspaceDir),
      workspace: this.baseWorkspacePath,
      extensionRegistry: this.config.extensionRegistry,
      endpointTools: this.config.endpointTools,
      getCurrentContext: this.config.getCurrentContext,
      hookRunner: this.config.hookRunner,
      bus: this.config.bus,
      toolExecutorConfig: {
        resolveTimeoutMs: (toolName) => {
          const conversationId = this.config.getCurrentContext?.()?.conversationId;
          return resolveEffectiveAgentProfileForSession(conversationId)
            .config.tools[toolName]?.timeoutMs;
        },
        consumeSecretRef: this.config.gatewaySecretRequest?.consumeSecretRef,
        getSecretConversationId: () => getEmbeddedExecutionSession() ?? this.config.getCurrentContext?.()?.conversationId,
      },
      getConfig: () => this.mergedConfig(),
      getPrimaryModel: () => this.resolveModelStringToModel(this.pickDefaultModelRef()),
      getSkillManager: () => this.getCurrentWorkspaceRuntime().skillManager,
      getAgentSkillAvailability: (agentId) => this.getAgentSkillAvailability(agentId),
      getSessionStore: this.config.getSessionStore,
      gatewayClarify: this.config.gatewayClarify,
      gatewaySecretRequest: this.config.gatewaySecretRequest,
      getAutomationService: this.config.getAutomationService,
      getCalendarService: this.config.getCalendarService,
      getChatScheduleService: this.config.getChatScheduleService,
      getProactiveHubService: this.config.getProactiveHubService,
      getMatterInvestigator: this.config.getMatterInvestigator,
      onMatterMutated: this.config.onMatterMutated,
      getBrowserSetupService: this.config.getBrowserSetupService,
      getBrowserVault: this.config.getBrowserVault,
      getMcpSetupService: this.config.getMcpSetupService,
      getSelfConfigService: this.config.getSelfConfigService,
      getSetupSceneService: this.config.getSetupSceneService,
      getCapabilityChannelState: this.config.getCapabilityChannelState,
      canConfigureEndpoint: this.config.canConfigureEndpoint,
      deliverOutbound: this.config.deliverOutbound,
      emitBrowserEvent: this.config.emitBrowserEvent,
      embeddedBrowserGrants: this.config.embeddedBrowserGrants,
      getNotesService: this.config.getNotesService,
      getProjectService: this.config.getProjectService,
      getWorkDiscovery: this.config.getWorkDiscovery,
      getLocalAppService: this.config.getLocalAppService,
      getChatPreviewService: this.config.getChatPreviewService,
      dispatchTaskEvents: this.config.dispatchTaskEvents,
      dispatchTaskRuns: this.config.dispatchTaskRuns,
      retryTask: this.config.retryTask,
      onAgentCatalogMutate: this.config.onAgentCatalogMutate,
      getSkillIndexingContext: () => {
        const ctx = this.config.getCurrentContext?.();
        if (!ctx?.conversationId) return undefined;
        const inst = this.agents.get(ctx.conversationId);
        if (!inst) return undefined;
        return {
          registeredToolNames: inst.registeredToolNames,
          skillAllowlist: inst.effectiveProfile.skillsAllowlist,
        };
      },
      onSkillsFilesystemMutate: () => {
        this.refreshSkillsAfterDiskChange('explicit');
      },
      getSkillPassthroughEnvVarNames: () => {
        const ctx = this.config.getCurrentContext?.();
        if (!ctx?.conversationId) return [];
        return [...(this.agents.get(ctx.conversationId)?.skillEnvPassthroughKeys ?? [])];
      },
      registerSkillEnvPassthrough: (names: string[]) => {
        const ctx = this.config.getCurrentContext?.();
        if (!ctx?.conversationId) return;
        const inst = this.agents.get(ctx.conversationId);
        if (!inst) return;
        for (const n of names) {
          if (isValidSkillEnvVarName(n)) {
            inst.skillEnvPassthroughKeys.add(n.trim());
          }
        }
      },
      installSkillFromSource: this.config.installSkillFromSource,
      installSkillFromMarketplace: this.config.installSkillFromMarketplace,
    };
  }

  /** Build the bounded, policy-filtered context used for this model turn. */
  async prepareUserTurnContext(
    userMessage: AgentMessage,
    conversationId: string,
    turnId: string,
    options?: { disableDeepRecall?: boolean },
  ): Promise<ExecutionContextPlan> {
    return this.executionContext.prepare(userMessage, conversationId, turnId, options);
  }

  /** Recover previously committed learning intent before an interactive turn starts. */
  beginBackgroundReviewUserTurn(conversationId: string): void {
    const cfg = this.mergedConfig();
    if (cfg) enqueueConversationLearning(cfg, conversationId, this.getResolvedWorkspaceForSession(conversationId));
  }

  /** After a successful main turn, may run a quiet follow-up for context review and skills. */
  scheduleBackgroundReviewAfterUserTurn(conversationId: string): void {
    const cfg = this.mergedConfig();
    if (!cfg) return;
    enqueueConversationLearning(cfg, conversationId, this.getResolvedWorkspaceForSession(conversationId));
    void this.memoryLearning.runNow();
  }

  /**
   * Expand `/skill:name` user text into the full skill block for the current turn (WebChat, channels).
   */
  expandSkillUserText(text: string): string {
    const ctx = this.config.getCurrentContext?.();
    const conversationId = ctx?.conversationId;
    const inst = conversationId ? this.agents.get(conversationId) : undefined;
    return this.getWorkspaceRuntimeForSession(conversationId).skillManager.expandCommand(text, {
      skillAllowlist: inst?.effectiveProfile.skillsAllowlist,
      registeredToolNames: inst?.registeredToolNames,
    });
  }

  /**
   * Expand a leading `/skill:name` token for an isolated background prompt (e.g. sidecar watcher)
   * without mutating the main session's active capabilities.
   */
  expandSkillTextForSession(conversationId: string, text: string, agentId?: string): string {
    const trimmed = text.trimStart();
    if (!trimmed.startsWith('/skill:')) return text;
    const inst = this.agents.get(conversationId);
    const normalizedAgentId = agentId?.trim().toLowerCase() || undefined;
    const rt = normalizedAgentId
      ? this.workspaceRuntimes.getOrCreate(
          this.getResolvedWorkspaceForSession(conversationId),
          normalizedAgentId,
          this.projectIdForSession(conversationId),
        )
      : this.getWorkspaceRuntimeForSession(conversationId);
    const skillAllowlist = normalizedAgentId
      ? this.materializeSkillAllowlist(resolveEffectiveAgentProfile(normalizedAgentId), rt).skillsAllowlist
      : inst?.effectiveProfile.skillsAllowlist;
    return rt.skillManager.expandCommand(trimmed, {
      skillAllowlist,
      registeredToolNames: inst?.registeredToolNames,
    });
  }

  prepareSkillTurn(conversationId: string, text: string): PreparedSkillTurn {
    this.getOrCreateAgent(conversationId);
    const inst = this.agents.get(conversationId);
    if (!text.includes('/skill:')) {
      return {
        text,
        activatedCapabilityNames: this.activeCapabilityNames(inst),
      };
    }
    const rt = this.getWorkspaceRuntimeForSession(conversationId);
    const options = {
      skillAllowlist: inst?.effectiveProfile.skillsAllowlist,
      registeredToolNames: inst?.registeredToolNames,
    };
    const expandedText = text.trimStart();
    const expanded = expandedText.startsWith('/skill:')
      ? rt.skillManager.expandCommand(expandedText, options)
      : text;
    const selectedCapabilities = rt.skillManager.getActivatedCapabilitiesForText(text, options);
    const turnOnlyCapabilities: string[] = [];
    const now = Date.now();
    for (const capabilityName of selectedCapabilities) {
      const state = createAgentCapabilitySessionState(capabilityName, 'skill', now);
      if (!state) continue;
      if (state.ttl === 'turn') {
        turnOnlyCapabilities.push(state.id);
        continue;
      }
      inst?.activeCapabilities.set(state.id, state);
    }
    return {
      text: expanded,
      activatedCapabilityNames: [
        ...new Set([
          ...this.activeCapabilityNames(inst),
          ...turnOnlyCapabilities,
        ]),
      ],
    };
  }

  async withSkillCapabilities<T>(
    conversationId: string,
    capabilityNames: readonly string[],
    run: () => Promise<T>,
  ): Promise<T> {
    const requested = [...new Set(capabilityNames.map((name) => name.trim()).filter(Boolean))];
    if (requested.length === 0) return run();

    this.getOrCreateAgent(conversationId);
    const inst = this.agents.get(conversationId);
    if (!inst) return run();
    if (inst.effectiveProfile.skillsAllowlist?.length === 0) return run();

    const activatedTools = this.toolsFactory.createCapabilityTools(requested, {
      disabledTools: inst.effectiveProfile.tools.denied,
      toolAllowlist: inst.effectiveProfile.config.toolAllowlist,
    });
    const existingNames = new Set(inst.registeredToolNames);
    const newTools = activatedTools.filter((tool) => !existingNames.has(tool.name));

    const originalTools = inst.agent.state.tools as AgentTool<any, any>[];
    const originalRegisteredToolNames = inst.registeredToolNames;
    const originalSystemPrompt = inst.agent.state.systemPrompt;
    const nextRegisteredToolNames = [...originalRegisteredToolNames, ...newTools.map((tool) => tool.name)];

    inst.agent.state.tools = newTools.length > 0
      ? sortToolsForPromptCache([...originalTools, ...newTools])
      : originalTools;
    inst.registeredToolNames = nextRegisteredToolNames;
    replaceAgentSystemPrompt(inst.agent, this.buildSystemPromptForInstance(
      inst,
      nextRegisteredToolNames,
      requested,
    ));
    try {
      return await run();
    } finally {
      inst.agent.state.tools = originalTools;
      inst.registeredToolNames = originalRegisteredToolNames;
      replaceAgentSystemPrompt(inst.agent, originalSystemPrompt);
    }
  }

  private buildSystemPromptForInstance(
    instance: AgentInstance,
    registeredToolNames: string[] = instance.registeredToolNames,
    activeCapabilityNames: readonly string[] = this.activeCapabilityNames(instance),
    overrides?: Pick<SystemPromptBuildOptions, 'promptMode' | 'modelRef' | 'thinkingLevel' | 'extraSystemPrompt'> & {
      rebuild?: boolean;
      turnToolNames?: string[];
      activeProjectContext?: string;
    },
  ): string {
    const resolvedWorkspacePath = this.getResolvedWorkspaceForSession(instance.conversationId);
    const rt = this.workspaceRuntime(
      resolvedWorkspacePath,
      instance.effectiveProfile.agentId,
      instance.conversationId,
    );
    const contextFiles = this.resolveContextFilesForSession(instance.conversationId, instance.effectiveProfile);
    const modelRef = instance.effectiveProfile.primaryModelRef?.trim() || this.defaultModel;
    const thinkingLevel =
      (instance.agent.state.thinkingLevel as ThinkingLevel | undefined) ??
      instance.effectiveProfile.config.runtime.thinkingLevel ??
      this.config.thinkingLevel ??
      'medium';
    const { rebuild, activeProjectContext, turnToolNames, ...promptOverrides } = overrides ?? {};
    const baseProjectContext = activeProjectContext !== undefined ? activeProjectContext : instance.activeProjectContext;
    const executionToolPolicy = resolveExecutionToolPolicy(instance.conversationId);
    const effectiveToolNames = turnToolNames ?? promptToolNames(
      instance.agent.state.tools,
      registeredToolNames,
      executionToolPolicy,
      instance.effectiveProfile.config.runtime.codemode,
      resolveConfiguredMcpAvailability({
        config: this.config.config,
        enabled: executionToolPolicy.nativeMcp,
      }),
    );
    const buildOptions: SystemPromptBuildOptions = {
      workspaceOverride: resolvedWorkspacePath,
      profileMarkdownPathRoot: resolveAgentProfileDir(instance.effectiveProfile.agentId),
      customInstructions: instance.effectiveProfile.customInstructions,
      agentProfile: instance.effectiveProfile.config.profile,
      skillAllowlist: instance.effectiveProfile.skillsAllowlist,
      registeredToolNames: effectiveToolNames,
      browserRuntimeContext: effectiveToolNames.includes('browser_use') ? this.toolsFactory.getBrowserRuntimeContext(instance.conversationId) : undefined,
      conversationId: instance.conversationId,
      modelRef,
      agentId: instance.effectiveProfile.agentId,
      thinkingLevel,
      activeProjectContext: this.composeDynamicProjectContext(
        baseProjectContext,
        this.buildActiveCapabilityContext(instance, activeCapabilityNames, registeredToolNames),
      ),
      ...promptOverrides,
    };
    return rebuild
      ? rt.systemPromptBuilder.rebuild(contextFiles, buildOptions)
      : rt.systemPromptBuilder.build(contextFiles, buildOptions);
  }

  /** Structured SKILL.md preview for the gateway console. */
  getSkillMarkdownSource(skillName: string): SkillMarkdownPreviewPayload | null {
    const skill = this.getCurrentWorkspaceRuntime().skillManager.findSkill(skillName);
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

  isProjectWorkspaceTrusted(workspaceDir: string): boolean {
    try {
      return isProjectWorkspaceTrusted(workspaceDir, {
        trustStore: this.projectTrustStore,
        isWorkspaceTrusted: this.config.isWorkspaceTrusted,
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      log.warn({ err, workspaceDir, errorMessage }, `Workspace trust override failed: ${errorMessage}`);
      return false;
    }
  }

  private resolveContextFilesForSession(
    conversationId: string,
    profile: EffectiveAgentProfile,
  ): EmbeddedContextFile[] {
    const cfg = this.config.config!;
    const profileDir = resolveAgentProfileDir(profile.agentId);
    const contextInjection = 'always';
    const { contextFiles } = resolveBootstrapContextSync({
      profileDir,
      config: cfg,
      conversationId,
      contextInjection,
    });
    return contextFiles;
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

  getSkillCatalog(): SkillCatalogEntry[] {
    return this.getSkillCatalogSnapshot().catalog;
  }

  getSkillCatalogSnapshot(): SkillCatalogSnapshot {
    const skillsConfig = createSkillConfigManager(resolveStateDir()).load();
    const lock = loadSkillsLock();
    const conversationId = this.config.getCurrentContext?.()?.conversationId;
    const workspaceDir = conversationId ? this.getResolvedWorkspaceForSession(conversationId) : this.baseWorkspacePath;
    const workspaceLock = loadSkillsLock(resolveWorkspaceSkillsLockPath(workspaceDir));
    const rt = this.getCurrentWorkspaceRuntime();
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

  private buildAgentSkillAvailability(
    unresolvedProfile: EffectiveAgentProfile,
    workspaceDir: string,
    registeredToolNames?: string[],
    conversationId?: string,
    projectId = this.projectIdForSession(conversationId),
  ): AgentSkillAvailabilityPayload {
    const rt = this.workspaceRuntimes.getOrCreate(workspaceDir, unresolvedProfile.agentId, projectId);
    const profile = this.materializeSkillAllowlist(unresolvedProfile, rt);
    const entry = listAgentEntries().find(
      (agent) => agent.enabled !== false && agent.id.toLowerCase() === profile.agentId.toLowerCase(),
    );
    const skillsConfig = createSkillConfigManager(resolveStateDir()).load();
    const lock = loadSkillsLock();
    const workspaceLock = loadSkillsLock(resolveWorkspaceSkillsLockPath(workspaceDir));
    const allow = profile.skillsAllowlist === undefined ? undefined : new Set(profile.skillsAllowlist.map((s) => s.toLowerCase()));
    const tools = registeredToolNames ?? this.toolsFactory.createAllTools({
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
        ...this.skillCatalogEntryFromSkill(
          s,
          skillsConfig,
          lock,
          workspaceLock,
          workspaceDir,
        ),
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

  private materializeSkillAllowlist(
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

  getAgentToolAvailability(agentId: string, name: string) {
    return this.toolsFactory.getAgentToolAvailability(agentId, name);
  }

  getAgentRegisteredToolNames(agentId: string): string[] {
    return this.toolsFactory.getAgentRegisteredToolNames(agentId);
  }

  getAgentSkillAvailability(agentId: string, projectId?: string): AgentSkillAvailabilityPayload {
    const profile = resolveEffectiveAgentProfile(agentId);
    return this.buildAgentSkillAvailability(profile, profile.resolvedWorkspacePath, undefined, '', projectId);
  }

  getSessionSkillAvailability(conversationId: string): AgentSkillAvailabilityPayload {
    const profile = resolveEffectiveAgentProfileForSession(conversationId);
    return this.buildAgentSkillAvailability(
      profile,
      this.getResolvedWorkspaceForSession(conversationId),
      this.agents.get(conversationId)?.registeredToolNames,
      conversationId,
    );
  }

  getSessionWorkspaceTrust(conversationId: string): WorkspaceTrustState {
    return this.getWorkspaceTrust(this.getResolvedWorkspaceForSession(conversationId));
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

  setSessionWorkspaceTrust(conversationId: string, trusted: boolean): WorkspaceTrustState {
    return this.setWorkspaceTrust(this.getResolvedWorkspaceForSession(conversationId), trusted);
  }

  setWorkspaceTrust(workspacePath: string, trusted: boolean): WorkspaceTrustState {
    if (!hasTrustRequiringProjectResources(workspacePath)) {
      return { workspacePath, required: false, decision: null, trusted: false };
    }
    this.projectTrustStore.set(workspacePath, trusted);
    this.refreshSkillsAfterTrustChange();
    return this.getWorkspaceTrust(workspacePath);
  }

  /**
   * After ~/.xopc/skills.json changes (enable/disable), refresh `<available_skills>` on active agents.
   */
  refreshSkillsAfterSkillConfigChange(): void {
    for (const rt of this.workspaceRuntimes.values()) {
      rt.skillManager.refreshPromptFromConfig();
    }
    for (const instance of this.agents.values()) {
      instance.activeProjectContext = this.buildExecutionScopeContext(instance.conversationId);
      replaceAgentSystemPrompt(instance.agent, this.buildSystemPromptForInstance(instance));
    }
    log.info({ agents: this.agents.size }, 'Skill toggles applied; system prompt updated');
    this.scheduleSkillsUpdated('config');
  }

  refreshActionTrustPolicy(): void {
    for (const instance of this.agents.values()) {
      replaceAgentSystemPrompt(instance.agent, this.buildSystemPromptForInstance(instance));
    }
    log.info({ agents: this.agents.size }, 'Action trust policy applied to active agents');
  }

  refreshUserProfileContext(): void {
    for (const instance of this.agents.values()) {
      replaceAgentSystemPrompt(instance.agent, this.buildSystemPromptForInstance(instance));
    }
    log.info({ agents: this.agents.size }, 'User profile applied to active agents');
  }

  /**
   * Reload skills from disk and refresh system prompt on all active Agent instances.
   */
  refreshSkillsAfterDiskChange(source: 'explicit' | 'watch' | 'trust' = 'explicit'): void {
    const now = Date.now();
    if (source === 'watch' && now - this.lastExplicitSkillDiskRefreshAt < 2500) {
      log.debug({ changedWithinMs: now - this.lastExplicitSkillDiskRefreshAt }, 'Ignoring skill watcher echo after explicit refresh');
      return;
    }
    if (source === 'explicit') {
      this.lastExplicitSkillDiskRefreshAt = now;
    }

    // skills.json may have changed since startup; keep compatibility-source watchers in sync.
    this.skillFilesystemWatcher.refreshPrimaryWorkspace(this.baseWorkspacePath);

    if (this.skillDiskRefreshInProgress) {
      this.skillDiskRefreshPending = true;
      return;
    }

    this.skillDiskRefreshInProgress = true;
    let refreshed = false;
    try {
      do {
        this.skillDiskRefreshPending = false;
        this.applySkillsAfterDiskChange(source === 'trust' ? 'trust' : 'disk');
        refreshed = true;
      } while (this.skillDiskRefreshPending);
    } finally {
      this.skillDiskRefreshInProgress = false;
    }

    if (refreshed) {
      this.scheduleSkillsUpdated('disk');
    }
  }

  refreshSkillsAfterTrustChange(): void {
    this.refreshSkillsAfterDiskChange('trust');
  }

  private scheduleSkillsUpdated(reason: 'disk' | 'config'): void {
    this.pendingSkillsUpdatedReason = reason === 'disk' ? 'disk' : this.pendingSkillsUpdatedReason ?? 'config';
    if (this.skillsUpdatedTimer) clearTimeout(this.skillsUpdatedTimer);
    this.skillsUpdatedTimer = setTimeout(() => {
      const nextReason = this.pendingSkillsUpdatedReason ?? reason;
      this.pendingSkillsUpdatedReason = undefined;
      this.skillsUpdatedTimer = undefined;
      this.config.onSkillsUpdated?.({ reason: nextReason });
    }, 250);
  }

  private applySkillsAfterDiskChange(reason: 'disk' | 'trust' = 'disk'): void {
    // Reload every workspace SkillManager first. When there are no active agent sessions
    // (e.g. gateway UI only), the loop below runs zero times — without this, `getSkillCatalog()`
    // and delete flows still see stale in-memory skills after ~/.xopc/skills changes.
    for (const rt of this.workspaceRuntimes.values()) {
      rt.skillManager.reload(reason);
    }

    for (const instance of this.agents.values()) {
      const resolvedWorkspacePath = this.getResolvedWorkspaceForSession(instance.conversationId);
      const rt = this.workspaceRuntime(
        resolvedWorkspacePath,
        instance.effectiveProfile.agentId,
        instance.conversationId,
      );
      if (instance.effectiveProfile.skillsDenylist.length) {
        instance.effectiveProfile = this.materializeSkillAllowlist({ ...instance.effectiveProfile, skillsAllowlist: undefined }, rt);
      }
      instance.activeProjectContext = this.buildExecutionScopeContext(instance.conversationId);
      replaceAgentSystemPrompt(
        instance.agent,
        this.buildSystemPromptForInstance(instance, undefined, undefined, { rebuild: true }),
      );
    }
    log.info({ agents: this.agents.size }, 'Skills refreshed; system prompt updated');
  }

  /**
   * Get or create an Agent instance for a session
   */
  getOrCreateAgent(conversationId: string, options?: { fallbackModelRef?: string }): Agent {
    const targetPath = this.getResolvedWorkspaceForSession(conversationId);
    const projectId = this.projectIdForSession(conversationId);
    const existing = this.agents.get(conversationId);
    const pluginRuntimeAccessVersion = pluginRuntimeAccessKey(new AgentPluginStore(), targetPath, resolveEffectiveAgentProfileForSession(conversationId).agentId);
    const executionToolPolicyVersion = JSON.stringify(resolveExecutionToolPolicy(conversationId));
    const toolAvailabilityVersion = JSON.stringify([this.config.config?.browser.enabled]);
    if (existing) {
      const currentConfig = resolveEffectiveAgentProfileForSession(conversationId).config;
      if (!existing.agent.state.isStreaming && !isEmbeddedRunActive(conversationId) && (
        existing.toolAvailabilityVersion !== toolAvailabilityVersion
        || existing.executionToolPolicyVersion !== executionToolPolicyVersion
        || existing.pluginRuntimeAccessVersion !== pluginRuntimeAccessVersion
        || existing.resolvedWorkspacePath !== targetPath
        || existing.projectId !== projectId
        || JSON.stringify(existing.effectiveProfile.config) !== JSON.stringify(currentConfig)
      )) {
        this.removeAgent(conversationId);
      } else {
        this.refreshDynamicContextIfChanged(existing);
        existing.lastUsedAt = Date.now();
        log.debug({ conversationId }, 'Reusing existing agent instance');
        return existing.agent;
      }
    }

    let profile = resolveEffectiveAgentProfileForSession(conversationId);
    const resolvedPath = targetPath;
    const rt = this.workspaceRuntimes.getOrCreate(resolvedPath, profile.agentId, projectId);
    profile = this.materializeSkillAllowlist(profile, rt);

    const activeProjectContext = this.buildExecutionScopeContext(conversationId);

    const fallbackModelRef = options?.fallbackModelRef?.trim() || undefined;
    const profileModelRef = profile.primaryModelRef?.trim() || this.defaultModel || fallbackModelRef || '';
    const modelManager = this.config.getModelManager?.();
    const initialModelRef = modelManager?.resolveInitialModelForSession(
      conversationId,
      profileModelRef,
      profile.fallbacks,
    ) ?? profileModelRef;
    let created: { agent: Agent; registeredToolNames: string[] };
    try {
      created = this.createAgentForProfile(
        conversationId,
        profile,
        initialModelRef || fallbackModelRef || '',
        resolvedPath,
        rt,
        activeProjectContext,
        fallbackModelRef,
      );
    } catch (err) {
      modelManager?.clearSessionProfileDefault(conversationId);
      throw err;
    }
    const { agent, registeredToolNames } = created;
    this.evictIdleAgentsIfNeeded(conversationId);

    this.agents.set(conversationId, {
      agent,
      conversationId,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
      effectiveProfile: profile,
      resolvedWorkspacePath: resolvedPath,
      projectId,
      registeredToolNames,
      activeCapabilities: new Map<string, AgentCapabilitySessionState>(),
      activeProjectContext,
      interactionStateVersion: this.getInteractionStateVersion(conversationId),
      userContextAccessVersion: this.getUserContextAccessVersion(conversationId),
      executionToolPolicyVersion,
      toolAvailabilityVersion,
      pluginRuntimeAccessVersion,
      skillEnvPassthroughKeys: new Set<string>(),
    });

    log.debug({ conversationId, totalAgents: this.agents.size, agentId: profile.agentId }, 'Created new agent instance');
    return agent;
  }

  createEphemeralAgentContext(
    parentConversationId: string,
    options: { agentId?: string; fallbackModelRef?: string } = {},
  ): {
    agent: Agent;
    agentId: string;
    workspaceDir: string;
    turnPolicy: AgentTurnPolicy;
  } {
    const workspaceDir = this.getResolvedWorkspaceForSession(parentConversationId);
    const projectId = this.projectIdForSession(parentConversationId);
    let parentAgentId: string | undefined;
    try {
      parentAgentId = resolveEffectiveAgentProfileForSession(parentConversationId).agentId;
    } catch {
      parentAgentId = undefined;
    }
    const requestedAgentId = options.agentId?.trim().toLowerCase() || undefined;
    if (!requestedAgentId || requestedAgentId === parentAgentId) {
      const agent = this.getOrCreateAgent(parentConversationId, { fallbackModelRef: options.fallbackModelRef });
      return {
        agent,
        agentId: requestedAgentId ?? parentAgentId ?? 'main',
        workspaceDir,
        turnPolicy: this.createAgentTurnPolicy(parentConversationId),
      };
    }

    let profile = resolveEffectiveAgentProfile(requestedAgentId);
    const rt = this.workspaceRuntimes.getOrCreate(workspaceDir, profile.agentId, projectId);
    profile = this.materializeSkillAllowlist(profile, rt);
    const activeProjectContext = this.buildExecutionScopeContext(parentConversationId);
    const fallbackModelRef = options.fallbackModelRef?.trim() || undefined;
    const modelRef = fallbackModelRef || profile.primaryModelRef?.trim() || this.defaultModel || '';
    const { agent } = this.createAgentForProfile(
      parentConversationId,
      profile,
      modelRef,
      workspaceDir,
      rt,
      activeProjectContext,
      fallbackModelRef,
      profile.agentId,
    );
    return {
      agent,
      agentId: profile.agentId,
      workspaceDir,
      turnPolicy: this.buildAgentTurnPolicy(parentConversationId, profile, profile.agentId),
    };
  }

  createAgentTurnPolicy(conversationId: string): AgentTurnPolicy {
    const profile = this.agents.get(conversationId)?.effectiveProfile
      ?? resolveEffectiveAgentProfileForSession(conversationId);
    return this.buildAgentTurnPolicy(conversationId, profile);
  }

  /**
   * Get existing agent for a session (if any)
   */
  getAgent(conversationId: string): Agent | undefined {
    return this.agents.get(conversationId)?.agent;
  }

  /**
   * Check if an agent exists for a session
   */
  hasAgent(conversationId: string): boolean {
    return this.agents.has(conversationId);
  }

  private static readonly IDLE_AGENT_TTL_MS = 30 * 60_000;
  private static readonly SOFT_IDLE_AGENT_LIMIT = 64;
  private static readonly HARD_AGENT_LIMIT = 128;

  private evictIdleAgentsIfNeeded(excludeConversationId?: string): void {
    if (this.agents.size < AgentManager.SOFT_IDLE_AGENT_LIMIT) return;
    const now = Date.now();
    const candidates: Array<{ conversationId: string; lastUsedAt: number }> = [];
    for (const [id, inst] of this.agents.entries()) {
      if (id === excludeConversationId || inst.agent.state.isStreaming || isEmbeddedRunActive(id) || this.runtimeListeners.has(id)) {
        continue;
      }
      if (now - inst.lastUsedAt > AgentManager.IDLE_AGENT_TTL_MS) {
        this.removeAgent(id);
      } else {
        candidates.push({ conversationId: id, lastUsedAt: inst.lastUsedAt });
      }
    }
    if (this.agents.size >= AgentManager.HARD_AGENT_LIMIT && candidates.length > 0) {
      candidates.sort((a, b) => a.lastUsedAt - b.lastUsedAt);
      for (const candidate of candidates) {
        if (this.agents.size < AgentManager.HARD_AGENT_LIMIT) break;
        this.removeAgent(candidate.conversationId);
      }
    }
  }

  /**
   * Remove an agent instance
   */
  removeAgent(conversationId: string): boolean {
    const instance = this.agents.get(conversationId);
    if (instance) {
      void this.toolsFactory.closeBrowserPageForSession(conversationId);
      instance.agent.abort();
      evictEmbeddedSessionRunner(conversationId, 'agent_removed');
      this.agents.delete(conversationId);
      this.executionContext.forgetSession(conversationId);
      clearBootstrapSnapshot(conversationId);
      this.config.getModelManager?.().clearSessionProfileDefault(conversationId);
      log.info({ conversationId, totalAgents: this.agents.size }, 'Removed agent instance');
      return true;
    }
    return false;
  }

  /**
   * Get all active session keys
   */
  hasBrowserSessions(): boolean { return this.toolsFactory.hasBrowserSessions(); }

  getActiveSessions(): string[] {
    return Array.from(this.agents.keys());
  }

  /**
   * Get agent count
   */
  getAgentCount(): number {
    return this.agents.size;
  }

  /**
   * Merge per-turn channel system prompt (e.g. Telegram group/topic override) into the agent.
   */
  applyTurnChannelSystemPrompt(conversationId: string, channelSystemPrompt: string): void {
    const trimmed = channelSystemPrompt.trim();
    if (!trimmed) return;

    const instance = this.agents.get(conversationId);
    if (!instance) return;

    const activeProjectContext = this.buildExecutionScopeContext(conversationId);
    instance.activeProjectContext = activeProjectContext;
    replaceAgentSystemPrompt(
      instance.agent,
      this.buildSystemPromptForInstance(instance, undefined, undefined, { extraSystemPrompt: trimmed }),
    );
  }

  /**
   * Set thinking level for a session's agent
   */
  setThinkingLevel(conversationId: string, level: ThinkingLevel): void {
    const instance = this.agents.get(conversationId);
    if (instance) {
      instance.agent.state.thinkingLevel = level;
      log.debug({ conversationId, thinkingLevel: level }, 'Set thinking level for agent');
    }
  }

  /**
   * Dispose all agents
   */
  dispose(): void {
    if (this.skillsUpdatedTimer) clearTimeout(this.skillsUpdatedTimer);
    this.skillFilesystemWatcher.dispose();
    void this.toolsFactory.shutdownBrowser();
    evictAllEmbeddedSessionRunners('agent_manager_dispose');
    this.memoryLearning.stop();
    for (const instance of this.agents.values()) {
      instance.agent.abort();
    }
    this.agents.clear();
    this.runtimeListeners.clear();
    this.executionContext.clear();
    this.sessionWorkspaceOverrides.clear();
    void this.workspaceRuntimes.clearAll();
    log.debug('All agent instances disposed');
  }

  async warmCredentialCache(): Promise<void> {
    const profiles = await this.credentialResolver.listProfiles();
    for (const profile of profiles) {
      const secret = profile.key?.trim()
        ? profile.key.trim()
        : profile.envVar
          ? process.env[profile.envVar]?.trim()
          : undefined;
      if (secret) {
        this.credentialCache.set(profile.provider.toLowerCase(), secret);
      }
    }
    log.debug({ count: this.credentialCache.size }, 'Credential cache warmed');
  }

  async refreshCredentials(): Promise<void> {
    this.credentialCache.clear();
    await this.warmCredentialCache();
  }

  private resolveApiKeyWithCache(provider: string): string | undefined {
    const key = provider.toLowerCase();
    const cached = this.credentialCache.get(key);
    if (cached) return cached;

    const fromDisk = resolveProviderApiKeySync(provider);
    if (fromDisk) {
      this.credentialCache.set(key, fromDisk);
      return fromDisk;
    }

    const fromRegistryOrEnv = getApiKeySync(provider);
    if (fromRegistryOrEnv) {
      this.credentialCache.set(key, fromRegistryOrEnv);
      return fromRegistryOrEnv;
    }
    return undefined;
  }

  private composeDynamicProjectContext(...sections: Array<string | undefined>): string | undefined {
    return sections.map((section) => section?.trim())
      .filter((section): section is string => Boolean(section))
      .join('\n\n') || undefined;
  }

  private readonly personalPromptContext = new AssistantPromptContext();

  private buildExecutionScopeContext(conversationId: string): string | undefined {
    if (isXopcDatabaseOpen() && isAssistantConversation(conversationId)) {
      return this.personalPromptContext.build(this.config.config, conversationId);
    }
    const access = resolveUserContextSessionAccess(this.config.config, conversationId);
    return buildExecutionScopeContextForPrompt(conversationId, {
      includeKnowledge: access.knowledge,
      knowledgePolicy: access.knowledgePolicy,
    });
  }

  private getInteractionStateVersion(conversationId: string): number | undefined {
    return isXopcDatabaseOpen() ? getInteractionState(conversationId)?.updatedAt : undefined;
  }

  private getUserContextAccessVersion(conversationId: string): string {
    return JSON.stringify(resolveUserContextSessionAccess(this.config.config, conversationId));
  }

  getCapabilityCatalogForSession(conversationId?: string): AgentCapabilityCatalogEntry[] {
    const inst = conversationId?.trim() ? this.agents.get(conversationId.trim()) : undefined;
    return this.resolveCapabilityCatalogForInstance(inst);
  }

  private createAgentForProfile(
    conversationId: string,
    profile: EffectiveAgentProfile,
    modelRef: string,
    resolvedWorkspacePath: string,
    rt: WorkspaceRuntime,
    activeProjectContext?: string,
    fallbackModelRef?: string,
    fixedAgentId?: string,
  ): { agent: Agent; registeredToolNames: string[] } {
    const model = this.resolveModelStringToModel(modelRef, fallbackModelRef);
    let agent: Agent | undefined;

    const contextFiles = this.resolveContextFilesForSession(conversationId, profile);
    const tools = this.toolsFactory.createAllTools({
      workspace: resolvedWorkspacePath,
      profileMarkdownRoot: resolveAgentProfileDir(profile.agentId),
      agentId: profile.agentId,
      conversationId,
      disabledTools: profile.tools.denied,
      toolAllowlist: profile.config.toolAllowlist,
      getPrimaryModel: () => (agent?.state.model as Model<Api> | undefined) ?? model,
      getParentTools: () => agent?.state.tools ?? [],
      createDelegationPolicy: () => fixedAgentId
        ? this.buildAgentTurnPolicy(conversationId, profile, fixedAgentId)
        : this.createAgentTurnPolicy(conversationId),
      getSkillManager: () => rt.skillManager,
    });
    const registeredToolNames = tools.map((t) => t.name);

    const thinkingLevel = profile.config.runtime.thinkingLevel ?? this.config.thinkingLevel ?? 'medium';
    const turnPolicy = this.buildAgentTurnPolicy(conversationId, profile, fixedAgentId);
    const providerStreamFn = createExtensionAwareStreamFn();
    const executionToolPolicy = resolveExecutionToolPolicy(conversationId);
    const effectiveToolNames = promptToolNames(
      tools,
      registeredToolNames,
      executionToolPolicy,
      profile.config.runtime.codemode,
      resolveConfiguredMcpAvailability({
        config: this.config.config,
        enabled: executionToolPolicy.nativeMcp,
      }),
    );

    agent = new Agent({
      initialState: {
        systemPrompt: rt.systemPromptBuilder.build(contextFiles, {
          workspaceOverride: resolvedWorkspacePath,
          profileMarkdownPathRoot: resolveAgentProfileDir(profile.agentId),
          customInstructions: profile.customInstructions,
          agentProfile: profile.config.profile,
          skillAllowlist: profile.skillsAllowlist,
          registeredToolNames: effectiveToolNames,
          browserRuntimeContext: effectiveToolNames.includes('browser_use') ? this.toolsFactory.getBrowserRuntimeContext(conversationId) : undefined,
          conversationId,
          modelRef,
          agentId: profile.agentId,
          thinkingLevel,
          activeProjectContext,
        }),
        model,
        thinkingLevel,
        tools: traceTools(tools),
        messages: [],
      },
      toolExecution: 'parallel',
      streamFn: (streamModel, context, options) => trackAiUsageStream(streamModel, {
        operation: continuesAfterTool(context.messages)
          ? 'agent.continue_after_tool'
          : 'agent.answer',
        conversationId,
        agentId: profile.agentId,
      }, () => providerStreamFn(streamModel, context, options), { context, reasoning: options?.reasoning }),
      getApiKey: (provider: string) => this.resolveApiKeyWithCache(provider),
      finishTurn: context => turnPolicy.shouldStopAfterTurn(context) ? { action: 'end' } : undefined,
      beforeToolCall: turnPolicy.beforeToolCall,
      afterToolCall: turnPolicy.afterToolCall,
    });
    agent.subscribe((event) => {
      if (event.type === 'agent_start') turnPolicy.reset();
    });
    return { agent, registeredToolNames };
  }

  private buildAgentTurnPolicy(
    conversationId: string,
    profile: EffectiveAgentProfile,
    fixedAgentId?: string,
  ): AgentTurnPolicy {
    const currentProfile = () => fixedAgentId
      ? resolveEffectiveAgentProfile(fixedAgentId)
      : resolveEffectiveAgentProfileForSession(conversationId);
    return buildAgentTurnPolicy({
      maxTurns: profile.config.runtime.maxTurns,
      maxToolFailures: profile.config.runtime.maxToolFailuresPerTurn,
      resolveToolLimit: (toolName, args) => {
        const policies = currentProfile().config.tools;
        return toolPolicyIds(toolName, args).flatMap(id => {
          const maxCalls = policies[id]?.maxCallsPerTurn;
          return maxCalls ? [{ id, maxCalls }] : [];
        });
      },
      authorizeToolCall: async ({ toolCall, args }) => {
        const toolName = toolCall.name;
        const shell = readShellAction(toolName, args);
        const operation = shell ? 'command_execute' : ({
          message: 'external_send',
          send_media: 'external_send',
          exec_command: 'command_execute',
          write_file: 'filesystem_write',
          apply_patch: 'filesystem_write',
          xopc_tool_execute: 'external_tool',
        } as Record<string, string>)[toolName] ?? toolName;
        const executionGate = this.executionContext.getCurrent(conversationId);
        if (executionGate) {
          const decision = evaluateToolGate(executionGate, operation);
          if (!decision.allowed) {
            return { block: true, terminate: true, reason: decision.reason ?? 'Blocked by collaboration rule.' };
          }
        }
        const activeProfile = currentProfile();
        const policy = this.resolveToolPolicy(activeProfile, toolName, args);
        const workspaceRoot = this.getResolvedWorkspaceForSession(conversationId);
        const interaction = getSessionInteractionPolicy(conversationId);
        const approvalTier = resolveEffectiveApprovalTier(interaction);
        const classification = classifyToolAction({
          toolName,
          args,
          workspaceRoot,
        });
        const remembered = Boolean(
          classification.rememberScope
          && isSessionApprovalRemembered({
            conversationId,
            signature: classification.rememberScope.signature,
          }),
        );
        const decision = evaluateAuthorizationDecision({
          approvalTier,
          mode: interaction.mode,
          access: interaction.access,
          classification,
          explicitToolMode: policy?.mode,
          remembered,
        });
        if (decision.outcome === 'deny') {
          return { block: true, reason: decision.reason ?? `${policy?.id ?? toolName} is denied by policy.` };
        }
        const detail = JSON.stringify(args ?? {});
        const approvalToolId = policy?.id ?? toolName;
        const approvalKey = createHash('sha256').update(`${approvalToolId}\0${detail}`).digest('hex');
        const priorDecision = consumeClarificationApproval(conversationId, approvalKey);
        if (priorDecision === 'denied') {
          return { block: true, terminate: true, reason: `User did not approve ${approvalToolId}.` };
        }

        let confirmation = classification;
        let allowedDecisions = decision.allowedDecisions;
        if (priorDecision !== 'approved' && decision.outcome === 'allow'
          && approvalTier === 'auto' && !remembered && shell && shouldInvokeAutoReview(classification, toolName, args)) {
          const reviewerModel = resolveFastReviewerModel([
            activeProfile.config.models.intents.fast?.primary,
            activeProfile.config.models.background?.primary,
          ]);
          const reviewerApiKey = reviewerModel && this.resolveApiKeyWithCache(reviewerModel.provider);
          const review = looksLikeReviewerDirective(shell.command)
            ? { decision: 'deny', risk: 'high', rationale: 'Action contains instructions targeting the safety reviewer.' } as const
            : reviewerModel && reviewerApiKey
              ? await runAutoReview(
                { toolName, command: shell.command, cwd: shell.cwd ?? workspaceRoot, workspaceRoot },
                { model: reviewerModel, apiKey: reviewerApiKey },
              )
              : { decision: 'ask', risk: 'unknown', rationale: 'Automatic safety check unavailable; please confirm before running.' } as const;
          if (review.decision === 'deny') {
            return { block: true, reason: `Safety review blocked command (${review.risk} risk): ${review.rationale}` };
          }
          if (review.decision === 'ask') {
            const canRemember = (review.risk === 'low' || review.risk === 'medium') && Boolean(classification.rememberScope);
            allowedDecisions = canRemember ? ['approve', 'approve_session', 'deny'] : ['approve', 'deny'];
            confirmation = {
              ...classification,
              tier: review.risk === 'high' ? 'tier3_high_risk' : classification.tier,
              rationale: review.rationale,
            };
          }
        }
        if (priorDecision !== 'approved' && allowedDecisions) {
          const approved = await this.requestToolConfirmation(
            conversationId, approvalKey, approvalToolId, detail, confirmation, allowedDecisions,
            shell, workspaceRoot,
          );
          if (!approved) {
            return { block: true, terminate: true, reason: `User did not approve ${approvalToolId}.` };
          }
        }

        if (shell) {
          const ctx = this.config.getCurrentContext();
          const cfg = this.mergedConfig();
          if (ctx && cfg) {
            const command = shell.command;
            const accountId =
              typeof ctx.metadata?.accountId === 'string' ? ctx.metadata.accountId : undefined;
            const approval = await maybeRequestChannelExecApproval({
              cfg,
              payload: {
                conversationId: ctx.conversationId,
                channel: ctx.channel,
                chatId: ctx.chatId,
                accountId,
                toolName,
                summary: command.slice(0, 500),
                details: { command: command.slice(0, 2000) },
              },
            });
            if (approval.required && !approval.approved) {
              return {
                block: true,
                reason: approval.reason ?? 'Exec approval denied or timed out.',
              };
            }
          }
        }

        if (!this.config.hookRunner) {
          return undefined;
        }
        const hookResult = await this.config.hookRunner.runBeforeToolCall(
          toolName,
          (args ?? {}) as Record<string, unknown>,
          {
            conversationId,
          },
        );
        if (!hookResult.allowed) {
          return { block: true, reason: hookResult.reason ?? 'Tool call blocked by policy hook.' };
        }
        return undefined;
      },
    });
  }

  private resolveToolPolicy(
    profile: EffectiveAgentProfile,
    toolName: string,
    args: unknown,
  ): ({ id: string; mode: 'allow' | 'ask' | 'deny'; maxCallsPerTurn?: number; timeoutMs?: number }) | undefined {
    const policies = toolPolicyIds(toolName, args).flatMap(id => {
      const rule = profile.config.tools[id];
      return rule ? [{ id, ...rule }] : [];
    });
    return policies.find(rule => rule.mode === 'deny') ?? policies.find(rule => rule.mode === 'ask') ?? policies.at(-1);
  }

  private async requestToolConfirmation(
    conversationId: string,
    approvalKey: string,
    toolName: string,
    detail: string,
    classification: RiskClassification,
    allowedDecisions: ReadonlyArray<'approve' | 'approve_session' | 'deny'>,
    shell: ReturnType<typeof readShellAction>,
    workspaceRoot: string,
  ): Promise<boolean> {
    const request = this.config.gatewayClarify?.requestClarification;
    if (!request) return false;
    const runId = getEmbeddedExecutionRunId();
    if (!runId) return false;
    const argumentsPreview = connectorArgumentsPreview(JSON.parse(detail));
    const operation = redactSensitiveOutput(classification.summary || toolName).slice(0, 1_000);
    const target = classification.target && redactSensitiveOutput(classification.target).slice(0, 2_000);
    const rationale = classification.rationale && redactSensitiveOutput(classification.rationale).slice(0, 1_000);
    const rememberScope = classification.rememberScope;
    let command: ApprovalCommand | undefined;
    if (shell?.command.trim()) {
      const text = redactSensitiveOutput(shell.command.trim());
      const directory = redactSensitiveOutput(resolve(workspaceRoot, shell.cwd ?? '.'));
      command = {
        text: text.slice(0, 8_000),
        workingDirectory: directory.length <= 2_000 ? directory : undefined,
        truncated: text.length > 8_000,
        removalTargets: readApprovalRemovalTargets(text),
        ...(classification.reason === 'sandbox_network' ? { mayAccessNetwork: true } : {}),
        ...(classification.reason === 'sandbox_outside_workspace' ? { outsideWorkspace: true } : {}),
      };
    }
    const canRemember = allowedDecisions.includes('approve_session') && Boolean(rememberScope);
    const result = await request({ conversationId, runId, toolCallId: `approval:${approvalKey}` }, {
      kind: 'approval',
      approval: {
        operation,
        ...(target ? { target } : {}),
        ...(classification.impact ? { impact: classification.impact } : {}),
        argumentsPreview,
        ...(command ? { command } : {}),
        riskTier: classification.tier === 'tier3_high_risk' ? 'tier3' : 'tier2',
        ...(rationale ? { rationale } : {}),
        allowedDecisions: canRemember ? ['approve', 'approve_session', 'deny'] : ['approve', 'deny'],
        ...(canRemember && rememberScope ? { rememberScope } : {}),
      },
      question: rationale ? `${operation}\n${rationale}` : `Allow ${operation}?`,
      approvalKey,
    }).catch(() => ({ status: 'answered' as const, answer: 'deny' }));
    if (result.status !== 'answered') return false;
    if (result.answer === 'approve_session' && canRemember && rememberScope) {
      rememberSessionApproval({
        conversationId,
        signature: rememberScope.signature,
        label: rememberScope.label,
        toolName,
      });
      return true;
    }
    return result.answer === 'approve';
  }

  private refreshDynamicContextIfChanged(instance: AgentInstance, force = false): void {
    const nextProjectContext = this.buildExecutionScopeContext(instance.conversationId);
    const interactionStateVersion = this.getInteractionStateVersion(instance.conversationId);
    const userContextAccessVersion = this.getUserContextAccessVersion(instance.conversationId);

    if (!force && nextProjectContext === instance.activeProjectContext
      && interactionStateVersion === instance.interactionStateVersion
      && userContextAccessVersion === instance.userContextAccessVersion) {
      return;
    }
    instance.activeProjectContext = nextProjectContext;
    instance.interactionStateVersion = interactionStateVersion;
    instance.userContextAccessVersion = userContextAccessVersion;
    replaceAgentSystemPrompt(instance.agent, this.buildSystemPromptForInstance(instance));
    log.debug({ conversationId: instance.conversationId }, 'Dynamic agent context changed; system prompt refreshed');
  }

  /**
   * Set model for a specific session
   */
  setModelForSession(conversationId: string, modelId: string, turnToolNames?: string[]): boolean {
    const instance = this.agents.get(conversationId);
    if (!instance) {
      log.warn(
        { conversationId, modelId, activeSessionCount: this.agents.size },
        `setModelForSession: no agent instance for session (create session / run turn first); modelId=${modelId}`,
      );
      return false;
    }

    try {
      const model = resolveModel(modelId);
      instance.agent.state.model = model;
      instance.activeProjectContext = this.buildExecutionScopeContext(conversationId);
      replaceAgentSystemPrompt(
        instance.agent,
        this.buildSystemPromptForInstance(instance, undefined, undefined, { modelRef: modelId, turnToolNames }),
      );

      log.info({ conversationId, modelId }, 'Model set for session');
      return true;
    } catch (err) {
      log.error({ err, conversationId, modelId }, 'Failed to set model for session');
      return false;
    }
  }

  /**
   * Get last assistant content from a session's agent
   */
  getLastAssistantContent(conversationId: string): string | null {
    const instance = this.agents.get(conversationId);
    if (!instance) {
      return null;
    }

    const messages = instance.agent.state.messages;
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg.role === 'assistant') {
        const content = msg.content;
        if (Array.isArray(content)) {
          return extractTextContent(content as Array<{ type: string; text?: string }>);
        }
        return String(content);
      }
    }
    return null;
  }

  /**
   * Replace messages for a session's agent
   */
  replaceMessages(conversationId: string, messages: AgentMessage[]): boolean {
    const instance = this.agents.get(conversationId);
    if (!instance) {
      return false;
    }

    instance.agent.state.messages = messages;
    return true;
  }

  /**
   * Get messages for a session's agent
   */
  getMessages(conversationId: string): AgentMessage[] | null {
    const instance = this.agents.get(conversationId);
    if (!instance) {
      return null;
    }

    return instance.agent.state.messages;
  }

  /**
   * Subscribe to agent events for a session
   */
  subscribeToSession(conversationId: string, callback: (event: AgentEvent) => void): (() => void) | null {
    const listeners = this.runtimeListeners.get(conversationId) ?? new Set();
    listeners.add(callback);
    this.runtimeListeners.set(conversationId, listeners);
    return () => {
      listeners.delete(callback);
      if (listeners.size === 0) this.runtimeListeners.delete(conversationId);
    };
  }

  private readonly runtimeListeners = new Map<string, Set<(event: AgentEvent) => void>>();

  emitRuntimeEvent(conversationId: string, event: AgentEvent): void {
    for (const listener of this.runtimeListeners.get(conversationId) ?? []) listener(event);
  }
}
