import { deliverAutomationCompletion } from './automation-completion-delivery.js';
import { createPhoneSetupService } from './hono/routes/phone-setup.js';
import { BrowserSetupService } from '../browser/setup/service.js';
import { SelfConfigService, UnifiedSetupSceneService } from '../self-config/index.js';
import { weixinPrivateIdentity } from '../agent/mcp/weixin-setup-scope.js';
import { McpConversationSetup } from '../agent/mcp/conversation-setup.js';
import { withGatewayConfigWriteLock } from './hono/lib/config-write-lock.js';
import { SecretRequests } from '../secrets/index.js';
import type { ClarificationSubmission, SecretSubmissionPayload } from '@xopcai/gateway-contract';
import { PhoneStreamGateway } from '../phone/stream-gateway.js';
import { configureGatewayHttpProxy } from '../infra/http-proxy-env.js';
import { buildResultAgentContext } from '../agent/source-context/result-context.js';
import { workbookReferenceContext } from '../space/workbook-turn.js';
import { drainPersonalResultReads } from '../personal-agent/result-read-continuations.js';
import { stopPersonalResultPreparations } from '../personal-agent/result-reader.js';
import { PersonalProactivityService } from '../personal-agent/proactivity/service.js';
import { reconcilePersonalProactivityAutomation } from '../personal-agent/proactivity/automation.js';
import {
  collectSignalReadOnlyContext,
  LocalEnvironmentSignalProducer,
  MatterInvestigatorService,
  ProactiveHubService,
  reconcileProactivePulseAutomations,
  WebWatchSignalProducer,
} from '../proactive-hub/index.js';
import { RsiCapabilityService } from '../rsi/index.js';
import { onRsiQualityAlert } from '../rsi/telemetry.js';
import { flushTracing } from '../observability/runtime.js';
import { patchSessionMetadata } from '../storage/sqlite/session-repository.js';
import { getSessionMetadata } from '../storage/sqlite/session-repository.js';
import { resolveAgentMainConversationId } from '../routing/agent-session-key.js';
import { createBackgroundTask } from '../infra/background-task.js';
import { buildTaskAgentContext } from '../agent/source-context/task-context.js';
import { buildFileAgentContext } from '../agent/source-context/file-context.js';
import { buildSessionAgentContext } from '../agent/source-context/session-context.js';
import { buildBrowserTabAgentContext } from '../agent/source-context/browser-tab.js';
import { buildUserAssertionAgentContext } from '../agent/source-context/user-assertion-context.js';
import { RealtimeExtensionBrowserProvider } from '../browser/providers/realtime-extension.js';
import { getBrowserTabBindingById } from '../storage/sqlite/browser-tab-binding-repository.js';
import crypto from 'node:crypto';
import { WorkDiscoveryService } from '../work-discovery/service.js';

import { findSessionInput, findSessionInputByRunId, getSessionInputState, insertSessionInput, bumpSessionInputRevision, listActiveSessionInputExecutions } from '../storage/sqlite/session-input-repository.js';
import { ConnectionRecoveryService } from '../connectors/connection-recovery-service.js';

import { buildVoiceMemoryContext } from '../voice/realtime/memory-context.js';
import { buildVoicePersonaContext } from '../voice/realtime/persona-context.js';
import { buildVoiceUserContext } from '../voice/realtime/user-context.js';
import { projectForgottenHistoryMessages } from '../memory-learning/forgotten-history.js';
import { publishVoiceChatMessage } from '../voice/realtime/chat-publication.js';
import { buildVoiceHistory, voiceMemoryBudget, voicePersonaBudget } from '../voice/realtime/conversation-context.js';
import { buildSessionDisplayMessages } from '../session/session-context-for-llm.js';
import { getSessionConfig } from '../storage/sqlite/config-repository.js';
import { notifyUserContextChange } from '../user-context/changes.js';
import { resolveEffectiveAgentConfigForAgent, resolveEffectiveAgentProfileForSession } from '../config/agent-profile.js';
import { listAgentEntries, resolveDefaultAgentId, resolveAgentWorkspaceDir } from '../agent/agent-scope.js';
import { AgentService } from '../agent/service.js';
import {
  abortAllExternalTurns,
  cancelAllExternalRuntimeAuthFlows,
  revokeAllExternalSessionMcpGrants,
  setActiveExternalMcpGatewayPort,
} from '../agent/external/index.js';
import { getEmbeddedExecutionSession } from '../agent/embedded/execution-context.js';
import { bootstrapApplicationStateSync } from '../bootstrap/application-state.js';
import { ChannelManager } from '../channels/manager.js';
import type { ChannelConnectionIssue } from '../channels/channel-domain.js';
import {
  buildChannelCatalogForConfig,
  buildChannelCatalogFromSnapshot,
  getChannelSetupStatus,
} from '../channels/catalog/channel-catalog-service.js';
import { setPairingBroadcastSink } from '../channels/pairing/pairing-events.js';
import { MessageBus, MessageBusShutdownError } from '../infra/bus/index.js';
import { loadConfig, saveConfig as writeConfigToDisk } from '../config/index.js';
import { getWorkspacePath } from '../config/workspace-path-helpers.js';
import {
  AutomationService,
  type AutomationEvent,
  type AutomationEventEnvelope,
  type AutomationRun,
} from '../automations/index.js';
import {
  DiscussionLiveWorker,
  DiscussionOrganizer,
  DiscussionOrganizerWorker,
  DiscussionSealer,
  DiscussionService,
} from '../discussions/index.js';
import { buildNoteAgentContext, NotesService, NotesStore } from '../notes/index.js';
import { ExtensionLoader, areExtensionsGloballyDisabled, buildExtensionMetadataSnapshot } from '../extensions/index.js';
import type { ManifestRegistryEntry } from '../extensions/manifest-registry.js';
import type { ResolvedExtensionConfig } from '../extensions/types/index.js';
import { SessionIndex } from '../session/index.js';
import { EphemeralSideChatManager, SideChatPromotionService, SideChatRunService } from './side-chat/index.js';
import { onSessionTranscriptUpdate } from '../session/transcript-events.js';
import type { Config } from '../config/schema.js';
import { getAgentDefaultModelRef } from '../config/schema.js';
import { wireTunnelEventsToGateway } from '../tunnel/gateway-lifecycle.js';
import {
  stopTailscaleExposure,
} from './tailscale-lifecycle.js';
import { getExposureManager } from '../remote-access/exposure-manager.js';
import { sanitizeTunnelConfig } from '../tunnel/tunnel-config.js';
import { prepareAutomationAgentSession } from './automation-agent-session.js';
import { getGatewayFileSpaceService } from './file-space-service.js';
import { McpRunCallbackDispatcher } from '../mcp/run-callbacks.js';
import { resolveGatewayAuth, assertGatewayAuthConfigured, validateToken, extractToken, type ResolvedGatewayAuth } from './auth.js';
import { assertGatewayAuthNotKnownWeak } from './security/known-weak-secrets.js';
import { auditGatewayConfig } from './security/audit.js';
import { assertGatewayRuntimeConfig } from './runtime-config.js';
import { resolveEffectiveGatewayPort } from './host.js';
import { buckets, isGatewayStrictSecurityEnabled } from './rate-limit/index.js';
import { prewarmModelRegistry } from '../providers/index.js';
import { ModelCatalogSyncService } from '../providers/model-catalog-sync-service.js';
import { getXopcCloudCatalogCoordinator } from '../providers/xopc-cloud-catalog-coordinator.js';
import { collectMediaUrisFromMessages, deleteMediaUris } from '../media/session-references.js';
import { createLogger, getLogDir, getRuntimeLogStats } from '../utils/logger.js';
import { subscribeToLogs } from '../utils/logger/log-stream.js';
import {
  resolveConfigPath,
  resolveExtensionsDir,
  resolveStateDir,
} from '../config/paths.js';
import { join as joinGatewayPath } from 'node:path';
import { resolveReverseProxyPublicUrl } from './public-url.js';
import type { ClarificationStreamEvent } from './ephemeral-clarification-waiter.js';
import { registerClarificationChannelRuntime } from './clarify-runtime.js';
import { PACKAGE_VERSION } from '../package-version.js';
import { NotificationService } from '../notifications/service.js';
import { ProjectService, resolveProjectAgentId } from '../projects/index.js';
import { LocalAppService } from '../local-apps/index.js';
import { ChatPreviewService } from '../chat-previews/index.js';
import {
  TaskRepository,
  TaskApplicationService,
} from '../tasks/index.js';
import { DomainOutboxDispatcher } from '../infra/domain-outbox-dispatcher.js';
import { TaskConversationRepository } from '../tasks/task-conversation-repository.js';
import { TaskAllocationDispatcher } from '../tasks/task-allocation-service.js';
import { assertTaskExecutorReady } from '../tasks/task-execution-capabilities.js';
import { getTaskHandoff, assertTaskHandoffAccess } from '../tasks/task-handoff.js';
import { TaskAllocationRepository } from '../tasks/task-allocation-repository.js';

import { TaskRunDispatcher } from '../tasks/task-run-dispatcher.js';
import { onTaskResultQueued } from '../tasks/task-result-delivery-repository.js';
import { SpaceWorker } from '../space/worker.js';
import { TaskResultDeliveryService } from '../tasks/task-result-delivery-service.js';
import { TaskRunRepository } from '../tasks/task-run-repository.js';
import { MusicGenerationWorker } from '../music-generation/worker.js';
import { ImageGenerationWorker } from '../image-generation/worker.js';
import { VideoGenerationWorker } from '../video-generation/worker.js';
import { TaskSignalService } from '../tasks/task-signal-service.js';

import { evictAllEmbeddedSessionRunners, drainEmbeddedSessionRunnerShutdowns } from '../agent/embedded/session-runner.js';
import { getDefaultAgentId } from '../routing/resolve-route.js';
import { resolveConversationId, sanitizeSegment } from '../routing/session-key.js';
import { scheduleGatewayUpdateCheck } from '../infra/update-startup.js';
import { resolveChannelConnectDeferSet } from './resolve-channel-connect-defer.js';
import { restartGatewayProcessWithFreshPid } from './respawn.js';
import { GatewaySessionsApi } from './service/sessions-api.js';
import { GatewayMarketplaceService } from './service/marketplace-service.js';
import { GatewayConfigCoordinator } from './service/config-coordinator.js';
import { GatewayAgentRunner } from './service/agent-runner.js';
import { SessionPreparationWorker } from './service/session-preparation-worker.js';
import { isBrowserSessionActive } from '../storage/sqlite/browser-session-repository.js';
import { RealtimeRuntime } from '../realtime/runtime.js';
import { BrowserPreviewRuntime, type BrowserPreviewTarget } from '../realtime/browser-preview.js';
import { ManagedBrowserLiveRuntime } from '../browser/managed-live-runtime.js';
import type { BrowserRuntime } from '../browser/runtime/browser-runtime.js';
import type { ManagedBrowserLiveHandle } from '../browser/drivers/browser-driver.js';
import { VoiceRealtimeRuntime } from '../voice/realtime/runtime.js';
import { DurableVoiceAgentBroker } from '../voice/realtime/agentBroker.js';
import { reconcileMemoryMaintenanceAutomations } from './memory-maintenance-automation-reconciler.js';
import { reconcileHomeIntelligenceAutomation } from './home-intelligence-automation-reconciler.js';
import { runMemoryMaintenance } from '../memory-maintenance/index.js';
import type { AutomationAction } from '../automations/domain/types.js';
import type {
  GatewayChannelStartupPhase1Metrics,
  GatewayChannelStartupPhase2Metrics,
  GatewayServiceConfig,
} from './service/types.js';
import {
  GatewayReadiness,
  type GatewayReadinessSnapshot,
} from './startup-readiness.js';
import { createGatewayStartupTrace, type GatewayStartupTrace } from './startup-trace.js';
import { closeXopcDatabase } from '../storage/sqlite/index.js';
import { ImportRepository } from '../storage/sqlite/import-repository.js';
import { ImportSelectionRepository } from '../storage/sqlite/import-selection-repository.js';
import { startConnectorSupervisor, type ConnectorSupervisor } from '../connectors/supervisor.js';
import {
  startConnectorLearningCoordinator,
  type ConnectorLearningCoordinator,
} from '../connectors/learning-coordinator.js';
import { synthesizeConnectedSources } from '../connectors/cross-source-synthesis.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { TaskCollaborationDelivery } from '../tasks/task-collaboration-delivery.js';
import { TaskMainUpdateDelivery } from '../tasks/task-main-update-delivery.js';
import { allowsPersonalTaskNotification, personalReplyNotification, personalRunDelegated } from '../personal-agent/notifications.js';
import { getPersonalAgent, getPersonalAgentByConversation, resolvePersonalOwnerId } from '../personal-agent/repository.js';
import { PersonalReplyComposer } from '../personal-agent/reply-composer.js';
import { enqueueTaskDelayNotices } from '../tasks/task-delay-notice.js';
import { TaskMainUpdateDecisionService } from '../tasks/task-main-update-decision-service.js';
import { selectTaskMainUpdateAttempt, submitAndConfirmTaskMainUpdate } from '../tasks/task-main-update-input.js';
import { TaskMainUpdateExhaustedError } from '../tasks/task-main-update-retry.js';
import { prepareAppContext, checkAppContextAccess } from './service/app-context-access.js';
import type { GatewayPrincipal } from './security/gateway-principal.js';
import { ManagedComposioEventPoller } from '../connectors/composio-managed-events.js';
import {
  applyAutomaticVoiceLanguage,
  inferProductLanguageFromEnvironment,
  initializeVoiceDefaults,
  type ProductLanguage,
} from '../voice/language-profile.js';
import {
  startConnectedKnowledgeCoordinator,
  type ConnectedKnowledgeCoordinator,
} from '../knowledge/index.js';
import {
  EndpointToolRuntime,
  LocalGatewayArtifactBroker,
  type ArtifactBroker,
} from '../endpoint-tools/index.js';
import { HomeIntelligenceHost } from '../home-intelligence/host.js';
import { resolveUserContextSessionAccess } from '../user-context/access-policy.js';
import { HomeAdviceGenerator } from '../home-intelligence/generator.js';
import { HomeSnapshotBuilder } from '../home-intelligence/snapshot.js';
import { HomeCapabilityPreflightService } from '../home-intelligence/capability-preflight.js';
import { listKnowledgeItems } from '../knowledge-memory/index.js';
import { resolveKnowledgeReadPolicy } from '../user-context/config.js';
import { listSessionMetadata } from '../storage/sqlite/session-repository.js';
import {
  AI_USAGE_RETENTION_MS,
  markStaleAiUsageEventsUnknown,
  pruneAiUsageEvents,
} from '../storage/sqlite/ai-usage-repository.js';

export type {
  GatewayChannelStartupPhase1Metrics,
  GatewayChannelStartupPhase2Metrics,
  GatewayServiceConfig,
} from './service/types.js';

const log = createLogger('Gateway:Service');

export class GatewayService {
  private bus: MessageBus;
  private config: Config;
  private configPath: string;
  private _agentService: AgentService | null = null;
  private channelManager: ChannelManager;
  private automationService: AutomationService;
  private notesService: NotesService;
  private extensionLoader: ExtensionLoader | null = null;
  private extensionMetadataSnapshot: import('../extensions/extension-metadata-snapshot.js').ExtensionMetadataSnapshot | null = null;
  private homeIntelligenceHost: HomeIntelligenceHost | null = null;
  private sessionIndex: SessionIndex;
  private running = false;
  private stopping = false;
  private channelsStatusTimer: ReturnType<typeof setTimeout> | null = null;
  private startTime = Date.now();
  private workspacePath: string;
  private readonly configCoordinator: GatewayConfigCoordinator;
  private readonly modelCatalogSync = new ModelCatalogSyncService({
    onUpdated: (modelCount) => this.emit('model-catalog.updated', { modelCount }),
    getConfig: () => this.config,
  });

  // Authentication
  private auth: ResolvedGatewayAuth;

  readonly artifactBroker: ArtifactBroker = new LocalGatewayArtifactBroker({
    rootDir: joinGatewayPath(resolveStateDir(), 'endpoint-artifacts'),
    resolveBaseUrl: () =>
      resolveReverseProxyPublicUrl(this.config)
      ?? `http://127.0.0.1:${resolveEffectiveGatewayPort(this.config)}`,
  });
  readonly endpointTools = new EndpointToolRuntime({ artifactBroker: this.artifactBroker });
  readonly secretRequests = new SecretRequests();
  private isRealtimePrincipalActive = (principalId: string): boolean => {
    if (!principalId.startsWith('browser:')) return true;
    try { return isBrowserSessionActive(principalId.slice('browser:'.length), this.auth); } catch { return false; }
  };
  private readonly managedBrowserRuntimes = new Map<string, BrowserRuntime>();
  readonly browserPreviews = new BrowserPreviewRuntime(conversationId => this.agentRunner?.getActiveRunId(conversationId));
  readonly managedBrowserLive = new ManagedBrowserLiveRuntime({
    isRunActive: conversationId => Boolean(this.agentRunner?.getActiveRunId(conversationId)),
    waitForIdle: conversationId => this.managedBrowserRuntimes.get(conversationId)?.waitForIdle(conversationId) ?? Promise.resolve(),
    pinSession: conversationId => this.managedBrowserRuntimes.get(conversationId)?.pinSession(conversationId),
    unpinSession: conversationId => this.managedBrowserRuntimes.get(conversationId)?.unpinSession(conversationId),
    setHumanControlled: (conversationId, active) => this.managedBrowserRuntimes.get(conversationId)?.setHumanControlled(conversationId, active),
    resumeBrowserAssistance: (conversationId, waitId) => this.resumeBrowserAssistance(conversationId, waitId),
  });
  readonly realtime = new RealtimeRuntime(this.endpointTools, this.isRealtimePrincipalActive, this.browserPreviews);
  readonly phoneStreams = new PhoneStreamGateway(this.isRealtimePrincipalActive);
  readonly voiceRealtime = new VoiceRealtimeRuntime({
    publishConversationContent: async (conversationId, transcriptId, publication) => {
      await publishVoiceChatMessage(this.sessionIndex.getStore(), conversationId, transcriptId, publication);
      this.emit('session.transcript_updated', { key: conversationId });
    },
    isPrincipalActive: this.isRealtimePrincipalActive,
    getConversationContext: async (conversationId, expectedTranscriptId, baseInstructions, actions = false) => {
      const before = await this.sessionIndex.getSessionMetadata(conversationId);
      if (before?.transcriptId !== expectedTranscriptId) throw new Error('Conversation changed before voice connection');
      const loadedMessages = await this.sessionIndex.loadMessages(conversationId);
      const after = await this.sessionIndex.getSessionMetadata(conversationId);
      if (after?.transcriptId !== expectedTranscriptId) throw new Error('Conversation changed while loading voice context');
      const profile = resolveEffectiveAgentProfileForSession(conversationId);
      const workspaceId = getSessionConfig(conversationId)?.workingDirectoryOverride ?? profile.resolvedWorkspacePath;
      // No new utterance exists at call setup; a sentinel prevents treating an old user row as the current turn.
      const sentinel = { role: 'user' as const, content: '', timestamp: Date.now() };
      const messages = projectForgottenHistoryMessages([...loadedMessages, sentinel], { conversationId,
        agentId: profile.agentId, workspaceId, projectId: after?.projectId }).filter(message => message !== sentinel);
      const user = buildVoiceUserContext({ getConfig: () => this.config, conversationId, history: messages });
      const persona = buildVoicePersonaContext({
        getConfig: () => this.config,
        conversationId,
        maxChars: voicePersonaBudget(baseInstructions, undefined, actions, user),
      });
      const context = {
        actions,
        user,
        identity: persona.block,
        history: messages,
        sharedChat: buildVoiceHistory(buildSessionDisplayMessages(await this.sessionIndex.getStore().loadTranscriptRows(conversationId)), 2_400),
        isCurrent: () => persona.isCurrent() && user?.isCurrent() !== false,
      };
      const memory = buildVoiceMemoryContext({
        getConfig: () => this.config, conversationId,
        workspaceId,
        projectId: after?.projectId, history: messages,
        maxChars: voiceMemoryBudget(baseInstructions, context),
      });
      return { ...context, ...(memory ? { memory } : {}) };
    },
    getSessionIdentity: async (conversationId) => (await this.sessionIndex.getSessionMetadata(conversationId))?.transcriptId,
    recordOmniTranscript: async (conversationId, callId, entry, expectedTranscriptId) => {
      await this.sessionIndex.appendTranscriptCustomMessageEntry(conversationId, {
        expectedTranscriptId,
        customType: 'voice_omni_transcript',
        content: entry.text,
        display: false,
        details: { callId, itemId: entry.itemId, role: entry.role, interrupted: entry.interrupted, engine: 'omni' },
      });
      this.emit('session.transcript_updated', { key: conversationId });
    },
    onConversationInput: conversationId => {
      bumpSessionInputRevision(getSqliteDatabase(), conversationId);
    },
    getConfig: () => this.config,
    sessionExists: async (conversationId) => Boolean(await this.sessionIndex.getSessionMetadata(conversationId)),
    sessionBusy: (conversationId) => Boolean(this.agentRunner.getActiveRunId(conversationId)) || this.agentRunner.inputs.snapshot(conversationId).inputs.some((input) => input.status === 'queued'),
    recordInterruption: (entry) => this.sessionIndex.appendTranscriptContextEntry(entry.conversationId, {
      text: 'Voice response was interrupted before playback completed.',
      data: {
        type: 'voice_response_interrupted',
        responseId: entry.responseId,
        reason: entry.reason,
        generatedCharacters: entry.generatedCharacters,
        interruptedDuring: entry.interruptedDuring,
      },
    }),
    agentBroker: new DurableVoiceAgentBroker({
      submit: (input) => this.agentRunner.submitSessionInput(input),
      find: findSessionInput,
      snapshot: (conversationId) => this.agentRunner.inputs.snapshot(conversationId),
      runTopic: (conversationId, runId) => {
        const origin = findSessionInputByRunId(conversationId, runId)?.origin;
        return `${origin?.type === 'channel' && origin.channel === 'voice' ? 'voice-run' : 'run'}:${runId}`;
      },
      currentSequence: (topic) => this.realtime.broker.currentSequence(topic),
      subscribe: (topic, afterSeq, listener) => this.realtime.broker.subscribe(topic, afterSeq, listener),
      cancelRun: async (runId) => (await this.agentRunner.abortAgentRun(runId)).aborted,
    }),
  });

  getConfig(): Config {
    return this.config;
  }

  private _mcpSetup?: McpConversationSetup;
  get mcpSetup(): McpConversationSetup {
    return this._mcpSetup ??= new McpConversationSetup({
      readConfig: () => this.currentConfig,
      changed: conversationId => this.emit('session.mcp-setup.changed', { conversationId }),
      deliver: (destination, text, setupId) => this.channelManager.send({ channel: 'weixin', chat_id: destination.peerId,
        content: text, type: 'message', metadata: { accountId: destination.accountId, mcpSetupId: setupId, strictWeixinIdentity: true } }, { skipPersist: true, requireDelivery: true }),
      saveConfig: (next, expected) => this.saveConfig(next, expected),
      withConfigLock: operation => withGatewayConfigWriteLock(this, operation),
      resume: async goal => (await this.agentRunner.submitSessionInput({
        conversationId: goal.conversationId, expectedTranscriptId: goal.transcriptId,
        clientMessageId: `mcp-setup:${goal.id}`, delivery: 'next', origin: { type: 'system', source: 'internal' },
        content: `MCP configuration is saved. This is the automatic continuation, not the setup turn. Use tool_search with the exact query mcp__${goal.serverId.replace(/-/g, '_')} to discover this server’s native tools, then complete the original user objective. A natural-language tool search may miss the service; retry with this exact namespace before reporting unavailable tools. For a connection-only request, briefly report the verified connection and its capabilities without reading account data or running business tools. For a task request, finish the original task and report the verified result. A connection check is not a business result. Do not repeat configuration, request secrets, or treat this status as extra write permission. Setup data: ${JSON.stringify({ serverId: goal.serverId, originalObjective: goal.purpose, objective: goal.objective })}`,
      })).ok,
    });
  }

  getModelCatalogSync(): ModelCatalogSyncService {
    return this.modelCatalogSync;
  }

  private _phoneSetup?: import('../phone/setup/service.js').PhoneSetupService;
  get phoneSetup() { return this._phoneSetup ??= createPhoneSetupService(this); }

  private _selfConfig?: import('../self-config/service.js').SelfConfigService;
  get selfConfig(): import('../self-config/service.js').SelfConfigService {
    if (!this._selfConfig) {
      // Lazy-construct using already-resolved config/saveConfig/event emitters.
      this._selfConfig = new SelfConfigService({
        getConfig: () => this.currentConfig,
        saveConfig: (next, expected) => this.saveConfig(next, expected),
        getWorkspace: () => this.workspacePath,
        onAgentCatalogMutate: () => this.refreshAgentCatalog(),
        evictSessionAgent: (conversationId) => this._agentService?.evictSessionAgent(conversationId),
        emitEvent: (event, payload) => this.emit(event, payload),
      });
    }
    return this._selfConfig;
  }

  private _setupScenes?: import('../self-config/setup-engine.js').UnifiedSetupSceneService;
  get setupScenes(): import('../self-config/setup-engine.js').UnifiedSetupSceneService {
    return this._setupScenes ??= new UnifiedSetupSceneService({
      getConfig: () => this.currentConfig,
      saveConfig: (next, expected) => this.saveConfig(next, expected),
      emitEvent: (event, payload) => this.emit(event, payload),
    });
  }

  private _browserSetup?: BrowserSetupService;
  get browserSetup(): BrowserSetupService {
    return this._browserSetup ??= new BrowserSetupService({
      verificationOrigin: () => `http://127.0.0.1:${this.getEffectiveListenPort()}`,
      getConfig: () => this.currentConfig,
      saveConfig: (next, expected) => this.saveConfig(next, expected),
      endpoints: this.endpointTools,
      canSwitchDriver: conversationId => !this._agentService?.hasBrowserSessions()
        && !this.agentRunner.listActiveRuns().some(run => run.conversationId !== conversationId),
      policyRevision: agentId => {
        const effective = resolveEffectiveAgentConfigForAgent(agentId).config;
        return crypto.createHash('sha256').update(JSON.stringify({ policy: effective.tools.browser_use, allowlist: effective.toolAllowlist })).digest('hex');
      },
      canUseBrowser: agentId => {
        const effective = resolveEffectiveAgentConfigForAgent(agentId).config;
        return effective.tools.browser_use?.mode !== 'deny' && (!effective.toolAllowlist || effective.toolAllowlist.includes('browser_use'));
      },
      release: async (endpointId, sessionId) => (await new RealtimeExtensionBrowserProvider(this.endpointTools).send({ action: 'close', sessionId, target: { kind: 'endpoint', endpointId } })).result,
      doctor: async () => (await import('../browser/providers/browser-ext-install.js')).browserExtDoctor(),
      prepare: async () => {
        const installer = await import('../browser/providers/browser-ext-install.js');
        const files = await installer.ensureBrowserExtensionArtifacts();
        const nativeHost = await installer.installBrowserNativeMessagingHost({ configPath: this.getHealth().configPath });
        return { files, nativeHost };
      },
      open: async action => (await import('../browser/providers/browser-ext-install.js')).openBrowserExtensionInstallUi({ action }),
    });
  }

  private stopGatewayUpdateCheck: (() => void) | null = null;

  /** When set (e.g. by `GatewayServer`), `triggerGatewayProcessRestart` can stop HTTP then exit. */
  private gatewayShutdownForRestart: (() => Promise<void>) | null = null;

  /** Snapshot for phase-2 metrics / logs (ids deferred at phase-1 `start()`). */
  private lastDeferredChannelConnectIds: string[] = [];
  private lastChannelConnectDeferMode: 'auto' | 'off' | 'explicit' = 'auto';
  private lastChannelConnectDeferSource: 'off' | 'explicit' | 'meta' = 'off';

  private readonly readiness = new GatewayReadiness();
  private startupTrace: GatewayStartupTrace | null = null;
  private taskAllocationDispatcher: TaskAllocationDispatcher | null = null;
  private mcpRunCallbacks: McpRunCallbackDispatcher | null = null;
  private taskRunDispatcher: TaskRunDispatcher | null = null;
  private taskRunDispatchTimer: ReturnType<typeof setInterval> | null = null;
  private managedComposioEventPoller?: ManagedComposioEventPoller;
  private notificationService: NotificationService | null = null;
  private connectorSupervisor: ConnectorSupervisor | null = null;
  private connectorLearningCoordinator: ConnectorLearningCoordinator | null = null;
  private connectedKnowledgeCoordinator: ConnectedKnowledgeCoordinator | null = null;
  private stopSessionTranscriptAutomationEvents: (() => void) | null = null;
  private stopRsiQualityAlerts?: () => void;
  private stopTaskResultQueued: (() => void) | null = null;
  private stopRealtimeLogBridge: (() => void) | null = null;

  /**
   * Webchat agent invocation surface (`runAgent`, `abortAgentRun`, `steer*`,
   * clarification dispatch). Owns the
   * `activeWebchatRunBySession` + `runAbortControllers` maps.
   */
  readonly agentRunner: GatewayAgentRunner;
  readonly sessionPreparations = new SessionPreparationWorker(this);

  /** Process-local, non-persistent side conversations forked from durable sessions. */
  readonly sideChats: EphemeralSideChatManager;
  readonly sideChatRuns: SideChatRunService;
  readonly sideChatPromotions: SideChatPromotionService;

  /**
   * Session CRUD / search / compaction / tag-archive-pin / stats — the gateway
   * REST surface for sessions. Routes should depend on this narrow service
   * rather than the full GatewayService composition root.
   */
  readonly sessions: GatewaySessionsApi;

  /**
   * Skills + extensions marketplace surface (browse / install / uninstall) plus
   * local-only managed-skill ops. Routes depend on this narrow service.
   */
  readonly marketplace: GatewayMarketplaceService;

  /** First-class project grouping surface. */
  readonly projects: ProjectService;
  private _workDiscovery: WorkDiscoveryService | undefined;

  get workDiscovery(): WorkDiscoveryService {
    return this._workDiscovery ??= new WorkDiscoveryService({
      projects: this.projects,
      sessions: this.sessionIndex,
      getConfig: () => this.config,
      emit: (type, payload) => this.emit(type, payload),
    });
  }
  readonly discussions: DiscussionService;
  readonly discussionWorker: DiscussionOrganizerWorker;
  readonly discussionLiveWorker: DiscussionLiveWorker;
  readonly discussionSealer: DiscussionSealer;

  /** Local user-created apps, their coder projects, previews, and installs. */
  readonly localApps: LocalAppService;
  /** Immutable, conversation-scoped UI previews that do not create projects. */
  readonly chatPreviews: ChatPreviewService;

  constructor(private serviceConfig: GatewayServiceConfig = {}) {
    this.bus = new MessageBus();
    this.configPath = serviceConfig.configPath || resolveConfigPath();
    bootstrapApplicationStateSync();
    const now = Date.now();
    markStaleAiUsageEventsUnknown(now - 6 * 60 * 60 * 1000, now);
    pruneAiUsageEvents(now - AI_USAGE_RETENTION_MS);
    this.config = loadConfig(this.configPath);
    this.endpointTools.setProvidersEnabled(this.config.gateway?.deviceProvidersEnabled !== false);
    configureGatewayHttpProxy(this.config.gateway.outboundProxy);
    let bootstrapConfigChanged = initializeVoiceDefaults(
      this.config,
      inferProductLanguageFromEnvironment(),
    );
    if (sanitizeTunnelConfig(this.config)) {
      bootstrapConfigChanged = true;
    }
    if (bootstrapConfigChanged) {
      void writeConfigToDisk(this.config, this.configPath).catch((err) => {
        const em = err instanceof Error ? err.message : String(err);
        log.warn({ err, phase: 'bootstrap_config_init', errorMessage: em }, `Bootstrap config persist failed: ${em}`);
      });
    }

    // Initialize authentication
    this.auth = resolveGatewayAuth({
      authConfig: this.config.gateway?.auth,
    });

    // Validate auth configuration
    assertGatewayAuthConfigured(this.auth);

    // Reject known weak / placeholder credentials at startup
    assertGatewayAuthNotKnownWeak(this.auth);

    const gatewayPort = this.getEffectiveListenPort();
    const runtimeConfig = assertGatewayRuntimeConfig({
      cfg: this.config,
      auth: this.auth,
      bindOverride: serviceConfig.listenBind,
      port: gatewayPort,
    });

    // Security audit: non-blocking warnings for remaining risk signals
    auditGatewayConfig({
      auth: this.auth,
      bindHost: runtimeConfig.bindHost,
      corsOrigins: runtimeConfig.corsOrigins,
      rateLimitEnabled: runtimeConfig.rateLimitEnabled,
      tlsEnabled: runtimeConfig.tlsEnabled,
      trustedProxies: this.config.gateway?.trustedProxies,
      allowRealIpFallback: this.config.gateway?.allowRealIpFallback === true,
      dangerouslyAllowHostHeaderOriginFallback: runtimeConfig.dangerouslyAllowHostHeaderOriginFallback,
      strictSecurityEnabled: isGatewayStrictSecurityEnabled(this.config),
      rateLimitConfigured: this.config.gateway?.auth?.rateLimit !== undefined,
    });

    // Log token info (not the token itself)
    if (this.auth.mode === 'token') {
      const tokenPreview = this.auth.token ? `${this.auth.token.slice(0, 4)}***` : 'none';
      log.info({ mode: this.auth.mode, token: tokenPreview }, 'Authentication configured');
    } else if (this.auth.mode === 'trusted-proxy') {
      log.info(
        {
          mode: this.auth.mode,
          userHeader: this.auth.trustedProxy?.userHeader,
          trustedProxyCount: this.config.gateway?.trustedProxies?.length ?? 0,
        },
        'Trusted-proxy authentication configured',
      );
    } else {
      log.info({ mode: this.auth.mode }, 'Authentication configured');
    }

    // Initialize channel manager
    this.channelManager = new ChannelManager(this.config, this.bus);
    this.channelManager.setStatusChangeListener(() => this.scheduleChannelsStatusBroadcast());

    // Initialize extension loader (manifest snapshot only — code load in start()).
    this.workspacePath = getWorkspacePath(this.config) || './workspace';
    this.initializeExtensionLoader();

    // Session index + files shared with AgentService for chat transcript and Task execution context.
    this.sessionIndex = new SessionIndex({
      config: this.config,
    });

    this.automationService = new AutomationService();

    this.notesService = new NotesService(new NotesStore());

    this.projects = new ProjectService();
    const emitDiscussion = (capture: import('../discussions/index.js').DiscussionCapture) => {
      this.emit('discussion.updated', capture);
    };
    this.discussions = new DiscussionService(
      this.notesService,
      this.projects,
      (type, payload) => {
        this.emit(type, payload);
      },
    );
    this.discussionWorker = new DiscussionOrganizerWorker(
      new DiscussionOrganizer({
        notes: this.notesService,
        projects: this.projects,
        getConfig: () => this.config,
        onUpdated: emitDiscussion,
        onCompleted: (capture, organization) => {
          const payload = {
            discussionId: capture.id,
            noteId: capture.noteId,
            projectId: capture.projectId,
            completedAt: capture.completedAt,
            actionCount: organization.actionItems.length,
            unownedActionCount: organization.actionItems.filter((item) => !item.owner).length,
            undatedActionCount: organization.actionItems.filter((item) => !item.dueDate).length,
            riskCount: organization.risks.length,
            openQuestionCount: organization.openQuestions.length,
          };
          this.emit('discussion.completed', payload);
          this.ingestAutomationEvent({
            id: `discussion:${capture.id}:completed:${capture.completedAt}`,
            type: 'discussion.completed',
            source: 'discussions',
            subject: { kind: 'discussion', id: capture.id },
            dedupeKey: `${capture.id}:${capture.completedAt}`,
            trust: 'system',
            payload,
            occurredAtMs: capture.completedAt,
          });
        },
      }),
      emitDiscussion,
    );
    this.discussionLiveWorker = new DiscussionLiveWorker({
      notes: this.notesService,
      projects: this.projects,
      getConfig: () => this.config,
      onDiscussionUpdated: emitDiscussion,
      onTranscriptUpdated: (segment) => {
        const capture = this.discussions.get(segment.discussionId);
        const transcript = this.discussions.transcript(segment.discussionId);
        void capture.then((detail) => {
          if (!detail || !transcript) return;
          this.emit('discussion.segment.updated', {
            discussionId: segment.discussionId,
            noteId: detail.discussion.noteId,
            transcriptRevision: transcript.revision,
            segment,
            text: transcript.text,
            stats: transcript.stats,
          });
        });
      },
    });
    this.discussionSealer = new DiscussionSealer({
      processRecordingJob: () => this.discussions.processRecordingJob(),
      notes: this.notesService,
      getConfig: () => this.config,
      onUpdated: emitDiscussion,
    });

    this.localApps = new LocalAppService({
      projects: this.projects,
      workspaceRoot: this.workspacePath,
      getConfig: () => this.config,
      saveConfig: (cfg) => this.saveConfig(cfg),
      getExtensionLoader: () => this.extensionLoader,
      emit: (type, payload) => this.emit(type, payload),
    });
    this.chatPreviews = new ChatPreviewService({ localApps: this.localApps });

    this.agentRunner = new GatewayAgentRunner({
      secretRequests: this.secretRequests,
      canResumeDeviceInteraction: (conversationId, checkpoint) => this.endpointTools.canResumeDeviceInteraction(conversationId, checkpoint),
      afterConnectionResume: (input, status) => this.mcpSetup.completeContinuation(input, status === 'ok'
        ? this.agentService.getLastAssistantPlainText(input.conversationId)
        : '连接已保存，但后续读取未完成。请在原微信私聊查看状态或重试；尚未验证业务结果。'),
      continueConnection: (wait, idempotencyKey) => this.connectionRecovery.continueObjective(wait, idempotencyKey),
      cancelConnection: wait => this.connectionRecovery.cancelObjective(wait),
      validateConnectionResume: async input => {
        if (!this.mcpSetup.permitsContinuation(input)) return false;
        for (const source of input.contextSnapshots ?? []) {
          if (source.kind === 'app_context') {
            await checkAppContextAccess(source, await this.appContextDispatcher(), this.auth);
          }
        }
        return this.connectionRecovery.preflight(input);
      },
      bus: this.bus,
      sessionIndex: this.sessionIndex,
      getAgentService: () => this.ensureAgentService(),
      getChannelManager: () => this.channelManager,
      getConfig: () => this.config,
      resolveTurnContext: async (ref, conversationId) => {
        if (ref.kind === 'workbook') return workbookReferenceContext(ref.sourceId, ref.expectedVersion);
        if (ref.kind === 'result') return buildResultAgentContext(conversationId, ref.sourceId, ref.expectedVersion);
        if (ref.kind === 'task') return buildTaskAgentContext(new TaskRepository().get(ref.sourceId), ref.expectedVersion);
        if (ref.kind === 'user_assertion') {
          const metadata = await this.sessionIndex.getSessionMetadata(conversationId);
          return buildUserAssertionAgentContext(ref.sourceId, ref.expectedVersion, metadata?.agentId);
        }
        if (ref.kind === 'file') {
          const files = getGatewayFileSpaceService(this);
          const space = await files.forContext('session', conversationId).catch(() => null);
          if (!space) return null;
          return buildFileAgentContext(
            files,
            ref.sourceId,
            ref.expectedVersion,
            space.id,
          );
        }
        if (ref.kind === 'session') {
          const [metadata, messages] = await Promise.all([
            this.sessionIndex.getSessionMetadata(ref.sourceId),
            this.sessionIndex.getStore().loadMessages(ref.sourceId),
          ]);
          return buildSessionAgentContext(metadata, messages, ref.expectedVersion);
        }

        if (ref.kind === 'browser_tab') {
          const binding = getBrowserTabBindingById(ref.sourceId);
          if (!binding
            || binding.conversationId !== conversationId
            || (ref.expectedVersion && ref.expectedVersion !== binding.documentId)) return null;
          const wire = await new RealtimeExtensionBrowserProvider(this.endpointTools).send({
            action: 'observe',
            sessionId: `context:${binding.conversationId}`,
            target: { kind: 'attached_tab', bindingId: binding.id },
            visual: 'never',
          }).catch(() => null);
          if (!wire?.result.ok || !wire.result.receipt.observation) return null;
          return buildBrowserTabAgentContext(ref.sourceId, wire.result.receipt.observation, ref.expectedVersion);
        }
        const note = await this.notesService.getNote(ref.sourceId);
        if (!note || note.status === 'trashed') return null;
        if (ref.expectedVersion && ref.expectedVersion !== String(note.updatedAt)) return null;
        const context = await buildNoteAgentContext({
          note,
          notesService: this.notesService,
          meeting: await this.discussions.getByNoteId(note.id),
          config: this.config,
        });
        const { images: _images, ...snapshot } = context;
        return snapshot;
      },
      emit: (type, payload) => this.emit(type, payload),
      publishRealtime: (topic, event, data, audience) => {
        this.realtime.broker.publish(topic, event, data, undefined, audience);
      },
      completeRealtimeTopic: (topic) => this.realtime.completeTopic(topic),
    });

    let sideChatRuns: SideChatRunService | undefined;
    this.sideChats = new EphemeralSideChatManager({
      getParentMetadata: (conversationId) => this.sessionIndex.getSessionMetadata(conversationId),
      getParentConfig: async (conversationId) => getSessionConfig(conversationId),
      loadParentMessages: (conversationId) => this.sessionIndex.getStore().load(conversationId),
      getDefaultModelRef: (conversationId) => this.ensureAgentService().getModelForSession(conversationId),
      getDefaultThinkingLevel: (conversationId) => this.ensureAgentService().getThinkingLevelForSession(conversationId),
      getWorkspacePath: (metadata) => metadata.cwd || this.currentWorkspacePath,
      onBeforeDispose: async (sideChatId, clientInstanceId, messages) => {
        await sideChatRuns?.cancelRun(sideChatId, clientInstanceId);
        await deleteMediaUris(collectMediaUrisFromMessages(messages));
      },
      onExpired: (sideChatId, clientInstanceId, reason) => {
        const topic = `side-chat:${clientInstanceId}:${sideChatId}`;
        this.realtime.broker.publish(topic, 'expired', { reason });
        this.realtime.completeTopic(topic);
      },
    });
    this.sideChatRuns = sideChatRuns = new SideChatRunService({
      manager: this.sideChats,
      getAgentService: () => this.ensureAgentService(),
      agentRunner: this.agentRunner,
      publishRealtime: (topic, event, data) => this.realtime.broker.publish(topic, event, data),
      completeRealtimeTopic: (topic) => this.realtime.completeTopic(topic),
    });
    this.sideChatPromotions = new SideChatPromotionService({
      manager: this.sideChats,
      sessionIndex: this.sessionIndex,
      getAgentService: () => this.ensureAgentService(),
    });

    this.sessions = new GatewaySessionsApi({
      sessionIndex: this.sessionIndex,
      getAgentService: () => this.ensureAgentService(),
      getActiveWebchatRunId: (sk) => this.agentRunner.getActiveRunId(sk),
      listActiveWebchatRuns: () => this.agentRunner.listActiveRuns(),
      listActiveExecutions: () => this.agentRunner.listActiveExecutions(),
    });

    this.marketplace = new GatewayMarketplaceService({
      getConfig: () => this.config,
      getAgentService: () => this.ensureAgentService(),
      getExtensionLoader: () => this.extensionLoader,
      getChannelManager: () => this.channelManager,
      getWorkspacePath: () => this.currentWorkspacePath,
      saveConfig: (cfg) => this.saveConfig(cfg),
      emit: (type, payload) => this.emit(type, payload),
    });

    this.configCoordinator = new GatewayConfigCoordinator({
      configPath: this.configPath,
      bus: this.bus,
      enableHotReload: this.serviceConfig.enableHotReload !== false,
      getConfig: () => this.config,
      setConfig: (next) => {
        this.config = next;
        this.endpointTools.setProvidersEnabled(next.gateway?.deviceProvidersEnabled !== false);
        this._mcpSetup?.reconcileWeixinScopes();
      },
      getAgentService: () => this.ensureAgentService(),
      getChannelManager: () => this.channelManager,
      getExtensionLoader: () => this.extensionLoader,
      reconcileMemoryMaintenanceAutomations: () => this.reconcileMemoryMaintenanceAutomations(),
      getChannelsStatus: () => this.getChannelsStatus(),
      emit: (type, payload) => this.emit(type, payload),
    });
  }

  /** Lazy AgentService — constructed on first use or during `start()`. */
  get agentService(): AgentService {
    return this.ensureAgentService();
  }

  refreshActionTrustPolicy(): void {
    this._agentService?.refreshActionTrustPolicy();
  }

  refreshUserProfileContext(): void {
    this._agentService?.refreshUserProfileContext();
  }

  /** Refresh long-lived runtime caches after an Agent catalog mutation. */
  refreshAgentCatalog(): void {
    revokeAllExternalSessionMcpGrants();
    this._agentService?.applyRuntimeConfiguration(this.config);
    void this.reconcileMemoryMaintenanceAutomations().catch((error) => {
      const errorMessage = error instanceof Error ? error.message : String(error);
      log.warn({ err: error, errorMessage }, `Agent catalog refresh failed: ${errorMessage}`);
    });
    this.emit('agent.catalog', {});
  }

  private ensureAgentService(): AgentService {
    if (this._agentService) {
      return this._agentService;
    }

    this._agentService = new AgentService(this.bus, {
      workspace: this.workspacePath,
      model: getAgentDefaultModelRef(),
      config: this.config,
      sessionStore: this.sessionIndex.getStore(),
      onSessionMetadataUpdated: (conversationId, patch) => {
        this.sessionIndex.emit('sessionUpdated', { key: conversationId, name: patch?.name });
        this.emit('session.updated', { key: conversationId, name: patch?.name });
      },
      onSessionTranscriptUpdated: (conversationId) => {
        this.emit('session.transcript_updated', { key: conversationId });
      },
      onSkillsUpdated: (payload) => {
        this.emit('config.reload', {
          section: 'skills',
          source: payload.reason === 'disk' ? 'skills-filesystem' : 'skills-config',
        });
      },
      extensionRegistry: this.extensionLoader?.getRegistry(),
      endpointTools: this.endpointTools,
      getAutomationService: () => this.automationService,
      getProactiveHubService: () => this.proactiveHub,
      getMatterInvestigator: () => this.matterInvestigator,
      onMatterMutated: (info) => {
        this.emit('personal.follow_up.updated', info);
        if (info.kind === 'created') {
          void this.matterInvestigator.investigate(info.matterId, { triggerReason: 'initial_check' }).catch(err => {
            log.debug({ err, matterId: info.matterId, phase: 'matter_initial_check' }, 'Initial matter investigation deferred');
          });
        }
      },
      getBrowserSetupService: () => this.browserSetup,
      getMcpSetupService: () => this.mcpSetup,
      getSelfConfigService: () => this.selfConfig,
      getSetupSceneService: () => this.setupScenes,
      getCapabilityChannelState: () => ({ channelSnapshot: this.extensionLoader?.getManifestSnapshot(),
        runningChannels: new Set(this.getRunningChannelIds()) }),
      getPhoneSetupService: () => this.phoneSetup,
      canConfigureEndpoint: endpointId => this.realtime.canConfigureEndpoint(endpointId),
      deliverOutbound: (msg) => this.channelManager.send(msg, { skipPersist: true, requireDelivery: true }),
      emitBrowserEvent: (type, payload) => {
        if (type === 'browser.managed.live') {
          const { conversationId, source, runtime } = payload as {
            conversationId: string;
            source?: { browserSessionId: string; handle: ManagedBrowserLiveHandle; url: string; title: string };
            runtime?: BrowserRuntime;
          };
          if (source) {
            if (runtime) this.managedBrowserRuntimes.set(conversationId, runtime);
            this.managedBrowserLive.setSource(conversationId, source);
          } else {
            this.managedBrowserRuntimes.delete(conversationId);
            this.managedBrowserLive.clearSource(conversationId);
          }
          return;
        }
        if (type !== 'browser.preview.target') { this.emit(type, payload); return; }
        const { conversationId, runId, source } = payload as Pick<BrowserPreviewTarget, 'conversationId' | 'runId'>
          & { source?: Omit<BrowserPreviewTarget, 'conversationId' | 'runId'> };
        if (source) this.browserPreviews.setTarget({ conversationId, runId, ...source });
        else this.browserPreviews.clearTarget(conversationId, runId);
      },
      getNotesService: () => this.notesService,
      getProjectService: () => this.projects,
      getWorkDiscovery: () => this._workDiscovery ?? undefined,
      getLocalAppService: () => this.localApps,
      getChatPreviewService: () => this.chatPreviews,
      dispatchTaskEvents: () => this.dispatchTaskEvents(),
      dispatchTaskRuns: () => this.dispatchTaskRuns(),
      retryTask: input => this.retryTask(input),
      onAgentCatalogMutate: () => this.refreshAgentCatalog(),
      sourceContextResolver: async (binding) => {
        if (binding.kind === 'note') {
          const note = await this.notesService.getNote(binding.sourceId);
          if (!note) return null;
          return buildNoteAgentContext({
            note,
            notesService: this.notesService,
            meeting: await this.discussions.getByNoteId(note.id),
            config: this.config,
          });
        }
        return null;
      },
      gatewayClarify: {
        requestClarification: (context, request) => {
          const executionConversationId = getEmbeddedExecutionSession() ?? context.conversationId;
          return this.agentRunner.requestClarification({
            conversationId: executionConversationId,
            runId: context.runId,
            toolCallId: context.toolCallId,
            request,
            publishStreamFor: (_runId) => (event: ClarificationStreamEvent) => {
              this._agentService!.turnDispatcher.enqueueWebchatStreamEvent(executionConversationId, event);
            },
          });
        },
      },
      gatewaySecretRequest: {
        requestSecret: (context, request) => {
          const executionConversationId = getEmbeddedExecutionSession() ?? context.conversationId;
          return this.agentRunner.requestSecret({
            conversationId: executionConversationId,
            runId: context.runId,
            toolCallId: context.toolCallId,
            request,
            publishStreamFor: (_runId) => (event: ClarificationStreamEvent) => {
              this._agentService!.turnDispatcher.enqueueWebchatStreamEvent(executionConversationId, event);
            },
          });
        },
        savePastedSecret: (context, input) => {
          const executionConversationId = getEmbeddedExecutionSession() ?? context.conversationId;
          return this.agentRunner.savePastedSecret({
            conversationId: executionConversationId,
            toolCallId: context.toolCallId,
            value: input.value,
          });
        },
        consumeSecretRef: ({ ref, conversationId }) =>
          this.agentRunner.secretRequests.consume({ ref, conversationId }),
      },
    });

    this._agentService.setChannelManager(this.channelManager);
    this.channelManager.setSessionModelHooks({
      getModelForSession: (sk) => this._agentService!.getModelForSession(sk),
      switchModelForSession: (sk, id) => this._agentService!.switchModelForSession(sk, id),
    });

    this.automationService.setDeps({
      getConfig: () => this.config,
      agentService: this._agentService,
      getDefaultAgentId: () => getDefaultAgentId(),
      isAgentAvailable: id => listAgentEntries().some(agent => agent.id === id && agent.enabled !== false),
      prepareAgentSession: (input) => prepareAutomationAgentSession(
        this.sessionIndex.getStore(),
        this.projects,
        input,
      ),
      executeTaskCommand: ({ taskId, idempotencyKey, command, triggerEvent }) => {
        const task = new TaskRepository().get(taskId);
        if (!task) return { ok: false, reason: 'not_found' };
        const result = new TaskApplicationService().execute({
          taskId, idempotencyKey, expectedVersion: task.version, command,
          actor: { kind: 'system', id: 'automation' },
          ...(triggerEvent ? { triggerContext: { automationTrigger: triggerEvent } } : {}),
        });
        if (result.ok && result.runId) this.dispatchTaskRuns();
        if (result.ok === false) return { ok: false, reason: result.reason };
        return { ok: true, ...(result.runId ? { runId: result.runId } : {}) };
      },
      executeRoutine: (input) => {
        const routines = this.homeIntelligenceHost?.routines;
        if (!routines) throw new Error('Routine execution is unavailable');
        return routines.execute(input);
      },
      executeSystemAction: (input) => this.executeSystemAutomationAction(input),
      onWeixinRunCompleted: (conversationId, principalId, run) => this.deliverWeixinAutomation(conversationId, principalId, run),
      onRunCompleted: (run, context) => this.handleAutomationRunCompleted(run, context),
    });

    return this._agentService;
  }

  // ── Webchat agent runner (delegated to GatewayAgentRunner) ────────────

  private createTaskRunDispatcher(): TaskRunDispatcher {
    if (!this.taskRunDispatcher) {
      this.taskRunDispatcher = new TaskRunDispatcher({
        workerId: 'gateway-agent',
        ensureSession: async (taskId, runId, requestedAgentId) => {
          return (await this.ensureTaskConversation(taskId, { runId, requestedAgentId })).conversationId;
        },
        preflightModel: conversationId => this.agentService.preflightTaskModel(conversationId),
        validateExecutor: (taskId, agentId) => {
          const allocation = new TaskAllocationRepository().get(taskId);
          if (!allocation || !agentId) return;
          const handoff = getTaskHandoff(taskId);
          if (handoff) assertTaskHandoffAccess(handoff);
          const projectId = new TaskRepository().get(taskId)?.projectId;
          assertTaskExecutorReady(taskId, allocation.origin_conversation_id, agentId, {
            ownAgentId: getSessionMetadata(allocation.origin_conversation_id)?.agentId ?? '',
            getConfig: () => this.config,
            getAgentSkillAvailability: id => this.agentService.getAgentSkillAvailability(id, projectId),
            getAgentToolAvailability: (id, tool) => this.agentService.getAgentToolAvailability(id, tool),
          });
        },
        runAgent: async (runId, conversationId, message) => {
          const clientMessageId = new TaskRunRepository().nextAgentInputClientMessageId(runId);
          const session = await this.sessionIndex.getSessionMetadata(conversationId);
          if (!session) throw new Error('Task session is unavailable');
          insertSessionInput({ id: crypto.randomUUID(), conversationId, clientMessageId, expectedTranscriptId: session.transcriptId,
            requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: message,
            origin: { type: 'system', source: 'task' }, taskRunId: runId,
          });
          void this.agentRunner.inputs.drain(conversationId);
          await this.agentRunner.inputs.waitForCompletion(conversationId, clientMessageId);
        },
      });
    }
    return this.taskRunDispatcher;
  }

  private createNotificationService(): NotificationService {
    if (!this.notificationService) {
      this.notificationService = new NotificationService({
        publish: (type, payload) => this.realtime.broker.publish('gateway', type, payload),
        allowsNotification: allowsPersonalTaskNotification,
      });
    }
    return this.notificationService;
  }

  private readonly taskRunDispatch = createBackgroundTask(async () => {
    await this._mcpSetup?.resumePending();
    new TaskSignalService().tick();
    this.notesService.flushCommittedEffects();
    this.projects.flushCommittedEffects();
    this._workDiscovery?.dispatchProjectUnderstanding();
    this.dispatchTaskEvents();
    await new TaskCollaborationDelivery().drain(async (input) => {
      const state = this.agentRunner.inputs.snapshot(input.conversationId);
      const result = await this.agentRunner.submitSessionInput({
        conversationId: input.conversationId,
        clientMessageId: input.clientMessageId,
        delivery: state.activeRunId ? 'steer' : 'next',
        content: input.content,
        origin: { type: 'system', source: 'task' },
      });
      return result.ok;
    });
    if (this.stopping) return;
    this.createTaskRunDispatcher().dispatch();
  }, (err) => {
    const errorMessage = err instanceof Error ? err.message : String(err);
    log.error({ err, errorMessage, phase: 'task_run_dispatch' }, `Task dispatch failed: ${errorMessage}`);
  });

  private nextTaskDelayScanAt = 0;

  private readonly taskMainUpdateDispatch = createBackgroundTask(async () => {
    const now = Date.now();
    if (now >= this.nextTaskDelayScanAt) {
      enqueueTaskDelayNotices(now);
      this.nextTaskDelayScanAt = now + 30_000;
    }
    await new TaskMainUpdateDelivery().drain({
      isAvailable: (conversationId) => {
        const state = this.agentRunner.inputs.snapshot(conversationId);
        return !this.agentRunner.inputs.isAcceptingInput(conversationId) && !state.activeRunId && state.inputs.every((item) => item.status === 'interrupted')
          && (!this.voiceRealtime.hasConversation(conversationId)
            || this.voiceRealtime.canOfferTaskUpdate(conversationId));
      },
      decide: (input) => new TaskMainUpdateDecisionService().decide(input),
      submitAndConfirm: (input) => {
        if (this.voiceRealtime.hasConversation(input.conversationId)) {
          const attempt = selectTaskMainUpdateAttempt(input.conversationId, input.clientMessageId, findSessionInput);
          if (attempt.kind === 'completed') return Promise.resolve(true);
          if (attempt.kind === 'exhausted') throw new TaskMainUpdateExhaustedError();
          if (attempt.kind !== 'new' || !attempt.clientMessageId) return Promise.resolve(false);
          return this.voiceRealtime.offerTaskUpdate({ ...input, clientMessageId: attempt.clientMessageId });
        }
        return submitAndConfirmTaskMainUpdate(input, {
          findInput: findSessionInput,
          submit: async (message) => {
            const result = await this.agentRunner.submitSessionInput({
              ...message,
              delivery: 'next',
              origin: { type: 'system', source: 'task_update' },
            });
            return result.ok;
          },
          waitForCompletion: (conversationId, clientMessageId) =>
            this.agentRunner.inputs.waitForCompletion(conversationId, clientMessageId),
        });
      },
    });
  }, (err) => {
    const errorMessage = err instanceof Error ? err.message : String(err);
    log.error({ err, errorMessage, phase: 'task_main_update_dispatch' }, `Main Agent update dispatch failed: ${errorMessage}`);
  });

  private readonly personalProactivity = new PersonalProactivityService({
    getConfig: () => this.config,
    isAvailable: conversationId => !this.stopping && !this.agentRunner.hasActiveRun(conversationId)
      && !this.agentRunner.inputs.isAcceptingInput(conversationId)
      && (!this.voiceRealtime.hasConversation(conversationId) || this.voiceRealtime.canPublishReply(conversationId)),
    notify: (conversationId, outreachId) => {
      this.emit('session.transcript_updated', { key: conversationId, outreachId });
    },
    onFollowUpUpdated: (change) => {
      this.emit('personal.follow_up.updated', change);
      this.emit('task.changed', { taskId: change.taskId });
    },
    onBeforePublishOneShot: (info) => {
      this.proactiveHub.retireCoveredTaskWait(info.taskId, info.waitId, info.now);
    },
  });

  private readonly rsiCapability = new RsiCapabilityService({
    getConfig: () => this.config,
    resolveWorkspacePath: () => this.workspacePath,
    onPublishEvent: (type, payload) => {
      if ((type === 'rsi.candidate.adopted' || type === 'rsi.candidate.rolled_back')
        && (payload as { artifactKind?: string }).artifactKind === 'skill') {
        try {
          this._agentService?.refreshSkillsAfterDiskChange();
        } catch (err) {
          log.warn({ err, phase: 'rsi_skill_refresh' }, 'Could not refresh skills after RSI change');
        }
      }
      this.emit(type, payload);
    },
  });

  private readonly proactiveHub = new ProactiveHubService({
    getConfig: () => this.config,
    isConversationAvailable: conversationId => !this.stopping && !this.agentRunner.hasActiveRun(conversationId)
      && !this.agentRunner.inputs.isAcceptingInput(conversationId)
      && (!this.voiceRealtime.hasConversation(conversationId) || this.voiceRealtime.canPublishReply(conversationId)),
    onPublishEvent: (type, payload) => this.emit(type, payload),
    onConversationEscalated: (conversationId, itemId, item) => {
      this.emit('session.transcript_updated', { key: conversationId, outreachId: itemId });
      this.emit('personal.reply.delivered', {
        conversationId,
        deliveryId: `reply:${itemId}`,
        text: `${item.title}\n${item.summary}`,
      });
      void this.deliverTierSWeixinAlert(conversationId, item).catch(err => {
        log.debug({ err, itemId, phase: 'proactive_weixin_escalation' }, 'Skipped companion Weixin escalation');
      });
    },
    readAuthorizedContext: signal => collectSignalReadOnlyContext({
      ownerId: signal.ownerId || resolvePersonalOwnerId(),
      signal,
      config: this.config,
    }),
    adoptRsiCandidate: (ownerId, candidateId) => {
      this.rsiCapability.adoptCandidate(ownerId, candidateId);
    },
    executeApprovedAction: async (item, resolution) => {
      const personal = getPersonalAgent(item.ownerId);
      const agentId = personal?.agentId ?? getDefaultAgentId();
      const conversationId = personal?.conversationId ?? resolveAgentMainConversationId({ agentId });
      const finalizedDraft = resolution.action === 'edit_and_approve'
        ? resolution.editedDraft
        : item.preparedPayload?.preparedDraft;
      const isDraftApproval = item.proposedAction?.kind === 'approve_draft'
        || resolution.action === 'edit_and_approve'
        || Boolean(finalizedDraft);
      const objective = item.proposedAction?.label
        ? `${item.proposedAction.label}: ${item.title}`
        : item.title;
      const bodyParts = [
        `Approved proactive item (${item.provenance.source} / ${item.provenance.eventType}):`,
        item.summary,
        item.preparedPayload?.verifiedFacts?.length
          ? `Verified facts:\n${item.preparedPayload.verifiedFacts.map(fact => `- ${fact}`).join('\n')}`
          : '',
        finalizedDraft
          ? `User-approved draft/plan:\n${finalizedDraft}`
          : '',
        resolution.action === 'approve' || resolution.action === 'edit_and_approve'
          ? (resolution.note ? `Owner note: ${resolution.note}` : '')
          : '',
      ].filter(Boolean);
      const created = new TaskApplicationService().create({
        idempotencyKey: `proactive-approve:${item.id}:${resolution.idempotencyKey}`,
        title: item.title.slice(0, 500),
        locale: /[\u4e00-\u9fff]/u.test(`${item.title} ${item.summary}`) ? 'zh' : 'en',
        originConversationId: conversationId,
        ...(item.provenance.matchedProjectId ? { projectId: item.provenance.matchedProjectId } : {}),
        priority: item.tier === 'tier_s_chat' ? 'high' : 'normal',
        contract: {
          objective: objective.slice(0, 2000),
          expectedOutputs: [item.proposedAction?.label || item.title],
          acceptanceCriteria: ['Execute the approved follow-up step accurately and report verified results back to the owner.'],
          constraints: ['Act strictly within the user-approved scope and existing permissions.'],
          approvalRequired: [],
          assumptions: [],
          risks: [],
          acceptancePolicy: 'verified_auto',
          outputDestinations: [],
        },
        dependencies: [],
        context: [],
        authorityGrants: [],
        body: bodyParts.join('\n\n').slice(0, 32_000),
        activation: { mode: 'start', executor: { kind: 'agent', agentId } },
      }, { kind: 'user' });
      if (created.ok === false) {
        log.warn({ itemId: item.id, reason: created.reason, phase: 'proactive_approve_task' }, 'Could not create task for approved proactive item');
        return undefined;
      }
      this.dispatchTaskRuns();
      this.emit('task.changed', { taskId: created.model.task.id });
      return {
        kind: isDraftApproval ? 'approve_draft' : 'create_task',
        taskId: created.model.task.id,
        summary: created.model.task.title,
        executedAt: Date.now(),
      };
    },
    onItemResolved: async item => {
      await this.rsiCapability.handleProactiveItemResolved(item);
    },
  });

  private readonly localSignalProducer = new LocalEnvironmentSignalProducer({
    ingestEvent: event => {
      this.ingestAutomationEvent(event);
    },
  });

  private readonly webWatchProducer = new WebWatchSignalProducer({
    getConfig: () => this.config,
    ingestEvent: event => {
      this.ingestAutomationEvent(event);
    },
  });

  private readonly matterInvestigator = new MatterInvestigatorService({
    getConfig: () => this.config,
    isConversationAvailable: conversationId => !this.stopping && !this.agentRunner.hasActiveRun(conversationId)
      && !this.agentRunner.inputs.isAcceptingInput(conversationId)
      && (!this.voiceRealtime.hasConversation(conversationId) || this.voiceRealtime.canPublishReply(conversationId)),
    webWatchProducer: this.webWatchProducer,
    onPublishEvent: (type, payload) => this.emit(type, payload),
    onChatMessageDelivered: (conversationId, outreachId) => {
      this.emit('session.transcript_updated', { key: conversationId, outreachId });
    },
  });

  private readonly taskResultDispatch = createBackgroundTask(async () => {
    const notify = (conversationId: string, deliveryId: string) => {
      this.realtime.broker.publish('sessions', 'session.task-result', { conversationId, deliveryId });
      this.emit('session.transcript_updated', { key: conversationId, deliveryId });
      const reply = personalReplyNotification(conversationId, deliveryId);
      if (reply) this.emit('personal.reply.delivered', reply);
    };
    await new TaskResultDeliveryService().drain(notify);
    await drainPersonalResultReads({
      isAvailable: conversationId => !this.stopping && !this.agentRunner.hasActiveRun(conversationId)
        && !this.agentRunner.inputs.isAcceptingInput(conversationId) && !this.voiceRealtime.hasConversation(conversationId),
      submit: async input => (await this.agentRunner.submitSessionInput({ ...input, delivery: 'next',
        origin: { type: 'system', source: 'task_update' } })).ok,
    });
    // Reply leases bound concurrency without delaying the next artifact dispatch.
    void new PersonalReplyComposer().drain(async (conversationId, deliveryId) => {
      const reply = personalReplyNotification(conversationId, deliveryId);
      notify(conversationId, deliveryId);
      if (reply && typeof reply.text === 'string' && reply.text.trim() && this.voiceRealtime.hasConversation(conversationId)) {
        const delivered = await this.voiceRealtime.offerReply({ conversationId, deliveryId, text: reply.text });
        if (!delivered) throw new Error('Personal voice reply deferred');
      }
    }, conversationId => !this.agentRunner.hasActiveRun(conversationId)
      && !this.agentRunner.inputs.isAcceptingInput(conversationId)
      && (!this.voiceRealtime.hasConversation(conversationId) || this.voiceRealtime.canPublishReply(conversationId))).catch(err => {
      log.error({ err, phase: 'task_result_reply' }, 'Task result reply delivery failed');
    });
  }, (err) => {
    log.error({ err, phase: 'task_result_dispatch' }, 'Task result dispatch failed');
  });

  dispatchTaskRuns(): void {
    if (this.stopping || this.serviceConfig.taskDispatchEnabled === false) return;
    this.taskAllocationDispatcher ??= new TaskAllocationDispatcher({
      context: (conversationId, projectId) => ({
        ownAgentId: getSessionMetadata(conversationId)?.agentId ?? '',
        getConfig: () => this.config,
        getAgentSkillAvailability: agentId => this.agentService.getAgentSkillAvailability(agentId, projectId),
        getAgentToolAvailability: (agentId, name) => this.agentService.getAgentToolAvailability(agentId, name),
        getAgentRegisteredToolNames: agentId => this.agentService.getAgentRegisteredToolNames(agentId),
      }),
      wake: () => this.dispatchTaskRuns(),
    });
    this.taskAllocationDispatcher.dispatch();
    this.taskResultDispatch();
    this.taskRunDispatch();
    this.taskMainUpdateDispatch();
    if (this.config.gateway.mcpCallback) {
      this.mcpRunCallbacks ??= new McpRunCallbackDispatcher();
      this.mcpRunCallbacks.dispatch(() => this.config.gateway.mcpCallback);
    }
  }

  async ensureTaskConversation(
    taskId: string,
    options: { runId?: string; requestedAgentId?: string } = {},
  ): Promise<{
    conversationId: string;
    agentId: string;
    created: boolean;
    conversation: ReturnType<TaskConversationRepository['requireState']>;
  }> {
    return runSqliteWriteTransaction(() => {
      const task = new TaskRepository().require(taskId);
      const conversations = new TaskConversationRepository();
      const active = conversations.getActiveSession(task.id);
      const allocation = new TaskAllocationRepository().get(taskId);
      const runs = new TaskRunRepository();
      const run = runs.getActiveRoot(taskId);
      const runAgentId = run?.executorKind === 'agent' && typeof run.executorRef.agentId === 'string'
        ? run.executorRef.agentId : undefined;
      if (options.runId && (run?.id !== options.runId || !runAgentId)) {
        throw new Error('Task run is no longer active');
      }
      if (allocation && allocation.status !== 'assigned' && !active && !runAgentId) {
        throw new Error('Task executor has not been assigned');
      }
      const activeAgentId = active ? getSessionMetadata(active.conversationId)?.agentId : undefined;
      if (active && activeAgentId && !runAgentId && !options.requestedAgentId) {
        // Opening a task between runs should preserve its existing conversation and executor binding.
        return { conversationId: active.conversationId, agentId: activeAgentId, created: false,
          conversation: conversations.requireState(taskId) };
      }
      const agentId = resolveProjectAgentId({
        config: this.config,
        projects: this.projects,
        explicitAgentId: runAgentId ?? options.requestedAgentId ?? task.delegateAgentId,
        projectId: task.projectId,
      });
      const runId = runAgentId ? run?.id : undefined;
      const boundConversationId = runAgentId ? run?.conversationId : undefined;
      if (active && (!boundConversationId || boundConversationId === active.conversationId)
        && activeAgentId === agentId && (!active.agentId || active.agentId === agentId)) {
        const conversation = conversations.activateExecutionSession({ taskId, conversationId: active.conversationId, agentId, runId });
        return { conversationId: active.conversationId, agentId, created: false, conversation };
      }
      if (boundConversationId) throw new Error('Task run differs from its bound execution conversation');
      if (active) {
        // Keep an old executor's transcript while giving a newly queued run its own session.
        const previousRun = active.runId ? runs.get(active.runId) : undefined;
        const inputState = getSessionInputState(active.conversationId);
        if (!runAgentId || run?.status !== 'queued' || previousRun && !['succeeded', 'failed', 'cancelled'].includes(previousRun.status)
          || inputState.activeRunId || inputState.inputs.length) {
          throw new Error('Task executor differs from the active conversation');
        }
      }

      const peerId = `task-${sanitizeSegment(task.id) || Date.now()}${runId ? `-${sanitizeSegment(runId)}` : ''}`;
      const conversationId = resolveConversationId({ agentId, source: 'webchat', accountId: 'default', peerKind: 'direct', peerId });
      patchSessionMetadata(conversationId, {
        sourceChannel: 'webchat',
        sourceChatId: `default:direct:${peerId}`,
        sessionType: 'chat',
        routing: {
          agentId,
          source: 'webchat',
          accountId: 'default',
          peerKind: 'direct',
          peerId,
        },
        projectId: task.projectId,
        customData: {
          origin: 'task',
          triggerKind: 'user',
          ...(runId ? { taskRunId: runId } : {}),
        },
      });
      if (task.projectId) this.projects.attachSession(conversationId, task.projectId);
      const conversation = conversations.activateExecutionSession({ taskId, conversationId, agentId, runId });
      return { conversationId, agentId, created: true, conversation };
    });
  }

  dispatchTaskEvents(): void {
    new DomainOutboxDispatcher().drain();
    void this.automationService.dispatchEvents();
  }

  runAgent(
    ...args: Parameters<GatewayAgentRunner['runAgent']>
  ): ReturnType<GatewayAgentRunner['runAgent']> {
    return this.agentRunner.runAgent(...args);
  }

  readonly connectionRecovery = new ConnectionRecoveryService({
    getConfig: () => this.config,
    saveConfig: (config) => this.saveConfig(config),
    drain: (conversationId) => { void this.agentRunner.inputs.drain(conversationId); },
    onPersonalRequestDelivered: (conversationId, requestId, deliveryId) => {
      this.realtime.broker.publish('sessions', 'session.task-result', {
        conversationId, deliveryId: deliveryId ?? `personal-request:${requestId}`,
      });
      this.emit('session.transcript_updated', { key: conversationId, requestId });
    },
  });

  async retryTask(input: import('../tasks/task-retry-service.js').TaskRetryInput) {
    const { retryTask } = await import('../tasks/task-retry-service.js');
    return retryTask(input, { connectionRecovery: this.connectionRecovery, wake: () => this.dispatchTaskRuns() });
  }

  submitSessionInput(...args: Parameters<GatewayAgentRunner['submitSessionInput']>) {
    return this.agentRunner.submitSessionInput(...args);
  }
  resumePhoneAssistance(conversationId: string, waitId: string): void {
    this.agentRunner.inputs.resumePhone(conversationId, waitId);
  }
  resumeBrowserAssistance(conversationId: string, waitId: string): void {
    this.agentRunner.inputs.resumeBrowser(conversationId, waitId);
  }

  withSessionInputSubmission<T>(conversationId: string, operation: () => Promise<T>): Promise<T> {
    return this.agentRunner.inputs.withSubmission(conversationId, operation);
  }

  prepareSessionCommandInput(input: Parameters<GatewayAgentRunner['inputs']['prepareInput']>[0]) {
    return this.agentRunner.inputs.prepareInput(input);
  }

  drainSessionInputs(conversationId: string) {
    return this.agentRunner.inputs.drain(conversationId);
  }

  dispatchAcceptedSessionInput(conversationId: string, inputId: string) {
    return this.agentRunner.inputs.dispatchAcceptedInput(conversationId, inputId);
  }

  publishSecretRequestsUpdated(requests: readonly import('@xopcai/gateway-contract').SecretRequestView[]): void {
    this.agentRunner.publishSecretRequestsUpdated(requests);
  }

  private async appContextDispatcher() {
    const { createProductDispatcher } = await import('../capabilities/runtime/product.js');
    return createProductDispatcher(() => this.notesService, {
      getProjects: () => this.projects, getLocalApps: () => this.localApps,
    });
  }

  async prepareSessionAppContext(input: unknown, principal: GatewayPrincipal, conversationId: string, clientMessageId: string) {
    const previous = findSessionInput(conversationId, clientMessageId)?.contextSnapshots?.find(source => source.kind === 'app_context');
    return prepareAppContext(input, principal, this.auth, await this.appContextDispatcher(), previous);
  }

  replaceLatestSessionTurn(...args: Parameters<GatewayAgentRunner['replaceLatestSessionTurn']>) {
    return this.agentRunner.replaceLatestSessionTurn(...args);
  }

  controlSessionInputs(...args: Parameters<GatewayAgentRunner['inputs']['control']>) {
    return this.agentRunner.inputs.control(...args);
  }

  getSessionInputState(...args: Parameters<GatewayAgentRunner['getSessionInputState']>) {
    return this.agentRunner.getSessionInputState(...args);
  }

  updateSessionInput(...args: Parameters<GatewayAgentRunner['updateSessionInput']>) {
    return this.agentRunner.updateSessionInput(...args);
  }

  removeSessionInput(...args: Parameters<GatewayAgentRunner['removeSessionInput']>) {
    return this.agentRunner.removeSessionInput(...args);
  }

  abortAgentRun(runId: string) {
    return this.agentRunner.abortAgentRun(runId);
  }

  deliverDelegatedTaskSteer(conversationId: string, inputId: string): Promise<void> {
    return this.agentRunner.inputs.deliverDelegatedTaskSteer(conversationId, inputId);
  }

  resumeDelegatedRunClarification(wait: import('@xopcai/gateway-contract').ClarificationWait): void {
    this.emit('clarification.updated', wait);
    void this.agentRunner.inputs.drain(wait.conversationId);
  }

  stopDelegatedTaskRun(taskRunId: string): void {
    for (const input of listActiveSessionInputExecutions()) {
      if (input.taskRunId !== taskRunId) continue;
      void this.abortAgentRun(input.runId).catch(error => {
        log.warn({ err: error, taskRunId, runId: input.runId }, 'Failed to interrupt delegated task execution');
      });
    }
  }

  getActiveWebchatRunId(conversationId: string): string | undefined {
    return this.agentRunner.getActiveRunId(conversationId);
  }

  answerEphemeralClarification(requestId: string, answer: ClarificationSubmission): boolean {
    return this.agentRunner.answerEphemeralClarification(requestId, answer);
  }

  getClarificationState(conversationId: string, actor?: GatewayPrincipal) {
    return this.agentRunner.getClarificationState(conversationId, actor);
  }

  resolveClarificationResponse(input: Parameters<GatewayAgentRunner['resolveClarificationResponse']>[0]) {
    return this.agentRunner.resolveClarificationResponse(input);
  }

  listSecretRequests(conversationId: string, actor?: GatewayPrincipal) {
    return this.agentRunner.listSecretRequests(conversationId, actor);
  }

  resolveSecretRequestResponse(input: {
    requestId: string;
    submission: SecretSubmissionPayload;
    actor?: GatewayPrincipal;
  }) {
    return this.agentRunner.resolveSecretRequestResponse(input);
  }

  private initializeExtensionLoader(): void {
    try {
      if (areExtensionsGloballyDisabled(this.config)) {
        log.info('Extensions globally disabled — skipping loader initialization');
        return;
      }

      const loaderOptions = {
        workspaceDir: this.workspacePath,
        extensionsDir: resolveExtensionsDir(),
      };
      this.extensionMetadataSnapshot = buildExtensionMetadataSnapshot(loaderOptions, this.config);
      this.extensionLoader = new ExtensionLoader(loaderOptions);
      this.extensionLoader.setManifestSnapshot(this.extensionMetadataSnapshot);
      this.extensionLoader.setConfig(this.config as Parameters<ExtensionLoader['setConfig']>[0]);
    } catch (error) {
      log.warn({ error }, 'Failed to initialize extension loader');
    }
  }

  private registerExtensionChannelPlugins(): void {
    if (!this.extensionLoader) {
      return;
    }
    const reg = this.extensionLoader.getRegistry();
    for (const plugin of reg.channelPlugins) {
      this.channelManager.registerPlugin(plugin);
    }
  }

  /**
   * Load extensions and register SDK / full ChannelPlugin instances with ChannelManager.
   */
  private async loadExtensionsAndRegisterChannels(): Promise<void> {
    if (!this.extensionLoader) {
      return;
    }
    try {
      await this.extensionLoader.loadByActivationPlan({ phase: 'startup' });
      await this.extensionLoader.startServices();
      this.registerExtensionChannelPlugins();
      const reg = this.extensionLoader.getRegistry();
      log.debug(
        {
          extensionRecords: reg.extensions.size,
          channelPlugins: reg.channelPlugins.length,
        },
        'Startup-phase extensions loaded and channel plugins registered',
      );
    } catch (err) {
      log.warn({ err }, 'Failed to load startup-phase extensions');
    }
  }

  private findChannelContributionExtension(channelId: string): ManifestRegistryEntry | undefined {
    const normalized = channelId.trim().toLowerCase();
    const registry = this.extensionLoader?.getManifestRegistry();
    if (!registry) return undefined;
    return registry
      .getAllEntries()
      .find((entry) => Object.keys(entry.manifest.channelContributions ?? {}).some((id) => id.toLowerCase() === normalized));
  }

  async ensureChannelRuntimePlugin(channelId: string) {
    const existing = this.channelManager.getPlugin(channelId);
    if (existing) {
      await this.channelManager.initializeChannel(channelId);
      return this.channelManager.getPlugin(channelId);
    }

    if (!this.extensionLoader || areExtensionsGloballyDisabled(this.config)) {
      return undefined;
    }

    const entry = this.findChannelContributionExtension(channelId);
    if (!entry) {
      return undefined;
    }

    const extensionConfig: ResolvedExtensionConfig = {
      id: entry.id,
      name: entry.manifest.name || entry.id,
      source: entry.source,
      path: entry.path,
      enabled: true,
      config: {},
    };
    await this.extensionLoader.loadExtension(extensionConfig);
    await this.extensionLoader.startServices();
    this.registerExtensionChannelPlugins();
    const plugin = this.channelManager.getPlugin(channelId);
    if (!plugin) {
      return undefined;
    }
    await this.channelManager.initializeChannel(channelId);
    return this.channelManager.getPlugin(channelId);
  }

  private async loadDeferredExtensions(): Promise<void> {
    if (!this.extensionLoader) {
      return;
    }
    try {
      await this.extensionLoader.loadByActivationPlan({ phase: 'deferred' });
      await this.extensionLoader.startServices();
      this.registerExtensionChannelPlugins();
      log.debug('Deferred-phase extensions loaded');
    } catch (err) {
      log.warn({ err }, 'Failed to load deferred extensions');
    }
  }

  private schedulePostReadySidecars(): void {
    setImmediate(() => {
      if (this.running && !this.stopping) void this.runPostReadySidecars();
    }).unref();
  }

  private async runPostReadySidecars(): Promise<void> {
    void import('../browser/providers/browser-ext-install.js')
      .then(({ ensureBrowserExtensionOnStartup }) => ensureBrowserExtensionOnStartup(this.config))
      .catch((err) => log.warn({ err }, 'Browser extension artifact ensure failed'));

    const trace = this.startupTrace;
    try {
      if (trace) {
        await trace.measure('sidecars.model-prewarm', () => prewarmModelRegistry());
      } else {
        await prewarmModelRegistry();
      }
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.warn({ err, errorMessage: em, phase: 'sidecars.model_prewarm' }, `Model registry prewarm failed: ${em}`);
    }

    this.modelCatalogSync.start();
    if (this.running) this.workDiscovery.resumeProjectUnderstanding();

    if (!this.extensionLoader || areExtensionsGloballyDisabled(this.config)) {
      return;
    }

    try {
      if (trace) {
        await trace.measure('extensions.deferred-load', () => this.loadDeferredExtensions());
      } else {
        await this.loadDeferredExtensions();
      }
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.warn({ err, errorMessage: em, phase: 'extensions.deferred_load' }, `Deferred extension load failed: ${em}`);
    }
  }

  private readonly spaceWorker = new SpaceWorker();
  private readonly musicGenerationWorker = new MusicGenerationWorker();
  private readonly imageGenerationWorker = new ImageGenerationWorker(() => this.currentConfig);
  private readonly videoGenerationWorker = new VideoGenerationWorker();

  async start(): Promise<void> {
    try {
      await this.startRuntime();
    } catch (err) {
      await this.stop().catch((cleanupError) => log.error({ err: cleanupError }, 'Gateway startup cleanup failed'));
      this.homeIntelligenceHost?.stop();
      this.homeIntelligenceHost = null;
      this.stopRealtimeLogBridge?.();
      this.stopRealtimeLogBridge = null;
      setPairingBroadcastSink(null);
      if (this.channelsStatusTimer) {
        clearTimeout(this.channelsStatusTimer);
        this.channelsStatusTimer = null;
      }
      this.channelManager.setStatusChangeListener(undefined);
      throw err;
    }
  }

  private async startRuntime(): Promise<void> {
    if (this.running) return;
    this.startupTrace = createGatewayStartupTrace();
    this.stopping = false;
    this.taskAllocationDispatcher = null;
    this.taskRunDispatcher = null;

    this.stopRealtimeLogBridge = subscribeToLogs((entry) => {
      this.realtime.broker.publish('logs', 'log.entry', entry);
    });

    setPairingBroadcastSink((type, payload) => {
      if (type === 'channels.pairing.revoked' && payload.channel === 'weixin') this.mcpSetup.revokeWeixinRequests(payload.accountId, payload.senderId);
      this.emit(type, payload);
    });
    this.channelManager.setStatusChangeListener(() => this.scheduleChannelsStatusBroadcast());

    log.debug('Starting gateway service...');
    const homeCapabilities = new HomeCapabilityPreflightService({
      config: () => this.config,
      agentId: () => resolveDefaultAgentId(),
      skills: (agentId) => this.agentService.getAgentSkillAvailability(agentId).skills,
      principalId: 'local-owner',
    });
    this.homeIntelligenceHost = new HomeIntelligenceHost(getSqliteDatabase(), {
      principal: { ownerId: 'local-owner', workspaceId: this.workspacePath },
      automations: this.automationService,
      stopRoutineConversation: async (conversationId) => {
        const active = this.agentRunner.listActiveRuns().filter(run => run.conversationId === conversationId);
        const stopped = await Promise.all(active.map(run => this.agentRunner.abortAgentRun(run.runId)));
        return stopped.every(result => result.idle);
      },
      canObserve: (id) => resolveUserContextSessionAccess(this.config, id).crossSessionHistory,
      snapshot: new HomeSnapshotBuilder({
        projects: () => this.projects.list({ limit: 500 }).items,
        tasks: () => new TaskRepository().list({ limit: 200 }),
        knowledge: () => listKnowledgeItems({ statuses: ['active'], limit: 200 }),
        knowledgePolicy: () => this.config.userContext.knowledgeMemory.enabled
          ? resolveKnowledgeReadPolicy(this.config.userContext.knowledgeMemory)
          : { scopes: [], contentSources: [] },
        sessions: () => listSessionMetadata({ limit: 50, excludeArchived: true }).items,
      }),
      generator: new HomeAdviceGenerator(() => this.config),
      capabilities: () => homeCapabilities.inventory(),
      resolveCapabilities: (requirements, options) => homeCapabilities.resolve(requirements, options),
      publish: (type, payload) => this.realtime.broker.publish('gateway', type, payload),
      notifyOpportunity: (payload) => this.emit('home.opportunity.ready', payload),
      locale: () => 'en',
      enabled: () => this.config.userContext.enabled && this.config.userContext.homeIntelligence.enabled,
      dispatchTaskRuns: () => this.dispatchTaskRuns(),
    });
    await this.localApps.recoverPendingReleases();
    const importOwners = ImportRepository.owners();
    const selectionOwners = ImportSelectionRepository.owners();
    if (importOwners.length || selectionOwners.length) {
      const { recoverCapabilityImports } = await import('../imports/runtime.js');
      await recoverCapabilityImports(importOwners, selectionOwners);
    }
    const pendingPhoneLocation = getSqliteDatabase().prepare("SELECT 1 FROM durable_state WHERE namespace = 'phone.location-environment' LIMIT 1").get();
    if (pendingPhoneLocation) {
      const { getPhoneRuntime } = await import('../phone/runtime.js');
      void getPhoneRuntime().environment.sweep().catch(() => log.warn({ phase: 'phone_location_recovery' }, 'Phone location recovery remains pending'));
    }
    this.createNotificationService().start();
    this.startTime = Date.now();
    this.running = true;
    this.stopTaskResultQueued = onTaskResultQueued(() => {
      if (this.serviceConfig.taskDispatchEnabled !== false) this.taskResultDispatch();
    });
    if (this.serviceConfig.taskDispatchEnabled !== false) {
      this.taskRunDispatchTimer = setInterval(() => this.dispatchTaskRuns(), 1_000);
      this.taskRunDispatchTimer.unref?.();
    }
    this.readiness.markStarting(this.startTime);
    const trace = this.startupTrace;
    trace.mark('service.restore-state');

    const catalogCoordinator = getXopcCloudCatalogCoordinator();
    const catalog = await trace.measure('model-catalog.hydrate', () => catalogCoordinator.hydrate());
    const defaultModel = getAgentDefaultModelRef();
    if (defaultModel?.startsWith('xopc-cloud/') && catalog.source === 'none') {
      const readiness = await trace.measure('model-catalog.initial-refresh', () =>
        catalogCoordinator.ensure({
          reason: 'startup',
          network: 'if-empty',
          timeoutMs: 10_000,
        }));
      if (readiness.error) {
        log.warn(
          {
            provider: 'xopc-cloud',
            phase: 'catalog_refresh',
            errorMessage: readiness.error.message,
          },
          `Initial XOPC Cloud catalog refresh failed: ${readiness.error.message}`,
        );
      }
    }

    registerClarificationChannelRuntime({
      answerChoice: (requestId, choiceIndex, idempotencyKey) =>
        this.agentRunner.answerClarificationChoice(requestId, choiceIndex, idempotencyKey),
      answerDecision: (requestId, decision, idempotencyKey) =>
        this.agentRunner.answerClarificationDecision(requestId, decision, idempotencyKey),
      answerText: (conversationId, text, idempotencyKey) =>
        this.agentRunner.answerClarificationText(conversationId, text, idempotencyKey),
    });

    this.ensureAgentService();
    this.secretRequests.startSweepTimer();
    this.agentRunner.recoverSessionInputs();
    this.sessionPreparations.start();
    this.connectionRecovery.start();

    this.channelManager.setOutboundHooks({
      runMessageSending: (to, content, channel) =>
        this.agentService.outboundCoordinator.invokeOutboundMessageSending(to, content, channel),
      runMessageSent: (to, content, success, error, channel) =>
        this.agentService.outboundCoordinator.invokeOutboundMessageSent(to, content, success, error, channel),
    });
    this.channelManager.enableOutboundPersistence(getDefaultAgentId());

    if (this.extensionLoader) {
      this.extensionLoader.setRuntimeContext({
        bus: this.bus,
        sessionManager: this.sessionIndex,
        scheduleWebchatContinuation: (conversationId: string, continuationMessage: string) => {
          queueMicrotask(() => {
            void this.agentRunner.drainScheduledWebchatContinuation(conversationId, continuationMessage);
          });
        },
      });
    }

    await trace.measure('extensions.load', () => this.loadExtensionsAndRegisterChannels());

    const skipChannels =
      process.env.XOPC_SKIP_CHANNELS === '1' ||
      process.env.XOPC_SKIP_CHANNELS === 'true' ||
      process.env.XOPC_SKIP_PROVIDERS === '1' ||
      process.env.XOPC_SKIP_PROVIDERS === 'true';

    // Start channels: init all; optional defer for meta.deferConnectUntilAfterListen (GatewayServer)
    const phase1StartedAt = performance.now();
    let channelInitMs = 0;
    let deferPlanMs = 0;
    let channelPhase1StartMs = 0;
    let replayOutboundMs: number | null = null;
    let deferConnect = new Set<string>();

    if (skipChannels) {
      log.info('Skipping channel startup (XOPC_SKIP_CHANNELS or XOPC_SKIP_PROVIDERS)');
    } else {
      const t0 = performance.now();
      await trace.measure('channels.initialize', () => this.channelManager.initialize());
      channelInitMs = performance.now() - t0;

      const t1 = performance.now();
      const deferResolution = resolveChannelConnectDeferSet({
        config: this.config,
        channelManager: this.channelManager,
        deferChannelConnectUntilAfterHttp: this.serviceConfig.deferChannelConnectUntilAfterHttp === true,
      });
      deferConnect = deferResolution.deferPluginIds;
      deferPlanMs = performance.now() - t1;
      this.lastDeferredChannelConnectIds = [...deferConnect];
      this.lastChannelConnectDeferMode = deferResolution.mode;
      this.lastChannelConnectDeferSource = deferResolution.source;

      if (deferConnect.size > 0) {
        log.info({ channels: [...deferConnect] }, 'Deferring channel outbound connect until HTTP listen');
      }

      const t2 = performance.now();
      await trace.measure('channels.start', () =>
        this.channelManager.start(
          deferConnect.size > 0 ? { deferConnectPluginIds: deferConnect } : undefined,
        ),
      );
      channelPhase1StartMs = performance.now() - t2;

      if (this.serviceConfig.deferChannelConnectUntilAfterHttp !== true) {
        const tr = performance.now();
        await trace.measure('channels.replay-outbound', () =>
          this.channelManager.replayPendingOutboundMessages(),
        );
        replayOutboundMs = performance.now() - tr;
      }
    }

    const channelStartupPhase1TotalMs = performance.now() - phase1StartedAt;
    const gwDeferMode = this.config.gateway?.channelConnectDeferMode ?? 'auto';
    const phase1Metrics: GatewayChannelStartupPhase1Metrics = {
      deferChannelConnectUntilAfterHttp: this.serviceConfig.deferChannelConnectUntilAfterHttp === true,
      channelConnectDeferMode: this.serviceConfig.deferChannelConnectUntilAfterHttp
        ? this.lastChannelConnectDeferMode
        : gwDeferMode,
      channelConnectDeferSource: this.lastChannelConnectDeferSource,
      deferredChannelIds: this.lastDeferredChannelConnectIds,
      deferredChannelCount: this.lastDeferredChannelConnectIds.length,
      channelInitMs: Math.round(channelInitMs),
      deferPlanMs: Math.round(deferPlanMs),
      channelPhase1StartMs: Math.round(channelPhase1StartMs),
      replayOutboundMs: replayOutboundMs === null ? null : Math.round(replayOutboundMs),
      channelStartupPhase1TotalMs: Math.round(channelStartupPhase1TotalMs),
    };
    log.info(
      { phase: 'gateway.channel_startup', stage: 'phase1', ...phase1Metrics },
      'Gateway channel startup phase-1 complete',
    );

    // Initialize session manager
    await trace.measure('sessions.initialize', () => this.sessionIndex.initialize());
    log.debug('Session manager initialized');

    this.automationService.setDeps({
      getConfig: () => this.config,
      agentService: this.agentService,
      getDefaultAgentId: () => getDefaultAgentId(),
      isAgentAvailable: id => listAgentEntries().some(agent => agent.id === id && agent.enabled !== false),
      prepareAgentSession: (input) => prepareAutomationAgentSession(
        this.sessionIndex.getStore(),
        this.projects,
        input,
      ),
      executeTaskCommand: ({ taskId, idempotencyKey, command, triggerEvent }) => {
        const task = new TaskRepository().get(taskId);
        if (!task) return { ok: false, reason: 'not_found' };
        const result = new TaskApplicationService().execute({
          taskId, idempotencyKey, expectedVersion: task.version, command,
          actor: { kind: 'system', id: 'automation' },
          ...(triggerEvent ? { triggerContext: { automationTrigger: triggerEvent } } : {}),
        });
        if (result.ok && result.runId) this.dispatchTaskRuns();
        if (result.ok === false) return { ok: false, reason: result.reason };
        return { ok: true, ...(result.runId ? { runId: result.runId } : {}) };
      },
      executeRoutine: (input) => {
        const routines = this.homeIntelligenceHost?.routines;
        if (!routines) throw new Error('Routine execution is unavailable');
        return routines.execute(input);
      },
      executeSystemAction: (input) => this.executeSystemAutomationAction(input),
      onWeixinRunCompleted: (conversationId, principalId, run) => this.deliverWeixinAutomation(conversationId, principalId, run),
      onRunCompleted: (run, context) => this.handleAutomationRunCompleted(run, context),
      onEvent: (event) => this.projectAutomationEvent(event),
      onReliabilityAttention: (input) => this.emit('automation.attention.required', input),
    });
    this.startSessionTranscriptEventIngestion();
    this.stopRsiQualityAlerts?.();
    this.stopRsiQualityAlerts = onRsiQualityAlert(itemId => this.emit('proactive.inbox.updated', { itemId, state: 'ready' }));


    this.sessionIndex.on('sessionUpdated', (data: { key: string; name?: string; tags?: string[] }) => {
      this.emit('session.updated', { key: data.key, name: data.name, tags: data.tags });
    });

    await trace.measure('automations.initialize', () => this.automationService.initialize());
    await trace.measure('homeIntelligence.reconcileAutomation', () => reconcileHomeIntelligenceAutomation(this.automationService));
    this.personalProactivity.start();
    this.proactiveHub.start();
    await trace.measure('personalProactivity.reconcile', () => reconcilePersonalProactivityAutomation(this.automationService));
    await trace.measure('proactivePulse.reconcile', () => reconcileProactivePulseAutomations(this.automationService));
    this.personalProactivity.tick();
    this.proactiveHub.tick();
    await trace.measure('memoryMaintenance.reconcile', () => this.reconcileMemoryMaintenanceAutomations());

    await this.notesService.initialize();
    this.discussionLiveWorker.start();
    this.discussionSealer.start();
    this.videoGenerationWorker.start();
    this.musicGenerationWorker.start();
    this.imageGenerationWorker.start();
    this.spaceWorker.start();
    this.discussionWorker.start();


    this.connectorSupervisor = startConnectorSupervisor({
      getConfig: () => this.config,
      saveConfig: (cfg) => this.saveConfig(cfg),
    });
    this.connectorLearningCoordinator = startConnectorLearningCoordinator({
      getConfig: () => this.config,
      resolveAgentId: () => resolveDefaultAgentId(),
      emit: (type, payload) => this.emit(type, payload),
    });
    this.managedComposioEventPoller = new ManagedComposioEventPoller({
      getConfig: () => this.config,
      ingestEvent: (event) => this.ingestAutomationEvent(event),
      requestLearning: (toolkit) => { this.requestConnectorLearningForToolkit(toolkit); },
      setLearningPaused: (connectionId, paused) => { this.setConnectorLearningPaused(connectionId, paused); },
    });
    this.managedComposioEventPoller.start();
    this.connectedKnowledgeCoordinator = startConnectedKnowledgeCoordinator({
      resolvePipelineOptions: () => ({
        agentId: resolveDefaultAgentId(),
        workspaceId: this.currentWorkspacePath,
      }),
    });

    // Start agent service (runs in background)
    this.agentService.start().catch((err) => {
      log.error({ err }, 'Agent service error');
    });

    // Outbound drain: after deferred channel connects when using HTTP lifecycle (avoid racing Telegram).
    if (this.serviceConfig.deferChannelConnectUntilAfterHttp !== true) {
      this.startOutboundProcessor().catch((err) => {
        log.error({ err }, 'Outbound processor error');
      });
    }

    // Setup config hot reload
    if (this.serviceConfig.enableHotReload !== false) {
      this.configCoordinator.startHotReloader();
    }

    this.stopGatewayUpdateCheck = scheduleGatewayUpdateCheck({
      config: this.config,
      onUpdateAvailableChange: (update) => {
        this.emit('update.available', update);
      },
      triggerInProcessRestart: () => this.triggerGatewayProcessRestart(),
    });

    wireTunnelEventsToGateway(this);

    // Drop orphan single-HTML site-share staging dirs left behind by a
    // process death between create and cleanup. Re-registers live ones into
    // the in-process map so post-restart revoke/expire still cleans them.
    void import('../share/share-auto.js')
      .then(({ runStagingSweep }) => runStagingSweep(
        [...new Set([getDefaultAgentId(), ...listAgentEntries().map(entry => entry.id)])]
          .map(agentId => resolveAgentWorkspaceDir(agentId)),
      ))
      .catch((err) => log.warn({ err }, 'Share staging sweep failed'));

    if (this.serviceConfig.deferChannelConnectUntilAfterHttp !== true) {
      this.markGatewayReady();
    } else {
      trace.mark('service.started-awaiting-http');
    }

    this.homeIntelligenceHost.start();
    log.debug('Gateway service started');
  }

  /** Called when the HTTP listener is bound (before deferred channel work). */
  markHttpListening(): void {
    this.readiness.markHttpListening();
    this.startupTrace?.mark('http.listening');
  }

  isGatewayReady(): boolean {
    return this.readiness.isReady();
  }

  getGatewayReadiness(): GatewayReadinessSnapshot {
    return this.readiness.getSnapshot();
  }

  private async applyStartupReadyDelayForTesting(): Promise<void> {
    const raw = process.env.XOPC_GATEWAY_STARTUP_SLOW_MS?.trim();
    if (!raw) {
      return;
    }
    const delayMs = Number.parseInt(raw, 10);
    if (!Number.isFinite(delayMs) || delayMs <= 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }

  private markGatewayReady(): void {
    if (this.readiness.isReady()) {
      return;
    }
    this.readiness.markReady();
    void this.mcpSetup.resumePending(true).catch(err => log.warn({ err, phase: 'mcp_setup_resume' }, 'MCP setup continuation could not be queued'));
    this.startupTrace?.mark('ready');
    this.schedulePostReadySidecars();
  }

  /** After HTTP is listening: exposure auto-start (Tailscale, then FRP tunnel). */
  private async runExposureAutoStartIfConfigured(): Promise<void> {
    const port = this.getEffectiveListenPort();
    await getExposureManager().autoStart(this.config, port, this.getAuthToken());
  }

  /**
   * Called by `GatewayServer` when the HTTP listener is bound. Starts channels that
   * opted into `meta.deferConnectUntilAfterListen`, then replays outbound queue.
   */
  async onHttpListening(): Promise<void> {
    await this.applyStartupReadyDelayForTesting();
    this.markGatewayReady();
    setActiveExternalMcpGatewayPort(this.getEffectiveListenPort());

    await this.runExposureAutoStartIfConfigured();

    if (this.serviceConfig.deferChannelConnectUntilAfterHttp !== true) {
      return;
    }
    const listenStartedAt = performance.now();
    const trace = this.startupTrace;
    try {
      const tDef = performance.now();
      if (trace) {
        await trace.measure('channels.deferred-connect', () => this.channelManager.startDeferredConnects());
      } else {
        await this.channelManager.startDeferredConnects();
      }
      const channelPhase2DeferredMs = performance.now() - tDef;

      const tr = performance.now();
      if (trace) {
        await trace.measure('channels.replay-outbound', () =>
          this.channelManager.replayPendingOutboundMessages(),
        );
      } else {
        await this.channelManager.replayPendingOutboundMessages();
      }
      const replayOutboundMs = performance.now() - tr;

      this.startOutboundProcessor().catch((err) => {
        log.error({ err }, 'Outbound processor error');
      });
      this.emit('channels.status', { channels: this.getChannelsStatus() });

      const onHttpListeningTotalMs = performance.now() - listenStartedAt;
      const phase2Metrics: GatewayChannelStartupPhase2Metrics = {
        channelConnectDeferMode: this.lastChannelConnectDeferMode,
        channelConnectDeferSource: this.lastChannelConnectDeferSource,
        deferredChannelIds: this.lastDeferredChannelConnectIds,
        channelPhase2DeferredMs: Math.round(channelPhase2DeferredMs),
        replayOutboundMs: Math.round(replayOutboundMs),
        onHttpListeningTotalMs: Math.round(onHttpListeningTotalMs),
      };
      log.info(
        { phase: 'gateway.channel_startup', stage: 'phase2', ...phase2Metrics },
        'Gateway channel startup phase-2 complete (HTTP listening)',
      );
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.error(
        {
          err,
          errorMessage: em,
          phase: 'gateway.channel_startup',
          stage: 'phase2',
          deferredChannelIds: this.lastDeferredChannelConnectIds,
          elapsedMs: Math.round(performance.now() - listenStartedAt),
        },
        `Deferred channel startup after HTTP listen failed: ${em}`,
      );
    } finally {
      this.markGatewayReady();
    }
  }

  async stop(): Promise<void> {
    await this.localApps.previews.close();
    await flushTracing();
    if (!this.running) return;
    this.stopping = true;
    this._mcpSetup?.dispose();
    const { getPhoneRuntime } = await import('../phone/runtime.js');
    await getPhoneRuntime().shutdown();
    this.phoneStreams.close();
    this.managedBrowserLive.close();
    const { cancelAllPluginCliAuthorizations } = await import('../extensions/agent-plugins/cli-authorization.js');
    cancelAllPluginCliAuthorizations();
    this.taskAllocationDispatcher?.stop();
    this.mcpRunCallbacks?.stop();
    this.mcpRunCallbacks = null;
    this.taskRunDispatcher?.stop();
    if (this.taskRunDispatchTimer) {
      clearInterval(this.taskRunDispatchTimer);
      this.taskRunDispatchTimer = null;
    }
    await this.sessionPreparations.stop();
    setActiveExternalMcpGatewayPort(undefined);
    revokeAllExternalSessionMcpGrants();
    await Promise.all([abortAllExternalTurns(), cancelAllExternalRuntimeAuthFlows()]);
    await stopPersonalResultPreparations();

    setPairingBroadcastSink(null);
    if (this.channelsStatusTimer) {
      clearTimeout(this.channelsStatusTimer);
      this.channelsStatusTimer = null;
    }
    this.channelManager.setStatusChangeListener(undefined);
    this.stopRealtimeLogBridge?.();
    this.stopRealtimeLogBridge = null;

    log.debug('Stopping gateway service...');
    await this._workDiscovery?.stop();
    this.readiness.markStarting();
    await this.endpointTools.locations.close();
    this.endpointTools.close();
    await this.endpointTools.terminals.whenStopped();
    await this.sideChats.disposeAll();
    this.homeIntelligenceHost?.stop();
    this.homeIntelligenceHost = null;
    this.realtime.close();
    this.voiceRealtime.close();

    await Promise.all([this.videoGenerationWorker.stop(), this.musicGenerationWorker.stop(), this.imageGenerationWorker.stop(), this.spaceWorker.stop()]);
    await this.discussionWorker.stop();
    await this.discussionSealer.stop();
    await this.discussionLiveWorker.stop();
    this.notificationService?.stop();

    await stopTailscaleExposure().catch((err) => {
      log.warn({ err }, 'Tailscale exposure shutdown failed');
    });

    if (this.stopGatewayUpdateCheck) {
      this.stopGatewayUpdateCheck();
      this.stopGatewayUpdateCheck = null;
    }

    this.modelCatalogSync.stop();

    await this.configCoordinator.stopHotReloader();

    this.connectorSupervisor?.stop();
    this.connectorSupervisor = null;
    this.connectorLearningCoordinator?.stop();
    this.connectorLearningCoordinator = null;
    this.managedComposioEventPoller?.stop();
    this.managedComposioEventPoller = undefined;
    this.connectedKnowledgeCoordinator?.stop();
    this.connectedKnowledgeCoordinator = null;

    registerClarificationChannelRuntime(null);
    this.connectionRecovery.stop();
    this.secretRequests.stopSweepTimer();
    this.agentRunner.disposeClarifications();
    evictAllEmbeddedSessionRunners('gateway_stop');
    await drainEmbeddedSessionRunnerShutdowns();
    await this._agentService?.stop();

    // Unblock `consumeOutbound()` / `consumeInbound()` waiters before stopping channels (CLI agent does the same).
    this.running = false;
    this.bus.shutdown();

    this.lastDeferredChannelConnectIds = [];
    this.lastChannelConnectDeferMode = 'auto';
    this.lastChannelConnectDeferSource = 'off';

    await this.channelManager.stop();

    await this.extensionLoader?.shutdown();

    this.proactiveHub.stop();
    await this.personalProactivity.stop();
    await this.automationService.stop();
    this.stopSessionTranscriptAutomationEvents?.();
    this.stopSessionTranscriptAutomationEvents = null;
    this.stopRsiQualityAlerts?.();
    this.stopRsiQualityAlerts = undefined;
    this.stopTaskResultQueued?.();
    this.stopTaskResultQueued = null;

    // Flush notes to disk

    // Tear down rate-limit cleanup timers so the process can exit cleanly.
    buckets.destroyAll();

    closeXopcDatabase();

    log.debug('Gateway service stopped');
  }

  /**
   * Start processing outbound messages and send through channels
   */
  private async startOutboundProcessor(): Promise<void> {
    log.debug('Starting outbound message processor');
    while (this.running) {
      try {
        const msg = await this.bus.consumeOutbound();
        await this.channelManager.sendQueuedOutboundMessage(msg);
      } catch (error) {
        if (error instanceof MessageBusShutdownError) {
          break;
        }
        const em = error instanceof Error ? error.message : String(error);
        log.error(
          { err: error, errorMessage: em, phase: 'outbound_consume' },
          `Outbound pipeline failed (will retry in 1s): ${em}`,
        );
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }

  // ── Config persistence / hot reload (delegated to GatewayConfigCoordinator) ──

  reloadConfig(): Promise<{ reloaded: boolean; error?: string }> {
    return this.configCoordinator.reloadConfig();
  }

  afterWeixinCredentialsPersisted(): Promise<void> {
    return this.configCoordinator.afterWeixinCredentialsPersisted();
  }

  afterFeishuCredentialsPersisted(): Promise<void> {
    return this.configCoordinator.afterFeishuCredentialsPersisted();
  }

  saveConfig(config: Config, expectedConfig?: Config, beforeCommit?: () => void): Promise<{ saved: boolean; error?: string; persisted?: boolean; conflict?: boolean }> {
    return this.configCoordinator.saveConfig(config, expectedConfig, beforeCommit);
  }

  async syncVoiceLanguage(language: ProductLanguage): Promise<{
    applied: boolean;
    language: ProductLanguage;
    mode: 'auto' | 'manual';
    error?: string;
  }> {
    const mode = this.config.voice?.languageMode ?? 'auto';
    if (mode === 'manual') {
      return { applied: false, language, mode };
    }
    const changed = applyAutomaticVoiceLanguage(this.config, language);
    if (changed) {
      const saved = await this.configCoordinator.saveConfig(this.config);
      if (!saved.saved) {
        return { applied: false, language, mode, error: saved.error ?? 'Failed to save voice language' };
      }
    }
    return { applied: changed, language, mode };
  }

  setExtensionActivationTarget(
    extensionId: string,
    wanted: boolean,
  ): Promise<{ ok: boolean; error?: string; requiresGatewayRestart: boolean }> {
    return this.configCoordinator.setExtensionActivationTarget(extensionId, wanted);
  }

  updateConfig(updates: Partial<Config>): Promise<{ updated: boolean; error?: string }> {
    return this.configCoordinator.updateConfig(updates);
  }

  /**
   * Send message through a channel
   */
  async sendMessage(
    channel: string,
    chatId: string,
    content: string
  ): Promise<{ sent: boolean; messageId?: string }> {
    try {
      await this.channelManager.send({
        channel,
        chat_id: chatId,
        content,
      });
      const messageId = `msg_${Date.now()}`;
      this.emit('message.sent', { channel, chatId, messageId });
      return { sent: true, messageId };
    } catch (error) {
      log.error({ channel, chatId, error }, 'Failed to send message');
      throw error;
    }
  }

  private scheduleChannelsStatusBroadcast(): void {
    if (!this.running || this.stopping || this.channelsStatusTimer) return;
    this.channelsStatusTimer = setTimeout(() => {
      this.channelsStatusTimer = null;
      if (!this.running || this.stopping) return;
      this.emit('channels.status', { channels: this.getChannelsStatus() });
    }, 50);
    this.channelsStatusTimer.unref?.();
  }

  /**
   * Get channel statuses
   */
  getChannelsStatus(): Array<{
    name: string;
    enabled: boolean;
    connected: boolean;
    connecting?: boolean;
    reconnectRequired?: boolean;
    connectionIssue?: ChannelConnectionIssue;
    connectionIssueAccountId?: string;
  }> {
    const runningChannels = new Set(this.channelManager.getRunningChannels());
    const connectingChannels = new Set(this.channelManager.getConnectingChannels());
    const reloadInFlight = this.configCoordinator.isChannelReloadInFlight();
    const channels = this.config.channels as Record<string, { enabled?: boolean } | undefined> | undefined;
    const catalog = this.extensionMetadataSnapshot
      ? buildChannelCatalogFromSnapshot(this.extensionMetadataSnapshot)
      : buildChannelCatalogForConfig(this.config);

    return catalog.entries.map((entry) => {
      const enabled = channels?.[entry.id]?.enabled === true;
      const connected = runningChannels.has(entry.id);
      const plugin = !connected && enabled ? this.channelManager.getPlugin(entry.id) : undefined;
      const reconnectRequired = plugin?.channelRequiresReconnect?.(this.config);
      const connectionProblem = plugin?.channelConnectionProblem?.(this.config);
      const connecting = !connected && enabled && !reconnectRequired && !connectionProblem && (
        connectingChannels.has(entry.id) ||
        (reloadInFlight && getChannelSetupStatus(this.config, entry.id, entry).ready)
      );
      return {
        name: entry.id,
        enabled,
        connected,
        ...(reconnectRequired ? { reconnectRequired: true } : {}),
        ...(connectionProblem ? { connectionIssue: connectionProblem.issue } : {}),
        ...(connectionProblem?.accountId ? { connectionIssueAccountId: connectionProblem.accountId } : {}),
        ...(connecting ? { connecting: true } : {}),
      };
    });
  }

  getRunningChannelIds(): string[] {
    return this.channelManager.getRunningChannels();
  }

  getChannelRuntimePlugin(channelId: string) {
    return this.channelManager.getPlugin(channelId);
  }

  async restartChannel(channelId: string): Promise<void> {
    await this.channelManager.stopChannel(channelId);
    await this.channelManager.startChannel(channelId);
    this.scheduleChannelsStatusBroadcast();
  }

  /**
   * Hub metadata for gateway console (built-in registry + registered channel plugins).
   */
  getChannelsHubMeta(): Array<{
    id: string;
    label: string;
    description: string;
    manageable: boolean;
    order: number;
  }> {
    const catalog = this.extensionMetadataSnapshot
      ? buildChannelCatalogFromSnapshot(this.extensionMetadataSnapshot)
      : buildChannelCatalogForConfig(this.config);

    return catalog.entries.map((entry) => ({
      id: entry.id,
      label: entry.label,
      description: entry.description ?? '',
      manageable: true,
      order: entry.order,
    })).toSorted((a, b) => {
      if (a.order !== b.order) return a.order - b.order;
      return a.id.localeCompare(b.id);
    });
  }

  requestConnectorLearning(
    connectionId: string,
    request?: Parameters<ConnectorLearningCoordinator['enqueueConnection']>[1],
  ): ReturnType<ConnectorLearningCoordinator['enqueueConnection']> {
    return this.connectorLearningCoordinator?.enqueueConnection(connectionId, request) ?? null;
  }

  requestConnectorLearningForToolkit(toolkit: string): ReturnType<ConnectorLearningCoordinator['enqueueToolkit']> {
    return this.connectorLearningCoordinator?.enqueueToolkit(toolkit) ?? [];
  }

  setConnectorLearningPaused(connectionId: string, paused: boolean): number {
    return this.connectorLearningCoordinator?.setPaused(connectionId, paused) ?? 0;
  }

  /**
   * Register graceful shutdown used after spawning a replacement gateway process (foreground CLI server).
   */
  registerGatewayShutdownForRestart(handler: () => Promise<void>): void {
    this.gatewayShutdownForRestart = handler;
  }

  /**
   * Respawn the gateway process when supported (spawn + exit, supervisor exit, or disabled when XOPC_NO_RESPAWN).
   */
  triggerGatewayProcessRestart(): { ok: boolean; mode: string; message?: string } {
    const result = restartGatewayProcessWithFreshPid();
    if (result.mode === 'failed') {
      return { ok: false, mode: result.mode, message: result.detail ?? 'spawn failed' };
    }
    if (result.mode === 'disabled') {
      return {
        ok: false,
        mode: 'disabled',
        message:
          'Process respawn is disabled (XOPC_NO_RESPAWN). Restart the gateway manually (e.g. xopc gateway restart).',
      };
    }
    const shutdown = this.gatewayShutdownForRestart;
    if (!shutdown) {
      return {
        ok: false,
        mode: result.mode,
        message: 'Gateway restart is not available in this process.',
      };
    }
    setImmediate(() => {
      void shutdown().finally(() => {
        process.exit(0);
      });
    });
    return { ok: true, mode: result.mode };
  }

  /**
   * Get health status
   */
  getHealth(): {
    status: string;
    service: string;
    version: string;
    uptime: number;
    ready: boolean;
    httpListening: boolean;
    startupDurationMs: number | null;
    channels: { running: number; total: number };
    configPath: string;
    logs?: {
      dir: string;
      errors24h: number;
      stats: Record<string, number>;
    };
  } {
    const runningChannels = this.channelManager.getRunningChannels();
    const allChannels = this.channelManager.getAllPlugins();
    const logStats = getRuntimeLogStats();
    const readiness = this.readiness.getSnapshot();

    return {
      status: 'ok',
      service: 'xopc-gateway',
      version: PACKAGE_VERSION,
      uptime: Math.floor((Date.now() - this.startTime) / 1000),
      ready: readiness.ready,
      httpListening: readiness.httpListening,
      startupDurationMs: readiness.startupDurationMs,
      channels: {
        running: runningChannels.length,
        total: allChannels.length,
      },
      configPath: this.configPath,
      logs: {
        dir: getLogDir(),
        errors24h: logStats.errorsLast24h,
        stats: logStats.byLevel,
      },
    };
  }

  get isRunning(): boolean {
    return this.running;
  }

  /**
   * Get extension registry for external access (HTTP routes, gateway methods)
   */
  getExtensionRegistry() {
    return this.extensionLoader?.getRegistry();
  }

  /** Extension loader for discovery and frontend asset APIs (may be null if extensions failed to init). */
  getExtensionLoader(): ExtensionLoader | null {
    return this.extensionLoader;
  }

  /**
   * Get model registry for external access (HTTP routes)
   */
  getModelRegistry() {
    const { getModelRegistry } = require('../providers/index.js');
    return getModelRegistry();
  }

  /**
   * Invoke a gateway method registered by extensions
   */
  async invokeGatewayMethod(method: string, params: Record<string, unknown>): Promise<unknown> {
    const registry = this.getExtensionRegistry();
    if (!registry) {
      throw new Error('Extension registry not available');
    }

    const handler = registry.getGatewayMethod(method);
    if (!handler) {
      throw new Error(`Gateway method not found: ${method}`);
    }

    return await handler(params);
  }

  get currentConfig(): Config {
    return this.config;
  }

  get currentWorkspacePath(): string {
    return this.workspacePath;
  }

  get homeIntelligence(): HomeIntelligenceHost {
    if (!this.homeIntelligenceHost) throw new Error('Home intelligence is not running');
    return this.homeIntelligenceHost;
  }

  get messageBusInstance(): MessageBus {
    return this.bus;
  }

  /** Effective HTTP listen port (CLI `--port` override or config default). */
  getEffectiveListenPort(): number {
    return resolveEffectiveGatewayPort(this.config, this.serviceConfig.listenPort);
  }

  get automationServiceInstance(): AutomationService {
    return this.automationService;
  }

  private async reconcileMemoryMaintenanceAutomations(): Promise<void> {
    await reconcileMemoryMaintenanceAutomations({
      config: this.config,
      automationService: this.automationService,
    });
  }

  private executeSystemAutomationAction(input: {
    capability: Extract<AutomationAction, { kind: 'system' }>['capability'];
    runId: string;
  }): { summary: string } {
    if (input.capability === 'personal.proactivity.tick') {
      this.localSignalProducer.scanOnce();
      void this.webWatchProducer.scanDue().catch(err => {
        log.debug({ err, phase: 'web_watch_scan' }, 'Deferred web watch scan');
      });
      void this.matterInvestigator.scanDue().catch(err => {
        log.debug({ err, phase: 'matter_scan' }, 'Deferred matter investigation scan');
      });
      this.personalProactivity.tick();
      this.proactiveHub.tick();
      void this.rsiCapability.scanRecoveredTaskFailures().catch(err => {
        log.debug({ err, phase: 'rsi_recovered_scan' }, 'Deferred RSI recovered-failure scan');
      });
      void this.rsiCapability.scanRepeatedPatterns().catch(err => {
        log.debug({ err, phase: 'rsi_pattern_scan' }, 'Deferred RSI repeated-pattern scan');
      });
      return { summary: 'Personal attention and proactive hub checks queued' };
    }
    if (input.capability === 'proactive.pulse.flush') {
      const digest = this.proactiveHub.flushDigest();
      return { summary: digest ? `Pulse digest created: ${digest.id}` : 'Pulse digest buffer was empty' };
    }
    if (input.capability === 'home.advisor.refresh') {
      const generationId = this.homeIntelligence.requestRefresh('scheduled_refresh', `automation:${input.runId}`);
      return { summary: generationId === 'disabled' ? 'Home AI suggestions are disabled' : `Home advice refresh queued: ${generationId}` };
    }
    const maintenance = this.config.userContext.userModel.maintenance;
    if (!this.config.userContext.enabled || !this.config.userContext.userModel.enabled || !maintenance.enabled) {
      return { summary: 'Memory maintenance is disabled' };
    }
    const jobType = input.capability.slice('memory.'.length) as 'temporal_sweep' | 'daily_reconciliation' | 'weekly_knowledge';
    const result = runMemoryMaintenance({
      jobType,
      limit: maintenance.limit,
      staleRetentionDays: maintenance.staleRetentionDays,
      evidenceThreshold: maintenance.evidenceThreshold,
    });
    if ((jobType === 'daily_reconciliation' || jobType === 'weekly_knowledge') && !result.skipped) {
      void synthesizeConnectedSources({
        config: this.config,
        agentId: resolveDefaultAgentId(),
        trigger: 'maintenance',
      }).then((synthesis) => {
        if (!synthesis.skipped) {
          this.emit('understanding.cross_source.completed', synthesis);
        }
      }).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        log.warn({ err, jobType }, `Scheduled cross-source synthesis failed: ${message}`);
      });
    }
    return { summary: `Memory maintenance completed: ${JSON.stringify(result.metrics)}` };
  }

  get notesServiceInstance(): NotesService {
    return this.notesService;
  }

  get sessionIndexInstance(): SessionIndex {
    return this.sessionIndex;
  }

  get proactiveHubInstance(): ProactiveHubService {
    return this.proactiveHub;
  }

  get matterInvestigatorInstance(): MatterInvestigatorService {
    return this.matterInvestigator;
  }

  get rsiCapabilityInstance(): RsiCapabilityService {
    return this.rsiCapability;
  }

  /** Process a message directly through the agent (for CLI mode). */
  async processDirect(content: string, conversationId = resolveAgentMainConversationId({ agentId: getDefaultAgentId() })): Promise<string> {
    return this.agentService.turnDispatcher.processDirect(
      content,
      conversationId,
      { type: 'system', source: 'internal' },
    );
  }

  emit(type: string, payload: unknown): void {
    if (type === 'session.transcript_updated' && payload && typeof payload === 'object' && typeof (payload as { key?: unknown }).key === 'string') {
      this.voiceRealtime.refreshConversation((payload as { key: string }).key);
    }
    if (type === 'config.reload') notifyUserContextChange({ kind: 'policy' });
    if (type === 'connector.learning.updated' && payload && typeof payload === 'object') {
      const job = payload as Record<string, unknown>;
      if (job.status === 'completed'
        && typeof job.sourceInstanceId === 'string'
        && typeof job.updatedAt === 'string') {
        this.homeIntelligenceHost?.sourceChanged({
          sourceInstanceId: job.sourceInstanceId,
          revision: job.updatedAt,
          refresh: this.config.userContext.homeIntelligence.refreshOnContextChange,
        });
      }
    }
    this.realtime.broker.publish('gateway', type, payload);
    let notificationPayload = payload;
    if (type === 'agent.run.ended' && payload && typeof payload === 'object') {
      const event = payload as { conversationId?: string; runId?: string; status?: string; target?: unknown };
      if (event.status === 'success' && event.conversationId && event.runId && getPersonalAgentByConversation(event.conversationId)
        && personalRunDelegated(event.conversationId, event.runId)) return;
      if (event.conversationId && getPersonalAgentByConversation(event.conversationId)) {
        notificationPayload = { ...event, target: { kind: 'chat', conversationId: event.conversationId, personal: true } };
      }
    }
    this.createNotificationService().handleGatewayEvent(type, notificationPayload);
  }

  private async deliverTierSWeixinAlert(
    conversationId: string,
    item: import('../proactive-hub/index.js').ProactiveItem,
  ): Promise<void> {
    const destination = weixinPrivateIdentity(conversationId, this.currentConfig);
    if (!destination) return;
    await this.channelManager.send({
      channel: 'weixin',
      chat_id: destination.peerId,
      content: `【重点关注】${item.title}\n${item.summary}`,
      type: 'message',
      metadata: {
        accountId: destination.accountId,
        conversationId,
        proactiveItemId: item.id,
        strictWeixinIdentity: true,
      },
    }, { skipPersist: true, requireDelivery: true });
  }

  private async deliverWeixinAutomation(conversationId: string, principalId: string, run: import('../automations/index.js').AutomationRun) {
    const destination = weixinPrivateIdentity(conversationId, this.currentConfig);
    if (!destination || destination.principalId !== principalId) throw new Error('The original Weixin notification identity is unavailable or revoked.');
    await this.channelManager.send({ channel: 'weixin', chat_id: destination.peerId,
      content: `${run.automationName} · ${run.status}\n${run.summary ?? run.error ?? '运行结束，无可用结果。'}`,
      type: 'message', metadata: { accountId: destination.accountId, conversationId, automationRunId: run.id, strictWeixinIdentity: true } },
    { skipPersist: true, requireDelivery: true });
  }

  private async handleAutomationRunCompleted(
    run: AutomationRun,
    context: import('../automations/index.js').AutomationRunDeliveryContext,
  ): Promise<void> {
    deliverAutomationCompletion(run, context, this.createNotificationService(), (type, payload) => this.emit(type, payload));
  }

  private startSessionTranscriptEventIngestion(): void {
    this.stopSessionTranscriptAutomationEvents?.();
    this.stopSessionTranscriptAutomationEvents = onSessionTranscriptUpdate((update) => {
      if (!update.conversationId || getSessionMetadata(update.conversationId)?.sourceChannel === 'automation') return;
      this.ingestAutomationEvent({
        type: 'session.transcript.updated',
        source: 'sessions',
        subject: { kind: 'session', id: update.conversationId },
        correlationId: update.conversationId,
        dedupeKey: update.messageId ?? `${update.conversationId}:${Date.now()}`,
        trust: 'system',
        payload: {
          conversationId: update.conversationId,
          messageId: update.messageId,
          hasMessage: update.message !== undefined,
        },
      });
    });
  }

  ingestAutomationEvent(event: AutomationEvent, options?: { targetAutomationIds?: string[] }) {
    return this.automationService.ingestEvent(event, options?.targetAutomationIds);
  }

  private projectAutomationEvent(event: AutomationEventEnvelope): void {
    if (event.source === 'tasks' || event.source === 'projects') {
      this.personalProactivity.ingestEvent(event);
    } else {
      this.proactiveHub.ingestEvent(event);
    }
    this.matterInvestigator.wakeByEvent(event);
    if (event.source === 'local_apps') this.emit(event.type, event.payload);
    if (event.type === 'project.deleted' && typeof event.payload.projectId === 'string') {
      const runIds = event.payload.deletedUnderstandingRunIds;
      if (Array.isArray(runIds) && runIds.every(id => typeof id === 'string')) {
        this._workDiscovery?.abortDeletedProjectRuns(event.payload.projectId, runIds);
      }
    }
    if (event.type === 'note.created' || event.type === 'note.updated' || event.type === 'note.deleted' || event.type === 'task.changed.v2' || event.type === 'task.deleted.v1' || event.type === 'project.changed' || event.type === 'project.created' || event.type === 'project.deleted') {
      const note = event.type.startsWith('note.');
      const project = event.type.startsWith('project.');
      const payload = event.payload as Record<string, unknown>;
      if (typeof payload.sourceEventId === 'string') this.realtime.broker.publish(
        note ? 'resources:notes' : project ? 'resources:projects' : 'resources:tasks', 'resource.changed', {
          eventId: payload.sourceEventId, kind: note ? 'note' : project ? 'project' : 'task',
          id: note ? payload.noteId : project ? payload.projectId : payload.taskId, revision: note ? payload.revision : payload.version,
          operation: event.type === 'task.deleted.v1' || event.type.endsWith('.deleted') ? 'deleted' : event.type.endsWith('.created') ? 'created' : 'updated',
          ...(typeof payload.operationId === 'string' ? { operationId: payload.operationId } : {}),
        });
    }
    if (event.type.startsWith('task.')) this.emit(event.type, event.payload);
    if (this.config.userContext.homeIntelligence.refreshOnContextChange
      && (event.type.startsWith('task.') && event.type !== 'task.collaboration_entry_added'
        || event.type.startsWith('project.'))) {
      const payload = event.payload as Record<string, unknown>;
      const objectId = event.type.startsWith('task.') ? payload.taskId : payload.projectId;
      const revision = payload.version ?? payload.revision ?? 'unknown';
      this.homeIntelligenceHost?.requestRefresh(
        event.type.startsWith('task.') ? 'task_changed' : 'project_changed',
        `domain:${event.type}:${String(objectId)}:${String(revision)}`,
      );
    }
  }

  /**
   * Validate authentication token from request headers.
   * Returns true if auth is disabled (mode: 'none') or token is valid.
   */
  validateAuth(headers?: Record<string, string | string[] | undefined>): boolean {
    const token = extractToken(headers);
    return validateToken(this.auth, token);
  }

  /**
   * Get current auth mode.
   */
  getAuthMode(): 'none' | 'token' | 'password' | 'trusted-proxy' {
    return this.auth.mode;
  }

  /** Resolved gateway auth (mode, credentials, trusted-proxy config). */
  getResolvedAuth(): ResolvedGatewayAuth {
    return this.auth;
  }

  /**
   * Get current auth token (for CLI server integration).
   * Returns undefined if mode is not token.
   */
  getAuthToken(): string | undefined {
    return this.auth.mode === 'token' ? this.auth.token : undefined;
  }

  /**
   * Refresh (regenerate) the gateway auth token.
   * Returns the new token.
   */
  async refreshAuthToken(): Promise<string> {
    if (this.auth.mode !== 'token') {
      throw new Error('Cannot refresh token: auth mode is not token');
    }

    // Generate new token
    const newToken = crypto.randomBytes(24).toString('hex');

    // Update in-memory auth
    this.auth.token = newToken;

    // Update config
    this.config = {
      ...this.config,
      gateway: {
        ...this.config.gateway,
        auth: {
          ...this.config.gateway?.auth,
          mode: 'token',
          token: newToken,
        },
      },
    };

    await this.saveConfig(this.config);

    log.info({ tokenPreview: `${newToken.slice(0, 8)}...` }, 'Gateway token refreshed');

    return newToken;
  }
}
