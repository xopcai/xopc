import { join } from 'node:path';
import { subscriptionTools } from '../../event-center/tools.js';
import { createFollowUpTool } from './follow-up-tool.js';
import { createInboxTool } from './inbox-tool.js';
import { withCoreToolExposure } from './toolExposure.js';
import { markCodemodeCoreRead } from './codemode-permissions.js';
import { ASSISTANT_ONLY_TOOL_IDS, filterExecutionTools, resolveExecutionToolPolicy, TASK_EXECUTION_TOOL_IDS } from '../embedded/execution-tool-policy.js';
import { resolveEffectiveAgentConfigForAgent } from '../../config/agent-profile.js';
/**
 * Agent Tools Factory - Creates and configures agent tools
 *
 * Centralizes tool creation logic to keep service.ts focused on orchestration.
 *
 * TTS: auto TTS is applied at the ChannelManager via maybeApplyTtsToPayload().
 * Optional \`text_to_speech\` tool sends explicit voice when TTS is enabled.
 */

import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { Model, Api } from '@earendil-works/pi-ai';
import { BROWSER_CONTROL_ENDPOINT_TOOL_NAME } from '@xopcai/browser-control-contract';
import type { Config } from '../../config/schema.js';
import type { EndpointToolRuntime } from '../../endpoint-tools/index.js';
import type { TurnOrigin } from '@xopcai/endpoint-tools-protocol';
import type { ExtensionRegistry } from '../../extensions/types/index.js';
import { resolveDefaultAgentId } from '../agent-scope.js';
import {
  emitEmbeddedUiSurfaceUpdate,
  getEmbeddedExecutionRunId,
  getEmbeddedExecutionSession,
} from '../embedded/execution-context.js';
import {
  createDefaultExternalToolGatewayTools,
} from '../external-tools/index.js';
import type { MessageBus } from '../../infra/bus/index.js';
import {
  createReadFileTool,
  createDataBatchTool,
  createWriteFileTool,
  createApplyPatchTool,
  createListDirTool,
  createGrepTool,
  createFindTool,
  createExecCommandTool,
  createEndpointSandboxTools,
  createManagedJobTool,
  createWaitAsyncTool,
  createWebSearchTool,
  createWebFetchTool,
  createWebExtractTool,
  createMessageTool,
  createSendMediaTool,
  createPublishArtifactsTool,
  createReadMediaTool,
  createCreateShareTool,
  isShareToolAvailable,
  createMemoryWriteTool,
  createMemoryReadTool,
  createMemorySearchTool,
  createUserContextSearchTool,
  createUserContextGetTool,
  createUserContextUpdateTool,
  createKnowledgeSearchTool,
  createKnowledgeGetTool,
  createKnowledgeWriteTool,
  createSessionRecallTool,
  createTodoTool,
  createUpdatePlanTool,
  createSessionStatusTool,
  createClarifyTool,
  createRequestSecretTool,
  createToolManualTool,
  createAutomationTool,
  createChatScheduleTool,
  createXopcUseTool,
  createXopcSettingsTool,
  createXopcAgentTool,
  createEmitA2uiSurfaceTool,
  createUpdateA2uiSurfaceTool,
  createMcpSetupTool,
  createSkillInstallTool,
  createSkillsMarketplaceSearchTool,
  type SkillInstallToolOptions,
  type SkillInstallToolResult,
  type MarketplaceSkillInstallToolOptions,
  type MarketplaceSkillInstallToolResult,
} from './index.js';
import { canSearchConversation, canSearchHistoryEntry } from '../../session/history-recall-policy.js';
import { createProductSearchTool } from './product-search-tool.js';
import { createSessionSearchTool } from './session-search-tool.js';
import { createReadTaskResultTool } from './read-task-result-tool.js';
import { createDelegateTaskTool, type DelegateTaskToolDeps } from './delegate-task-tool.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { withTaskEvidenceIdentity } from './task-evidence.js';
import { withAssistantPerformance } from './assistant-performance.js';
import { createTaskResultTool } from './task-result-tool.js';
import { createTaskCollaborationTool } from './task-collaboration-tool.js';
import { getPendingTranscriptUserText, getActiveTranscriptUserText } from '../inbound/attachment-pipeline.js';
import { resolveModelRouteForRole } from '../../config/agent-model-intents.js';
import { resolveModel } from '../../providers/index.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import type { SessionStore } from '../../session/store.js';
import type { GatewayClarifyRequestFn } from './clarify-tool.js';
import type { GatewaySecretRequestFn } from './request-secret-tool.js';
import { createCapabilityCatalogTool } from './capability-catalog-tool.js';
import { createImageTool } from './image-tool.js';
import { createMusicGenerationTool } from './music-generation-tool.js';
import { createImageGenerationTool } from './image-generation-tool.js';
import { createVideoDraftTool } from './video-draft-tool.js';
import { createImageGenerateTool } from './image-generate-tool.js';
import { isAsyncMediaChatChannel, isAsyncMediaChatSession } from '../../media/async-chat-session.js';
import { BrowserNotReadyError, BrowserUploadStaging, checkBrowserReadiness } from '../../browser/index.js';
import { createBrowserDriver } from '../../browser/drivers/create-driver.js';
import { findDesktopManagedBrowserEndpoint } from '../../browser/drivers/desktop-managed-driver.js';
import { RemoteDeviceBrowserDriver } from '../../browser/remote/device-driver.js';
import { RemoteDeviceBrowserRuntime } from '../../browser/remote/device-runtime.js';
import { remoteBrowserEndpoint } from '../../browser/remote/device-target.js';
import { isElectronEmbeddedGateway } from '../../browser/readiness.js';
import { formatBrowserRuntimeContext, resolveBrowserRuntimeProfile } from '../../browser/runtime/browser-profile.js';
import { BrowserRuntime } from '../../browser/runtime/browser-runtime.js';
import type { EmbeddedBrowserGrantRegistry } from '../../browser/embedded/grant-registry.js';
import { EmbeddedTabBrowserRuntime } from '../../browser/embedded/runtime.js';
import { getBrowserTabBinding } from '../../storage/sqlite/browser-tab-binding-repository.js';
import { createBrowserUseTool } from './browser/tool/browser-use-tool.js';
import type { BrowserPreferredTarget } from './browser/tool/schemas.js';
import { createBrowserActionApproval, createBrowserNavigationApproval } from './browser/tool/navigation-approval.js';
import { defaultBrowserProfilePath } from '../../browser/profile-storage.js';
import { activeBrowserApproval } from '../../browser/browser-approval.js';
import { createDeviceUseTool } from './device-use-tool.js';
import { createReviewWorkspaceTool } from './review-workspace.js';
import { createLanguageDiagnosticsTool } from './language-diagnostics.js';
import { createCodeIntelligenceTool } from './code-intelligence-tool.js';
import { createWorkspaceCheckpointTool } from './workspace-checkpoint-tool.js';
import { createWorktreeDeliveryTool } from './worktree-delivery-tool.js';
import { createDelegateTool, DELEGATE_SUBAGENT_TOOL_ID } from './delegate-tool.js';
import { createNoninteractiveToolPolicy } from './noninteractive-tool-policy.js';
import type { AutomationService } from '../../automations/index.js';
import type { NotesService } from '../../notes/index.js';
import type { ProjectService } from '../../projects/index.js';
import type { LocalAppService } from '../../local-apps/index.js';
import { createLogger } from '../../utils/logger.js';
import { resolveDefaultCrossChannelTarget } from '../../channels/outbound-targets.js';
import { skillEnvironmentId } from '../skills/installer.js';
import { getConversationRouting } from '../../routing/session-key.js';
import type { SkillManager } from '../skills/skill-manager.js';
import { wrapToolsWithProtection, type ToolExecutorConfig } from './executor.js';
import { createSkillsListTool, createSkillViewTool } from './skills-tools.js';
import { createSkillManageTool } from './skill-manage-tool.js';
import { createTextToSpeechTool } from './tts-tool.js';
import { mergeTtsConfigFromAppConfig } from '../../voice/tts/merge-config.js';
import { getAgentCapabilityToolNames } from '../capabilities/index.js';
import { sortToolsForPromptCache } from './cache-stability.js';
import {
  getSessionMetadata,
  patchSessionMetadata,
  getSessionTaskPlan,
  isXopcDatabaseOpen,
  setSessionTaskPlan,
} from '../../storage/sqlite/index.js';
import { getSessionInteractionPolicy } from '../session/interaction-policy.js';
import { getExecutionEnvironmentForSession } from '../../execution-environments/subject.js';
import { getExecutionAuthority } from '../../infra/execution-authority.js';
import { resolveStateDir } from '../../config/paths-state.js';
import { buildRuntimeEnvironment } from '../../runtime-tools/environment.js';

const log = createLogger('AgentToolsFactory');

/** Channels where `clarify` can block for a user answer (web UI, Telegram, CLI readline). */
const CLARIFY_SUPPORTED_CHANNELS = new Set(['webchat', 'telegram', 'cli']);

export interface ToolFactoryDeps {
  isWorkspaceTrusted?: (workspaceDir: string) => boolean | null | undefined;
  workspace: string;
  extensionRegistry?: ExtensionRegistry;
  getCurrentContext: () => { channel: string; chatId: string; conversationId: string; origin: TurnOrigin; isGroup?: boolean; metadata?: Record<string, unknown> } | null;
  endpointTools?: EndpointToolRuntime;
  hookRunner?: import('../../extensions/index.js').ExtensionHookRunner;
  bus: MessageBus;
  toolExecutorConfig?: Partial<ToolExecutorConfig>;
  /** Agent defaults (image tools, etc.); use getter so hot-reloaded config applies. */
  getConfig?: () => Config | undefined;
  /** Session / default chat model for vision tool description. */
  getPrimaryModel?: () => Model<Api>;
  /** Skill runtime for the current workspace/session. */
  getSkillManager?: () => SkillManager;
  getAgentToolAvailability?: DelegateTaskToolDeps['getAgentToolAvailability'];
  getAgentSkillAvailability?: DelegateTaskToolDeps['getAgentSkillAvailability'];
  /** Session store for `session_search`. */
  getSessionStore?: () => SessionStore;
  /** When set (gateway webchat), enables the `clarify` tool. */
  gatewayClarify?: { requestClarification: GatewayClarifyRequestFn };
  /** When set (gateway webchat), enables the `request_secret` tool. */
  gatewaySecretRequest?: {
    requestSecret: GatewaySecretRequestFn;
    savePastedSecret?: (
      context: { conversationId: string; runId: string; toolCallId: string },
      input: { label: string; value: string },
    ) => Promise<{ file: string }>;
    consumeSecretRef?: import('../embedded/execution-context.js').EmbeddedSecretConsumer;
    restoreSecretRef?: import('../embedded/execution-context.js').EmbeddedSecretRestorer;
  };
  /** Gateway: enables the `automation` tool. */
  getAutomationService?: () => AutomationService | undefined;
  /** Gateway: enables the `chat_schedule` conversation follow-up tool. */
  getChatScheduleService?: () => import('../../chat-schedules/index.js').ChatScheduleService | undefined;
  getCalendarService?: () => import('../../calendar/index.js').CalendarService | undefined;
  getProactiveHubService?: () => import('../../proactive-hub/triage-service.js').ProactiveHubService | undefined;
  getMatterInvestigator?: () => import('../../proactive-hub/matter-investigator.js').MatterInvestigatorService | undefined;
  onMatterMutated?: (info: { matterId: string; kind: 'created' | 'updated' | 'resolved' }) => void;
  canConfigureEndpoint?: (endpointId: string) => boolean;
  deliverOutbound?: (msg: import('../../infra/bus/index.js').OutboundMessage) => Promise<void>;
  getBrowserSetupService?: () => import('../../browser/setup/service.js').BrowserSetupService | undefined;
  getBrowserVault?: () => import('../../browser/vault/browser-vault.js').BrowserVaultService | undefined;
  getMcpSetupService?: () => import('../mcp/conversation-setup.js').McpConversationSetup | undefined;
  getSelfConfigService?: () => import('../../self-config/service.js').SelfConfigService | undefined;
  getSetupSceneService?: () => import('../../self-config/setup-engine.js').UnifiedSetupSceneService | undefined;
  getCapabilityChannelState?: () => import('../../capabilities/capability-catalog.js').CapabilityChannelState;
  emitBrowserEvent?: (type: string, payload: unknown) => void;
  embeddedBrowserGrants?: EmbeddedBrowserGrantRegistry;
  /** Shared parent BrowserRuntime for delegated browser subagents (preserves live preview, host facts, and takeover). */
  sharedBrowserRuntime?: {
    getRuntime: (preferredTarget?: BrowserPreferredTarget, close?: { sessionId?: string }) => BrowserRuntime;
    taskKey: string;
    hasEmbeddedGrant?: () => boolean;
    preferredTarget?: () => BrowserPreferredTarget;
  };
  /** Gateway: enables the `xopc_use` product-object tool. */
  getNotesService?: () => NotesService | undefined;
  getProjectService?: () => ProjectService | undefined;
  getLocalAppService?: () => LocalAppService | undefined;
  getChatPreviewService?: () => import('../../chat-previews/index.js').ChatPreviewService | undefined;
  /** Gateway: publishes durable Task change notifications. */
  dispatchTaskEvents?: () => void;
  /** Gateway: queues Task execution for xopc_use task start/resume/verify actions. */
  dispatchTaskRuns?: () => void;
  retryTask?: import('../service.types.js').AgentServiceConfig['retryTask'];
  /** Gateway: refreshes Agent runtime state after xopc_use mutates the catalog. */
  onAgentCatalogMutate?: () => void;
  /** Current session skill indexing (tool gating + allowlist); used by skills_list / skill_view. */
  getSkillIndexingContext?: () =>
    | { registeredToolNames: string[]; skillAllowlist?: string[] }
    | undefined;
  /** After skill_manage mutates disk, reload skills + refresh agent prompts (optional). */
  onSkillsFilesystemMutate?: () => void;
  /** Names registered via skill_view for command env passthrough. */
  getSkillPassthroughEnvVarNames?: () => string[];
  /** Add declared env names for the current session (no values stored). */
  registerSkillEnvPassthrough?: (names: string[]) => void;
  /** Install managed skills from explicit sources when a capability/tool enables it. */
  installSkillFromSource?: (opts: SkillInstallToolOptions) => Promise<SkillInstallToolResult>;
  /** Install a managed skill from a built-in marketplace provider. */
  installSkillFromMarketplace?: (
    opts: MarketplaceSkillInstallToolOptions,
  ) => Promise<MarketplaceSkillInstallToolResult>;
}

export interface CreateCoreToolsOptions {
  getParentTools?: () => AgentTool<any, any>[];
  createDelegationPolicy?: () => import('../orchestration/agent-turn-policy.js').AgentTurnPolicy;
  /** Workspace root for file/command tools (defaults to factory workspace). */
  workspace?: string;
  /** Canonical `agents/<id>/profile/`: bare SOUL.md resolve here after the workspace. */
  profileMarkdownRoot?: string;
  /** Tool `name` values to omit (e.g. `exec_command`, `extensions` for extension tools). */
  disabledTools?: Set<string>;
  /** Optional Agent-level allowlist of tool names. */
  toolAllowlist?: readonly string[];
  /** Optional primary model for image tool heuristics. */
  getPrimaryModel?: () => Model<Api>;
  agentId?: string;
  conversationId?: string;
  /** When true, builds tool descriptors for catalog/availability inspection without mutating session metadata or wrapping execution hooks. */
  inspectOnly?: boolean;
  /** When set, registers local skill tools plus marketplace discovery for this workspace. */
  getSkillManager?: () => SkillManager;
}

type CandidateToolRegistrationEntry = {
  signature: string;
  expiresAt: number;
  value: {
    candidate: ReturnType<typeof resolveEffectiveAgentConfigForAgent>['config'];
    registered: Set<string>;
    activatable: Set<string>;
  };
};

export class AgentToolsFactory {
  private readonly candidateRegistrationCache = new Map<string, CandidateToolRegistrationEntry>();

  private getCandidateToolRegistration(candidateId: string) {
    const candidate = resolveEffectiveAgentConfigForAgent(candidateId).config;
    const cfg = this.deps.getConfig?.();
    const skillVersion = this.deps.getSkillManager?.()?.getVersion?.() ?? 0;
    const signature = JSON.stringify([
      candidateId,
      candidate.workspace,
      candidate.toolAllowlist ?? null,
      candidate.tools,
      cfg?.browser?.enabled ?? null,
      this.hasBrowserEndpoint(),
      this.hasSandboxEndpoint(),
      this.hasArtifactCapableEndpoint(),
      skillVersion,
    ]);
    const now = Date.now();
    const cached = this.candidateRegistrationCache.get(candidateId);
    if (cached && cached.signature === signature && cached.expiresAt > now) {
      return cached.value;
    }

    const denied = new Set(Object.entries(candidate.tools).filter(([, policy]) => policy.mode === 'deny').map(([tool]) => tool));
    const tools = this.createCoreTools({ agentId: candidateId, workspace: candidate.workspace,
      conversationId: '', disabledTools: denied, toolAllowlist: candidate.toolAllowlist,
      inspectOnly: true, getSkillManager: this.deps.getSkillManager });
    const registered = new Set(tools.map(tool => tool.name));
    const discoveryActivatable = !denied.has('xopc_tool_search')
      && (!candidate.toolAllowlist || candidate.toolAllowlist.includes('tool_search') || candidate.toolAllowlist.includes('xopc_tool_search'));
    const activatable = new Set([...this.getLazyCapabilityToolNames(), ...TASK_EXECUTION_TOOL_IDS]
      .filter(name => !denied.has(name) && (!candidate.toolAllowlist || candidate.toolAllowlist.includes(name))));
    if (discoveryActivatable && !denied.has('tool_search')) activatable.add('tool_search');
    const value = { candidate, registered, activatable };
    this.candidateRegistrationCache.set(candidateId, { signature, expiresAt: now + 5_000, value });
    return value;
  }

  getAgentRegisteredToolNames(candidateId: string): string[] {
    const { registered, activatable } = this.getCandidateToolRegistration(candidateId);
    return [...new Set([...registered, ...activatable])].sort();
  }

  getAgentToolAvailability(candidateId: string, name: string) {
    const registration = this.getCandidateToolRegistration(candidateId);
    const registered = registration.registered.has(name);
    const activatable = registration.activatable.has(name);
    return { condition: `tool:${name}`, state: registered || activatable ? 'verified' as const : 'blocked' as const,
      reasonCode: registered ? 'tool_registered' : activatable ? 'tool_activatable' : 'tool_not_registered',
      detail: registration.candidate.tools[name]?.mode === 'ask' ? 'Runtime approval is still required' : 'Registration checked; execution environment is checked by the tool' };
  }

  private browserRuntime: BrowserRuntime | null = null;
  private builtinRuntime: BrowserRuntime | null = null;
  private attachedExtensionRuntime: BrowserRuntime | null = null;
  private readonly deviceBrowserRuntimes = new Map<string, { owner: string; runtime: RemoteDeviceBrowserRuntime; driver?: RemoteDeviceBrowserDriver; releaseTarget?: () => void }>();
  private readonly embeddedTabRuntimes = new Map<string, { conversationId: string; runtime: EmbeddedTabBrowserRuntime }>();
  /** Cached readiness probe keyed by the active driver configuration. */
  private browserReadinessCache: {
    key: string;
    expiresAt: number;
    inflight?: Promise<BrowserNotReadyError | null>;
    result?: BrowserNotReadyError | null;
  } | null = null;

  constructor(private deps: ToolFactoryDeps) {}

  private prepareRuntimeEnv = async (baseEnv: Record<string, string>): Promise<Record<string, string>> => {
    const config = this.deps.getConfig?.();
    if (!config) return baseEnv;
    const indexing = this.deps.getSkillIndexingContext?.();
    const skillEnvironmentIds = this.deps.getSkillManager?.()
      ?.getEnabledSkillsForAgentSession(indexing)
      .flatMap((skill) => (
        skill.metadata.install ?? []
      ).map((installSpec) => skillEnvironmentId(skill, installSpec)));
    return (await buildRuntimeEnvironment({
      stateDir: resolveStateDir(),
      config: config.runtimeTools,
      baseEnv,
      skillEnvironmentIds,
    })).env;
  };

  private desktopManagedBrowserEndpointId(): string | undefined {
    return findDesktopManagedBrowserEndpoint(this.deps.endpointTools);
  }

  private browserReadinessKey(): string {
    return JSON.stringify({
      driver: this.deps.getConfig?.()?.browser.driver ?? null,
      extensionConnected: this.hasBrowserEndpoint(),
      desktopManagedEndpointId: this.desktopManagedBrowserEndpointId() ?? null,
    });
  }

  private hasBrowserEndpoint(): boolean {
    return this.deps.endpointTools?.registry.list().some((endpoint) => endpoint.kind === 'browser'
      && endpoint.tools.some((tool) => tool.descriptor.name === BROWSER_CONTROL_ENDPOINT_TOOL_NAME)) ?? false;
  }

  private hasSandboxEndpoint(conversationId?: string): boolean {
    const rt = this.deps.endpointTools;
    if (!rt) return false;
    if (rt.registry.list().some((endpoint) => endpoint.kind === 'sandbox')) return true;
    if ((rt.wakeProvider?.listWakeable().length ?? 0) > 0) return true;
    if (conversationId && rt.targets.getDefaultEndpoint(conversationId)) return true;
    return false;
  }

  private hasArtifactCapableEndpoint(): boolean {
    const rt = this.deps.endpointTools;
    if (!rt) return false;
    return rt.registry.list().some((endpoint) =>
      endpoint.tools.some((tool) => tool.descriptor.name.endsWith('.artifact.export')),
    );
  }

  private async checkBrowserReadinessCached(): Promise<BrowserNotReadyError | null> {
    const key = this.browserReadinessKey();
    const now = Date.now();
    const cached = this.browserReadinessCache;
    if (cached && cached.key === key && cached.expiresAt > now && cached.inflight === undefined) {
      return cached.result ?? null;
    }
    if (cached && cached.key === key && cached.inflight) {
      return cached.inflight;
    }
    const inflight = checkBrowserReadiness(this.deps.getConfig?.(), {
      extensionConnected: this.hasBrowserEndpoint(),
      checkExtensionInstall: false,
      desktopManagedConnected: Boolean(this.desktopManagedBrowserEndpointId()),
      allowElectronFallback: true,
      preferConnectedExtension: true,
    });
    this.browserReadinessCache = { key, expiresAt: now + 30_000, inflight };
    try {
      const result = await inflight;
      this.browserReadinessCache = { key, expiresAt: Date.now() + 30_000, result };
      return result;
    } catch (e) {
      // Probe should never throw, but if it does we just bypass the cache.
      this.browserReadinessCache = null;
      log.warn({ err: e }, 'browserReadiness probe failed');
      return null;
    }
  }

  /** Invalidate the readiness cache (config hot-reload, settings-page save, etc.). */
  invalidateBrowserReadinessCache(): void {
    this.browserReadinessCache = null;
    this.candidateRegistrationCache.clear();
    void this.browserRuntime?.reloadDriverIfIdle();
    void this.builtinRuntime?.reloadDriverIfIdle();
  }

  private hasExplicitExtensionBinding(conversationId: string | undefined): boolean {
    if (!conversationId) return false;
    try {
      if (getBrowserTabBinding(conversationId)) return true;
    } catch {
      // SQLite may be closed in lightweight unit tests without DB initialization.
    }
    const endpointBinding = this.deps.endpointTools?.targets.get(conversationId);
    if (!endpointBinding || endpointBinding.capabilityTool) return false;
    const endpoint = this.deps.endpointTools?.registry.get(endpointBinding.endpointId);
    return endpoint?.kind === 'browser';
  }

  private resolveBrowserEndpointTarget(conversationId: string): { kind: 'attached_tab'; bindingId: string } | { kind: 'endpoint'; endpointId: string } | undefined {
    const binding = getBrowserTabBinding(conversationId);
    if (binding) return { kind: 'attached_tab', bindingId: binding.id };
    const endpointBinding = this.deps.endpointTools?.targets.get(conversationId);
    if (!endpointBinding || endpointBinding.capabilityTool) return undefined;
    const endpoint = this.deps.endpointTools?.registry.get(endpointBinding.endpointId);
    if (endpoint && endpoint.kind !== 'browser') return undefined;
    return { kind: 'endpoint', endpointId: endpointBinding.endpointId };
  }

  private ensureAttachedExtensionRuntime(): BrowserRuntime {
    if (!this.attachedExtensionRuntime) {
      const runtime: BrowserRuntime = new BrowserRuntime({
        getConfig: () => {
          const config = this.deps.getConfig?.();
          if (!config) throw new Error('Browser configuration is unavailable');
          return { ...config.browser, driver: { kind: 'extension' } };
        },
        getAppConfig: () => this.deps.getConfig?.(),
        isSessionPinned: taskKey => Boolean(activeBrowserApproval(taskKey)),
        createDriver: async () => {
          const config = this.deps.getConfig?.();
          if (!config) throw new Error('Browser configuration is unavailable');
          if (!this.deps.endpointTools) {
            throw new Error('Browser extension driver requires endpoint tools runtime');
          }
          return createBrowserDriver({ ...config.browser, driver: { kind: 'extension' } }, this.deps.endpointTools, {
            downloadsDir: join(resolveStateDir(), 'runtime', 'browser-staging', 'downloads'),
          });
        },
        allowedUploadRoots: [this.deps.workspace],
        uploadStaging: new BrowserUploadStaging(join(resolveStateDir(), 'runtime', 'browser-staging')),
        canRestoreSetupSession: (taskKey, sessionId) => this.deps.getBrowserSetupService?.()?.canRestoreSession(taskKey, sessionId) === true,
        isTrustedSetupUrl: (taskKey, url) => this.deps.getBrowserSetupService?.()?.allowsVerificationUrl(taskKey, url) === true,
        emit: this.deps.emitBrowserEvent,
        publishPreview: (conversationId, source) => {
          const runId = getEmbeddedExecutionSession() === conversationId ? getEmbeddedExecutionRunId() : undefined;
          this.deps.emitBrowserEvent?.('browser.preview.target', { conversationId, runId, source });
        },
        publishManagedLive: (conversationId, source) => {
          this.deps.emitBrowserEvent?.('browser.managed.live', {
            conversationId,
            source,
            runtime,
          });
        },
        resolveTarget: (conversationId) => this.resolveBrowserEndpointTarget(conversationId),
        attachedMode: id => getBrowserTabBinding(id)?.mode,
      });
      this.attachedExtensionRuntime = runtime;
    }
    return this.attachedExtensionRuntime;
  }

  getBrowserRuntime(): BrowserRuntime {
    return this.ensureBrowserRuntime();
  }

  private ensureBrowserRuntime(): BrowserRuntime {
    return this.browserRuntime ??= this.createManagedRuntime(false);
  }

  private builtinConfig(config: Config): Config['browser'] {
    return config.browser.driver.kind === 'playwright' ? config.browser
      : { ...config.browser, driver: { kind: 'playwright', headless: true } };
  }

  private createManagedRuntime(builtin: boolean): BrowserRuntime {
    const runtime: BrowserRuntime = new BrowserRuntime({
      getConfig: () => {
        const config = this.deps.getConfig?.();
        if (!config) throw new Error('Browser configuration is unavailable');
        return builtin ? this.builtinConfig(config) : config.browser;
      },
      getAppConfig: () => this.deps.getConfig?.(),
      requestNavigationApproval: this.deps.gatewayClarify
        ? createBrowserNavigationApproval(this.deps.gatewayClarify.requestClarification)
        : undefined,
      requestActionApproval: this.deps.gatewayClarify
        ? createBrowserActionApproval(this.deps.gatewayClarify.requestClarification)
        : undefined,
      isSessionPinned: taskKey => Boolean(activeBrowserApproval(taskKey)),
      getDriverKey: () => JSON.stringify({
        driver: this.deps.getConfig?.()?.browser.driver ?? null,
        profile: this.deps.getConfig?.()?.browser.profile ?? null,
        extensionConnected: !builtin && this.hasBrowserEndpoint(),
        desktopManagedEndpointId: this.desktopManagedBrowserEndpointId() ?? null,
      }),
      createDriver: async () => {
        const config = this.deps.getConfig?.();
        if (!config) throw new Error('Browser configuration is unavailable');
        const browser = builtin ? this.builtinConfig(config) : config.browser;
        if (browser.driver.kind === 'extension' && !this.deps.endpointTools) {
          throw new Error('Browser extension driver requires endpoint tools runtime');
        }
        return createBrowserDriver(browser, this.deps.endpointTools!, {
          downloadsDir: join(resolveStateDir(), 'runtime', 'browser-staging', 'downloads'),
          storageStatePath: defaultBrowserProfilePath(),
          getConversationId: (sessionId) => runtime.getTaskKeyForSession(sessionId),
          allowElectronFallback: true,
          preferConnectedExtension: !builtin,
          extensionConnected: !builtin && this.hasBrowserEndpoint(),
        });
      },
      allowedUploadRoots: [this.deps.workspace],
      uploadStaging: new BrowserUploadStaging(join(resolveStateDir(), 'runtime', 'browser-staging')),
      canRestoreSetupSession: (taskKey, sessionId) => this.deps.getBrowserSetupService?.()?.canRestoreSession(taskKey, sessionId) === true,
      isTrustedSetupUrl: (taskKey, url) => this.deps.getBrowserSetupService?.()?.allowsVerificationUrl(taskKey, url) === true,
      emit: this.deps.emitBrowserEvent,
      publishPreview: (conversationId, source) => {
        const runId = getEmbeddedExecutionSession() === conversationId ? getEmbeddedExecutionRunId() : undefined;
        this.deps.emitBrowserEvent?.('browser.preview.target', { conversationId, runId, source });
      },
      resolveTarget: builtin ? undefined : id => this.resolveBrowserEndpointTarget(id),
      attachedMode: id => getBrowserTabBinding(id)?.mode,
      publishManagedLive: (conversationId, source) => {
        this.deps.emitBrowserEvent?.('browser.managed.live', {
          conversationId,
          source,
          runtime,
        });
      },
      resolvePreferredViewport: () => {
        const origin = this.deps.getCurrentContext()?.origin;
        if (origin?.type === 'endpoint') {
          const endpoint = this.deps.endpointTools?.registry.get(origin.endpointId);
          if (endpoint?.kind === 'mobile') return 'mobile';
        }
        return 'desktop';
      },
      preferExtension: () => !builtin && this.hasBrowserEndpoint(),
      isElectronManaged: () => (builtin || !this.hasBrowserEndpoint())
        && isElectronEmbeddedGateway()
        && Boolean(this.desktopManagedBrowserEndpointId()),
    });
    return runtime;
  }

  private deviceBrowserTarget(owner: string | undefined): string | undefined {
    const context = this.deps.getCurrentContext(), endpoints = this.deps.endpointTools;
    if (!owner || !endpoints) return undefined;
    if (!context || context.conversationId !== owner) {
      if ([...this.deviceBrowserRuntimes.values()].some(entry => entry.owner === owner)) throw new Error('BROWSER_REMOTE_CONTEXT_CHANGED');
      return undefined;
    }
    const selected = remoteBrowserEndpoint(endpoints, owner, context.origin);
    if ([...this.deviceBrowserRuntimes].some(([key, entry]) => entry.owner === owner && entry.runtime.hasSessions()
      && key !== JSON.stringify([owner, selected]))) throw new Error('BROWSER_REMOTE_PREVIOUS_SESSION_UNRELEASED');
    return selected;
  }
  private embeddedBrowserGrantForCurrentRun(conversationId: string | undefined) {
    if (!conversationId || !this.deps.embeddedBrowserGrants) return undefined;
    const runId = getEmbeddedExecutionRunId();
    if (!runId) return undefined;
    return this.deps.embeddedBrowserGrants.getActiveForRun(conversationId, runId);
  }

  private embeddedTabRuntimeForCurrentRun(conversationId: string | undefined): EmbeddedTabBrowserRuntime | undefined {
    const grant = this.embeddedBrowserGrantForCurrentRun(conversationId);
    const runId = getEmbeddedExecutionRunId();
    if (!conversationId || !runId || !this.deps.embeddedBrowserGrants) return undefined;
    if (!grant) {
      if ([...this.embeddedTabRuntimes.keys()].some(key => key.startsWith(`${conversationId}:${runId}:`))) {
        throw new Error('The Electron tab grant expired. Request access to the original tab before continuing.');
      }
      return undefined;
    }
    if (!this.deps.endpointTools) throw new Error('The granted Electron tab is unavailable.');
    const key = `${conversationId}:${runId}:${grant.grantId}`;
    const existing = this.embeddedTabRuntimes.get(key);
    if (existing) return existing.runtime;
    const runtime = new EmbeddedTabBrowserRuntime({
      endpoints: this.deps.endpointTools,
      grants: this.deps.embeddedBrowserGrants,
      grantId: grant.grantId,
      conversationId,
      runId,
      origin: grant.origin,
      getConfig: () => {
        const config = this.deps.getConfig?.();
        if (!config) throw new Error('Browser configuration is unavailable');
        return config.browser;
      },
      emitSafeEvent: (type, payload) => this.deps.emitBrowserEvent?.(type, payload),
    });
    this.embeddedTabRuntimes.set(key, { conversationId, runtime });
    return runtime;
  }

  private async closeEmbeddedTabRuntimes(conversationId?: string): Promise<void> {
    const entries = [...this.embeddedTabRuntimes].filter(([, entry]) => conversationId === undefined || entry.conversationId === conversationId);
    await Promise.allSettled(entries.map(([, entry]) => entry.runtime.shutdown()));
    for (const [key] of entries) this.embeddedTabRuntimes.delete(key);
  }

  private preferredBrowser(owner?: string, requested?: BrowserPreferredTarget): BrowserPreferredTarget {
    if (requested && requested !== 'auto') return requested;
    if (owner && this.attachedExtensionRuntime?.getSessionId(owner)) return 'chrome';
    if (owner && this.builtinRuntime?.getSessionId(owner)) return 'builtin';
    return 'auto';
  }

  /** Describe existing targets without creating sessions or acquiring device leases. */
  getBrowserRuntimeContext(owner: string): string | undefined {
    const config = this.deps.getConfig?.();
    if (!config?.browser.enabled) return undefined;
    const grant = this.embeddedBrowserGrantForCurrentRun(owner);
    if (grant) return formatBrowserRuntimeContext(resolveBrowserRuntimeProfile({
      embeddedMode: grant.mode, embeddedOrigin: grant.origin,
    }));
    const preferred = this.preferredBrowser(owner);
    if (preferred === 'builtin') return formatBrowserRuntimeContext(this.builtinRuntime!.describeProfile(owner));
    if (preferred === 'chrome' || this.hasExplicitExtensionBinding(owner)) {
      const target = this.resolveBrowserEndpointTarget(owner);
      return formatBrowserRuntimeContext(resolveBrowserRuntimeProfile({
        driverKind: 'extension', target, attachedMode: target?.kind === 'attached_tab' ? getBrowserTabBinding(owner)?.mode : undefined,
      }));
    }
    const remote = [...this.deviceBrowserRuntimes.values()].find(entry => entry.owner === owner);
    if (remote) return formatBrowserRuntimeContext(remote.runtime.describeProfile());
    if (this.browserRuntime?.getSessionId(owner)) return formatBrowserRuntimeContext(this.browserRuntime.describeProfile(owner));
    return undefined;
  }

  private browserRuntimeForTurn(owner: string | undefined, requested?: BrowserPreferredTarget, close?: { sessionId?: string }): BrowserRuntime {
    // A newer binding must not redirect a close or make the prior session unreachable.
    if (owner && close) {
      const devices = [...this.deviceBrowserRuntimes.values()].filter(entry => entry.owner === owner);
      const owned = [this.browserRuntime, this.builtinRuntime, this.attachedExtensionRuntime, ...devices.map(entry => entry.runtime)]
        .filter((runtime): runtime is BrowserRuntime => Boolean(runtime?.getSessionId(owner)));
      if (close.sessionId) {
        const exact = owned.find(runtime => runtime.getSessionId(owner) === close.sessionId);
        if (exact) return exact;
      } else if (owned.length && !this.embeddedBrowserGrantForCurrentRun(owner)) {
        const matches = owned.filter(runtime => {
          if (!requested || requested === 'auto') return true;
          const driver = runtime.getActivityDriver();
          return requested === 'chrome' ? driver === 'extension' : driver === 'desktop' || driver === 'playwright';
        });
        if (matches.length === 1) return matches[0]!;
        throw new Error('Specify the sessionId of the open browser session to close.');
      }
    }
    const preferredTarget = this.preferredBrowser(owner, requested);
    const embeddedRuntime = this.embeddedTabRuntimeForCurrentRun(owner);
    if (embeddedRuntime) {
      if (requested === 'chrome') throw new Error('This run is bound to an Electron tab. Release the grant before switching to Chrome.');
      return embeddedRuntime;
    }
    const bound = this.hasExplicitExtensionBinding(owner);
    const defaultSession = owner && this.browserRuntime?.getSessionId(owner) ? this.browserRuntime : undefined;
    const defaultDriver = defaultSession?.getActivityDriver();
    const defaultBuiltinActive = defaultDriver === 'desktop' || defaultDriver === 'playwright';
    const defaultChromeActive = defaultDriver === 'extension';
    if (preferredTarget !== 'auto' || bound) {
      if (defaultSession && !defaultBuiltinActive && !defaultChromeActive) {
        throw new Error('Close the current remote or CDP browser session before changing browser targets.');
      }
      if (owner && [...this.deviceBrowserRuntimes.values()].some(entry => entry.owner === owner && entry.runtime.hasSessions())) {
        throw new Error('BROWSER_REMOTE_PREVIOUS_SESSION_UNRELEASED');
      }
      if (preferredTarget === 'builtin') {
        if (bound || defaultChromeActive || (owner && this.attachedExtensionRuntime?.getSessionId(owner))) {
          throw new Error('Release the active Chrome binding or session before switching to the built-in browser.');
        }
        if (defaultBuiltinActive && defaultSession) return defaultSession;
        return this.builtinRuntime ??= this.createManagedRuntime(true);
      }
      if (defaultBuiltinActive || (owner && this.builtinRuntime?.getSessionId(owner))) {
        throw new Error('Close the built-in session before switching to Chrome.');
      }
      if (defaultChromeActive && defaultSession) {
        if (bound) throw new Error('Close the current Chrome session before using the new binding.');
        return defaultSession;
      }
      if (!bound && (!this.deps.endpointTools || !this.hasBrowserEndpoint())) {
        throw new Error('Chrome extension is not connected. Reconnect Chrome before continuing this task.');
      }
      return this.ensureAttachedExtensionRuntime();
    }
    const endpointId = this.deviceBrowserTarget(owner);
    if (!endpointId || !owner) {
      return this.ensureBrowserRuntime();
    }
    const key = JSON.stringify([owner, endpointId]), existing = this.deviceBrowserRuntimes.get(key);
    if (existing) return existing.runtime;
    if (this.deviceBrowserRuntimes.size >= 20) throw new Error('BROWSER_REMOTE_SESSION_LIMIT');
    const targets = this.deps.endpointTools!.targets;
    if (!targets.get(owner)) targets.select(owner, endpointId);
    const releaseTarget = targets.hold(owner, `browser:${key}`);
    const entry: { owner: string; runtime: RemoteDeviceBrowserRuntime; driver?: RemoteDeviceBrowserDriver; releaseTarget?: () => void } = { owner, runtime: undefined! };
    const runtime = new RemoteDeviceBrowserRuntime({
      getConfig: () => { const config = this.deps.getConfig?.(); if (!config) throw new Error('Browser configuration is unavailable'); return config.browser; },
      createDriver: async () => { entry.driver = new RemoteDeviceBrowserDriver(this.deps.endpointTools!, endpointId, owner); return entry.driver; },
      resolveTarget: () => ({ kind: 'endpoint', endpointId }),
      allowedUploadRoots: [], emit: this.deps.emitBrowserEvent,
    }, () => { if (this.deviceBrowserRuntimes.get(key)?.runtime === runtime) { this.deviceBrowserRuntimes.delete(key); releaseTarget(); } });
    entry.runtime = runtime; entry.releaseTarget = releaseTarget; this.deviceBrowserRuntimes.set(key, entry);
    return runtime;
  }
  private async reconcileStoppedDeviceBrowsers(owner: string | undefined): Promise<void> {
    if (!owner) return;
    for (const [key, entry] of this.deviceBrowserRuntimes) {
      if (entry.owner !== owner || entry.runtime.hasPendingCalls() || !entry.driver?.verifiedStopped()) continue;
      await entry.runtime.shutdown(); this.deviceBrowserRuntimes.delete(key); entry.releaseTarget?.();
    }
  }
  private async closeDeviceBrowserRuntimes(owner?: string): Promise<void> {
    const entries = [...this.deviceBrowserRuntimes].filter(([, entry]) => owner === undefined || entry.owner === owner);
    const results = await Promise.allSettled(entries.map(([, entry]) => entry.runtime.shutdown()));
    results.forEach((result, index) => { if (result.status === 'fulfilled') { this.deviceBrowserRuntimes.delete(entries[index]![0]); entries[index]![1].releaseTarget?.(); } });
    if (results.some(result => result.status === 'rejected')) throw new Error('BROWSER_REMOTE_RELEASE_UNCONFIRMED');
  }

  hasBrowserSessions(): boolean {
    return Boolean(
      this.browserRuntime?.hasSessions() || this.builtinRuntime?.hasSessions()
      || this.attachedExtensionRuntime?.hasSessions()
      || [...this.deviceBrowserRuntimes.values()].some(entry => entry.runtime.hasSessions())
      || [...this.embeddedTabRuntimes.values()].some(entry => entry.runtime.hasSessions()),
    );
  }

  private async closeBrowserResources(resources: Array<() => Promise<unknown>>): Promise<void> {
    const failures: unknown[] = [];
    for (const close of resources) { try { await close(); } catch (error) { failures.push(error); } }
    if (failures.length) throw new AggregateError(failures, 'Browser resources did not confirm release');
  }
  /** Close every independent resource even when one device cannot confirm stop. Failed runtimes remain quarantined. */
  async shutdownBrowser(): Promise<void> {
    await this.closeBrowserResources([
      ...(this.embeddedTabRuntimes.size ? [() => this.closeEmbeddedTabRuntimes()] : []),
      ...(this.deviceBrowserRuntimes.size ? [() => this.closeDeviceBrowserRuntimes()] : []),
      async () => { await this.attachedExtensionRuntime?.shutdown(); this.attachedExtensionRuntime = null; },
      async () => { await this.builtinRuntime?.shutdown(); this.builtinRuntime = null; },
      async () => { this.browserReadinessCache = null; await this.browserRuntime?.shutdown(); this.browserRuntime = null; },
    ]);
  }

  /** Drop the tab for a session when its agent instance is removed. */
  async closeBrowserPageForSession(conversationId: string): Promise<void> {
    await this.closeBrowserResources([
      ...(this.embeddedTabRuntimes.size ? [() => this.closeEmbeddedTabRuntimes(conversationId)] : []),
      ...(this.deviceBrowserRuntimes.size ? [() => this.closeDeviceBrowserRuntimes(conversationId)] : []),
      async () => { await this.attachedExtensionRuntime?.closeTaskSession(conversationId); },
      async () => { await this.builtinRuntime?.closeTaskSession(conversationId); },
      async () => { await this.browserRuntime?.closeTaskSession(conversationId); },
    ]);
  }

  createCoreTools(options?: CreateCoreToolsOptions): AgentTool<any, any>[] {
    const workspace = options?.workspace ?? this.deps.workspace;
    const { bus } = this.deps;
    const getPrimary = options?.getPrimaryModel ?? this.deps.getPrimaryModel;
    const getSkillMgr = options?.getSkillManager;
    const disabled = new Set(options?.disabledTools);
    if (disabled.has('delegate_task')) disabled.add(DELEGATE_SUBAGENT_TOOL_ID);
    if (disabled.has('xopc_use')) {
      disabled.add('xopc_settings');
      disabled.add('xopc_agent');
    }
    const allowed = options?.toolAllowlist ? new Set(options.toolAllowlist) : undefined;
    if (allowed?.has('delegate_task')) allowed.add(DELEGATE_SUBAGENT_TOOL_ID);
    const currentConversationId = () => options?.conversationId ?? this.deps.getCurrentContext?.()?.conversationId;
    const executionConversationId = currentConversationId();
    const executionToolPolicy = resolveExecutionToolPolicy(executionConversationId ?? '');

    const primary = getPrimary?.();
    const modelHasVision = primary?.input?.includes('image') ?? false;
    const cfg = this.deps.getConfig?.();
    const browserEnabled = cfg?.browser?.enabled !== false;
    const imageTool = createImageTool({
      config: cfg,
      workspace,
      modelHasVision,
      agentId: options?.agentId,
    });
    const isAsyncMediaSession = (id: string | undefined): string | undefined => {
      if (!id) return undefined;
      const sessionMeta = isXopcDatabaseOpen() ? getSessionMetadata(id) : null;
      return isAsyncMediaChatSession(sessionMeta) ? id : undefined;
    };
    const registerAsyncMediaTools = Boolean(isAsyncMediaSession(executionConversationId)) && !executionToolPolicy.taskExecution;
    const imageGenerateTool = registerAsyncMediaTools
      ? null
      : createImageGenerateTool({
          config: cfg,
          workspace,
          agentId: options?.agentId ?? (cfg ? resolveDefaultAgentId() : 'main'),
          bus,
          getContext: () =>
            executionToolPolicy.taskExecution
              || (currentConversationId() && getSessionMetadata(currentConversationId()!)?.sessionType === 'heartbeat')
              ? null
              : this.deps.getCurrentContext(),
        });
    const agentId = options?.agentId;
    const resolvedAgentId = agentId
      ?? (executionConversationId ? getSessionMetadata(executionConversationId)?.agentId : undefined)
      ?? (cfg ? resolveDefaultAgentId() : 'main');
    const deliveryContext = () => {
      if ((currentConversationId() && getSessionMetadata(currentConversationId()!)?.sessionType === 'heartbeat')) {
        throw new Error('Heartbeat notifications must be returned in the final response for policy-controlled delivery.');
      }
      return this.deps.getCurrentContext();
    };
    const currentAccess = () => resolveUserContextSessionAccess(this.deps.getConfig?.(),
      getEmbeddedExecutionSession() ?? currentConversationId());
    const knowledgeWritePolicy = () => this.deps.getConfig?.()?.userContext.knowledgeMemory.writePolicy ?? 'deny';
    const currentProjectId = () => {
      const key = currentConversationId();
      return key && isXopcDatabaseOpen() ? getSessionMetadata(key)?.projectId : undefined;
    };
    const getCommandIsolation = () => {
      const config = this.deps.getConfig?.();
      return config ? resolveEffectiveAgentConfigForAgent(resolvedAgentId).config.runtime.commandIsolation : undefined;
    };

    const session = executionConversationId && isXopcDatabaseOpen() ? getSessionMetadata(executionConversationId) : null;
    const allowOutsideWorkspace = session?.sessionType === 'chat'
      && ['webchat', 'tui', 'cli'].includes(session.sourceChannel)
      && !session.customData?.automationSetup && !session.customData?.systemInternal
      && !executionToolPolicy.taskExecution && !executionToolPolicy.readOnly
      && !getExecutionAuthority() && getCommandIsolation()?.mode !== 'docker'
      && getSessionInteractionPolicy(session.key).sandbox !== 'workspace-write'
      && getExecutionEnvironmentForSession(session.key)?.kind !== 'managed_worktree';

    const externalTools = createDefaultExternalToolGatewayTools({
      workspace,
      getConfig: () => this.deps.getConfig?.(),
      getCurrentContext: this.deps.getCurrentContext,
      endpointTools: this.deps.endpointTools,
      agentId,
      extensionRegistry: this.deps.extensionRegistry,
      disabledTools: disabled,
      toolAllowlist: options?.toolAllowlist,
      hookRunner: this.deps.hookRunner,
      toolExecutorConfig: this.executorConfigFor(options?.conversationId),
      requestClarification: this.deps.gatewayClarify?.requestClarification,
    });
    const isWebMediaSession = (id: string | undefined): string | undefined => {
      if (!id) return undefined;
      const sessionMeta = isXopcDatabaseOpen() ? getSessionMetadata(id) : null;
      return sessionMeta?.sourceChannel === 'webchat' && sessionMeta.sessionType === 'chat' && !sessionMeta.customData?.automationSetup
        ? id : undefined;
    };
    const webMediaConversation = () => {
      const id = currentConversationId();
      const current = this.deps.getCurrentContext();
      if (!id || (current && (current.conversationId !== id || current.channel !== 'webchat'))) return undefined;
      return isWebMediaSession(id);
    };
    const asyncMediaConversation = () => {
      const id = currentConversationId();
      const current = this.deps.getCurrentContext();
      if (!id || (current && (current.conversationId !== id || !isAsyncMediaChatChannel(current.channel)))) return undefined;
      return isAsyncMediaSession(id);
    };
    const registerWebMediaTools = Boolean(isWebMediaSession(executionConversationId));
    const asyncMediaTools = registerAsyncMediaTools
      ? [
          createVideoDraftTool(asyncMediaConversation),
          createMusicGenerationTool(asyncMediaConversation),
          createImageGenerationTool({
            getConversationId: asyncMediaConversation,
            getConfig: () => this.deps.getConfig?.(),
            getAgentId: () => resolvedAgentId,
          }),
        ]
      : [];
    const optionalTools = [imageTool, imageGenerateTool, ...asyncMediaTools].filter((t) => t != null) as any[];

    const readTool = createReadFileTool(workspace, {
      allowOutsideWorkspace,
      profileMarkdownRoot: options?.profileMarkdownRoot,
    });
    const writeTool = createWriteFileTool(workspace, {
      allowOutsideWorkspace,
      profileMarkdownRoot: options?.profileMarkdownRoot,
      isWorkspaceTrusted: this.deps.isWorkspaceTrusted,
    });
    const applyPatchTool = createApplyPatchTool(workspace, {
      allowOutsideWorkspace,
      isWorkspaceTrusted: this.deps.isWorkspaceTrusted,
    });
    const listDir = createListDirTool(workspace, allowOutsideWorkspace);
    const grep = createGrepTool(workspace, allowOutsideWorkspace);
    const find = createFindTool(workspace, allowOutsideWorkspace);

    const productToolDeps = {
      canRequestWeixinMcpSetup: () => {
        const context = this.deps.getCurrentContext();
        if (!context || context.origin.type !== 'channel' || context.origin.channel !== 'weixin' || context.isGroup) return false;
        const route = getConversationRouting(context.conversationId);
        return Boolean(
          route
          && route.accountId === context.metadata?.accountId
          && route.peerId.toLowerCase() === context.chatId.toLowerCase(),
        );
      },
      canShowMcpSetupCard: () => {
        const origin = this.deps.getCurrentContext()?.origin;
        if (origin?.type !== 'endpoint') return false;
        const endpoint = this.deps.endpointTools?.registry.get(origin.endpointId);
        return endpoint?.kind === 'web' || endpoint?.kind === 'desktop' || endpoint?.mobileMcpSetupCard === true;
      },
      canOpenMobileMcpForm: () => {
        const origin = this.deps.getCurrentContext()?.origin;
        if (origin?.type !== 'endpoint') return false;
        const endpoint = this.deps.endpointTools?.registry.get(origin.endpointId);
        return endpoint?.kind === 'mobile' && (endpoint.mobileMcpSetupCard === true || endpoint.platform === 'harmonyos');
      },
      canConfigureFromConversation: () => {
        const origin = this.deps.getCurrentContext()?.origin;
        return origin?.type === 'system' && origin.source === 'cli'
          || origin?.type === 'endpoint' && this.deps.canConfigureEndpoint?.(origin.endpointId) === true;
      },
      getAgentToolAvailability: this.deps.getAgentToolAvailability ?? ((candidateId: string, name: string) => this.getAgentToolAvailability(candidateId, name)),
      getAgentSkillAvailability: this.deps.getAgentSkillAvailability,
      getWorkspace: () => this.deps.workspace,
      getConfig: () => this.deps.getConfig?.(),
      getCurrentAgentId: () => options?.agentId,
      getCurrentConversationId: () => this.deps.getCurrentContext()?.conversationId,
      getAutomationService: this.deps.getAutomationService,
      getCalendarService: this.deps.getCalendarService,
      getNotesService: this.deps.getNotesService,
      getProjectService: this.deps.getProjectService,
      getLocalAppService: this.deps.getLocalAppService,
      getChatPreviewService: this.deps.getChatPreviewService,
      getBrowserSetupService: this.deps.getBrowserSetupService,
      getMcpSetupService: this.deps.getMcpSetupService,
      getSelfConfigService: this.deps.getSelfConfigService,
      getSetupSceneService: this.deps.getSetupSceneService,
      dispatchTaskEvents: this.deps.dispatchTaskEvents,
      dispatchTaskRuns: this.deps.dispatchTaskRuns,
      retryTask: this.deps.retryTask,
      onAgentCatalogMutate: this.deps.onAgentCatalogMutate,
    };
    const core: AgentTool<any, any>[] = [
      createSessionStatusTool(),
      createToolManualTool(),
      createCapabilityCatalogTool(() => {
        const config = this.deps.getConfig?.();
        const origin = this.deps.getCurrentContext()?.origin;
        if (!config || !(origin?.type === 'endpoint' || origin?.type === 'system' && origin.source === 'cli')) return undefined;
        const manager = getSkillMgr?.();
        const enabled = new Set(manager?.getEnabledSkills().map(skill => skill.filePath));
        return { ...this.deps.getCapabilityChannelState?.(), config, skills: (manager?.getSkills() ?? []).map(skill => ({
          directoryId: skill.baseDir.split(/[\\/]/).at(-1) ?? skill.name, name: skill.name, description: skill.description,
          localizations: skill.localizations, enabled: enabled.has(skill.filePath),
        })) };
      }),
      createClarifyTool({
        resolveAskUser: (toolCallId) => {
          const req = this.deps.gatewayClarify?.requestClarification;
          if (!req) return null;
          const executionSession = getEmbeddedExecutionSession();
          const runId = getEmbeddedExecutionRunId();
          if (executionSession && runId) {
            return (request) => req({ conversationId: executionSession, runId, toolCallId }, request);
          }
          const ctx = this.deps.getCurrentContext();
          if (!ctx?.conversationId) return null;
          if (!CLARIFY_SUPPORTED_CHANNELS.has(ctx.channel)) return null;
          if (!runId) return null;
          return (request) => req({ conversationId: ctx.conversationId, runId, toolCallId }, request);
        },
      }),
      createRequestSecretTool({
        resolveRequestSecret: (toolCallId) => {
          const req = this.deps.gatewaySecretRequest?.requestSecret;
          if (!req) return null;
          const executionSession = getEmbeddedExecutionSession();
          const runId = getEmbeddedExecutionRunId();
          if (executionSession && runId) {
            return (request) => req({ conversationId: executionSession, runId, toolCallId }, request);
          }
          const ctx = this.deps.getCurrentContext();
          if (!ctx?.conversationId) return null;
          if (!CLARIFY_SUPPORTED_CHANNELS.has(ctx.channel)) return null;
          if (!runId) return null;
          return (request) => req({ conversationId: ctx.conversationId, runId, toolCallId }, request);
        },
        ...(this.deps.gatewaySecretRequest?.savePastedSecret
          ? {
              savePastedSecret: (toolCallId, input) => {
                const fn = this.deps.gatewaySecretRequest!.savePastedSecret!;
                const conversationId = getEmbeddedExecutionSession() ?? this.deps.getCurrentContext()?.conversationId ?? '';
                const runId = getEmbeddedExecutionRunId() ?? '';
                if (!conversationId || !runId) {
                  return Promise.reject(new Error('Secret staging requires an active conversation run.'));
                }
                return fn({ conversationId, runId, toolCallId }, input);
              },
            }
          : {}),
      }),
      createTodoTool({
        getConversationId: () => this.deps.getCurrentContext()?.conversationId,
        repository: {
          isAvailable: isXopcDatabaseOpen,
          read: (conversationId) => getSessionTaskPlan(conversationId)?.items ?? [],
          write: (conversationId, items) => {
            setSessionTaskPlan({ conversationId, items });
          },
        },
      }),
      createUpdatePlanTool(),
      ...externalTools,
      ...(getSkillMgr
        ? [
            createSkillsListTool({
              getSkillManager: getSkillMgr,
              getProjectId: currentProjectId,
              getSkillIndexingContext: this.deps.getSkillIndexingContext,
            }),
            createSkillViewTool({
              getSkillManager: getSkillMgr,
              getProjectId: currentProjectId,
              getSkillIndexingContext: this.deps.getSkillIndexingContext,
              registerSkillEnvPassthrough: this.deps.registerSkillEnvPassthrough,
            }),
            createSkillManageTool({
              getSkillManager: getSkillMgr,
              getWorkspace: () => workspace,
              onSkillsFilesystemMutate: this.deps.onSkillsFilesystemMutate,
              getSkillIndexingContext: this.deps.getSkillIndexingContext,
            }),
          ]
        : []),
      createSkillsMarketplaceSearchTool({
        getConfig: () => this.deps.getConfig?.(),
        getSkillManager: getSkillMgr,
      }),
      ...(this.deps.installSkillFromSource || this.deps.installSkillFromMarketplace
        ? [createSkillInstallTool({
            installSkillFromSource: this.deps.installSkillFromSource,
            installSkillFromMarketplace: this.deps.installSkillFromMarketplace,
            getConversationId: () => this.deps.getCurrentContext()?.conversationId,
          })]
        : []),
      readTool,
      writeTool,
      applyPatchTool,
      listDir,
      grep,
      find,
      createExecCommandTool(workspace, {
        getCommandIsolation,
        getConversationId: currentConversationId,
        allowOutsideWorkspace,
        getSkillPassthroughEnvVarNames: this.deps.getSkillPassthroughEnvVarNames,
        prepareEnv: this.prepareRuntimeEnv,
      }),
      createReviewWorkspaceTool(workspace),
      createCodeIntelligenceTool(workspace),
      createWorkspaceCheckpointTool(workspace),
      createWorktreeDeliveryTool(workspace, { isWorkspaceTrusted: this.deps.isWorkspaceTrusted }),
      createLanguageDiagnosticsTool(workspace, { getCommandIsolation, getConversationId: () => this.deps.getCurrentContext()?.conversationId, prepareEnv: this.prepareRuntimeEnv }),
      createManagedJobTool(
        workspace,
        currentConversationId,
        this.deps.getSkillPassthroughEnvVarNames,
        this.prepareRuntimeEnv,
        getCommandIsolation,
        allowOutsideWorkspace,
      ),
      createWaitAsyncTool(workspace, currentConversationId),
      createWebSearchTool(() => this.deps.getConfig?.()),
      createWebFetchTool(() => this.deps.getConfig?.()),
      createWebExtractTool({
        getConfig: () => this.deps.getConfig?.(),
        getPrimaryModel: () => options?.getPrimaryModel?.() ?? this.deps.getPrimaryModel?.(),
      }),
      // Note: TTS is NOT handled by send_message tool anymore
      // TTS is applied at the ChannelManager dispatch layer
      createMessageTool(bus, deliveryContext, {
        canResolveDefaultTarget: productToolDeps.canConfigureFromConversation,
        resolveDefaultTarget: ({ channel, accountId }) =>
          resolveDefaultCrossChannelTarget({
            channel,
            accountId,
            config: this.deps.getConfig?.(),
            sessionStore: this.deps.getSessionStore?.(),
          }),
        deliverOutbound: this.deps.deliverOutbound,
      }),
      ...(mergeTtsConfigFromAppConfig(cfg?.messages?.tts).enabled
        ? [
            createTextToSpeechTool({
              bus,
              getContext: deliveryContext,
              getConfig: () => this.deps.getConfig?.(),
            }),
          ]
        : []),
      createSendMediaTool(workspace, bus, deliveryContext),
      createPublishArtifactsTool(workspace),
      ...(executionToolPolicy.taskExecution ? [
        createTaskResultTool(currentConversationId),
        createTaskCollaborationTool({ ...productToolDeps, getWorkspace: () => workspace, getCurrentConversationId: currentConversationId }),
      ] : []),
      createReadMediaTool(),
      ...(isShareToolAvailable(cfg)
        ? [
            createCreateShareTool({
              workspace,
              getConfig: () => this.deps.getConfig?.(),
            }),
          ]
        : []),
      createMemoryWriteTool({
        agentId: resolvedAgentId,
        getConversationId: currentConversationId,
        getProjectId: currentProjectId,
        canRead: () => currentAccess().userModel || currentAccess().knowledge,
        canWrite: () => currentAccess().userModel || currentAccess().knowledge,
      }),
      createMemoryReadTool({
        agentId: resolvedAgentId,
        getConversationId: currentConversationId,
        getProjectId: currentProjectId,
        canRead: () => currentAccess().userModel || currentAccess().knowledge,
        canWrite: () => currentAccess().userModel || currentAccess().knowledge,
      }),
      createMemorySearchTool({
        agentId: resolvedAgentId,
        getConversationId: currentConversationId,
        getProjectId: currentProjectId,
        canRead: () => currentAccess().userModel || currentAccess().knowledge,
        canWrite: () => currentAccess().userModel || currentAccess().knowledge,
      }),
      createUserContextSearchTool({
        getCurrentUserText: () => currentConversationId() ? getActiveTranscriptUserText(currentConversationId()!) : undefined,
        agentId: resolvedAgentId,
        workspaceId: workspace,
        getSessionId: currentConversationId,
        getProjectId: currentProjectId,
        canRead: () => currentAccess().userModel,
      }),
      createUserContextGetTool({
        getCurrentUserText: () => currentConversationId() ? getActiveTranscriptUserText(currentConversationId()!) : undefined,
        agentId: resolvedAgentId,
        workspaceId: workspace,
        getSessionId: currentConversationId,
        getProjectId: currentProjectId,
        canRead: () => currentAccess().userModel,
      }),
      createUserContextUpdateTool({
        agentId: resolvedAgentId,
        workspaceId: workspace,
        getSessionId: currentConversationId,
        getProjectId: currentProjectId,
        canRead: () => currentAccess().userModel,
        canWrite: () => currentAccess().userModel,
        getCurrentUserText: () => {
          const conversationId = currentConversationId();
          return conversationId ? getPendingTranscriptUserText(conversationId) : undefined;
        },
      }),
      createKnowledgeSearchTool({
        getCurrentUserText: () => currentConversationId() ? getActiveTranscriptUserText(currentConversationId()!) : undefined,
        agentId: resolvedAgentId,
        workspaceId: workspace,
        getSessionId: currentConversationId,
        getProjectId: currentProjectId,
        canRead: () => currentAccess().knowledge,
        canWrite: () => currentAccess().knowledge,
        getWritePolicy: knowledgeWritePolicy,
        getReadPolicy: () => currentAccess().knowledgePolicy,
      }),
      createKnowledgeGetTool({
        getCurrentUserText: () => currentConversationId() ? getActiveTranscriptUserText(currentConversationId()!) : undefined,
        agentId: resolvedAgentId,
        workspaceId: workspace,
        getSessionId: currentConversationId,
        getProjectId: currentProjectId,
        canRead: () => currentAccess().knowledge,
        canWrite: () => currentAccess().knowledge,
        getWritePolicy: knowledgeWritePolicy,
        getReadPolicy: () => currentAccess().knowledgePolicy,
      }),
      createKnowledgeWriteTool({
        agentId: resolvedAgentId,
        workspaceId: workspace,
        getSessionId: currentConversationId,
        getProjectId: currentProjectId,
        canRead: () => currentAccess().knowledge,
        canWrite: () => currentAccess().knowledge,
        getWritePolicy: knowledgeWritePolicy,
        getReadPolicy: () => currentAccess().knowledgePolicy,
      }),
      ...(this.deps.getSessionStore
        ? [
            createSessionRecallTool({
              getSessionStore: this.deps.getSessionStore,
              getCurrentConversationId: currentConversationId,
              getHistoryContext: () => ({ agentId: resolvedAgentId, workspaceId: workspace, conversationId: currentConversationId() ?? '', projectId: currentProjectId() }),
              getCurrentUserText: () => currentConversationId() ? getActiveTranscriptUserText(currentConversationId()!) : undefined,
            }),
          ]
        : []),
      ...(this.deps.getSessionStore && (this.deps.getProjectService || this.deps.getNotesService)
        ? [createProductSearchTool(productToolDeps,
          () => ({ agentId: resolvedAgentId, workspaceId: workspace, conversationId: currentConversationId() ?? '', projectId: currentProjectId() }),
          () => currentAccess().crossSessionHistory)]
        : []),
      ...(this.deps.getSessionStore && getPrimary
        ? [
            createSessionSearchTool({
              localOnly: false,
              includePersonalAgent: true,
              historyScope: 'owner_cross_session',
              canRecallConversation: id => canSearchConversation(this.deps.getConfig?.(), {
                agentId: resolvedAgentId, workspaceId: workspace, conversationId: currentConversationId() ?? '', projectId: currentProjectId(),
              }, id),
              canRecallEntry: (id, entryId, text) => canSearchHistoryEntry({
                agentId: resolvedAgentId, workspaceId: workspace, conversationId: currentConversationId() ?? '', projectId: currentProjectId(),
              }, id, entryId, text),
              getHistoryContext: () => ({ agentId: resolvedAgentId, workspaceId: workspace, conversationId: currentConversationId() ?? '', projectId: currentProjectId() }),
              getCurrentUserText: () => currentConversationId() ? getActiveTranscriptUserText(currentConversationId()!) : undefined,
              getSessionStore: this.deps.getSessionStore,
              getPrimaryModel: getPrimary,
              getSummaryModel: () => {
                if (isXopcDatabaseOpen()) {
                  try {
                    const bgRoute = resolveModelRouteForRole(this.deps.getConfig?.(), resolvedAgentId, 'background');
                    if (bgRoute.primary.trim()) return resolveModel(bgRoute.primary);
                  } catch {
                    // Fall back to active session model when background route is unconfigured.
                  }
                }
                return getPrimary();
              },
              getCurrentConversationId: () => this.deps.getCurrentContext()?.conversationId,
              canAccess: () => currentAccess().crossSessionHistory,
            }),
          ]
        : []),
      ...(this.deps.getAutomationService
        ? [
            createAutomationTool({
              ...productToolDeps,
              getAutomationService: this.deps.getAutomationService,
            }),
          ]
        : []),
      ...subscriptionTools(currentConversationId),
      ...(this.deps.getChatScheduleService
        ? [
            createChatScheduleTool({
              getChatScheduleService: this.deps.getChatScheduleService,
              getCurrentConversationId: currentConversationId,
            }),
          ]
        : []),
      ...(this.deps.getBrowserSetupService
        || this.deps.getSelfConfigService
        || this.deps.getSetupSceneService
        || this.deps.getAutomationService
        || this.deps.getCalendarService
        || this.deps.getProjectService
        || this.deps.getNotesService
        || this.deps.getLocalAppService
        || this.deps.getChatPreviewService
        || this.deps.dispatchTaskEvents
        || this.deps.dispatchTaskRuns
        ? [
            createXopcUseTool(productToolDeps),
            ...(this.deps.getSelfConfigService ? [createXopcSettingsTool(productToolDeps)] : []),
            createXopcAgentTool(productToolDeps),
            createEmitA2uiSurfaceTool({
              getConversationId: currentConversationId,
              emitStreamEvent: emitEmbeddedUiSurfaceUpdate,
              getTranscriptId: () => {
                const cid = currentConversationId();
                return cid && isXopcDatabaseOpen() ? getSessionMetadata(cid)?.transcriptId : undefined;
              },
            }),
            createUpdateA2uiSurfaceTool({
              getConversationId: currentConversationId,
              emitStreamEvent: emitEmbeddedUiSurfaceUpdate,
              getTranscriptId: () => {
                const cid = currentConversationId();
                return cid && isXopcDatabaseOpen() ? getSessionMetadata(cid)?.transcriptId : undefined;
              },
            }),
            ...(this.deps.getMcpSetupService ? [createMcpSetupTool(productToolDeps)] : []),
            ...(executionToolPolicy.assistantConversation ? [
              createDelegateTaskTool(productToolDeps),
              createReadTaskResultTool(currentConversationId),
              createFollowUpTool({
                getConversationId: () => this.deps.getCurrentContext()?.conversationId,
                getConfig: () => this.deps.getConfig?.(),
                getMatterInvestigator: this.deps.getMatterInvestigator,
                onMatterMutated: this.deps.onMatterMutated,
              }),
              ...(this.deps.getProactiveHubService ? [createInboxTool({
                getConversationId: () => this.deps.getCurrentContext()?.conversationId,
                getConfig: () => this.deps.getConfig?.(),
                getProactiveHubService: this.deps.getProactiveHubService,
              })] : []),
            ] : []),
          ]
        : []),
      ...(this.deps.endpointTools ? [createDeviceUseTool({ runtime: this.deps.endpointTools, requestClarification: this.deps.gatewayClarify?.requestClarification,
        conversationId: () => {
          const id = getEmbeddedExecutionSession() ?? currentConversationId();
          if (!id) throw new Error('Device Use requires an active conversation');
          return id;
        } })] : []),
      ...(this.deps.endpointTools
        && (this.hasSandboxEndpoint(options?.conversationId ?? this.deps.getCurrentContext()?.conversationId)
          || this.hasArtifactCapableEndpoint())
        ? createEndpointSandboxTools({
            runtime: this.deps.endpointTools,
            includeSandboxWorkspaceTools: this.hasSandboxEndpoint(
              options?.conversationId ?? this.deps.getCurrentContext()?.conversationId,
            ),
            getConversationId: () => {
              const id = getEmbeddedExecutionSession() ?? currentConversationId();
              if (!id) throw new Error('Sandbox execution tools require an active conversation');
              return id;
            },
          })
        : []),
      ...((browserEnabled || this.deps.getBrowserSetupService)
        ? [
            createBrowserUseTool({
              getRuntime: (preferredTarget, close) => this.deps.sharedBrowserRuntime
                ? this.deps.sharedBrowserRuntime.getRuntime(preferredTarget, close)
                : this.browserRuntimeForTurn(currentConversationId(), preferredTarget, close),
              getSetupService: () => (
                this.deps.sharedBrowserRuntime
                || this.embeddedBrowserGrantForCurrentRun(currentConversationId())
                || this.deviceBrowserTarget(currentConversationId())
              )
                ? undefined
                : this.deps.getBrowserSetupService?.(),
              getAgentId: () => resolvedAgentId,
              getVault: () => this.deps.getBrowserVault?.(),
              getTaskId: () => this.deps.sharedBrowserRuntime?.taskKey
                ?? options?.conversationId
                ?? this.deps.getCurrentContext()?.conversationId
                ?? 'default',
              getModelSupportsVision: () => {
                const gp = options?.getPrimaryModel ?? this.deps.getPrimaryModel;
                const activeModel = gp?.();
                return Boolean(activeModel?.input?.includes('image'));
              },
              schemaOptions: (() => {
                const convId = options?.conversationId;
                if (!convId) return undefined;
                const isLockedTarget = Boolean(
                  this.deps.sharedBrowserRuntime?.hasEmbeddedGrant?.()
                  || this.embeddedBrowserGrantForCurrentRun(convId)
                  || this.hasExplicitExtensionBinding(this.deps.sharedBrowserRuntime?.taskKey ?? convId)
                  || this.deviceBrowserTarget(convId),
                );
                if (!isLockedTarget) return undefined;
                try {
                  const runtime = this.deps.sharedBrowserRuntime
                    ? this.deps.sharedBrowserRuntime.getRuntime()
                    : this.browserRuntimeForTurn(convId);
                  return { profile: runtime.describeProfile(convId), omitBrowserTarget: true };
                } catch {
                  return undefined;
                }
              })(),
              getReadiness: async (preferredTarget) => {
                if (this.deps.sharedBrowserRuntime?.hasEmbeddedGrant?.()) return null;
                if (this.embeddedBrowserGrantForCurrentRun(currentConversationId())) return null;
                const chosen = preferredTarget && preferredTarget !== 'auto' ? preferredTarget
                  : this.deps.sharedBrowserRuntime?.preferredTarget?.() ?? this.preferredBrowser(currentConversationId());
                if (chosen === 'builtin') {
                  const cfg = this.deps.getConfig?.();
                  return checkBrowserReadiness(cfg ? { ...cfg, browser: this.builtinConfig(cfg) } : cfg, {
                    desktopManagedConnected: Boolean(this.desktopManagedBrowserEndpointId()), checkExtensionInstall: false,
                  });
                }
                if (chosen === 'chrome' || this.hasExplicitExtensionBinding(this.deps.sharedBrowserRuntime?.taskKey ?? currentConversationId())) {
                  const cfg = this.deps.getConfig?.();
                  return checkBrowserReadiness(
                    cfg ? { ...cfg, browser: { ...cfg.browser, driver: { kind: 'extension' } } } : cfg,
                    { extensionConnected: this.hasBrowserEndpoint(), checkExtensionInstall: false },
                  );
                }
                await this.reconcileStoppedDeviceBrowsers(currentConversationId());
                if (this.deviceBrowserTarget(currentConversationId())) return null;
                return this.checkBrowserReadinessCached();
              },
            }),
          ]
        : []),
      ...(primary
        ? [
            createDelegateTool({
              isWorkspaceTrusted: this.deps.isWorkspaceTrusted,
              workspace,
              getParentTools: () => options?.getParentTools?.() ?? filterToolsByDisabledSet(core, disabled),
              createParentPolicy: options?.createDelegationPolicy ?? (() => createNoninteractiveToolPolicy({
                getConfig: () => this.deps.getConfig?.(), conversationId: currentConversationId(), agentId: resolvedAgentId,
              })),
              getSubagentModel: (delegationMode) => {
                const cfg = this.deps.getConfig?.();
                if (delegationMode === 'browser') {
                  try {
                    const explicitSubagentModel = cfg?.browser?.subagent?.model?.trim();
                    if (explicitSubagentModel && explicitSubagentModel !== 'inherit') {
                      const direct = resolveModel(explicitSubagentModel);
                      if (direct) return direct;
                    }
                    const route = resolveModelRouteForRole(cfg, resolvedAgentId, 'browser');
                    const resolved = resolveModel(route.primary);
                    if (resolved) return resolved;
                  } catch (error) {
                    log.debug({ err: error, agentId: resolvedAgentId }, 'Browser subagent model intent resolution fell back to primary model');
                  }
                } else if (delegationMode === 'review' || delegationMode === 'implement') {
                  try {
                    const role = delegationMode === 'review' ? 'review' : 'coding';
                    const route = resolveModelRouteForRole(cfg, resolvedAgentId, role);
                    const resolved = resolveModel(route.primary);
                    if (resolved) return resolved;
                  } catch (error) {
                    log.debug({ err: error, agentId: resolvedAgentId, delegationMode }, 'Subagent model intent resolution fell back to primary model');
                  }
                }
                const gp = options?.getPrimaryModel ?? this.deps.getPrimaryModel;
                const m = gp?.();
                if (!m) {
                  throw new Error('No primary model configured for delegate_subagent');
                }
                return m;
              },
              beginBrowserHostAudit: (conversationId, preferredTarget) => {
                try {
                  this.browserRuntimeForTurn(conversationId, preferredTarget).beginHostAudit(conversationId);
                } catch {
                  // Ignore if browser config is unavailable when starting audit.
                }
              },
              getBrowserHostFacts: (conversationId, preferredTarget) => {
                try {
                  return this.browserRuntimeForTurn(conversationId, preferredTarget).getHostFacts(conversationId);
                } catch {
                  return undefined;
                }
              },
              getBrowserProfile: (conversationId, preferredTarget) => {
                try {
                  return this.browserRuntimeForTurn(conversationId, preferredTarget).describeProfile(conversationId);
                } catch {
                  return undefined;
                }
              },
              setBrowserOverlayStatus: async (conversationId, status, preferredTarget) => {
                try {
                  await this.browserRuntimeForTurn(conversationId, preferredTarget).setOverlayStatus(conversationId, status);
                } catch {
                  // Overlay updates are strictly best-effort.
                }
              },
              bus: this.deps.bus,
              getConfig: () => this.deps.getConfig?.(),
              getCurrentContext: () => {
                const context = this.deps.getCurrentContext?.();
                const conversationId = currentConversationId();
                return conversationId ? { ...context, conversationId } : context ?? null;
              },
              toolExecutorConfig: this.deps.toolExecutorConfig,
              // Injected so `child-agent-factory.ts` does not need to import
              // `AgentToolsFactory` directly (which would form a cycle).
              buildChildTools: (childOpts) => {
                const childAgentId = childOpts.agentId ?? resolvedAgentId;
                const childConfig = childOpts.getConfig()
                  ? resolveEffectiveAgentConfigForAgent(childAgentId).config : undefined;
                const parentConversationId = currentConversationId();
                const childFactory = new AgentToolsFactory({
                  workspace: childOpts.workspace,
                  bus: childOpts.bus,
                  getCurrentContext: () => null,
                  getConfig: childOpts.getConfig,
                  getPrimaryModel: () => childOpts.model,
                  endpointTools: childOpts.endpointTools ?? this.deps.endpointTools,
                  emitBrowserEvent: this.deps.emitBrowserEvent,
                  embeddedBrowserGrants: this.deps.embeddedBrowserGrants,
                  ...(parentConversationId
                    ? {
                        sharedBrowserRuntime: {
                          getRuntime: (preferredTarget, close) => this.browserRuntimeForTurn(parentConversationId, preferredTarget, close),
                          taskKey: parentConversationId,
                          preferredTarget: () => this.preferredBrowser(parentConversationId),
                          hasEmbeddedGrant: () => Boolean(this.embeddedBrowserGrantForCurrentRun(parentConversationId)),
                        },
                      }
                    : {}),
                  toolExecutorConfig: { ...childOpts.toolExecutorConfig,
                    resolveTimeoutMs: name => childOpts.getConfig()
                      ? resolveEffectiveAgentConfigForAgent(childAgentId).config.tools[name]?.timeoutMs : undefined },
                });
                return childFactory.createAllTools({
                  workspace: childOpts.workspace,
                  getPrimaryModel: () => childOpts.model,
                  agentId: childAgentId,
                  conversationId: childOpts.conversationId,
                  toolAllowlist: childConfig?.toolAllowlist,
                  disabledTools: new Set(Object.entries(childConfig?.tools ?? {})
                    .filter(([, policy]) => policy.mode === 'deny').map(([name]) => name)),
                });
              },
            }),
          ]
        : []),
      ...optionalTools,
    ];

    if (['read_file', 'grep', 'exec_command', 'knowledge_search', 'knowledge_get', 'web_search', 'web_fetch', 'xopc_tool_execute'].some(name => !disabled?.has(name))) {
      const dataTools = () => {
        const config = this.deps.getConfig?.();
        const policies = config ? resolveEffectiveAgentConfigForAgent(resolvedAgentId).config.tools : undefined;
        if (policies?.data_batch?.mode === 'deny') return [];
        return filterToolsByDisabledSet(core, disabled)
          .filter(tool => (!allowed || allowed.has(tool.name)) && policies?.[tool.name]?.mode !== 'deny');
      };
      core.push(createDataBatchTool(workspace, () => new Set(dataTools().map(tool => tool.name)), {
        getTools: dataTools,
        canExecute: name => dataTools().some(tool => tool.name === name),
        allowHostGit: () => getCommandIsolation()?.mode !== 'docker',
        allowOutsideWorkspace,
      }));
    }
    const selected = filterToolsByDisabledSet(core.map(markCodemodeCoreRead), disabled)
      .filter(tool => tool.name !== 'xopc_tool_search')
      .filter(tool => !allowed || allowed.has(tool.name));
    return filterExecutionTools(executionToolPolicy, selected)
      .map(tool => executionToolPolicy.discovery && !(executionToolPolicy.mcpDelegation && (tool.name === 'clarify' || tool.name === 'request_secret'))
        ? withCoreToolExposure(tool, resolvedAgentId) : tool);
  }

  private executorConfigFor(conversationId?: string): Partial<ToolExecutorConfig> | undefined {
    const base = this.deps.toolExecutorConfig;
    const consumeSecretRef = base?.consumeSecretRef ?? this.deps.gatewaySecretRequest?.consumeSecretRef;
    const restoreSecretRef = base?.restoreSecretRef ?? this.deps.gatewaySecretRequest?.restoreSecretRef;
    const getSecretConversationId = base?.getSecretConversationId
      ?? (() => getEmbeddedExecutionSession() ?? conversationId ?? this.deps.getCurrentContext?.()?.conversationId);
    if (!base && !consumeSecretRef) return undefined;
    return {
      ...base,
      ...(consumeSecretRef ? { consumeSecretRef } : {}),
      ...(restoreSecretRef ? { restoreSecretRef } : {}),
      getSecretConversationId,
    };
  }

  createCapabilityTools(
    capabilityNames: readonly string[],
    options?: Pick<CreateCoreToolsOptions, 'disabledTools' | 'toolAllowlist'>,
  ): AgentTool<any, any>[] {
    const disabled = options?.disabledTools;
    const allowed = options?.toolAllowlist ? new Set(options.toolAllowlist) : undefined;
    const raw: AgentTool<any, any>[] = [];
    const toolNames = new Set<string>();
    for (const toolName of getAgentCapabilityToolNames(capabilityNames)) {
      if (disabled?.has(toolName) || (allowed && !allowed.has(toolName)) || toolNames.has(toolName)) continue;
      toolNames.add(toolName);
    }
    return wrapToolsWithProtection(raw, this.executorConfigFor());
  }

  getLazyCapabilityToolNames(): string[] {
    return [];
  }

  createAllTools(coreOptions?: CreateCoreToolsOptions): AgentTool<any, any>[] {
    const coreTools = this.createCoreTools(coreOptions);
    if (coreOptions?.inspectOnly) {
      return sortToolsForPromptCache(coreTools);
    }
    const wrapped = wrapToolsWithProtection(coreTools, this.executorConfigFor(coreOptions?.conversationId));

    const executionId = coreOptions?.conversationId ?? getEmbeddedExecutionSession() ?? this.deps.getCurrentContext()?.conversationId;
    const taskExecution = executionId && isXopcDatabaseOpen() && new TaskConversationRepository().resolveActiveExecutionSession(executionId);
    const observed = wrapped.map(tool => taskExecution || ASSISTANT_ONLY_TOOL_IDS.has(tool.name)
      ? withAssistantPerformance(tool, executionId, taskExecution ? taskExecution.taskId : undefined,
        taskExecution ? taskExecution.runId : undefined, taskExecution ? taskExecution.assignmentEpoch : undefined) : tool);
    return sortToolsForPromptCache(taskExecution ? observed.map(tool => withTaskEvidenceIdentity(tool)) : observed);
  }
}

function filterToolsByDisabledSet(
  tools: any[],
  disabled: Set<string> | undefined,
): any[] {
  if (!disabled || disabled.size === 0) {
    return tools;
  }
  return tools.filter((t) => !disabled.has(t.name));
}
