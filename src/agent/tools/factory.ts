import { createFollowUpTool } from './follow-up-tool.js';
import { createInboxTool } from './inbox-tool.js';
import { withCoreToolExposure } from './toolExposure.js';
import { markCodemodeBrowserTool, markCodemodeCoreRead } from './codemode-permissions.js';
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
  createWriteFileTool,
  createApplyPatchTool,
  createListDirTool,
  createGrepTool,
  createFindTool,
  createExecCommandTool,
  createEndpointSandboxTools,
  createWaitAsyncTool,
  createWebSearchTool,
  createWebFetchTool,
  createMessageTool,
  createSendMediaTool,
  createPublishArtifactsTool,
  createCreateShareTool,
  isShareToolAvailable,
  createMemoryWriteTool,
  createMemoryReadTool,
  createMemorySearchTool,
  createUpdatePlanTool,
  createSessionStatusTool,
  createClarifyTool,
  createRequestSecretTool,
  createAutomationTool,
  createChatScheduleTool,
  createXopcUseTool,
  createXopcSettingsTool,
  createXopcAgentTool,
  createEmitA2uiSurfaceTool,
  createUpdateA2uiSurfaceTool,
  createMcpSetupTool,
  type SkillInstallToolOptions,
  type SkillInstallToolResult,
  type MarketplaceSkillInstallToolOptions,
  type MarketplaceSkillInstallToolResult,
} from './index.js';
import { canSearchConversation, canSearchHistoryEntry } from '../../session/history-recall-policy.js';
import { createProductSearchTool } from './product-search-tool.js';
import { createSessionSearchTool } from './session-search-tool.js';
import { createDelegateTaskTool, type DelegateTaskToolDeps } from './delegate-task-tool.js';
import type { CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import { createProductDispatcher } from '../../capabilities/runtime/product.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { withAssistantPerformance } from './assistant-performance.js';
import { createTaskCollaborationTool } from './task-collaboration-tool.js';
import { getActiveTranscriptUserText } from '../inbound/attachment-pipeline.js';
import { resolveModelRouteForRole } from '../../config/agent-model-intents.js';
import { resolveModel } from '../../providers/index.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import type { SessionStore } from '../../session/store.js';
import type { GatewayClarifyRequestFn } from './clarify-tool.js';
import type { GatewaySecretRequestFn } from './request-secret-tool.js';
import { createMusicGenerationTool } from './music-generation-tool.js';
import { createImageGenerationTool } from './image-generation-tool.js';
import { createVideoDraftTool } from './video-draft-tool.js';
import { createImageGenerateTool } from './image-generate-tool.js';
import { isAsyncMediaChatChannel, isAsyncMediaChatSession } from '../../media/async-chat-session.js';
import {
  BrowserNotReadyError,
  BrowserSessionManager,
  checkBrowserReadiness,
  findDesktopManagedBrowserEndpoint,
} from '../../browser/index.js';
import { getBrowserTabBinding } from '../../storage/sqlite/browser-tab-binding-repository.js';
import { createBrowserTool } from './browser/tool/browser-tool.js';
import { createBrowserActionApproval, createBrowserNavigationApproval } from './browser/tool/navigation-approval.js';
import { createDeviceUseTool } from './device-use-tool.js';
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
  isXopcDatabaseOpen,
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
  getCapabilityChannelState?: () => import('../../capabilities/capability-catalog.js').CapabilityChannelState;
  emitBrowserEvent?: (type: string, payload: unknown) => void;
  /** Shared parent BrowserRuntime for delegated browser subagents (preserves live preview, host facts, and takeover). */
  sharedBrowserSessionManager?: {
    sessionManager: BrowserSessionManager;
    taskKey: string;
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

  private browserSessionManager: BrowserSessionManager | null = null;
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
    void this.browserSessionManager?.reloadDriverIfIdle();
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

  getBrowserRuntime(): BrowserSessionManager {
    return this.ensureBrowserSessionManager();
  }

  private ensureBrowserSessionManager(): BrowserSessionManager {
    if (this.deps.sharedBrowserSessionManager) {
      return this.deps.sharedBrowserSessionManager.sessionManager;
    }
    if (!this.browserSessionManager) {
      const actionApprovalFn = this.deps.gatewayClarify
        ? createBrowserActionApproval(this.deps.gatewayClarify.requestClarification)
        : undefined;
      const navApprovalFn = this.deps.gatewayClarify
        ? createBrowserNavigationApproval(this.deps.gatewayClarify.requestClarification)
        : undefined;
      const manager: BrowserSessionManager = new BrowserSessionManager({
        getConfig: () => {
          const config = this.deps.getConfig?.();
          if (!config) throw new Error('Browser configuration is unavailable');
          return config.browser;
        },
        endpointTools: this.deps.endpointTools,
        getVault: () => this.deps.getBrowserVault?.(),
        allowedUploadRoots: () => [this.deps.workspace],
        liveSink: {
          setSource: (conversationId, source) => {
            this.deps.emitBrowserEvent?.('browser.managed.live', {
              conversationId,
              source,
              runtime: manager,
            });
          },
          clearSource: (conversationId) => {
            this.deps.emitBrowserEvent?.('browser.managed.live', {
              conversationId,
              source: undefined,
            });
          },
          notifyNeedsUser: (conversationId) => {
            this.deps.emitBrowserEvent?.('browser.assistance.required', { conversationId });
          },
        },
        requestApproval: actionApprovalFn
          ? async (conversationId, approval) => {
              const res = await actionApprovalFn(conversationId, {
                sessionId: manager.getSessionId(conversationId) ?? 'active',
                tabId: 'active',
                documentId: approval.destination,
                revision: 1,
                url: approval.destination,
                title: '',
                nodes: [],
                changes: { added: [], changed: [], removed: [] },
              }, approval);
              return res === 'approved';
            }
          : undefined,
        requestCrossDomainApproval: navApprovalFn
          ? async (conversationId, fromOrigin, toUrl) => {
              const res = await navApprovalFn(conversationId, {
                sessionId: manager.getSessionId(conversationId) ?? 'active',
                tabId: 'active',
                documentId: fromOrigin,
                revision: 1,
                url: fromOrigin,
                title: '',
                nodes: [],
                changes: { added: [], changed: [], removed: [] },
              }, toUrl);
              return res === 'approved';
            }
          : undefined,
      });
      this.browserSessionManager = manager;
    }
    return this.browserSessionManager;
  }

  private builtinConfig(config: Config): Config['browser'] {
    return config.browser.driver.kind === 'playwright' ? config.browser
      : { ...config.browser, driver: { kind: 'playwright', headless: true } };
  }

  /** Describe existing targets without creating sessions or acquiring device leases. */
  getBrowserRuntimeContext(owner: string): string | undefined {
    const config = this.deps.getConfig?.();
    if (!config?.browser.enabled) return undefined;
    return this.browserSessionManager?.getRuntimeContext(owner)
      ?? (this.hasExplicitExtensionBinding(owner)
        ? this.ensureBrowserSessionManager().getRuntimeContext(owner)
        : undefined);
  }

  hasBrowserSessions(): boolean {
    return Boolean(this.browserSessionManager?.hasSessions());
  }

  /** Close every independent resource even when one cannot confirm stop. */
  async shutdownBrowser(): Promise<void> {
    this.browserReadinessCache = null;
    if (this.browserSessionManager) {
      await this.browserSessionManager.shutdown();
      this.browserSessionManager = null;
    }
  }

  /** Drop the tab for a session when its agent instance is removed. */
  async closeBrowserPageForSession(conversationId: string): Promise<void> {
    await this.browserSessionManager?.closeTaskSession(conversationId);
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

    // Skill discovery can run before the first model is configured.
    const modelHasVision = !options?.inspectOnly && Boolean(getPrimary?.()?.input?.includes('image'));
    const cfg = this.deps.getConfig?.();
    const browserEnabled = cfg?.browser?.enabled !== false;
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
    const asyncMediaConversation = () => {
      const id = currentConversationId();
      const current = this.deps.getCurrentContext();
      if (!id || (current && (current.conversationId !== id || !isAsyncMediaChatChannel(current.channel)))) return undefined;
      return isAsyncMediaSession(id);
    };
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
    const optionalTools = [imageGenerateTool, ...asyncMediaTools].filter((t) => t != null) as any[];

    const readTool = createReadFileTool(workspace, {
      allowOutsideWorkspace,
      profileMarkdownRoot: options?.profileMarkdownRoot,
      config: cfg,
      agentId: resolvedAgentId,
      modelHasVision,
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

    let sharedProductDispatcher: CapabilityDispatcher | undefined;
    const productToolDeps = {
      getDispatcher: () => (sharedProductDispatcher ??= createProductDispatcher(this.deps.getNotesService, {
        getConfig: this.deps.getConfig,
        getProjects: this.deps.getProjectService,
        getLocalApps: this.deps.getLocalAppService,
        getAutomations: this.deps.getAutomationService,
        wake: this.deps.dispatchTaskRuns || this.deps.dispatchTaskEvents
          ? (runs: boolean) => (runs ? this.deps.dispatchTaskRuns?.() : this.deps.dispatchTaskEvents?.())
          : undefined,
      })),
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
      dispatchTaskEvents: this.deps.dispatchTaskEvents,
      dispatchTaskRuns: this.deps.dispatchTaskRuns,
      retryTask: this.deps.retryTask,
      onAgentCatalogMutate: this.deps.onAgentCatalogMutate,
    };
    const core: AgentTool<any, any>[] = [
      createSessionStatusTool(),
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
      createUpdatePlanTool(),
      ...externalTools,
      ...(getSkillMgr || this.deps.getConfig
        ? [
            createSkillsListTool({
              getSkillManager: () => getSkillMgr?.(),
              getConfig: () => this.deps.getConfig?.(),
              getProjectId: currentProjectId,
              getSkillIndexingContext: this.deps.getSkillIndexingContext,
            }),
          ]
        : []),
      ...(getSkillMgr
        ? [
            createSkillViewTool({
              getSkillManager: getSkillMgr,
              getProjectId: currentProjectId,
              getSkillIndexingContext: this.deps.getSkillIndexingContext,
              registerSkillEnvPassthrough: this.deps.registerSkillEnvPassthrough,
            }),
          ]
        : []),
      ...(getSkillMgr || this.deps.installSkillFromSource || this.deps.installSkillFromMarketplace
        ? [
            createSkillManageTool({
              getSkillManager: () => getSkillMgr?.(),
              getWorkspace: () => workspace,
              onSkillsFilesystemMutate: this.deps.onSkillsFilesystemMutate,
              getSkillIndexingContext: this.deps.getSkillIndexingContext,
              installSkillFromSource: this.deps.installSkillFromSource,
              installSkillFromMarketplace: this.deps.installSkillFromMarketplace,
              getConversationId: () => this.deps.getCurrentContext()?.conversationId,
            }),
          ]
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
      createWorktreeDeliveryTool(workspace, { isWorkspaceTrusted: this.deps.isWorkspaceTrusted }),
      createWaitAsyncTool(workspace, currentConversationId),
      createWebSearchTool(() => this.deps.getConfig?.()),
      createWebFetchTool({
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
        createTaskCollaborationTool({ ...productToolDeps, getWorkspace: () => workspace, getCurrentConversationId: currentConversationId }),
      ] : []),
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
            ...((options?.toolAllowlist?.includes('emit_a2ui_surface')
              || options?.toolAllowlist?.includes('update_a2ui_surface')
              || process.env.XOPC_ENABLE_A2UI === '1')
              ? [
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
                ]
              : []),
            ...(this.deps.getMcpSetupService ? [createMcpSetupTool(productToolDeps)] : []),
            ...(executionToolPolicy.assistantConversation ? [
              createDelegateTaskTool(productToolDeps),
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
      ...(browserEnabled
        ? [
            createBrowserTool({
              sessionManager: this.ensureBrowserSessionManager(),
              getTaskId: () => this.deps.sharedBrowserSessionManager?.taskKey
                ?? options?.conversationId
                ?? this.deps.getCurrentContext()?.conversationId
                ?? 'default',
              getReadiness: async (preferredTarget) => {
                const chosen = preferredTarget && preferredTarget !== 'auto' ? preferredTarget : 'auto';
                if (chosen === 'builtin') {
                  const cfg = this.deps.getConfig?.();
                  return checkBrowserReadiness(cfg ? { ...cfg, browser: this.builtinConfig(cfg) } : cfg, {
                    desktopManagedConnected: Boolean(this.desktopManagedBrowserEndpointId()), checkExtensionInstall: false,
                  });
                }
                if (chosen === 'chrome' || this.hasExplicitExtensionBinding(this.deps.sharedBrowserSessionManager?.taskKey ?? currentConversationId())) {
                  const cfg = this.deps.getConfig?.();
                  return checkBrowserReadiness(
                    cfg ? { ...cfg, browser: { ...cfg.browser, driver: { kind: 'extension' } } } : cfg,
                    { extensionConnected: this.hasBrowserEndpoint(), checkExtensionInstall: false },
                  );
                }
                return this.checkBrowserReadinessCached();
              },
            }),
          ]
        : []),
      ...(getPrimary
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
                const m = getPrimary();
                if (!m) {
                  throw new Error('No primary model configured for delegate_subagent');
                }
                return m;
              },
              beginBrowserHostAudit: (conversationId) => {
                try {
                  this.ensureBrowserSessionManager().beginHostAudit(conversationId);
                } catch {
                  // Ignore if browser config is unavailable when starting audit.
                }
              },
              getBrowserHostFacts: (conversationId) => {
                try {
                  return this.browserSessionManager?.getHostFacts(conversationId);
                } catch {
                  return undefined;
                }
              },
              getBrowserProfile: (conversationId) => {
                try {
                  return this.ensureBrowserSessionManager().describeProfile(conversationId);
                } catch {
                  return undefined;
                }
              },
              setBrowserOverlayStatus: async (conversationId, status) => {
                try {
                  await this.browserSessionManager?.setOverlayStatus(conversationId, status);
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
                  ...(parentConversationId
                    ? {
                        sharedBrowserSessionManager: {
                          sessionManager: this.ensureBrowserSessionManager(),
                          taskKey: parentConversationId,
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

    const selected = filterToolsByDisabledSet(core.map((tool) => markCodemodeBrowserTool(markCodemodeCoreRead(tool))), disabled)
      .filter(tool => tool.name !== 'xopc_tool_search')
      .filter(tool => !allowed || allowed.has(tool.name));
    const filtered = filterExecutionTools(executionToolPolicy, selected);
    const activeNames = new Set(filtered.map(tool => tool.name));
    const supersededModes = [
      ...(activeNames.has('xopc_agent') ? ['agent' as const] : []),
      ...(activeNames.has('automation') ? ['automation' as const] : []),
      ...(activeNames.has('xopc_settings') ? ['settings' as const] : []),
      ...(activeNames.has('mcp_setup') ? ['mcp_setup' as const] : []),
    ];
    const finalized = supersededModes.length > 0 && activeNames.has('xopc_use')
      ? filtered.map(tool => tool.name === 'xopc_use'
          ? createXopcUseTool(productToolDeps, { supersededModes })
          : tool)
      : filtered;
    return finalized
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
    return sortToolsForPromptCache(observed);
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
