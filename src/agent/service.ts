import { randomUUID as eventRunId } from 'node:crypto';
import { configureTracing, flushTracing } from '../observability/runtime.js';
import { classifyCostSource } from '../usage/cost.js';
import { withExecutionAuthority } from '../infra/execution-authority.js';
import { eventParentHistory } from '../event-center/parentHistory.js';
import { historyTool } from '../event-center/tools.js';
import { instructions as eventInstructions } from '../event-center/decision.js';
import { InMemoryTranscriptRuntime } from './embedded/transcript-runtime.js';
import { drainEmbeddedSessionRunnerShutdowns, evictEmbeddedSessionRunner } from './embedded/session-runner.js';
import { getExternalConversationAgent } from './external/session-binding.js';
import { abortAllExternalTurns } from './external/turn-runner.js';
import { resolveAgentIdFromConversationId } from '../routing/agent-session-key.js';
import type { AgentEvent, AgentMessage, ThinkingLevel } from '@earendil-works/pi-agent-core';
import { MAX_WEBCHAT_ATTACHMENT_FILE_BYTES } from '../gateway/chat-limits.js';
import type { MessageBus } from '../infra/bus/index.js';
import { type Config, getAgentDefaultModelRef } from '../config/schema.js';
import {
  maybeApplyExternalSessionTitle,
  maybeGenerateEarlySessionTitle,
  maybeRefineSessionTitleWithLlm,
  maybeSetProvisionalSessionTitle,
  resolveSessionTitleModelRefs,
} from '../session/session-title.js';
import type { ChannelManager } from '../channels/manager.js';
import { readFile } from 'node:fs/promises';

import {
  SessionStore,
  SessionConfigStore,
  onSessionTranscriptUpdate,
  effectiveWorkspacePathForSession,
  type WindowConfig,
} from '../session/index.js';
import { type ThinkLevel } from './transcript/thinking-types.js';
import { createLogger } from '../utils/logger.js';
import { ExtensionHookRunner } from '../extensions/index.js';
import { extractTextContent } from './context/workspace.js';
import { SessionTracker } from './session/tracker.js';
import { ModelManager } from './models/index.js';
import { resolveAvailableTaskModels, resolveTurnModelRefs } from './models/turn-candidates.js';
import { withModelUsageOrigin } from '../providers/model-usage.js';
import { initializeCommands } from '../chat-commands/index.js';
import { HookHandler } from './lifecycle/hook-handler.js';
import { RequestLimiter } from './models/request-limiter.js';
import { ContextMiddleware } from './middleware/index.js';
import { LifecycleManager } from './lifecycle/index.js';
import { resolveCompactionPolicy } from './memory/compaction-policy.js';
import type { EmbeddedStreamEvent, RunXopcEmbeddedTurnResult } from './embedded/types.js';
import type { EmbeddedTranscriptRuntime } from './embedded/transcript-runtime.js';
import { runWithEmbeddedExecutionSession } from './embedded/execution-context.js';
import { queueEmbeddedSteer } from './embedded/runs.js';
import { resolveAgentTurnTimeoutMs } from './orchestration/run-agent-turn-with-timeout.js';
import { formatChannelAmbientToolStatus } from './messaging/public-tool-status.js';
import { toolResultFailed } from './coding/run-verification.js';

import {
  MessageRouter,
  CommandHandler,
  StreamManager,
  OutboundCoordinator,
} from './messaging/index.js';
import { InboundLoop } from './inbound/inbound-loop.js';
import { TurnDispatcher } from './inbound/turn-dispatcher.js';
import { buildTranscriptUserMessage, hydrateUserTurnForLlm } from './inbound/attachment-pipeline.js';
import {
  SessionContextManager,
  SessionLifecycleManager,
  SessionStateBag,
  SessionConfigService,
  SessionHydrator,
  SessionInspector,
  type SessionContext,
} from './session/index.js';
import { AgentOrchestrator, AgentEventHandler } from './orchestration/index.js';
import {
  AgentManager,
  type AgentSkillAvailabilityPayload,
  type SkillCatalogEntry,
  type SkillCatalogSnapshot,
  type WorkspaceTrustState,
} from './agent-manager.js';
import type { SkillMarkdownPreviewPayload } from './skills/types.js';
import type { AgentCapabilityCatalogEntry } from './capabilities/index.js';
import type { AgentServiceConfig, StreamHandle } from './service.types.js';
import { TaskJudgeService } from './tasks/task-judge-service.js';
import { parseNoteAttachmentTarget } from '../notes/attachment-ref.js';
import { pullSkillFromSource } from './skills/hub-pull.js';
import { installSkillFromZip } from './skills/managed-store.js';
import { removeSkillsLockEntry } from './skills/hub-lock.js';
import {
  resolveWorkspaceSkillsDir,
  resolveWorkspaceSkillsLockPath,
} from './skills/workspace-skills-dir.js';
import { normalizeSkillInstallTarget } from './skills/install-target.js';
import type {
  SkillInstallToolOptions,
  SkillInstallToolResult,
  MarketplaceSkillInstallToolOptions,
  MarketplaceSkillInstallToolResult,
} from './tools/skill-install-tool.js';

import {
  resolveAgentHomeDir,
  resolveDefaultAgentId,
} from './agent-scope.js';
import {
  extractProfileAgentId,
  resolveEffectiveAgentConfigForSession,
} from '../config/agent-profile.js';
import { getUserTimezone } from '../user-model/index.js';
import { getProjectForSession } from '../projects/workspace.js';
import {
  persistInboundAttachments,
  type InboundAttachmentInput,
  type MediaRef,
} from '../channels/attachments/inbound-persist.js';
import { applyConfigOverrides } from '../config/runtime-overrides.js';
import { analyzeResponseLanguage } from '../i18n/language-consistency.js';
import { resolveResponseLanguageForSession } from './prompt/response-language.js';
import { resolveModel } from '../providers/index.js';
import { getModelThinking } from '../providers/model-thinking.js';

export type { AgentServiceConfig, AgentContext, StreamHandle } from './service.types.js';

const log = createLogger('AgentService');

function assistantMessageText(message: AgentMessage): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      if (!block || typeof block !== 'object') return '';
      const rec = block as { type?: unknown; text?: unknown };
      return rec.type === 'text' && typeof rec.text === 'string' ? rec.text : '';
    })
    .join('');
}

export class AgentService {
  hasBrowserSessions(): boolean { return this.agentManager.hasBrowserSessions(); }

  /**
   * Persistent transcript + session-metadata store. Public so the gateway/TUI
   * can read sessions, delete them, etc. without forcing every CRUD-style
   * operation through a delegation method on `AgentService`.
   */
  readonly sessionStore: SessionStore;
  private sessionConfigStore: SessionConfigStore;
  private hookRunner?: ExtensionHookRunner;
  private agentId: string;
  private workspaceDir: string;
  private config: AgentServiceConfig;
  private sessionTracker: SessionTracker;
  private modelManager: ModelManager;
  private hookHandler: HookHandler;
  private lifecycleManager: LifecycleManager;
  private requestLimiter: RequestLimiter;
  private contextMiddleware: ContextMiddleware;

  private messageRouter: MessageRouter;
  private commandHandler: CommandHandler;
  private streamManager: StreamManager;
  /**
   * Outbound pipeline: typing controller, silence guard, final response publish,
   * extension `message_sending`/`message_sent` hooks, post-turn `webchat_turn_complete`
   * event. Public so the gateway / channels can drive it directly.
   */
  readonly outboundCoordinator: OutboundCoordinator;
  private inboundLoop: InboundLoop;
  /**
   * Direct-turn entry points: `processDirect` (one-shot), `processDirectStreaming`
   * (event generator), webchat steering and live event injection. Public so the gateway,
   * TUI, CLI, and automations do not need to thread every call through `AgentService`.
   */
  readonly turnDispatcher: TurnDispatcher;
  /** Independent acceptance review for the active Task after an agent turn. */
  readonly taskJudge: TaskJudgeService;
  /**
   * Per-session config writes (model / thinking / reasoning / working directory).
   * Public so REST endpoints and CLI flows can hit it without going through a
   * monolithic patch entrypoint on `AgentService`.
   */
  readonly sessionConfig: SessionConfigService;
  /**
   * Hydration — read persisted per-session config and apply it to the runtime
   * (AgentManager / ModelManager). The mirror image of `sessionConfig`: writes
   * go through `sessionConfig`, reads-into-runtime go through `sessionHydrator`.
   */
  readonly sessionHydrator: SessionHydrator;
  /**
   * Read-only introspection (compaction, /context report, /btw, contextUsage,
   * agentConfig view). Public so REST endpoints and CLI flows can query a
   * session's view without going through delegating methods on `AgentService`.
   */
  readonly sessionInspector: SessionInspector;
  private sessionContextManager: SessionContextManager;
  private sessionLifecycleManager: SessionLifecycleManager;
  private agentOrchestrator: AgentOrchestrator;
  private agentEventHandler: AgentEventHandler;
  private agentManager: AgentManager;

  /**
   * Unified per-session state container (replaces six ad-hoc Maps). Owns webchat
   * publishers, last assistant text, embedded stream buffer, Task review stream
   * tasks, concurrent-turn depth, and event-listener unsubscribers; runs a TTL
   * sweep for slots that have no explicit owner.
   */
  private sessionState = new SessionStateBag();

  /** Gateway: notify UI after direct `SessionStore.updateMetadata` (no SessionManager emit). */
  private onSessionMetadataUpdated?: (conversationId: string, patch?: { name?: string }) => void;
  private onSessionTranscriptUpdated?: (conversationId: string) => void;
  private stopSessionTranscriptUpdates?: () => void;
  private signalDisposeHandler?: () => void;

  private effectiveAppConfig(): Config | undefined {
    const base = this.config.config;
    return base ? applyConfigOverrides(base) : undefined;
  }

  constructor(bus: MessageBus, config: AgentServiceConfig) {
    this.config = config;
    this.onSessionMetadataUpdated = config.onSessionMetadataUpdated;
    this.onSessionTranscriptUpdated = config.onSessionTranscriptUpdated;
    this.agentId = `agent-${Date.now()}`;
    this.workspaceDir = config.workspace;

    this.sessionTracker = new SessionTracker();
    this.modelManager = new ModelManager({
      defaultModel: config.model,
      config: config.config,
    });

    initializeCommands();
    log.debug('Command system initialized');

    this.sessionStore = config.sessionStore ?? this.createSessionStore();
    this.stopSessionTranscriptUpdates = onSessionTranscriptUpdate((update) => {
      void this.sessionStore.syncEmbeddedTranscriptUpdate(update).catch((err) => {
        log.warn(
          { err, conversationId: update.conversationId },
          'Transcript index sync failed',
        );
      });
      const sk = update.conversationId?.trim();
      if (sk) {
        this.onSessionTranscriptUpdated?.(sk);
      }
    });
    const appCfgForPaths = this.config.config;
    if (!appCfgForPaths) {
      throw new Error('AgentService requires config.config for session paths');
    }
    const defaultAid = resolveDefaultAgentId();
    const defaultAgentHome = resolveAgentHomeDir(defaultAid);
    this.sessionConfigStore = new SessionConfigStore(defaultAgentHome);

    this.hookRunner = this.createHookRunner();
    this.hookHandler = new HookHandler({
      hookRunner: this.hookRunner,
      agentId: this.agentId,
      get conversationId() { return this.currentContext?.conversationId; },
    });
    this.sessionStore.setCompactionHooks({
      before: ({ conversationId, messageCount, tokenCount }) =>
        this.hookHandler.triggerWithConversationId(conversationId, 'before_compaction', {
          messageCount,
          tokenCount,
        }),
      after: ({ conversationId, messageCount, tokenCount, compactedCount }) =>
        this.hookHandler.triggerWithConversationId(conversationId, 'after_compaction', {
          messageCount,
          tokenCount,
          compactedCount,
        }),
    });

    this.requestLimiter = new RequestLimiter({
      maxRequestsPerTurn: 50,
      warnThreshold: 0.8,
      softLimit: false,
    });
    this.contextMiddleware = new ContextMiddleware();

    this.lifecycleManager = new LifecycleManager();

    this.streamManager = new StreamManager();
    this.sessionContextManager = new SessionContextManager();
    this.agentManager = new AgentManager({
      workspace: config.workspace,
      model: config.model,
      config: config.config,
      extensionRegistry: config.extensionRegistry,
      endpointTools: config.endpointTools,
      hookRunner: this.hookRunner,
      bus,
      getCurrentContext: () => this.sessionContextManager.getContext(),
      getSessionStore: () => this.sessionStore,
      getModelManager: () => this.modelManager,
      thinkingLevel: config.thinkingLevel,
      reasoningLevel: config.reasoningLevel,
      verboseLevel: config.verboseLevel,
      gatewayClarify: config.gatewayClarify,
      gatewaySecretRequest: config.gatewaySecretRequest,
      getAutomationService: config.getAutomationService,
      getChatScheduleService: config.getChatScheduleService,
      getCalendarService: config.getCalendarService,
      getProactiveHubService: config.getProactiveHubService,
      getMatterInvestigator: config.getMatterInvestigator,
      onMatterMutated: config.onMatterMutated,
      getBrowserSetupService: config.getBrowserSetupService,
      getBrowserVault: config.getBrowserVault,
      getMcpSetupService: config.getMcpSetupService,
      getSelfConfigService: config.getSelfConfigService,
      getSetupSceneService: config.getSetupSceneService,
      getCapabilityChannelState: config.getCapabilityChannelState,
      canConfigureEndpoint: config.canConfigureEndpoint,
      deliverOutbound: config.deliverOutbound,
      emitBrowserEvent: config.emitBrowserEvent,
      embeddedBrowserGrants: config.embeddedBrowserGrants,
      getNotesService: config.getNotesService,
      getProjectService: config.getProjectService,
      getLocalAppService: config.getLocalAppService,
      getChatPreviewService: config.getChatPreviewService,
      dispatchTaskEvents: config.dispatchTaskEvents,
      dispatchTaskRuns: config.dispatchTaskRuns,
      retryTask: config.retryTask,
      onAgentCatalogMutate: config.onAgentCatalogMutate,
      onSkillsUpdated: config.onSkillsUpdated,
      installSkillFromSource: (opts) => this.installSkillFromSource(opts),
      installSkillFromMarketplace: (opts) => this.installSkillFromMarketplace(opts),
      isWorkspaceTrusted: config.isWorkspaceTrusted,
    });

    this.agentEventHandler = new AgentEventHandler({
      requestLimiter: this.requestLimiter,
      lifecycleManager: this.lifecycleManager,
    });
    this.agentEventHandler.registerListener('message_end', (event, context) => {
      const message = (event as Extract<AgentEvent, { type: 'message_end' }>).message;
      if (message.role !== 'assistant') return;
      const text = assistantMessageText(message);
      const expected = resolveResponseLanguageForSession(
        this.effectiveAppConfig(),
        context.conversationId,
      );
      const analysis = analyzeResponseLanguage(text, expected);
      const fields = {
        phase: 'response_language_check',
        conversationId: context.conversationId,
        ...analysis,
      };
      if (analysis.compliant) {
        log.debug(fields, 'Assistant response language check passed');
      } else {
        log.warn(fields, 'Assistant response language did not match the active preference');
      }
    });

    // sessionHydrator is constructed early because AgentOrchestrator + InboundLoop +
    // TurnDispatcher all need it; the SessionConfigService instance below also
    // shares the same constructor parameters.
    this.sessionHydrator = new SessionHydrator({
      sessionConfigStore: this.sessionConfigStore,
      agentManager: this.agentManager,
      modelManager: this.modelManager,
      getConfig: () => this.effectiveAppConfig(),
    });

    this.agentOrchestrator = new AgentOrchestrator({
      agentManager: this.agentManager,
      sessionStore: this.sessionStore,
      modelManager: this.modelManager,
      sessionConfigStore: this.sessionConfigStore,
      sessionHydrator: this.sessionHydrator,
      getConfig: () => this.effectiveAppConfig(),
      getThinkingDefault: () => undefined,
      workspaceRoot: this.workspaceDir,
      getWorkspaceRootForSession: (conversationId: string) =>
        this.agentManager.getResolvedWorkspaceForSession(conversationId),
      getAgentInternalStorageRootForSession: (conversationId: string) =>
        resolveAgentHomeDir(extractProfileAgentId(conversationId)),
      enqueueAutoTitle: (conversationId: string) => this.enqueueMaybeAutoTitleAfterPersist(conversationId),
      onEmbeddedStreamEvent: (conversationId, event) => {
        const ctx = this.sessionContextManager.getContext();
        if (!ctx || ctx.conversationId !== conversationId) {
          return;
        }
        if (event.type === 'tool_execution_start') {
          const status = formatChannelAmbientToolStatus(event.toolName, event.args);
          if (status) {
            this.streamManager.updateReasoning(status);
          }
          return;
        }
        if (event.type === 'message_update' && event.message.role === 'assistant') {
          const next = assistantMessageText(event.message);
          this.streamManager.update(next);
        }
      },
      onEmbeddedTurnComplete: (conversationId, text) => {
        if (text) {
          this.sessionState.setLastAssistantText(conversationId, text);
        }
        this.sessionState.clearEmbeddedStreamText(conversationId);
      },
    });

    this.messageRouter = new MessageRouter();
    this.commandHandler = new CommandHandler({
      config: config.config!,
      bus,
      sessionStore: this.sessionStore,
      sessionConfigStore: this.sessionConfigStore,
      applySessionThinkingLevel: (conversationId: string, level: ThinkLevel) => {
        this.agentManager.setThinkingLevel(conversationId, level as ThinkingLevel);
      },
      getCurrentModel: () => this.agentOrchestrator.getCurrentModel(),
      switchModelForSession: (conversationId: string, modelId: string) =>
        this.switchModelForSession(conversationId, modelId),
      invalidateAgentSession: (conversationId: string) => {
        this.agentManager.removeAgent(conversationId);
      },
      resetSession: (conversationId: string) => this.resetSession(conversationId),
      abortSessionTurn: async (conversationId: string) => {
        await this.streamManager.abort();
        this.agentOrchestrator.abort(conversationId);
      },
      reloadSkills: () => this.refreshSkillsAfterDiskChange(),
      installSkillFromSource: (opts) => this.installSkillFromSource(opts),
      compactSession: (conversationId, options) => this.sessionInspector.compact(conversationId, options),
      btwQuery: (conversationId, question, options) => this.sessionInspector.btwQuery(conversationId, question, options),
      getSessionContextReport: (conversationId, mode) => this.sessionInspector.report(conversationId, mode),
      getChatScheduleService: config.getChatScheduleService,
    });

    this.sessionLifecycleManager = new SessionLifecycleManager(
      this.sessionStore,
      this.sessionTracker,
      this.lifecycleManager
    );

    this.taskJudge = new TaskJudgeService({
      sessionStore: this.sessionStore,
      modelManager: this.modelManager,
      getConfig: () => this.effectiveAppConfig(),
    });

    this.sessionConfig = new SessionConfigService({
      sessionStore: this.sessionStore,
      sessionConfigStore: this.sessionConfigStore,
      modelManager: this.modelManager,
      agentManager: this.agentManager,
      getConfig: () => this.effectiveAppConfig(),
    });

    this.sessionInspector = new SessionInspector({
      sessionStore: this.sessionStore,
      sessionConfigStore: this.sessionConfigStore,
      modelManager: this.modelManager,
      agentManager: this.agentManager,
      sessionHydrator: this.sessionHydrator,
      getConfig: () => this.effectiveAppConfig(),
      getContextWindow: (conversationId) => this.getContextWindowForSession(conversationId),
    });

    this.outboundCoordinator = new OutboundCoordinator({
      bus,
      hookHandler: this.hookHandler,
      streamManager: this.streamManager,
      getLastAssistantPlainText: (sk) => this.getLastAssistantPlainText(sk),
      reviewTaskTurn: (payload) => this.taskJudge.reviewTurn(payload),
    });

    this.turnDispatcher = new TurnDispatcher({
      log,
      agentManager: this.agentManager,
      sessionStore: this.sessionStore,
      modelManager: this.modelManager,
      sessionConfigStore: this.sessionConfigStore,
      sessionState: this.sessionState,
      commandHandler: this.commandHandler,
      getConfig: () => this.effectiveAppConfig(),
      requireConfig: () => {
        const c = this.config.config;
        if (!c) throw new Error('AgentService requires config.config');
        return c;
      },
      resolveSessionEndpoint: (sk) => this.resolveSessionEndpoint(sk),
      initSessionContext: (sk, channel, chatId, origin) =>
        this.initSessionContext(sk, channel, chatId, origin),
      sessionHydrator: this.sessionHydrator,
      prepareInboundAttachments: (sk, att) => this.prepareInboundAttachments(sk, att),
      enqueueMaybeAutoTitleAfterPersist: (sk) => this.enqueueMaybeAutoTitleAfterPersist(sk),
      enqueueProvisionalSessionTitle: (sk, text) => this.enqueueProvisionalSessionTitle(sk, text),
      applyExternalSessionTitle: (sk, title) => this.applyExternalSessionTitle(sk, title),
      endDirectRequestContext: () => this.endDirectRequestContext(),
      onSessionTranscriptUpdated: this.onSessionTranscriptUpdated,
      resetSession: (sk) => this.resetSession(sk),
      sourceContextResolver: config.sourceContextResolver,
    });

    this.inboundLoop = new InboundLoop({
      log,
      agentId: this.agentId,
      bus,
      hookHandler: this.hookHandler,
      messageRouter: this.messageRouter,
      commandHandler: this.commandHandler,
      sessionContextManager: this.sessionContextManager,
      agentManager: this.agentManager,
      sessionLifecycleManager: this.sessionLifecycleManager,
      agentOrchestrator: this.agentOrchestrator,
      outboundCoordinator: this.outboundCoordinator,
      streamManager: this.streamManager,
      sessionState: this.sessionState,
      sessionStore: this.sessionStore,
      modelManager: this.modelManager,
      setupSessionEventHandling: (sk) => this.setupSessionEventHandling(sk),
      sessionHydrator: this.sessionHydrator,
      getLastAssistantPlainText: (sk) => this.getLastAssistantPlainText(sk),
      enqueueMaybeAutoTitleAfterPersist: (sk) => this.enqueueMaybeAutoTitleAfterPersist(sk),
      enqueueProvisionalSessionTitle: (sk, text) => this.enqueueProvisionalSessionTitle(sk, text),
      applyExternalSessionTitle: (sk, title) => this.applyExternalSessionTitle(sk, title),
      getConfig: () => this.effectiveAppConfig(),
      resetSession: (sk) => this.resetSession(sk),
      setStreamHandle: (handle) => this.setStreamHandle(handle),
    });

    // Register signal handlers only if not running as an Electron subprocess.
    // In Electron, the parent process manages the lifecycle and signals should not trigger disposal.
    const isElectronSubprocess = !!process.env.ELECTRON_RUN_AS_NODE;
    if (!isElectronSubprocess) {
      this.signalDisposeHandler = () => this.dispose();
      process.once('SIGINT', this.signalDisposeHandler);
      process.once('SIGTERM', this.signalDisposeHandler);
    }

    log.info('AgentService initialized');
  }

  private createSessionStore(): SessionStore {
    const windowConfig: Partial<WindowConfig> = {
      maxMessages: 100,
      keepRecentMessages: 20,
      preserveSystemMessages: true,
    };
    const appCfg = this.config.config;
    if (!appCfg) {
      throw new Error('AgentService requires config.config for session store paths');
    }
    return new SessionStore(
      {
        config: appCfg,
      },
      windowConfig,
      resolveCompactionPolicy(appCfg),
    );
  }

  private createHookRunner(): ExtensionHookRunner | undefined {
    if (!this.config.extensionRegistry) return undefined;

    return new ExtensionHookRunner(this.config.extensionRegistry, {
      catchErrors: true,
      logger: {
        info: (msg: string) => log.info({ hook: true }, msg),
        warn: (msg: string) => log.warn({ hook: true }, msg),
        error: (msg: string) => log.error({ hook: true }, msg),
      },
    });
  }

  private initializeReliabilityModules(): void {
    this.requestLimiter = new RequestLimiter({
      maxRequestsPerTurn: 50,
      warnThreshold: 0.8,
      softLimit: false,
    });
    this.contextMiddleware = new ContextMiddleware();
  }

  setChannelManager(channelManager: ChannelManager): void {
    this.inboundLoop.setChannelManager(channelManager);
  }

  /**
   * Apply config after save or hot reload so the default model updates without restarting the gateway.
   */
  applyRuntimeConfiguration(config: Config): void {
    this.config.config = config;
    this.sessionStore.updateConfig(config);
    const ref = getAgentDefaultModelRef();
    this.config.model = ref;
    this.modelManager.updateFromConfig(config);
    this.agentManager.updateRuntimeConfiguration(config);
    this.commandHandler.updateAgentConfig(config);
  }

  getSkillCatalog(): SkillCatalogEntry[] {
    return this.agentManager.getSkillCatalog();
  }

  getSkillCatalogSnapshot(): SkillCatalogSnapshot {
    return this.agentManager.getSkillCatalogSnapshot();
  }

  getAgentToolAvailability(agentId: string, name: string) {
    return this.agentManager.getAgentToolAvailability(agentId, name);
  }

  getAgentRegisteredToolNames(agentId: string): string[] {
    return this.agentManager.getAgentRegisteredToolNames(agentId);
  }

  getAgentSkillAvailability(agentId: string, projectId?: string): AgentSkillAvailabilityPayload {
    return this.agentManager.getAgentSkillAvailability(agentId, projectId);
  }

  async getSessionSkillAvailability(conversationId: string): Promise<AgentSkillAvailabilityPayload> {
    await this.sessionHydrator.workspace(conversationId);
    return this.agentManager.getSessionSkillAvailability(conversationId);
  }

  async getSessionWorkspaceTrust(conversationId: string): Promise<WorkspaceTrustState> {
    await this.sessionHydrator.workspace(conversationId);
    return this.agentManager.getSessionWorkspaceTrust(conversationId);
  }

  getResolvedWorkspaceForSession(conversationId: string): string {
    return this.agentManager.getResolvedWorkspaceForSession(conversationId);
  }

  async setSessionWorkspaceTrust(conversationId: string, trusted: boolean): Promise<WorkspaceTrustState> {
    await this.sessionHydrator.workspace(conversationId);
    return this.agentManager.setSessionWorkspaceTrust(conversationId, trusted);
  }

  getWorkspaceTrust(workspacePath: string): WorkspaceTrustState {
    return this.agentManager.getWorkspaceTrust(workspacePath);
  }

  setWorkspaceTrust(workspacePath: string, trusted: boolean): WorkspaceTrustState {
    return this.agentManager.setWorkspaceTrust(workspacePath, trusted);
  }

  getCapabilityCatalog(conversationId?: string): AgentCapabilityCatalogEntry[] {
    return this.agentManager.getCapabilityCatalogForSession(conversationId);
  }

  getSkillMarkdownSource(skillName: string): SkillMarkdownPreviewPayload | null {
    return this.agentManager.getSkillMarkdownSource(skillName);
  }

  expandSkillTextForSession(conversationId: string, text: string, agentId?: string): string {
    return this.agentManager.expandSkillTextForSession(conversationId, text, agentId);
  }

  refreshSkillsAfterDiskChange(): void {
    this.agentManager.refreshSkillsAfterDiskChange();
  }

  refreshSkillsAfterTrustChange(): void {
    this.agentManager.refreshSkillsAfterTrustChange();
  }

  async installSkillFromSource(opts: SkillInstallToolOptions): Promise<SkillInstallToolResult> {
    const target = normalizeSkillInstallTarget(opts.target);
    const workspace =
      opts.workspace?.trim() ||
      (opts.conversationId ? this.agentManager.getResolvedWorkspaceForSession(opts.conversationId) : undefined) ||
      this.workspaceDir;
    const result = await pullSkillFromSource(opts.source, {
      ref: opts.ref,
      subpath: opts.path,
      skillId: opts.skillId,
      force: opts.force ?? false,
      installRoot: target === 'workspace' ? resolveWorkspaceSkillsDir(workspace) : undefined,
      lockPath: target === 'workspace' ? resolveWorkspaceSkillsLockPath(workspace) : undefined,
      strictScan: opts.strictScan ?? false,
    });
    this.refreshSkillsAfterDiskChange();
    return { ...result, target };
  }

  async installSkillFromMarketplace(
    opts: MarketplaceSkillInstallToolOptions,
  ): Promise<MarketplaceSkillInstallToolResult> {
    const config = this.effectiveAppConfig();
    if (!config) {
      throw new Error('AgentService requires config.config');
    }
    const target = normalizeSkillInstallTarget(opts.target);
    const workspace =
      (opts.conversationId ? this.agentManager.getResolvedWorkspaceForSession(opts.conversationId) : undefined)
      || this.workspaceDir;
    const rootDir = target === 'workspace' ? resolveWorkspaceSkillsDir(workspace) : undefined;
    const lockPath = target === 'workspace' ? resolveWorkspaceSkillsLockPath(workspace) : undefined;
    const { downloadFromMarketplace } = await import('./skills/skills-marketplace.js');
    const downloaded = await downloadFromMarketplace(
      config,
      opts.name,
      opts.version,
      opts.provider,
    );
    const result = installSkillFromZip(downloaded.buffer, {
      skillId: downloaded.skillId,
      overwrite: opts.force ?? false,
      rootDir,
    });
    removeSkillsLockEntry(result.skillId, lockPath);
    this.refreshSkillsAfterDiskChange();
    return {
      ...result,
      provider: opts.provider,
      name: opts.name,
      version: downloaded.version,
      target,
    };
  }

  refreshSkillsAfterSkillConfigChange(): void {
    this.agentManager.refreshSkillsAfterSkillConfigChange();
  }

  refreshActionTrustPolicy(): void {
    this.agentManager.refreshActionTrustPolicy();
  }

  refreshUserProfileContext(): void {
    this.agentManager.refreshUserProfileContext();
  }

  getModelForSession(conversationId: string): string {
    return this.modelManager.getModelForSession(conversationId);
  }

  getBrowserRuntime() {
    return this.agentManager.getBrowserRuntime();
  }

  async preflightTaskModel(conversationId: string): Promise<void> {
    const { config } = resolveEffectiveAgentConfigForSession(conversationId);
    this.modelManager.setSessionProfileDefault(conversationId, config.models.chat.primary, config.models.chat.fallbacks);
    await this.sessionHydrator.model(conversationId);
    await withModelUsageOrigin('background', async () => {
      const { refs, selected } = resolveTurnModelRefs(this.modelManager, conversationId, config, true);
      await resolveAvailableTaskModels(refs, selected);
    });
  }

  getThinkingLevelForSession(conversationId: string): ThinkingLevel {
    return (this.agentManager.getOrCreateAgent(conversationId).state.thinkingLevel as ThinkingLevel | undefined)
      ?? 'medium';
  }

  /** Use an isolated history copy and a closed set of tools for subscription evaluation. */
  async runEventTurn(input: {
    key: string; content: string; assertCurrent: () => void; read: () => unknown; signal: AbortSignal;
  }): Promise<string> {
    input.assertCurrent();
    const runtimeId = eventRunId();
    const messages = await this.sessionStore.loadMessages(input.key);
    const runtime = new InMemoryTranscriptRuntime({ runtimeId, cwd: this.getResolvedWorkspaceForSession(input.key),
      initialMessages: eventParentHistory(messages) });
    let calls = 0;
    let remaining = Number(process.env.XOPC_EVENT_BUDGET_MICROUSD ?? 5000000);
    const reservedByCall = new Map<string, number>();
    let authorityError: Error | undefined;
    let toolError = false;
    try {
      input.assertCurrent();
      const result = await withExecutionAuthority({
        revision: runtimeId, unrestrictedTools: false, metadataOnly: true, assertCurrent: input.assertCurrent,
        allowsTool: name => name === 'event_history',
        assertTool(name) {
          input.assertCurrent();
          if (name !== 'event_history') throw new Error('Event tool not allowed');
        },
        reserveModel(model, callInput, callId) {
          input.assertCurrent();
          const limits = model as typeof model & { contextWindow?: number; maxTokens?: number };
          const pricing = classifyCostSource(model);
          if (pricing === 'unknown') {
            authorityError = new Error('Unknown event model price');
            throw authorityError;
          }
          if (pricing !== 'local') {
            const tiers = [model.cost, ...Object.values(model.cost).flatMap(rate => Array.isArray(rate) ? rate : [])];
            const inputRate = Math.max(...tiers.flatMap(tier => [tier.input, tier.cacheRead, tier.cacheWrite]));
            const outputRate = Math.max(...tiers.map(tier => tier.output));
            let inputTokensBound = limits.contextWindow ?? NaN;
            if (callInput !== undefined && Number.isFinite(inputTokensBound)) {
              try {
                const serialized = JSON.stringify(callInput);
                if (typeof serialized === 'string') {
                  // 1 UTF-8 byte >= 1 BPE token; add framing margin while staying capped by contextWindow.
                  inputTokensBound = Math.min(inputTokensBound, Buffer.byteLength(serialized, 'utf8') + 2048);
                }
              } catch {
                // Fall back to full contextWindow if input cannot be serialized.
              }
            }
            let outputTokensBound = limits.maxTokens ?? NaN;
            if (callInput && typeof callInput === 'object' && Number.isFinite(outputTokensBound)) {
              const requestedMax = (callInput as { options?: { maxTokens?: unknown } }).options?.maxTokens;
              if (typeof requestedMax === 'number' && Number.isSafeInteger(requestedMax) && requestedMax > 0) {
                outputTokensBound = Math.min(outputTokensBound, requestedMax);
              }
            }
            const bound = Math.ceil(inputTokensBound * inputRate + outputTokensBound * outputRate);
            if (!Number.isSafeInteger(bound) || bound < 0 || !Number.isSafeInteger(remaining) || remaining < bound) {
              authorityError = new Error('Event cost budget exhausted');
              throw authorityError;
            }
            remaining -= bound;
            if (callId) reservedByCall.set(callId, bound);
          }
          if (++calls > 3) {
            authorityError = new Error('Event evaluation budget exhausted');
            throw authorityError;
          }
        },
        settleModel(callId, actualCostMicrousd) {
          const reserved = reservedByCall.get(callId);
          if (reserved === undefined) return;
          reservedByCall.delete(callId);
          if (
            actualCostMicrousd !== undefined &&
            Number.isSafeInteger(actualCostMicrousd) &&
            actualCostMicrousd >= 0 &&
            actualCostMicrousd < reserved
          ) {
            remaining += reserved - actualCostMicrousd;
          }
        },
      }, () => this.runEphemeralTurn({
        parentConversationId: input.key, executionConversationId: runtimeId, runId: eventRunId(),
        modelRef: this.getModelForSession(input.key), content: input.content, transcriptRuntime: runtime,
        abortSignal: input.signal, eventHistory: () => { input.assertCurrent(); return input.read(); },
        onEvent: event => { if (event.type === 'tool_execution_end' && event.isError) toolError = true; },
      }));
      input.assertCurrent();
      if (authorityError) throw authorityError;
      if (!result.ok || !result.lastAssistantText || toolError || input.signal.aborted) throw new Error('Event turn failed');
      return result.lastAssistantText;
    } finally {
      evictEmbeddedSessionRunner(runtimeId);
    }
  }

  /** Run a tool-capable turn against a caller-owned, non-persistent transcript. */
  async runEphemeralTurn(params: {
    eventHistory?: () => unknown;
    executionConversationId: string;
    parentConversationId: string;
    agentId?: string;
    runId: string;
    content: string;
    attachments?: InboundAttachmentInput[];
    modelRef: string;
    thinkingLevel?: ThinkingLevel;
    transcriptRuntime: EmbeddedTranscriptRuntime;
    abortSignal?: AbortSignal;
    onEvent?: (event: EmbeddedStreamEvent) => void;
  }): Promise<RunXopcEmbeddedTurnResult> {
    const model = resolveModel(params.modelRef);
    const canonicalModelRef = `${model.provider}/${model.id}`;
    const ephemeral = params.eventHistory ? {
      agentId: params.agentId,
      workspaceDir: this.getResolvedWorkspaceForSession(params.parentConversationId),
      turnPolicy: this.agentManager.createAgentTurnPolicy(params.parentConversationId),
      agent: { state: { tools: [historyTool(params.eventHistory)], systemPrompt: eventInstructions, thinkingLevel: undefined } },
    } : this.agentManager.createEphemeralAgentContext(params.parentConversationId, {
      agentId: params.agentId,
      fallbackModelRef: canonicalModelRef,
    });
    const expandedSkillContent = params.eventHistory ? params.content : this.agentManager.expandSkillTextForSession(
      params.parentConversationId,
      params.content,
      ephemeral.agentId,
    );
    const prepared = await this.prepareInboundAttachments(params.executionConversationId, params.attachments);
    const userMessage = params.eventHistory
      ? { role: 'user' as const, content: expandedSkillContent, timestamp: Date.now() }
      : await buildTranscriptUserMessage({
      text: expandedSkillContent,
      prepared,
      conversationId: params.parentConversationId,
      modelRef: canonicalModelRef,
      config: this.effectiveAppConfig(),
      agentManager: this.agentManager,
    });
    const llmTurn = await hydrateUserTurnForLlm({ message: userMessage, modelRef: canonicalModelRef });
    const { buildTurnContextBlock } = await import('./turn-context/index.js');
    const turnContextBlock = buildTurnContextBlock({
      conversationId: params.parentConversationId,
      runId: params.runId,
      userMessage,
      config: this.effectiveAppConfig(),
      endpointRegistry: this.agentManager.getEndpointTools?.()?.registry,
    });
    const { runXopcEmbeddedTurn } = await import('./embedded/run-turn.js');
    return runWithEmbeddedExecutionSession(params.executionConversationId, () =>
      runXopcEmbeddedTurn({
        conversationId: params.executionConversationId,
        toolPolicyConversationId: params.parentConversationId,
        verifyChanges: !params.eventHistory && ephemeral.agentId === 'coder',
        runId: params.runId,
        userMessage,
        turnContextBlock,
        model,
        modelRef: canonicalModelRef,
        tools: ephemeral.agent.state.tools,
        systemPrompt: ephemeral.agent.state.systemPrompt ?? '',
        thinkingLevel: params.thinkingLevel ?? ephemeral.agent.state.thinkingLevel,
        workspaceDir: ephemeral.workspaceDir,
        isWorkspaceTrusted: this.agentManager.isProjectWorkspaceTrusted.bind(this.agentManager),
        transcriptRuntime: params.transcriptRuntime,
        timeoutMs: params.eventHistory ? 60000 : resolveAgentTurnTimeoutMs(this.effectiveAppConfig(), params.parentConversationId),
        turnPolicy: ephemeral.turnPolicy,
        abortSignal: params.abortSignal,
        onEvent: params.onEvent,
        images: llmTurn.images,
      }), params.runId, {
        consumeSecretRef: this.agentManager.getSecretRefConsumer(),
        restoreSecretRef: this.agentManager.getSecretRefRestorer(),
      },
    );
  }

  /** Queue a steering message into an active caller-owned ephemeral turn (e.g. side chat). */
  async steerEphemeralTurn(params: {
    executionConversationId: string;
    parentConversationId: string;
    agentId?: string;
    runId: string;
    content: string;
    attachments?: InboundAttachmentInput[];
    modelRef: string;
    clientMessageId?: string;
    onHandled?: () => void;
  }): Promise<boolean> {
    const trimmed = params.content.trim();
    if (!trimmed && !params.attachments?.length) return false;
    const model = resolveModel(params.modelRef);
    const canonicalModelRef = `${model.provider}/${model.id}`;
    const expandedSkillText = trimmed
      ? this.agentManager.expandSkillTextForSession(params.parentConversationId, trimmed, params.agentId)
      : '';
    const metadata = {
      steered: true as const,
      ...(params.clientMessageId ? { clientMessageId: params.clientMessageId } : {}),
    };
    if (params.attachments?.length || /@file:/.test(expandedSkillText)) {
      const prepared = params.attachments?.length
        ? await this.prepareInboundAttachments(params.executionConversationId, params.attachments)
        : undefined;
      const baseMessage = await buildTranscriptUserMessage({
        text: expandedSkillText,
        prepared,
        conversationId: params.parentConversationId,
        modelRef: canonicalModelRef,
        config: this.effectiveAppConfig(),
        agentManager: this.agentManager,
      });
      const transcriptMessage = {
        ...baseMessage,
        metadata,
      };
      const hydrated = await hydrateUserTurnForLlm({ message: transcriptMessage, modelRef: canonicalModelRef });
      return queueEmbeddedSteer(params.executionConversationId, hydrated.text, params.runId, {
        ...(hydrated.images?.length ? { images: hydrated.images } : {}),
        transcriptMessage,
        onHandled: params.onHandled,
        waitForAttachMs: 5_000,
      });
    }
    const transcriptMessage = {
      role: 'user' as const,
      content: expandedSkillText,
      timestamp: Date.now(),
      metadata,
    };
    return queueEmbeddedSteer(params.executionConversationId, expandedSkillText, params.runId, {
      transcriptMessage,
      onHandled: params.onHandled,
      waitForAttachMs: 5_000,
    });
  }

  async switchModelForSession(conversationId: string, modelId: string): Promise<boolean> {
    const configuredThinking = resolveEffectiveAgentConfigForSession(conversationId).config.runtime.thinkingLevel;
    if (configuredThinking && !getModelThinking(resolveModel(modelId)).options.includes(configuredThinking)) {
      return false;
    }
    const ok = await this.modelManager.switchModelForSession(conversationId, modelId);
    if (!ok) return false;
    await this.sessionConfigStore.update(conversationId, { modelOverride: modelId });
    const result = this.agentManager.setModelForSession(conversationId, modelId);
    if (result) {
      this.sessionTracker.touchSession(conversationId);
    }
    return true;
  }

  /**
   * Clears per-session model override so the next turn uses the configured agent default
   * (e.g. cron isolated job with no explicit model).
   */
  async resetSessionModelToAgentDefault(conversationId: string): Promise<void> {
    await this.sessionConfig.clearModelOverride(conversationId);
  }

  setStreamHandle(handle: StreamHandle): void {
    this.streamManager.setHandle(handle);
  }

  clearStreamHandle(): void {
    this.streamManager.clearHandle();
  }

  /** Last assistant visible plain text for a session (e.g. after a webchat stream). */
  getLastAssistantPlainText(conversationId: string): string {
    return (
      this.sessionState.getLastAssistantText(conversationId) ??
      this.agentManager.getLastAssistantContent(conversationId) ??
      ''
    );
  }

  beginInboundTurn(conversationId: string): void {
    this.sessionState.beginInboundTurn(conversationId);
  }

  endInboundTurn(conversationId: string): void {
    this.sessionState.endInboundTurn(conversationId);
  }

  getInboundTurnDepth(conversationId: string): number {
    return this.sessionState.getInboundTurnDepth(conversationId);
  }

  takeTaskReviewStreamHint(conversationId: string) {
    return this.sessionState.takeTaskReviewStreamHint(conversationId);
  }

  async start(): Promise<void> {
    await configureTracing(this.config.config?.observability?.tracing);
    await this.sessionConfigStore.initialize();
    await this.hookHandler.trigger('gateway_start', { port: 0, host: 'cli' });
    log.debug('Agent service started');
    void this.inboundLoop.start().catch((err) => {
      const em = err instanceof Error ? err.message : String(err);
      log.error({ err, errorMessage: em }, `Inbound loop failed: ${em}`);
    });
  }

  async stop(): Promise<void> {
    this.inboundLoop.stop();
    this.agentManager.dispose();
    this.dispose();
    await Promise.all([
      drainEmbeddedSessionRunnerShutdowns(),
      abortAllExternalTurns(),
    ]);

    this.hookHandler.trigger('gateway_stop', { reason: 'stopped' });
    log.debug('Agent service stopped');
    await flushTracing();
  }

  /**
   * Persist agent messages with the same sanitizer + transcript hygiene as AgentOrchestrator.
   * Uses persistence hygiene so `thinking` blocks remain on disk for the web UI (LLM load path still drops them).
   */
  private notifySessionTitleUpdated(conversationId: string, name: string): void {
    this.onSessionMetadataUpdated?.(conversationId, { name });
  }

  private resolveAutoTitleModelRefs(conversationId: string): string[] {
    let agentId: string | undefined;
    try {
      agentId = resolveAgentIdFromConversationId(conversationId);
    } catch {
      agentId = undefined;
    }
    const isExternal = Boolean(getExternalConversationAgent(conversationId));
    let sessionModelRef: string | undefined;
    if (!isExternal) {
      try {
        sessionModelRef = this.modelManager.getModelForSession(conversationId);
      } catch {
        sessionModelRef = undefined;
      }
    }
    return resolveSessionTitleModelRefs({
      config: this.effectiveAppConfig(),
      agentId: isExternal ? undefined : agentId,
      fallbackModelRef: this.config.model,
      sessionModelRef,
    });
  }

  /** Fire-and-forget provisional title + early LLM titling from first user text. */
  enqueueProvisionalSessionTitle(conversationId: string, userText: string): void {
    void (async () => {
      try {
        await maybeSetProvisionalSessionTitle(
          this.sessionStore,
          conversationId,
          userText,
          (sk, name) => this.notifySessionTitleUpdated(sk, name),
        );
        const modelRefs = this.resolveAutoTitleModelRefs(conversationId);
        if (modelRefs.length > 0 && userText.trim()) {
          await maybeGenerateEarlySessionTitle(
            this.sessionStore,
            conversationId,
            userText,
            modelRefs,
            (sk, name) => this.notifySessionTitleUpdated(sk, name),
          );
        }
      } catch (err) {
        log.warn({ err, conversationId }, 'Provisional session title failed');
      }
    })();
  }

  /** Apply a title emitted by an external runtime (e.g. Codex thread/name/updated or ACP session_info_update). */
  applyExternalSessionTitle(conversationId: string, rawTitle: string): void {
    void (async () => {
      try {
        await maybeApplyExternalSessionTitle(
          this.sessionStore,
          conversationId,
          rawTitle,
          (sk, name) => this.notifySessionTitleUpdated(sk, name),
        );
      } catch (err) {
        log.warn({ err, conversationId }, 'External session title update failed');
      }
    })();
  }

  /** Fire-and-forget post-turn title refinement (LLM when available, else fallback). */
  enqueueAutoSessionTitleAfterTurn(conversationId: string): void {
    this.enqueueMaybeAutoTitleAfterPersist(conversationId);
  }

  /**
   * Fire-and-forget LLM refine after turn persist; skips user-locked and finalized LLM titles.
   */
  private enqueueMaybeAutoTitleAfterPersist(conversationId: string): void {
    void (async () => {
      try {
        const modelRefs = this.resolveAutoTitleModelRefs(conversationId);
        await maybeRefineSessionTitleWithLlm(
          this.sessionStore,
          conversationId,
          modelRefs,
          (sk, name) => this.notifySessionTitleUpdated(sk, name),
        );
      } catch (err) {
        log.warn({ err, conversationId }, 'Auto session title failed');
      }
    })();
  }

  private async resolveSessionEndpoint(conversationId: string): Promise<{ channel: string; chatId: string }> {
    const metadata = await this.sessionStore.getMetadata(conversationId).catch(() => null);
    const channel = metadata?.routing?.source?.trim() || metadata?.sourceChannel?.trim() || 'cli';
    const chatId = metadata?.routing?.peerId?.trim() || metadata?.sourceChatId?.trim() || 'main';
    return { channel, chatId };
  }

  private initSessionContext(
    conversationId: string,
    channel: string,
    chatId: string,
    origin: import('@xopcai/endpoint-tools-protocol').TurnOrigin,
    senderId = '',
  ): SessionContext {
    const context: SessionContext = {
      conversationId,
      channel,
      chatId,
      senderId,
      isGroup: false,
      origin,
    };

    this.contextMiddleware.onRequest({
      conversationId,
      userId: context.senderId,
      channel,
      chatId,
    });

    // Direct turn entry points (one-shot + streaming generator) cannot wrap their
    // body in `sessionContextManager.runWith(ctx, fn)` cleanly — the streaming
    // path is an async generator, and both flows already use a try/finally for
    // side-effect cleanup. We use `enter` so the context is visible via ALS for
    // every async resource launched after this call returns. The context is
    // overwritten or cleared by the next direct turn (each direct turn calls
    // `initSessionContext` first), so there is no cross-session leak in practice.
    this.sessionContextManager.enter(context);
    this.agentManager.getOrCreateAgent(conversationId);
    this.setupSessionEventHandling(conversationId);

    return context;
  }

  /**
   * Execute a previously staged tool call after explicit user approval (e.g. Task Outbox).
   */
  async executeApprovedToolCall(
    conversationId: string,
    toolName: string,
    args: Record<string, unknown>,
    toolCallId: string,
  ): Promise<unknown> {
    const context: SessionContext = {
      conversationId,
      channel: 'gateway',
      chatId: conversationId,
      senderId: 'owner',
      isGroup: false,
      origin: { type: 'system', source: 'task' },
    };
    return await this.sessionContextManager.runWith(context, async () => {
      const agent = this.agentManager.getOrCreateAgent(conversationId);
      const tool = agent.state.tools.find((candidate) => candidate.name === toolName);
      if (!tool) {
        throw new Error(`Approved outbox tool is not available in session: ${toolName}`);
      }
      const result = await tool.execute(toolCallId, args, undefined, undefined);
      const details = result.details as { ok?: boolean; result?: { ok?: boolean } } | undefined;
      if (toolResultFailed(result, 'isError' in result && result.isError === true)
        || details?.ok === false || details?.result?.ok === false) {
        throw new Error(`Tool ${toolName} reported that the approved action failed`);
      }
      return result;
    });
  }

  /**
   * Persist inbound file attachments to the global media store.
   */
  async prepareInboundAttachments(
    _conversationId: string,
    attachments?: InboundAttachmentInput[],
  ): Promise<MediaRef[] | undefined> {
    return persistInboundAttachments(attachments, {
      maxBytes: MAX_WEBCHAT_ATTACHMENT_FILE_BYTES,
      resolveUri: async (uri, attachment) => {
        const target = parseNoteAttachmentTarget(uri);
        if (!target) return null;
        const notesService = (this as unknown as {
          notesServiceInstance?: {
            getAttachmentPath(noteId: string, attachmentId: string): Promise<{
              filePath: string;
              mimeType?: string;
              fileName?: string;
            } | null>;
          };
        }).notesServiceInstance;
        if (!notesService) return null;
        const located = await notesService.getAttachmentPath(target.noteId, target.attachmentId);
        if (!located) return null;
        const buffer = await readFile(located.filePath);
        return {
          buffer,
          path: located.filePath,
          mimeType: located.mimeType ?? attachment.mimeType ?? 'application/octet-stream',
          name: located.fileName ?? attachment.name ?? target.attachmentId,
          size: buffer.byteLength,
        };
      },
    });
  }

  private endDirectRequestContext(): void {
    // `sessionContextManager` is ALS-backed: the context for the current async
    // chain drops automatically when the chain unwinds. Context middleware
    // still uses singleton state, so clear it explicitly here.
    this.contextMiddleware.onResponse();
  }

  /**
   * Reset a session's transcript and drop the in-memory agent so the next turn
   * reloads from disk. Combines two collaborators (sessionStore + agentManager)
   * so it stays on `AgentService`; pure sessionStore reads should use
   * `agentService.sessionStore.*` directly.
   */
  async clearSessionMessages(key: string): Promise<void> {
    await this.sessionStore.saveMessages(key, []);
    this.agentManager.removeAgent(key);
  }

  /** Revoke setup grants and release independent verification sessions before resetting. */
  async cancelConfigurationSetups(conversationId: string): Promise<void> {
    await Promise.all([
      this.config.getMcpSetupService?.()?.cancelConversation(conversationId),
      this.config.getBrowserSetupService?.()?.cancelConversation(conversationId),
    ]);
  }

  /**
   * Reset session transcript (archive + new session id) and evict in-memory agent state.
   * Preserves the session key and persisted per-session overrides.
   */
  async resetSession(
    key: string,
  ): Promise<{ transcriptId: string; previousTranscriptId: string } | null> {
    const [{ abortEmbeddedRun }, { abortExternalTurn }] = await Promise.all([
      import('./embedded/runs.js'),
      import('./external/index.js'),
    ]);
    await Promise.all([abortEmbeddedRun(key), abortExternalTurn(key)]);
    await this.cancelConfigurationSetups(key);
    const { cancelBrowserAssistance } = await import('../browser/assistance.js');
    cancelBrowserAssistance(key);
    const task = await this.sessionStore.reset(key);
    if (!task) {
      return null;
    }
    this.agentManager.removeAgent(key);
    return task;
  }

  /**
   * Drop in-memory agent so the next turn reloads transcript from disk (e.g. after checkpoint restore).
   */
  evictSessionAgent(conversationId: string): void {
    this.agentManager.removeAgent(conversationId);
  }

  /**
   * Load session working directory override into AgentManager, ensure directory exists.
   * Call before AgentManager.getOrCreateAgent for this session.
   */
  /** Workspace root for UI file tree / editor (same as agent tools after hydration). */
  async getEffectiveWorkspacePathForSession(conversationId: string): Promise<string> {
    await this.sessionHydrator.workspace(conversationId);
    const cfg = this.config.config!;
    const sc = await this.sessionConfigStore.get(conversationId);
    return effectiveWorkspacePathForSession(cfg, conversationId, sc, getProjectForSession(conversationId));
  }

   /**
   * Best-effort timezone resolution for webchat envelope timestamps.
   * Reads the structured global user profile.
   */
  resolveUserTimezoneForSession(conversationId: string): string | undefined {
    void conversationId;
    try {
      const cfg = this.effectiveAppConfig();
      if (!cfg) return undefined;
      return getUserTimezone();
    } catch {
      return undefined;
    }
  }

  /**
   * Setup event handling for a specific session
   */
  private setupSessionEventHandling(conversationId: string): void {
    if (this.sessionState.hasSessionEventUnsubscriber(conversationId)) {
      return;
    }

    const unsubscribe = this.agentManager.subscribeToSession(conversationId, (event) => {
      this.handleSessionEvent(conversationId, event);
    });

    if (unsubscribe) {
      this.sessionState.setSessionEventUnsubscriber(conversationId, unsubscribe);
    }
  }

  /**
   * Handle events from a specific session's agent
   */
  private handleSessionEvent(conversationId: string, event: AgentEvent): void {
    const currentContext = this.sessionContextManager.getContext();
    if (!currentContext) {
      // Inbound `finally` clears context before trailing agent `message_update` events finish — ignore (not a bug).
      return;
    }

    if (currentContext.conversationId !== conversationId) {
      // Never attribute another session's runtime events to the active user.
      return;
    }

    // Handle streaming updates for the current session
    if (event.type === 'message_update') {
      const msgEvent = event as Extract<AgentEvent, { type: 'message_update' }>;
      if (msgEvent.message?.role === 'assistant') {
        const content = msgEvent.message.content;
        const text = Array.isArray(content)
          ? extractTextContent(content as Array<{ type: string; text?: string }>)
          : String(content);

        this.streamManager.update(text);
      }
    }

    this.agentEventHandler.handle(event, currentContext);
  }

  private getContextWindowForSession(conversationId: string): number {
    try {
      return this.modelManager.getResolvedModelForSession(conversationId).contextWindow ?? 128000;
    } catch (err) {
      log.warn({ err, conversationId }, 'Failed to resolve session context window; using default');
      return 128000;
    }
  }

  private dispose(): void {
    if (this.signalDisposeHandler) {
      process.off('SIGINT', this.signalDisposeHandler);
      process.off('SIGTERM', this.signalDisposeHandler);
      this.signalDisposeHandler = undefined;
    }
    this.stopSessionTranscriptUpdates?.();
    this.stopSessionTranscriptUpdates = undefined;
    this.sessionStore.idleCompaction.dispose();
    this.sessionTracker.dispose();
    this.sessionState.disposeAll();
    this.agentManager.dispose();
  }
}
