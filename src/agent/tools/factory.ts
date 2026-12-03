import { createWorkbookEditTool, createWorkbookReadTool } from './workbook-tools.js';
import { createPersonalAttentionTool } from './personal-attention-tool.js';
import { createPersonalInboxTool } from './personal-inbox-tool.js';
import { createPersonalMemoryTool } from './personal-memory-tool.js';
import { withCoreToolExposure } from './toolExposure.js';
import { markCodemodeCoreRead } from './codemode-permissions.js';
import { LOCAL_READ_MAX_CHARS } from './local-read-budget.js';
import { filterExecutionTools, PERSONAL_REQUEST_TOOL_IDS, resolveExecutionToolPolicy, TASK_EXECUTION_TOOL_IDS } from '../embedded/execution-tool-policy.js';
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
import { PERSONAL_TOOL_DESCRIPTIONS } from '../../personal-agent/policy.js';
import type { EndpointToolRuntime } from '../../endpoint-tools/index.js';
import type { TurnOrigin } from '@xopcai/endpoint-tools-protocol';
import type { ExtensionRegistry } from '../../extensions/types/index.js';
import { resolveDefaultAgentId } from '../agent-scope.js';
import {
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
  createWebSearchTool,
  createWebFetchTool,
  createWebExtractTool,
  createMessageTool,
  createSendMediaTool,
  createPublishArtifactsTool,
  createReadMediaTool,
  createCreateShareTool,
  isShareToolAvailable,
  createUserContextReadTool,
  createUserContextSearchTool,
  createUserContextGetTool,
  createUserContextUpdateTool,
  createKnowledgeReadTool,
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
  createMcpSetupTool,
  createDesktopPetTool,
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
import { createPersonalReadTool } from './personal-read-tool.js';
import { createPersonalNoteTool } from './personal-note-tool.js';
import { createPersonalCalendarTool } from './personal-calendar-tool.js';
import { createPersonalScheduleTool } from './personal-schedule-tool.js';
import { createPersonalResultTool } from './personal-result-tool.js';
import { createPersonalTaskTool, type PersonalTaskToolDeps } from './personal-task-tool.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { withTaskEvidenceIdentity } from './task-evidence.js';
import { withPersonalPerformance } from './personal-performance.js';
import { createTaskResultTool } from './task-result-tool.js';
import { createTaskCollaborationTool } from './task-collaboration-tool.js';
import { createPersonalRequestTools } from './personal-request-tool.js';
import { createPersonalSelfConfigTool } from './personal-self-config-tool.js';
import { createPersonalRequestConnectionTool, createPersonalRequestResultTool } from './personal-request-result-tool.js';
import { personalRequestForExecution } from '../../personal-agent/request-repository.js';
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
import { BrowserNotReadyError, checkBrowserReadiness } from '../../browser/index.js';
import { createBrowserDriver } from '../../browser/drivers/create-driver.js';
import { RemoteDeviceBrowserDriver } from '../../browser/remote/device-driver.js';
import { RemoteDeviceBrowserRuntime } from '../../browser/remote/device-runtime.js';
import { remoteBrowserEndpoint } from '../../browser/remote/device-target.js';
import { BrowserRuntime } from '../../browser/runtime/browser-runtime.js';
import type { EmbeddedBrowserGrantRegistry } from '../../browser/embedded/grant-registry.js';
import { EmbeddedTabBrowserRuntime } from '../../browser/embedded/runtime.js';
import { getBrowserTabBinding } from '../../storage/sqlite/browser-tab-binding-repository.js';
import { createBrowserUseTool } from './browser/tool/browser-use-tool.js';
import { ComputerRuntime } from '../../computer/runtime.js';
import { createComputerUseTool } from './computer-use-tool.js';
import { createDeviceUseTool } from './device-use-tool.js';
import { createReviewWorkspaceTool } from './review-workspace.js';
import { createLanguageDiagnosticsTool } from './language-diagnostics.js';
import { createDelegateTool } from './delegate-tool.js';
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
  getAgentToolAvailability?: PersonalTaskToolDeps['getAgentToolAvailability'];
  getAgentSkillAvailability?: PersonalTaskToolDeps['getAgentSkillAvailability'];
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
    consumeSecretRef?: (input: { ref: string; conversationId: string }) => Promise<string>;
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
  getMcpSetupService?: () => import('../mcp/conversation-setup.js').McpConversationSetup | undefined;
  getSelfConfigService?: () => import('../../self-config/service.js').SelfConfigService | undefined;
  getSetupSceneService?: () => import('../../self-config/setup-engine.js').UnifiedSetupSceneService | undefined;
  getCapabilityChannelState?: () => import('../../capabilities/capability-catalog.js').CapabilityChannelState;
  emitBrowserEvent?: (type: string, payload: unknown) => void;
  embeddedBrowserGrants?: EmbeddedBrowserGrantRegistry;
  /** Gateway: enables the `xopc_use` product-object tool. */
  getNotesService?: () => NotesService | undefined;
  getProjectService?: () => ProjectService | undefined;
  getWorkDiscovery?: () => import('../../work-discovery/service.js').WorkDiscoveryService | undefined;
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
      cfg?.computer?.enabled ?? null,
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

  private browserReadinessKey(): string {
    return JSON.stringify({
      driver: this.deps.getConfig?.()?.browser.driver ?? null,
      extensionConnected: this.hasBrowserEndpoint(),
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
  }

  private ensureBrowserRuntime(): BrowserRuntime {
    if (!this.browserRuntime) {
      this.browserRuntime = new BrowserRuntime({
        getConfig: () => {
          const config = this.deps.getConfig?.();
          if (!config) throw new Error('Browser configuration is unavailable');
          return config.browser;
        },
        createDriver: async () => {
          const config = this.deps.getConfig?.();
          if (!config) throw new Error('Browser configuration is unavailable');
          if (config.browser.driver.kind === 'extension' && !this.deps.endpointTools) {
            throw new Error('Browser extension driver requires endpoint tools runtime');
          }
          return createBrowserDriver(config.browser, this.deps.endpointTools!);
        },
        allowedUploadRoots: [this.deps.workspace],
        canRestoreSetupSession: (taskKey, sessionId) => this.deps.getBrowserSetupService?.()?.canRestoreSession(taskKey, sessionId) === true,
        isTrustedSetupUrl: (taskKey, url) => this.deps.getBrowserSetupService?.()?.allowsVerificationUrl(taskKey, url) === true,
        emit: this.deps.emitBrowserEvent,
        publishPreview: (conversationId, source) => {
          const runId = getEmbeddedExecutionRunId();
          if (runId && getEmbeddedExecutionSession() === conversationId) {
            this.deps.emitBrowserEvent?.('browser.preview.target', { conversationId, runId, source });
          }
        },
        publishManagedLive: (conversationId, source) => {
          this.deps.emitBrowserEvent?.('browser.managed.live', {
            conversationId,
            source,
            runtime: this.browserRuntime,
          });
        },
        resolveTarget: (conversationId) => {
          const binding = getBrowserTabBinding(conversationId);
          if (binding) return { kind: 'attached_tab', bindingId: binding.id };
          const endpointBinding = this.deps.endpointTools?.targets.get(conversationId);
          return endpointBinding
            ? { kind: 'endpoint', endpointId: endpointBinding.endpointId }
            : undefined;
        },
      });
    }
    return this.browserRuntime;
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
    if (!grant || !conversationId || !runId || !this.deps.endpointTools || !this.deps.embeddedBrowserGrants) return undefined;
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

  private browserRuntimeForTurn(owner: string | undefined): BrowserRuntime {
    const embeddedRuntime = this.embeddedTabRuntimeForCurrentRun(owner);
    if (embeddedRuntime) return embeddedRuntime;
    const endpointId = this.deviceBrowserTarget(owner);
    if (!endpointId || !owner) return this.ensureBrowserRuntime();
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

  private computerRuntime?: ComputerRuntime;
  private ensureComputerRuntime(): ComputerRuntime {
    if (!this.deps.endpointTools) throw new Error('Computer endpoint runtime is unavailable');
    return this.computerRuntime ??= new ComputerRuntime(this.deps.endpointTools, () => {
      const config = this.deps.getConfig?.();
      if (!config) throw new Error('Computer configuration is unavailable');
      return config;
    }, owner => {
      const context = this.deps.getCurrentContext();
      return context?.conversationId === owner && context.origin.type === 'endpoint' ? context.origin.endpointId : undefined;
    });
  }

  hasBrowserSessions(): boolean {
    return Boolean(
      this.browserRuntime?.hasSessions()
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
      async () => { await this.computerRuntime?.shutdown(); this.computerRuntime = undefined; },
      async () => { this.browserReadinessCache = null; await this.browserRuntime?.shutdown(); this.browserRuntime = null; },
    ]);
  }

  /** Drop the tab for a session when its agent instance is removed. */
  async closeBrowserPageForSession(conversationId: string): Promise<void> {
    await this.closeBrowserResources([
      ...(this.embeddedTabRuntimes.size ? [() => this.closeEmbeddedTabRuntimes(conversationId)] : []),
      ...(this.deviceBrowserRuntimes.size ? [() => this.closeDeviceBrowserRuntimes(conversationId)] : []),
      async () => { await this.computerRuntime?.close(conversationId); },
      async () => { await this.browserRuntime?.closeTaskSession(conversationId); },
    ]);
  }

  createCoreTools(options?: CreateCoreToolsOptions): AgentTool<any, any>[] {
    const workspace = options?.workspace ?? this.deps.workspace;
    const { bus } = this.deps;
    const getPrimary = options?.getPrimaryModel ?? this.deps.getPrimaryModel;
    const getSkillMgr = options?.getSkillManager;
    const disabled = options?.disabledTools;
    let allowed = options?.toolAllowlist ? new Set(options.toolAllowlist) : undefined;
    const currentConversationId = () => options?.conversationId ?? this.deps.getCurrentContext?.()?.conversationId;
    const executionConversationId = currentConversationId();
    const executionToolPolicy = resolveExecutionToolPolicy(executionConversationId ?? '');
    const personalToolsConfigured = executionToolPolicy.surface === 'personal_main';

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
    const imageGenerateTool = createImageGenerateTool({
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
    const personalExecution = executionConversationId ? personalRequestForExecution(executionConversationId) : undefined;
    const personalExecutionMarker = executionConversationId && isXopcDatabaseOpen()
      ? getSessionMetadata(executionConversationId)?.customData?.personalReadRequestId : undefined;
    if (!options?.inspectOnly && personalExecution && executionConversationId && personalExecutionMarker !== personalExecution.requestId) {
      const metadata = getSessionMetadata(executionConversationId);
      patchSessionMetadata(executionConversationId, { customData: { ...metadata?.customData, personalReadRequestId: personalExecution.requestId } });
    }
    if (personalExecution || personalExecutionMarker) {
      allowed = new Set(PERSONAL_REQUEST_TOOL_IDS.slice(0, 3)
        .filter(name => !allowed || allowed.has(name)));
      allowed.add('publish_task_result');
      allowed.add('personal_request_result');
      allowed.add('personal_request_connection');
      allowed.add('task_collaboration');
    }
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
      && executionToolPolicy.surface === 'agent' && !executionToolPolicy.taskExecution && !executionToolPolicy.readOnly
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
    const webMediaConversation = () => {
      const id = currentConversationId();
      const current = this.deps.getCurrentContext();
      if (!id || (current && (current.conversationId !== id || current.channel !== 'webchat'))) return undefined;
      const session = isXopcDatabaseOpen() ? getSessionMetadata(id) : null;
      return session?.sourceChannel === 'webchat' && session.sessionType === 'chat' && !session.customData?.automationSetup
        ? id : undefined;
    };
    const webMediaTools = webMediaConversation()
      ? [
          createVideoDraftTool(webMediaConversation),
          createMusicGenerationTool(webMediaConversation),
          createImageGenerationTool({
            getConversationId: webMediaConversation,
            getConfig: () => this.deps.getConfig?.(),
            getAgentId: () => resolvedAgentId,
          }),
        ]
      : [];
    const optionalTools = [imageTool, imageGenerateTool, ...webMediaTools].filter((t) => t != null) as any[];
    if (webMediaConversation() && !executionToolPolicy.taskExecution) {
      optionalTools.push(createWorkbookReadTool(webMediaConversation), createWorkbookEditTool(webMediaConversation));
    }

    const readTool = createReadFileTool(workspace, {
      allowOutsideWorkspace,
      profileMarkdownRoot: options?.profileMarkdownRoot,
      ...(personalToolsConfigured ? { defaultMaxLines: 150, maxOutputBytes: LOCAL_READ_MAX_CHARS, maxReadBytes: 12000 } : {}),
    });
    const writeTool = createWriteFileTool(workspace, {
      allowOutsideWorkspace,
      profileMarkdownRoot: options?.profileMarkdownRoot,
    });
    const applyPatchTool = createApplyPatchTool(workspace, allowOutsideWorkspace);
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
      getWorkDiscovery: this.deps.getWorkDiscovery,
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
      createLanguageDiagnosticsTool(workspace, { getCommandIsolation, getConversationId: () => this.deps.getCurrentContext()?.conversationId, prepareEnv: this.prepareRuntimeEnv }),
      createManagedJobTool(
        workspace,
        currentConversationId,
        this.deps.getSkillPassthroughEnvVarNames,
        this.prepareRuntimeEnv,
        getCommandIsolation,
        allowOutsideWorkspace,
      ),
      createWebSearchTool(() => this.deps.getConfig?.()),
      createWebFetchTool(() => this.deps.getConfig?.()),
      createWebExtractTool({ getConfig: () => this.deps.getConfig?.() }),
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
      createReadMediaTool(personalToolsConfigured ? { textOnly: true, maxChars: LOCAL_READ_MAX_CHARS, maxReadBytes: 12000 } : undefined),
      ...(isShareToolAvailable(cfg)
        ? [
            createCreateShareTool({
              workspace,
              getConfig: () => this.deps.getConfig?.(),
            }),
          ]
        : []),
      ...(personalToolsConfigured ? [createPersonalMemoryTool({
        getConversationId: currentConversationId,
        getCurrentUserText: () => currentConversationId() ? getActiveTranscriptUserText(currentConversationId()!) : undefined,
        getConfig: () => this.deps.getConfig?.(), agentId: resolvedAgentId, workspaceId: workspace, getProjectId: currentProjectId,
      })] : []),
      ...(personalToolsConfigured || allowed?.has('user_context_read') ? [createUserContextReadTool({
        getCurrentUserText: () => currentConversationId() ? getActiveTranscriptUserText(currentConversationId()!) : undefined,
        agentId: resolvedAgentId,
        workspaceId: workspace,
        getSessionId: currentConversationId,
        getProjectId: currentProjectId,
        canRead: () => currentAccess().userModel,
      }, command => !disabled?.has(`user_context_${command}`) && (!isXopcDatabaseOpen() || resolveEffectiveAgentConfigForAgent(resolvedAgentId).config.tools[`user_context_${command}`]?.mode !== 'deny'))] : []),
      ...(!personalToolsConfigured || allowed ? [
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
      ] : []),
      ...(personalToolsConfigured || allowed?.has('knowledge_read') ? [createKnowledgeReadTool({
        getCurrentUserText: () => currentConversationId() ? getActiveTranscriptUserText(currentConversationId()!) : undefined,
        agentId: resolvedAgentId,
        workspaceId: workspace,
        getSessionId: currentConversationId,
        getProjectId: currentProjectId,
        canRead: () => currentAccess().knowledge,
        canWrite: () => currentAccess().knowledge,
        getWritePolicy: knowledgeWritePolicy,
        getReadPolicy: () => currentAccess().knowledgePolicy,
      }, command => !disabled?.has(`knowledge_${command}`) && (!isXopcDatabaseOpen() || resolveEffectiveAgentConfigForAgent(resolvedAgentId).config.tools[`knowledge_${command}`]?.mode !== 'deny'))] : []),
      ...(!personalToolsConfigured || allowed ? [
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
      ] : []),
      ...(this.deps.getSessionStore
        ? [
            createSessionRecallTool({
              getSessionStore: this.deps.getSessionStore,
              getCurrentConversationId: currentConversationId,
              getHistoryContext: () => ({ agentId: resolvedAgentId, workspaceId: workspace, conversationId: currentConversationId() ?? '', projectId: currentProjectId() }),
              getCurrentUserText: () => currentConversationId() ? getActiveTranscriptUserText(currentConversationId()!) : undefined,
              ...(personalToolsConfigured ? { maxOutputChars: LOCAL_READ_MAX_CHARS } : {}),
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
              localOnly: personalToolsConfigured,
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
            ...(this.deps.getMcpSetupService ? [createMcpSetupTool(productToolDeps)] : []),
            ...(personalToolsConfigured ? [
              createPersonalTaskTool(productToolDeps),
              createPersonalReadTool({ ...productToolDeps, getCurrentConversationId: currentConversationId }),
              createPersonalResultTool(currentConversationId),
              ...createPersonalRequestTools(productToolDeps),
              ...(this.deps.getSelfConfigService ? [createPersonalSelfConfigTool({
                getSelfConfigService: this.deps.getSelfConfigService,
                getSetupSceneService: this.deps.getSetupSceneService,
                getCurrentConversationId: currentConversationId,
                getCurrentAgentId: () => resolvedAgentId,
                canConfigureFromConversation: productToolDeps.canConfigureFromConversation,
              })] : []),
              ...(this.deps.getNotesService ? [createPersonalNoteTool({
                ...productToolDeps,
                getCurrentConversationId: currentConversationId,
              })] : []),
              ...(this.deps.getCalendarService ? [createPersonalCalendarTool({
                getCalendarService: this.deps.getCalendarService,
                getCurrentConversationId: currentConversationId,
              })] : []),
              ...(this.deps.getAutomationService ? [createPersonalScheduleTool({
                getAutomationService: this.deps.getAutomationService,
                getCurrentConversationId: currentConversationId,
                getConfig: () => this.deps.getConfig?.(),
              })] : []),
              createPersonalAttentionTool({
                getConversationId: () => this.deps.getCurrentContext()?.conversationId,
                getConfig: () => this.deps.getConfig?.(),
                getMatterInvestigator: this.deps.getMatterInvestigator,
                onMatterMutated: this.deps.onMatterMutated,
              }),
              ...(this.deps.getProactiveHubService ? [createPersonalInboxTool({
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
      ...(cfg?.computer.enabled && this.deps.endpointTools
        ? [createComputerUseTool({
            runtime: this.ensureComputerRuntime(),
            context: () => {
              const conversationId = getEmbeddedExecutionSession() ?? currentConversationId();
              const runId = getEmbeddedExecutionRunId();
              if (!conversationId || !runId) throw new Error('Computer Use requires an active interactive run');
              return { conversationId, runId };
            },
          })]
        : []),
      ...((browserEnabled || this.deps.getBrowserSetupService)
        ? [
            createBrowserUseTool({
              getRuntime: () => this.browserRuntimeForTurn(currentConversationId()),
              getSetupService: () => (this.embeddedBrowserGrantForCurrentRun(currentConversationId()) || this.deviceBrowserTarget(currentConversationId()))
                ? undefined
                : this.deps.getBrowserSetupService?.(),
              getAgentId: () => resolvedAgentId,
              getTaskId: () => options?.conversationId ?? this.deps.getCurrentContext()?.conversationId ?? 'default',
              getReadiness: async () => {
                if (this.embeddedBrowserGrantForCurrentRun(currentConversationId())) return null;
                await this.reconcileStoppedDeviceBrowsers(currentConversationId());
                return this.deviceBrowserTarget(currentConversationId()) ? null : this.checkBrowserReadinessCached();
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
              getSubagentModel: () => {
                const gp = options?.getPrimaryModel ?? this.deps.getPrimaryModel;
                const m = gp?.();
                if (!m) {
                  throw new Error('No primary model configured for delegate_task');
                }
                return m;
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
                const childFactory = new AgentToolsFactory({
                  workspace: childOpts.workspace,
                  bus: childOpts.bus,
                  getCurrentContext: () => null,
                  getConfig: childOpts.getConfig,
                  getPrimaryModel: () => childOpts.model,
                  endpointTools: childOpts.endpointTools ?? this.deps.endpointTools,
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
      ...(personalExecution ? [createPersonalRequestResultTool(currentConversationId), createPersonalRequestConnectionTool(currentConversationId)] : []),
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
      .filter(tool => (!allowed || allowed.has(tool.name)) && !(personalToolsConfigured && (tool.name === 'clarify' || tool.name === 'request_secret')))
      .map(tool => personalToolsConfigured && !tool.name.startsWith('personal_') && PERSONAL_TOOL_DESCRIPTIONS[tool.name]
        ? { ...tool, description: PERSONAL_TOOL_DESCRIPTIONS[tool.name] } : tool);
    return filterExecutionTools(executionToolPolicy, selected)
      .map(tool => executionToolPolicy.discovery && !(executionToolPolicy.mcpDelegation && (tool.name === 'clarify' || tool.name === 'request_secret'))
        ? withCoreToolExposure(tool) : tool);
  }

  private executorConfigFor(conversationId?: string): Partial<ToolExecutorConfig> | undefined {
    const base = this.deps.toolExecutorConfig;
    const consumeSecretRef = base?.consumeSecretRef ?? this.deps.gatewaySecretRequest?.consumeSecretRef;
    const getSecretConversationId = base?.getSecretConversationId
      ?? (() => getEmbeddedExecutionSession() ?? conversationId ?? this.deps.getCurrentContext?.()?.conversationId);
    if (!base && !consumeSecretRef) return undefined;
    return {
      ...base,
      ...(consumeSecretRef ? { consumeSecretRef } : {}),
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
      if (toolName === 'create_desktop_pet') raw.push(createDesktopPetTool() as AgentTool<any, any>);
    }
    return wrapToolsWithProtection(raw, this.executorConfigFor());
  }

  getLazyCapabilityToolNames(): string[] {
    return [
      'create_desktop_pet',
    ];
  }

  createAllTools(coreOptions?: CreateCoreToolsOptions): AgentTool<any, any>[] {
    const coreTools = this.createCoreTools(coreOptions);
    if (coreOptions?.inspectOnly) {
      return sortToolsForPromptCache(coreTools);
    }
    const wrapped = wrapToolsWithProtection(coreTools, this.executorConfigFor(coreOptions?.conversationId));

    const executionId = coreOptions?.conversationId ?? getEmbeddedExecutionSession() ?? this.deps.getCurrentContext()?.conversationId;
    const taskExecution = executionId && isXopcDatabaseOpen() && new TaskConversationRepository().resolveActiveExecutionSession(executionId);
    const observed = wrapped.map(tool => taskExecution || tool.name.startsWith('personal_')
      ? withPersonalPerformance(tool, executionId, taskExecution ? taskExecution.taskId : undefined,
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
