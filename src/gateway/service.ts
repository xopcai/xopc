import crypto from 'node:crypto';
import { join as joinGatewayPath } from 'node:path';

import type { ClarificationSubmission, SecretSubmissionPayload } from '@xopcai/gateway-contract';

import { listAgentEntries, resolveAgentWorkspaceDir } from '../agent/agent-scope.js';
import { abortAllEmbeddedRuns, activeEmbeddedRunCount } from '../agent/embedded/runs.js';
import { commandRegistry } from '../agent/commands/command-registry.js';
import { drainEmbeddedSessionRunnerShutdowns, evictAllEmbeddedSessionRunners } from '../agent/embedded/session-runner.js';
import { getGatewayBootId, rotateGatewayBootId } from '../infra/gateway-boot-id.js';
import {
  abortAllExternalTurns,
  cancelAllExternalRuntimeAuthFlows,
  getActiveExternalInteractionSnapshot,
  hasActiveExternalTurn,
  revokeAllExternalSessionMcpGrants,
  setActiveExternalMcpGatewayPort,
  warmConfiguredExternalAgentRuntimes,
} from '../agent/external/index.js';
import type { McpConversationSetup } from '../agent/mcp/conversation-setup.js';
import { McpConnectionDrafts } from '../agent/mcp/connection-drafts.js';
import type { AgentService } from '../agent/service.js';
import { AutomationService, type AutomationEvent } from '../automations/index.js';
import { bootstrapApplicationStateSync } from '../agent-catalog/bootstrap/application-state.js';
import {
  browserAssistance,
  rebindBrowserAssistanceSession,
  requireBrowserAssistance,
} from '../browser/assistance.js';
import { getActiveBrowserInputForm } from '../browser/input-forms.js';
import {
  BROWSER_ACTION_APPROVAL_PREFIX,
  BROWSER_VAULT_AUTO_SCOPE_PREFIX,
} from '../browser/browser-approval.js';
import { ManagedBrowserLiveError, ManagedBrowserLiveRuntime } from '../browser/managed-live-runtime.js';
import { shutdownAllManagedChrome } from '../browser/managed-chrome/index.js';
import { BrowserVaultService } from '../browser/vault/browser-vault.js';
import { stagedVaultSaves } from '../browser/vault/staged-save.js';
import { BrowserSessionManager } from '../browser/engine/browser-session-manager.js';
import type { BrowserSetupService } from '../browser/setup/service.js';
import { ChannelManager } from '../channels/manager.js';
import { setPairingBroadcastSink } from '../channels/pairing/pairing-events.js';
import { ChatPreviewService } from '../chat-previews/index.js';
import { ChatScheduleService, runSidecarWatcherCheck, type ChatScheduleSkipReason } from '../chat-schedules/index.js';
import { loadConfig, saveConfig as writeConfigToDisk } from '../config/index.js';
import { resolveConfigPath, resolveStateDir } from '../config/paths.js';
import { getAgentDefaultModelRef, type Config } from '../config/schema.js';
import { getWorkspacePath } from '../config/workspace-path-helpers.js';
import { ConnectionRecoveryService } from '../connectors/connection-recovery-service.js';
import type { ConnectorLearningCoordinator } from '../connectors/understanding/learning-coordinator.js';
import {
  NoteRecordingLiveStreamGateway,
  NoteRecordingsService,
} from '../notes/recordings/index.js';
import {
  EndpointToolRuntime,
  LocalGatewayArtifactBroker,
  type ArtifactBroker,
} from '../endpoint-tools/index.js';
import type { ExtensionLoader } from '../extensions/index.js';
import { MediaGenerationDeliveryService } from '../media/generation-delivery.js';
import { MessageBus } from '../infra/bus/index.js';
import { DomainOutboxDispatcher } from '../infra/domain-outbox-dispatcher.js';
import { configureGatewayHttpProxy } from '../infra/http-proxy-env.js';
import { scheduleGatewayUpdateCheck } from '../infra/update-startup.js';
import { LocalAppService, MobileAppBuildCoordinator } from '../local-apps/index.js';
import { McpRunCallbackDispatcher } from '../mcp/run-callbacks.js';
import { MusicGenerationWorker } from '../music-generation/worker.js';
import { NotesService, NotesStore } from '../notes/index.js';
import { NotificationService } from '../notifications/service.js';
import { flushTracing } from '../observability/runtime.js';
import { PACKAGE_VERSION } from '../package-version.js';
import { allowsAssistantTaskNotification, assistantRunDelegated } from '../assistant/notifications.js';
import { getAssistantByConversation } from '../assistant/repository.js';
import type { ProactiveHubService } from '../proactive-hub/index.js';
import { ProjectService } from '../projects/index.js';
import { ModelCatalogSyncService } from '../providers/model-catalog-sync-service.js';
import { getXopcCloudCatalogCoordinator } from '../providers/xopc-cloud-catalog-coordinator.js';
import { applyXopcCloudCapabilitySetup } from './xopc-cloud-capability-setup.js';
import {
  ensureCloudCellCapabilitiesConfigured,
  ensureCloudCellCatalogWarm,
  registerCloudCellCapabilitySetupRunner,
} from './cloud-cell/cloud-cell-catalog-warm.js';
import { CloudStateSyncService } from './cloud-cell/cloud-cell-state-sync.js';
import type { CloudCellRuntimeHooks } from './cloud-cell/cloud-cell-control.js';
import { isCloudCellMode } from './security/cloud-edge-assertion.js';
import { BrowserPreviewRuntime } from '../realtime/browser-preview.js';
import { RealtimeRuntime } from '../realtime/runtime.js';
import { TuiTerminalWsGateway } from './tui-terminal-ws.js';
import { getExposureManager } from '../remote-access/exposure-manager.js';
import { resolveAgentMainConversationId } from '../routing/agent-session-key.js';
import { getDefaultAgentId } from '../routing/resolve-route.js';
import { SecretRequests } from '../secrets/index.js';
import type { SelfConfigService } from '../self-config/index.js';
import { SessionIndex } from '../session/index.js';
import { SpaceWorker } from '../space/worker.js';
import {
  AI_USAGE_RETENTION_MS,
  markStaleAiUsageEventsUnknown,
  pruneAiUsageEvents,
} from '../storage/sqlite/ai-usage-repository.js';
import { isBrowserSessionActive } from '../storage/sqlite/browser-session-repository.js';
import { getTunnelBrowserOrigin, TUNNEL_BROWSER_PREFIX } from './security/tunnel-browser.js';
import {
  buildConversationUnreadEventPayload,
  updateConversationReadCursor,
  type ConversationUnreadDomain,
  type ConversationUnreadReason,
} from '../storage/sqlite/conversation-unread-repository.js';
import { safeEqualSecret } from './security/secret-equal.js';
import { GATEWAY_SCOPES } from './security/gateway-scopes.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { ImportRepository } from '../storage/sqlite/import-repository.js';
import { ImportSelectionRepository } from '../storage/sqlite/import-selection-repository.js';
import { closeXopcDatabase } from '../storage/sqlite/index.js';
import { getMemoryFileStore } from '../memory-store/index.js';
import { getActiveClarification } from '../storage/sqlite/clarification-wait-repository.js';
import { getActiveConnectionWait } from '../storage/sqlite/connection-wait-repository.js';
import { listSecretRequests } from '../storage/sqlite/secret-request-repository.js';
import { getSessionPreparation } from '../storage/sqlite/session-creation-repository.js';
import { findSessionInput, listActiveSessionInputExecutions } from '../storage/sqlite/session-input-repository.js';
import { upsertRestartSentinel } from '../storage/sqlite/restart-sentinel-repository.js';
import { readCurrentTranscriptId } from '../storage/sqlite/session-instance-repository.js';
import { getSessionMetadata } from '../storage/sqlite/session-repository.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import type { TaskConversationRepository } from '../tasks/task-conversation-repository.js';
import { onTaskResultQueued } from '../tasks/task-result-delivery-repository.js';
import type { TaskRunDispatcher } from '../tasks/task-run-dispatcher.js';
import { wireTunnelEventsToGateway } from '../tunnel/gateway-lifecycle.js';
import { stopP2pLinkExposure, wireP2pLinkEventsToGateway } from '../p2p-link/index.js';
import { sanitizeTunnelConfig } from '../tunnel/tunnel-config.js';
import { notifyUserContextChange } from '../user-context/changes.js';
import { createLogger, getLogDir, getRuntimeLogStats, runLogMaintenance } from '../utils/logger.js';
import { subscribeToLogs } from '../utils/logger/log-stream.js';
import { VideoGenerationWorker } from '../video-generation/worker.js';
import {
  inferProductLanguageFromEnvironment,
  initializeVoiceDefaults,
  type ProductLanguage,
} from '../voice/language-profile.js';
import type { VoiceRealtimeRuntime } from '../voice/realtime/runtime.js';
import {
  assertGatewayAuthConfigured,
  extractToken,
  resolveGatewayAuth,
  validateToken,
  type ResolvedGatewayAuth,
} from './auth.js';
import { registerClarificationChannelRuntime } from './clarify-runtime.js';
import { sweepStaleWorktrees } from '../execution-environments/worktree-gc.js';
import { getGatewayFileSpaceService } from './files/file-space-service.js';
import { resolveEffectiveGatewayPort } from './host.js';
import { resolveReverseProxyPublicUrl } from './public-url.js';
import { buckets, isGatewayStrictSecurityEnabled } from './rate-limit/index.js';
import { restartGatewayProcessWithFreshPid } from './respawn.js';
import { assertGatewayRuntimeConfig } from './runtime-config.js';
import { auditGatewayConfig } from './security/audit.js';
import type { GatewayPrincipal } from './security/gateway-principal.js';
import { assertGatewayAuthNotKnownWeak } from './security/known-weak-secrets.js';
import { GatewayAgentRunner } from './service/agent-runner.js';
import { createGatewayAgentService } from './service/agent-service-factory.js';
import { checkAppContextAccess, prepareAppContext } from './service/app-context-access.js';
import {
  GatewayChannelExtensionCoordinator,
  runDeferredChannelStartupAfterHttpListen,
} from './service/channel-extension-coordinator.js';
import { GatewayConfigCoordinator } from './service/config-coordinator.js';
import {
  createGatewaySideChatSuite,
} from './service/domain-workers-coordinator.js';
import { GatewayMarketplaceService } from './service/marketplace-service.js';
import { GatewayProactiveAutomationCoordinator } from './service/proactive-automation-coordinator.js';
import { SessionPreparationWorker } from './service/session-preparation-worker.js';
import { GatewaySessionsApi } from './service/sessions-api.js';
import { DesktopPowerBridgeStore } from './desktop-power-state.js';
import { GatewaySetupServicesCoordinator } from './service/setup-services-coordinator.js';
import {
  createGatewayTaskRunDispatcher,
  createTaskMainUpdateDispatchTask,
  createTaskResultDispatchTask,
  createTaskRunDispatchTask,
  ensureGatewayTaskConversation,
} from './service/task-dispatch-coordinator.js';
import { createGatewayTurnContextResolver } from './service/turn-context-resolver.js';
import type { GatewayServiceConfig } from './service/types.js';
import {
  createGatewayVoiceRealtimeRuntime,
  syncGatewayVoiceLanguage,
} from './service/voice-realtime-factory.js';
import type { EphemeralSideChatManager, SideChatPromotionService, SideChatRunService } from './side-chat/index.js';
import { GatewayReadiness, type GatewayReadinessSnapshot } from './startup-readiness.js';
import { createGatewayStartupTrace, type GatewayStartupTrace } from './startup-trace.js';
import { stopTailscaleExposure } from './tailscale-lifecycle.js';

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
  private chatSchedules: ChatScheduleService;
  private notesService: NotesService;
  private sessionIndex: SessionIndex;
  private running = false;
  private stopping = false;
  private startTime = Date.now();
  private workspacePath: string;
  private readonly configCoordinator: GatewayConfigCoordinator;
  private readonly setupCoordinator: GatewaySetupServicesCoordinator;
  private readonly channelExtensionCoordinator: GatewayChannelExtensionCoordinator;
  private readonly proactiveAutomationCoordinator: GatewayProactiveAutomationCoordinator;
  private readonly cloudStateSync = new CloudStateSyncService();
  private readonly modelCatalogSync = new ModelCatalogSyncService({
    onUpdated: (modelCount) => this.emit('model-catalog.updated', { modelCount }),
    getConfig: () => this.config,
  });

  private auth: ResolvedGatewayAuth;

  readonly desktopPower = new DesktopPowerBridgeStore();

  readonly artifactBroker: ArtifactBroker = new LocalGatewayArtifactBroker({
    rootDir: joinGatewayPath(resolveStateDir(), 'endpoint-artifacts'),
    resolveBaseUrl: () =>
      resolveReverseProxyPublicUrl(this.config)
      ?? `http://127.0.0.1:${resolveEffectiveGatewayPort(this.config)}`,
  });
  readonly endpointTools = new EndpointToolRuntime({
    artifactBroker: this.artifactBroker,
    onInteractionChanged: ({ conversationId, actorPrincipalId }) => {
      if (!this.stopping) this.realtime.broker.publish('sessions', 'session.endpoint.interactions.changed',
        { conversationId }, undefined, { principalId: actorPrincipalId, scope: 'device.self' });
    },
  });
  readonly secretRequests = new SecretRequests();
  private isRealtimePrincipalActive = (principalId: string): boolean => {
    if (principalId.startsWith(TUNNEL_BROWSER_PREFIX)) {
      const origin = getTunnelBrowserOrigin();
      try { return !!origin && isBrowserSessionActive(principalId.slice(TUNNEL_BROWSER_PREFIX.length), this.auth, origin); }
      catch { return false; }
    }
    if (!principalId.startsWith('browser:')) return true;
    try { return isBrowserSessionActive(principalId.slice('browser:'.length), this.auth); } catch { return false; }
  };
  private readonly managedBrowserRuntimes = new Map<string, BrowserSessionManager>();
  private readonly managedBrowserRecoveryInflight = new Map<string, Promise<ReturnType<ManagedBrowserLiveRuntime['status']>>>();
  readonly browserPreviews = new BrowserPreviewRuntime(
    (conversationId) => this.agentRunner?.getActiveRunId(conversationId),
    (conversationId, target, available) => {
      if (this.managedBrowserLive.available(conversationId)) return;
      const payload = {
        conversationId,
        available,
        mode: 'extension' as const,
        interactive: false,
        webrtcAvailable: available,
        status: available ? ('running' as const) : ('ended' as const),
        runId: target?.runId,
        browserSessionId: target?.browserSessionId,
        previewTargetId: target?.previewTargetId,
        url: target?.origin ?? '',
        title: target?.origin ?? '',
        viewport: { width: 1280, height: 720, dpr: 1, preset: 'desktop' as const, version: 1 },
        ownControl: false,
        controlEpoch: 0,
        privacyPaused: false,
      };
      this.realtime.broker.publish(`session:${conversationId}`, 'browser.live.updated', payload);
      this.realtime.broker.publish('sessions', 'browser.live.updated', payload);
    },
  );
  readonly browserVault = new BrowserVaultService();
  readonly managedBrowserLive = new ManagedBrowserLiveRuntime({
    isRunActive: (conversationId) => Boolean(this.agentRunner?.getActiveRunId(conversationId)),
    getActiveRunId: (conversationId) => this.agentRunner?.getActiveRunId(conversationId),
    waitForIdle: (conversationId) => this.managedBrowserRuntimes.get(conversationId)?.waitForIdle(conversationId) ?? Promise.resolve(),
    pinSession: (conversationId) => this.managedBrowserRuntimes.get(conversationId)?.pinSession(conversationId),
    unpinSession: (conversationId) => this.managedBrowserRuntimes.get(conversationId)?.unpinSession(conversationId),
    setHumanControlled: (conversationId, active) => this.managedBrowserRuntimes.get(conversationId)?.setHumanControlled(conversationId, active),
    markProtectedValues: (conversationId, values) => this.managedBrowserRuntimes.get(conversationId)?.markProtectedValues(conversationId, values),
    suspendForTakeover: (conversationId, checkpoint) => {
      const runId = this.agentRunner?.getActiveRunId(conversationId);
      if (!runId) return;
      requireBrowserAssistance(
        conversationId,
        runId,
        `managed-takeover:${runId}`,
        hasActiveExternalTurn(conversationId) ? { ...checkpoint, toolSurface: 'mcp' } : checkpoint,
        false,
      );
      void this.agentRunner.abortAgentRun(runId).catch(() => {});
    },
    resumeBrowserAssistance: (conversationId, waitId) => this.resumeBrowserAssistance(conversationId, waitId),
    abortRun: async (conversationId, runId) => {
      if (runId && this.agentRunner?.getActiveRunId(conversationId) === runId) {
        await this.agentRunner.abortAgentRun(runId).catch(() => {});
      }
    },
    onStatusChanged: (conversationId, snapshot) => {
      const payload = { conversationId, ...snapshot };
      this.realtime.broker.publish(`session:${conversationId}`, 'browser.live.updated', payload);
      this.realtime.broker.publish('sessions', 'browser.live.updated', payload);
    },
    onTakeoverChanged: (conversationId, view) => {
      this.publishBrowserInteractionEvent(conversationId, 'browser_takeover', view);
    },
  });
  readonly realtime = new RealtimeRuntime(
    this.endpointTools,
    this.isRealtimePrincipalActive,
    this.browserPreviews,
    this.managedBrowserLive,
  );
  readonly noteRecordingLiveStreams = new NoteRecordingLiveStreamGateway({
    getConfig: () => this.config,
    principalActive: this.isRealtimePrincipalActive,
    emit: (type, payload) => this.emit(type, payload),
  });
  readonly tuiTerminalWs = new TuiTerminalWsGateway({
    isPrincipalActive: this.isRealtimePrincipalActive,
  });
  readonly voiceRealtime: VoiceRealtimeRuntime = createGatewayVoiceRealtimeRuntime({
    getSessionIndex: () => this.sessionIndex,
    getConfig: () => this.config,
    getAgentRunner: () => this.agentRunner,
    getConnectionRecovery: () => this.connectionRecovery,
    dispatchTaskRuns: () => this.dispatchTaskRuns(),
    realtime: this.realtime,
    isPrincipalActive: this.isRealtimePrincipalActive,
    emit: (type, payload) => this.emit(type, payload),
  });

  private stopGatewayUpdateCheck: (() => void) | null = null;
  private gatewayShutdownForRestart: ((opts?: { mode?: 'stop' | 'restart'; reason?: 'graceful_restart' | 'update' }) => Promise<void>) | null = null;

  private lastDeferredChannelConnectIds: string[] = [];
  private lastChannelConnectDeferMode: 'auto' | 'off' | 'explicit' = 'auto';
  private lastChannelConnectDeferSource: 'off' | 'explicit' | 'meta' = 'off';

  private readonly readiness = new GatewayReadiness();
  private startupTrace: GatewayStartupTrace | null = null;
  private mcpRunCallbacks: McpRunCallbackDispatcher | null = null;
  private taskRunDispatcher: TaskRunDispatcher | null = null;
  private taskRunDispatchTimer: ReturnType<typeof setInterval> | null = null;
  private notificationService: NotificationService | null = null;
  private stopTaskResultQueued: (() => void) | null = null;
  private stopRealtimeLogBridge: (() => void) | null = null;
  private logMaintenanceStartupTimer: ReturnType<typeof setTimeout> | null = null;
  private logMaintenanceInterval: ReturnType<typeof setInterval> | null = null;
  private stopMemoryChangeBridge: (() => void) | null = null;
  private memoryChangeDebounceTimer: NodeJS.Timeout | null = null;
  private readonly lastPublishedUnreadFingerprint = new Map<string, string>();

  readonly agentRunner: GatewayAgentRunner;
  readonly sessionPreparations = new SessionPreparationWorker(this);

  readonly sideChats: EphemeralSideChatManager;
  readonly sideChatRuns: SideChatRunService;
  readonly sideChatPromotions: SideChatPromotionService;
  readonly sessions: GatewaySessionsApi;
  readonly marketplace: GatewayMarketplaceService;
  readonly projects: ProjectService;

  readonly noteRecordings: NoteRecordingsService;
  readonly localApps: LocalAppService;
  readonly mobileAppBuilds: MobileAppBuildCoordinator;
  readonly chatPreviews: ChatPreviewService;

  private readonly spaceWorker = new SpaceWorker();
  private readonly musicGenerationWorker = new MusicGenerationWorker(() => this.currentConfig);
  private readonly videoGenerationWorker = new VideoGenerationWorker(() => this.currentConfig);
  private readonly mediaGenerationDelivery = new MediaGenerationDeliveryService({
    publishRealtime: (topic, event, data) => {
      this.realtime.broker.publish(topic, event, data);
    },
    deliverOutbound: (msg) => this.channelManager.send(msg, { skipPersist: true, requireDelivery: true }),
  });

  private readonly taskRunDispatch: () => void;
  private readonly taskMainUpdateDispatch: () => void;
  private readonly taskResultDispatch: () => void;

  constructor(private serviceConfig: GatewayServiceConfig = {}) {
    this.bus = new MessageBus();
    this.configPath = serviceConfig.configPath || resolveConfigPath();
    bootstrapApplicationStateSync();
    this.config = loadConfig(this.configPath);
    this.endpointTools.setProvidersEnabled(this.config.gateway?.deviceProvidersEnabled !== false);
    configureGatewayHttpProxy(this.config.gateway.outboundProxy);
    let bootstrapConfigChanged = initializeVoiceDefaults(this.config, inferProductLanguageFromEnvironment());
    if (sanitizeTunnelConfig(this.config)) {
      bootstrapConfigChanged = true;
    }
    if (bootstrapConfigChanged) {
      void writeConfigToDisk(this.config, this.configPath).catch((err) => {
        const em = err instanceof Error ? err.message : String(err);
        log.warn({ err, phase: 'bootstrap_config_init', errorMessage: em }, `Bootstrap config persist failed: ${em}`);
      });
    }

    this.auth = resolveGatewayAuth({ authConfig: this.config.gateway?.auth });
    assertGatewayAuthConfigured(this.auth);
    assertGatewayAuthNotKnownWeak(this.auth);
    this.configureRealtimeExtensions();

    const gatewayPort = this.getEffectiveListenPort();
    const runtimeConfig = assertGatewayRuntimeConfig({
      cfg: this.config,
      auth: this.auth,
      bindOverride: serviceConfig.listenBind,
      port: gatewayPort,
    });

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

    this.workspacePath = getWorkspacePath(this.config) || './workspace';
    this.channelManager = new ChannelManager(this.config, this.bus);
    this.channelManager.setStatusChangeListener(() => this.channelExtensionCoordinator.scheduleChannelsStatusBroadcast());

    this.channelExtensionCoordinator = new GatewayChannelExtensionCoordinator({
      bus: this.bus,
      channelManager: this.channelManager,
      workspacePath: this.workspacePath,
      getConfig: () => this.config,
      isRunning: () => this.running,
      isStopping: () => this.stopping,
      isChannelReloadInFlight: () => this.configCoordinator.isChannelReloadInFlight(),
      deferChannelConnectUntilAfterHttp: this.serviceConfig.deferChannelConnectUntilAfterHttp === true,
      modelCatalogSync: this.modelCatalogSync,
      getStartupTrace: () => this.startupTrace,
      emit: (type, payload) => this.emit(type, payload),
    });
    this.channelExtensionCoordinator.initializeExtensionLoader();

    this.sessionIndex = new SessionIndex({ config: this.config });
    this.automationService = new AutomationService();
    this.chatSchedules = new ChatScheduleService();
    this.notesService = new NotesService(new NotesStore());
    this.projects = new ProjectService();

    this.noteRecordings = new NoteRecordingsService({
      notesService: this.notesService,
      getConfig: () => this.config,
      emit: (type, payload) => this.emit(type, payload),
    });

    this.localApps = new LocalAppService({
      projects: this.projects,
      workspaceRoot: this.workspacePath,
      getConfig: () => this.config,
      saveConfig: (cfg) => this.saveConfig(cfg),
      getExtensionLoader: () => this.channelExtensionCoordinator.extensionLoader,
      emit: (type, payload) => this.emit(type, payload),
    });
    this.mobileAppBuilds = new MobileAppBuildCoordinator({
      localApps: this.localApps,
      submitSessionInput: (input) => this.submitSessionInput({
        conversationId: input.conversationId,
        clientMessageId: input.clientMessageId,
        delivery: input.delivery,
        content: input.content,
        attachments: input.attachments,
        origin: input.origin,
      }),
      emit: (type, payload) => this.emit(type, payload),
    });
    this.chatPreviews = new ChatPreviewService({ localApps: this.localApps });

    this.setupCoordinator = new GatewaySetupServicesCoordinator({
      lockTarget: this,
      getConfig: () => this.currentConfig,
      saveConfig: (next, expected) => this.saveConfig(next, expected),
      getWorkspace: () => this.workspacePath,
      getConfigPath: () => this.getHealth().configPath,
      getEffectiveListenPort: () => this.getEffectiveListenPort(),
      getChannelManager: () => this.channelManager,
      getAgentRunner: () => this.agentRunner,
      getOptionalAgentService: () => this._agentService,
      endpointTools: this.endpointTools,
      desktopPower: this.desktopPower,
      refreshAgentCatalog: () => this.refreshAgentCatalog(),
      emit: (type, payload) => this.emit(type, payload),
    });

    this.agentRunner = new GatewayAgentRunner({
      secretRequests: this.secretRequests,
      canResumeDeviceInteraction: (conversationId, checkpoint) =>
        this.endpointTools.canResumeDeviceInteraction(conversationId, checkpoint),
      issueDeviceGrantForApproval: (conversationId, request) =>
        this.endpointTools.issueDeviceGrantForApproval(conversationId, request),
      isDeviceForeground: (endpointId) =>
        this.endpointTools.registry.get(endpointId)?.availability === 'foreground',
      afterConnectionResume: (input, status) =>
        this.mcpSetup.completeContinuation(
          input,
          status === 'ok'
            ? this.agentService.getLastAssistantPlainText(input.conversationId)
            : '连接已保存，但后续读取未完成。请在原微信私聊查看状态或重试；尚未验证业务结果。',
        ),
      canTransitionBrowserVaultDenyToTakeover: (conversationId) => Boolean(
        this.managedBrowserRuntimes.get(conversationId)?.getSessionId(conversationId)
        ?? this.managedBrowserLive.status(conversationId, 'owner')?.browserSessionId,
      ),
      onBrowserVaultApprovalDecision: (wait, decision) => {
        if (!wait.originToolCallId.startsWith(BROWSER_ACTION_APPROVAL_PREFIX)) return;
        const signature = wait.approval?.rememberScope?.signature;
        const credentialId = signature?.startsWith(BROWSER_VAULT_AUTO_SCOPE_PREFIX)
          ? signature.slice(BROWSER_VAULT_AUTO_SCOPE_PREFIX.length)
          : undefined;
        if (decision === 'approve_session' && credentialId) {
          try {
            const meta = this.browserVault.getMeta(credentialId);
            if (meta && !meta.sensitiveOrigin && meta.policy !== 'auto') {
              this.browserVault.update(credentialId, { policy: 'auto' });
            }
          } catch (err) {
            log.warn({ err, credentialId, conversationId: wait.conversationId }, 'Failed to upgrade Vault credential policy to auto');
          }
          return;
        }
        if (decision === 'deny') {
          if (credentialId) {
            try {
              const meta = this.browserVault.getMeta(credentialId);
              if (meta) {
                this.browserVault.recordAudit({
                  action: 'denied',
                  credentialId: meta.id,
                  origin: meta.origin,
                  actorKind: 'owner',
                  actorLabel: meta.label,
                  conversationId: wait.conversationId,
                  outcome: 'denied',
                  detail: 'User chose manual browser takeover instead of autofill',
                });
              }
            } catch {
              // Best-effort audit record.
            }
          }
          const runtime = this.managedBrowserRuntimes.get(wait.conversationId);
          const liveSnapshot = this.managedBrowserLive.status(wait.conversationId, 'owner');
          const browserSessionId = runtime?.getSessionId(wait.conversationId) ?? liveSnapshot?.browserSessionId;
          if (!browserSessionId) return;
          const url = liveSnapshot?.url || wait.approval?.target || '';
          const title = liveSnapshot?.title || '';
          try {
            requireBrowserAssistance(wait.conversationId, wait.originRunId, `${wait.originToolCallId}:manual`, {
              browserSessionId,
              category: 'login',
              reason: '用户选择手动登录，请在浏览器中完成登录后交还控制权。',
              url,
              title,
            }, false);
            runtime?.pinSession(wait.conversationId);
            this.managedBrowserLive.notifyNeedsUser(wait.conversationId);
            runtime?.focusNativeWindowIfAvailable(wait.conversationId);
          } catch (err) {
            log.warn({ err, conversationId: wait.conversationId }, 'Failed to transition denied Vault approval into browser takeover');
          }
        }
      },
      onSessionInputSettled: (settled) => {
        this.chatSchedules.onAgentRunSettled(settled);
      },
      continueConnection: (wait, idempotencyKey) => this.connectionRecovery.continueObjective(wait, idempotencyKey),
      cancelConnection: (wait) => this.connectionRecovery.cancelObjective(wait),
      validateConnectionResume: async (input) => {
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
      resolveTurnContext: createGatewayTurnContextResolver({
        sessionIndex: this.sessionIndex,
        notesService: this.notesService,
        noteRecordings: this.noteRecordings,
        endpointTools: this.endpointTools,
        getConfig: () => this.config,
        getFileSpaces: () => getGatewayFileSpaceService(this),
      }),
      emit: (type, payload) => this.emit(type, payload),
      publishRealtime: (topic, event, data, audience) => {
        this.realtime.broker.publish(topic, event, data, undefined, audience);
      },
      completeRealtimeTopic: (topic) => this.realtime.completeTopic(topic),
    });

    this.endpointTools.targets.onChange(conversationId => {
      if (!this.stopping) this.realtime.broker.publish('sessions', 'session.endpoint.target.changed', { conversationId });
    });
    this.endpointTools.jobs.onChange(() => {
      // A global invalidation carries no identifiers or job contents. REST checks the reader on each fetch.
      if (!this.stopping) this.realtime.broker.publish('gateway', 'execution.job.updated', {});
    });
    this.endpointTools.registry.onChange(() => {
      if (!this.stopping) this.realtime.broker.publish('gateway', 'endpoint.registry.changed', {});
    });
    this.endpointTools.registry.onAvailabilityChange((endpointId, availability) => {
      if (this.stopping) return;
      this.agentRunner.handleEndpointAvailabilityChange(endpointId, availability);
    });

    const sideChatSuite = createGatewaySideChatSuite({
      sessionIndex: this.sessionIndex,
      agentRunner: this.agentRunner,
      realtime: this.realtime,
      getAgentService: () => this.ensureAgentService(),
      getWorkspacePath: () => this.currentWorkspacePath,
    });
    this.sideChats = sideChatSuite.sideChats;
    this.sideChatRuns = sideChatSuite.sideChatRuns;
    this.sideChatPromotions = sideChatSuite.sideChatPromotions;

    this.sessions = new GatewaySessionsApi({
      sessionIndex: this.sessionIndex,
      getAgentService: () => this.ensureAgentService(),
      getActiveWebchatRunId: (sk) => this.agentRunner.getActiveRunId(sk),
      listActiveWebchatRuns: () => this.agentRunner.listActiveRuns(),
      listActiveExecutions: () => this.agentRunner.listActiveExecutions(),
      onSessionReset: (conversationId) => {
        this.chatSchedules.pauseOnTranscriptReset(conversationId);
      },
      onSessionDeleted: (conversationId) => {
        void this.sideChats.disposeByParent(conversationId).catch((err) => {
          log.warn({ err, conversationId, phase: 'side_chat_parent_delete' }, 'Side chat cleanup after session deletion failed');
        });
      },
    });

    const getChatQueueBlockReason = (conversationId: string): ChatScheduleSkipReason | null => {
      if (
        getActiveClarification(conversationId)
        || getActiveExternalInteractionSnapshot(conversationId)?.clarification
      ) {
        return 'awaiting_clarification';
      }
      if (listSecretRequests(conversationId).some((req) => req.status === 'pending')) {
        return 'awaiting_secret';
      }
      if (
        getActiveConnectionWait(conversationId)
        || this.voiceRealtime?.hasConversation(conversationId)
        || getSessionPreparation(conversationId)?.state === 'preparing'
      ) {
        return 'session_blocked';
      }
      return null;
    };

    const getChatBusySkipReason = (conversationId: string): ChatScheduleSkipReason | null => {
      const inputState = this.agentRunner.getSessionInputState(conversationId);
      if (
        this.agentRunner.hasActiveRun(conversationId)
        || hasActiveExternalTurn(conversationId)
        || Boolean(inputState.activeRunId)
      ) {
        return 'active_run';
      }
      if (inputState.inputs.some((item) => item.status === 'queued' || item.status === 'running' || item.status === 'injecting')) {
        return 'queued_inputs';
      }
      return getChatQueueBlockReason(conversationId);
    };

    this.chatSchedules.setDeps({
      getSession: (conversationId) => {
        const meta = getSessionMetadata(conversationId);
        return meta?.transcriptId ? { conversationId: meta.key, transcriptId: meta.transcriptId } : null;
      },
      getBusySkipReason: getChatBusySkipReason,
      isSessionInputPending: (conversationId, sessionInputId) =>
        this.agentRunner.getSessionInputState(conversationId).inputs.some(
          (item) => item.id === sessionInputId && (item.status === 'queued' || item.status === 'running' || item.status === 'injecting'),
        ),
      runWatcherCheck: ({ schedule, roundNumber }) =>
        runSidecarWatcherCheck({
          schedule,
          roundNumber,
          getConfig: () => this.config,
          expandSkillText: (text) =>
            this.agentService?.expandSkillTextForSession(schedule.conversationId, text, schedule.watcherAgentId)
            ?? text,
        }),
      submitScheduledInputIfIdle: async (input) => {
        const result = await this.agentRunner.inputs.submitIfIdle(
          {
            conversationId: input.conversationId,
            expectedTranscriptId: input.expectedTranscriptId,
            clientMessageId: input.clientMessageId,
            delivery: 'next',
            content: input.content,
            sourceContexts: input.sourceContexts,
            origin: { type: 'system', source: 'automation' },
          },
          () => (input.busyPolicy === 'queue'
            ? getChatQueueBlockReason(input.conversationId)
            : getChatBusySkipReason(input.conversationId)),
        );
        if (!result.ok) {
          if (result.code === 'SESSION_BUSY') {
            return { ok: false, skipReason: result.skipReason };
          }
          if (result.code === 'QUEUE_FULL') {
            return { ok: false, skipReason: 'queued_inputs' };
          }
          throw new Error(`Scheduled input rejected (${result.code})`);
        }
        const sessionInputId = result.sessionInputId ?? input.clientMessageId;
        const submittedRow = result.state.inputs.find((item) => item.id === sessionInputId);
        // Only bind an agentRunId belonging to THIS input (never the active run we queued behind).
        const ownAgentRunId = submittedRow?.runId ?? (input.busyPolicy === 'queue' ? undefined : result.state.activeRunId);
        return {
          ok: true,
          sessionInputId,
          agentRunId: ownAgentRunId,
        };
      },
      onScheduleUpdated: (event) => {
        this.emit('session.schedule.updated', event);
        this.realtime.broker.publish('sessions', 'session.schedule.updated', event);
      },
    });

    this.marketplace = new GatewayMarketplaceService({
      getConfig: () => this.config,
      getAgentService: () => this.ensureAgentService(),
      getExtensionLoader: () => this.channelExtensionCoordinator.extensionLoader,
      getChannelManager: () => this.channelManager,
      getWorkspacePath: () => this.currentWorkspacePath,
      saveConfig: (cfg) => this.saveConfig(cfg),
      emit: (type, payload) => this.emit(type, payload),
      onStateMutated: (reason) => this.markCloudStateDirty(reason),
    });

    this.proactiveAutomationCoordinator = new GatewayProactiveAutomationCoordinator({
      getConfig: () => this.config,
      saveConfig: (cfg) => this.saveConfig(cfg),
      configLockTarget: this,
      getWorkspacePath: () => this.currentWorkspacePath,
      isStopping: () => this.stopping,
      agentRunner: this.agentRunner,
      voiceRealtime: this.voiceRealtime,
      realtime: this.realtime,
      sessionIndex: this.sessionIndex,
      projects: this.projects,
      channelManager: this.channelManager,
      automationService: this.automationService,
      getAgentService: () => this.agentService,
      getNotificationService: () => this.createNotificationService(),
      dispatchTaskRuns: () => this.dispatchTaskRuns(),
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
        this.setupCoordinator.reconcileWeixinScopes();
      },
      getAgentService: () => this.ensureAgentService(),
      getChannelManager: () => this.channelManager,
      getExtensionLoader: () => this.channelExtensionCoordinator.extensionLoader,
      getChannelsStatus: () => this.getChannelsStatus(),
      emit: (type, payload) => this.emit(type, payload),
    });

    this.taskRunDispatch = createTaskRunDispatchTask({
      resumePendingMcpSetup: () => this.setupCoordinator.resumePendingMcpSetupIfInitialized(),
      notesService: this.notesService,
      projects: this.projects,
      dispatchTaskEvents: () => this.dispatchTaskEvents(),
      agentRunner: this.agentRunner,
      isStopping: () => this.stopping,
      getTaskRunDispatcher: () => this.createTaskRunDispatcher(),
    });
    this.taskMainUpdateDispatch = createTaskMainUpdateDispatchTask({
      agentRunner: this.agentRunner,
      voiceRealtime: this.voiceRealtime,
      getConfig: () => this.config,
    });
    this.taskResultDispatch = createTaskResultDispatchTask({
      realtime: this.realtime,
      emit: (type, payload) => this.emit(type, payload),
      isStopping: () => this.stopping,
      agentRunner: this.agentRunner,
      voiceRealtime: this.voiceRealtime,
      getConfig: () => this.config,
    });
  }

  private _mcpDrafts: McpConnectionDrafts | null = null;

  getConfig(): Config { return this.config; }
  get mcpSetup(): McpConversationSetup { return this.setupCoordinator.mcpSetup; }
  get mcpDrafts(): McpConnectionDrafts {
    this._mcpDrafts ??= new McpConnectionDrafts({
      readConfig: () => this.config,
      saveConfig: (next, expected) => this.saveConfig(next, expected),
    });
    return this._mcpDrafts;
  }
  getModelCatalogSync(): ModelCatalogSyncService { return this.modelCatalogSync; }
  get selfConfig(): SelfConfigService { return this.setupCoordinator.selfConfig; }
  get browserSetup(): BrowserSetupService { return this.setupCoordinator.browserSetup; }

  get agentService(): AgentService {
    return this.ensureAgentService();
  }

  refreshActionTrustPolicy(): void {
    this._agentService?.refreshActionTrustPolicy();
  }

  refreshUserProfileContext(): void {
    this._agentService?.refreshUserProfileContext();
  }

  refreshAgentCatalog(): void {
    revokeAllExternalSessionMcpGrants();
    this._agentService?.applyRuntimeConfiguration(this.config);
    if (this.running && !this.stopping && !isCloudCellMode()) {
      void warmConfiguredExternalAgentRuntimes().catch(() => undefined);
    }
    this.emit('agent.catalog', {});
  }

  private ensureAgentService(): AgentService {
    if (this._agentService) {
      return this._agentService;
    }
    this._agentService = createGatewayAgentService({
      bus: this.bus,
      workspacePath: this.workspacePath,
      getConfig: () => this.config,
      sessionIndex: this.sessionIndex,
      channelManager: this.channelManager,
      getExtensionLoader: () => this.channelExtensionCoordinator.extensionLoader,
      endpointTools: this.endpointTools,
      realtime: this.realtime,
      browserPreviews: this.browserPreviews,
      managedBrowserLive: this.managedBrowserLive,
      browserVault: this.browserVault,
      managedBrowserRuntimes: this.managedBrowserRuntimes,
      automationService: this.automationService,
      chatSchedules: this.chatSchedules,
      notesService: this.notesService,
      projects: this.projects,
      noteRecordings: this.noteRecordings,
      localApps: this.localApps,
      chatPreviews: this.chatPreviews,
      agentRunner: this.agentRunner,
      getProactiveHub: () => this.proactiveAutomationCoordinator.proactiveHub,
      getBrowserSetup: () => this.browserSetup,
      getMcpSetup: () => this.mcpSetup,
      getSelfConfig: () => this.selfConfig,
      getRunningChannelIds: () => this.getRunningChannelIds(),
      dispatchTaskEvents: () => this.dispatchTaskEvents(),
      dispatchTaskRuns: () => this.dispatchTaskRuns(),
      retryTask: (input) => this.retryTask(input),
      refreshAgentCatalog: () => this.refreshAgentCatalog(),
      markCloudStateDirty: (reason, opts) => this.markCloudStateDirty(reason, opts),
      emit: (type, payload) => this.emit(type, payload),
    });
    this.proactiveAutomationCoordinator.wireAutomationDeps(this._agentService, false);
    return this._agentService;
  }

  private createTaskRunDispatcher(): TaskRunDispatcher {
    if (!this.taskRunDispatcher) {
      this.taskRunDispatcher = createGatewayTaskRunDispatcher({
        ensureTaskConversation: (taskId, options) => this.ensureTaskConversation(taskId, options),
        getConfig: () => this.config,
        getAgentService: () => this.agentService,
        sessionIndex: this.sessionIndex,
        agentRunner: this.agentRunner,
      });
    }
    return this.taskRunDispatcher;
  }

  private createNotificationService(): NotificationService {
    if (!this.notificationService) {
      this.notificationService = new NotificationService({
        publish: (type, payload) => this.realtime.broker.publish('gateway', type, payload),
        allowsNotification: allowsAssistantTaskNotification,
        getConfig: () => this.currentConfig,
      });
    }
    return this.notificationService;
  }

  dispatchTaskRuns(): void {
    if (this.stopping || this.serviceConfig.taskDispatchEnabled === false) return;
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
    return ensureGatewayTaskConversation({ config: this.config, projects: this.projects }, taskId, options);
  }

  dispatchTaskEvents(): void {
    new DomainOutboxDispatcher().drain();
    void this.automationService.dispatchEvents();
  }

  runAgent(...args: Parameters<GatewayAgentRunner['runAgent']>): ReturnType<GatewayAgentRunner['runAgent']> {
    return this.agentRunner.runAgent(...args);
  }

  readonly connectionRecovery = new ConnectionRecoveryService({
    workspaceForSession: conversationId => this.agentService.getResolvedWorkspaceForSession(conversationId),
    getConfig: () => this.config,
    saveConfig: (config) => this.saveConfig(config),
    drain: (conversationId) => { void this.agentRunner.inputs.drain(conversationId); },
  });

  async retryTask(input: import('../tasks/task-retry-service.js').TaskRetryInput) {
    const { retryTask } = await import('../tasks/task-retry-service.js');
    return retryTask(input, { connectionRecovery: this.connectionRecovery, wake: () => this.dispatchTaskRuns() });
  }

  submitSessionInput(...args: Parameters<GatewayAgentRunner['submitSessionInput']>) {
    return this.agentRunner.submitSessionInput(...args);
  }
  resumeBrowserAssistance(conversationId: string, waitId: string, options?: { resumeNote?: string }): void {
    this.agentRunner.inputs.resumeBrowser(conversationId, waitId, options);
    this.emit('browser.assistance.settled', { conversationId, waitId });
  }

  kickBrowserInputResume(conversationId: string, originRunId: string): void {
    this.agentRunner.inputs.kickBrowserInputResume(conversationId, originRunId);
  }

  getBrowserSessionManager(conversationId: string): BrowserSessionManager | undefined {
    return this.managedBrowserRuntimes.get(conversationId) ?? this.agentService?.getBrowserRuntime();
  }

  publishBrowserInteractionEvent(
    conversationId: string,
    event: 'browser_input_form' | 'browser_takeover',
    payload: unknown,
  ): void {
    this.realtime.broker.publish(`session:${conversationId}`, event, payload);
  }

  /**
   * Re-opens a managed browser session on the persisted profile for an open
   * BrowserAssistance wait whose live Playwright instance was previously closed
   * (for example after Cloud Cell idle hibernation past the soft pin window).
   */
  async recoverManagedBrowserAssistance(
    conversationId: string,
    waitId?: string,
    actorKey?: string,
    deviceId?: string,
  ): Promise<ReturnType<ManagedBrowserLiveRuntime['status']>> {
    const inflight = this.managedBrowserRecoveryInflight.get(conversationId);
    if (inflight) {
      await inflight;
      return this.managedBrowserLive.status(conversationId, actorKey, deviceId);
    }
    const run = this.recoverManagedBrowserAssistanceInternal(conversationId, waitId, actorKey, deviceId);
    this.managedBrowserRecoveryInflight.set(conversationId, run);
    try {
      return await run;
    } finally {
      if (this.managedBrowserRecoveryInflight.get(conversationId) === run) {
        this.managedBrowserRecoveryInflight.delete(conversationId);
      }
    }
  }

  private async recoverManagedBrowserAssistanceInternal(
    conversationId: string,
    waitId?: string,
    actorKey?: string,
    deviceId?: string,
  ): Promise<ReturnType<ManagedBrowserLiveRuntime['status']>> {
    const wait = browserAssistance(conversationId);
    if (!wait || wait.status !== 'open' || (waitId && wait.id !== waitId)) {
      throw new ManagedBrowserLiveError('BROWSER_ASSISTANCE_SETTLED', 'This browser assistance request is already completed or cancelled.', 409);
    }
    const existing = this.managedBrowserLive.status(conversationId, actorKey, deviceId);
    if (existing?.available && existing.browserSessionId === wait.checkpoint.browserSessionId) {
      return existing;
    }
    if (wait.checkpoint.extensionTab) {
      throw new ManagedBrowserLiveError('BROWSER_RECOVERY_UNSUPPORTED', 'Chrome extension tabs cannot be cold-recovered by the gateway.', 409);
    }
    if (!/^https?:\/\//i.test(wait.checkpoint.url)) {
      throw new ManagedBrowserLiveError('BROWSER_RECOVERY_UNSUPPORTED', 'Saved browser URL is not recoverable.', 409);
    }
    const manager = this.managedBrowserRuntimes.get(conversationId) ?? this.agentService?.getBrowserRuntime();
    if (!manager) {
      throw new ManagedBrowserLiveError('BROWSER_RECOVERY_UNSUPPORTED', 'Browser runtime is unavailable for recovery.', 409);
    }
    const recovered = await manager.recoverAssistanceSession(
      conversationId,
      wait.checkpoint.url,
      wait.checkpoint.browserTarget,
    );
    const rebound = rebindBrowserAssistanceSession(conversationId, wait.id, recovered.sessionId, {
      url: recovered.url,
      title: recovered.title,
    });
    if (!rebound) {
      await manager.closeTaskSession(conversationId).catch(() => {});
      throw new ManagedBrowserLiveError('BROWSER_ASSISTANCE_SETTLED', 'This browser assistance request is already completed or cancelled.', 409);
    }
    this.managedBrowserLive.notifyNeedsUser(conversationId);
    return this.managedBrowserLive.status(conversationId, actorKey, deviceId);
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
      getProjects: () => this.projects,
      getLocalApps: () => this.localApps,
    });
  }

  async prepareSessionAppContext(input: unknown, principal: GatewayPrincipal, conversationId: string, clientMessageId: string) {
    const previous = findSessionInput(conversationId, clientMessageId)?.contextSnapshots?.find((source) => source.kind === 'app_context');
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
      void this.abortAgentRun(input.runId).catch((error) => {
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
  resolveSecretRequestResponse(input: { requestId: string; submission: SecretSubmissionPayload; actor?: GatewayPrincipal }) {
    return this.agentRunner.resolveSecretRequestResponse(input);
  }

  ensureChannelRuntimePlugin(channelId: string) {
    return this.channelExtensionCoordinator.ensureChannelRuntimePlugin(channelId);
  }

  private runStartupStorageMaintenance(): void {
    if (!isXopcDatabaseOpen()) return;
    try {
      const now = Date.now();
      markStaleAiUsageEventsUnknown(now - 6 * 60 * 60 * 1000, now);
      pruneAiUsageEvents(now - AI_USAGE_RETENTION_MS);
      const cleanup = getSqliteDatabase();
      cleanup.prepare('DELETE FROM next_turn_suggestion_feedback WHERE created_at < ?').run(now - 30 * 86_400_000);
      cleanup.prepare('DELETE FROM next_turn_suggestion_outcomes WHERE delete_after <= ?').run(now);
      cleanup.prepare(`DELETE FROM next_turn_suggestions WHERE expires_at <= ? AND NOT EXISTS (
        SELECT 1 FROM json_each(CASE WHEN json_valid(schedule_json) THEN schedule_json END, '$.phases')
        WHERE json_extract(value, '$.endAt') > ?)`).run(now, now);
    } catch (err) {
      log.warn({ err }, 'Deferred startup SQLite retention cleanup failed');
    }
  }

  private schedulePostReadySidecars(): void {
    setImmediate(() => {
      if (!this.running || this.stopping) return;
      this.runStartupStorageMaintenance();
      this.videoGenerationWorker.start();
      this.musicGenerationWorker.start();
      this.mediaGenerationDelivery.start();
      this.spaceWorker.start();
      this.proactiveAutomationCoordinator.startConnectors();
      this.proactiveAutomationCoordinator.tickProactivity();
      void this.channelExtensionCoordinator.runPostReadySidecars();
      if (!isCloudCellMode()) {
        void warmConfiguredExternalAgentRuntimes().catch(() => undefined);
      }
      void import('../share/share-auto.js')
        .then(({ runStagingSweep }) => runStagingSweep(
          [...new Set([getDefaultAgentId(), ...listAgentEntries().map((entry) => entry.id)])]
            .map((agentId) => resolveAgentWorkspaceDir(agentId)),
        ))
        .catch((err) => log.warn({ err }, 'Share staging sweep failed'));
    }).unref();
  }

  async start(): Promise<void> {
    try {
      await this.startRuntime();
    } catch (err) {
      await this.stop().catch((cleanupError) => log.error({ err: cleanupError }, 'Gateway startup cleanup failed'));
      this.stopRealtimeLogBridge?.();
      this.stopRealtimeLogBridge = null;
      this.clearLogMaintenanceTimers();
      this.stopMemoryChangeBridge?.();
      this.stopMemoryChangeBridge = null;
      if (this.memoryChangeDebounceTimer) {
        clearTimeout(this.memoryChangeDebounceTimer);
        this.memoryChangeDebounceTimer = null;
      }
      setPairingBroadcastSink(null);
      this.channelExtensionCoordinator.clearChannelsStatusTimer();
      this.channelManager.setStatusChangeListener(undefined);
      throw err;
    }
  }

  private async startRuntime(): Promise<void> {
    if (this.running) return;
    this.startupTrace = createGatewayStartupTrace();
    this.stopping = false;
    this.taskRunDispatcher = null;

    let stopActiveLogStream: (() => void) | null = null;
    const stopTopicWatch = this.realtime.broker.watchTopicActive('logs', (active) => {
      if (active) {
        if (!stopActiveLogStream && !this.stopping) {
          stopActiveLogStream = subscribeToLogs((entry) => {
            this.realtime.broker.publish('logs', 'log.entry', entry);
          });
        }
      } else {
        stopActiveLogStream?.();
        stopActiveLogStream = null;
      }
    });
    this.stopRealtimeLogBridge = () => {
      stopTopicWatch();
      stopActiveLogStream?.();
      stopActiveLogStream = null;
    };
    this.scheduleLogMaintenance();
    this.stopMemoryChangeBridge = getMemoryFileStore().onChange(() => {
      if (this.stopping) return;
      if (this.memoryChangeDebounceTimer) return;
      this.memoryChangeDebounceTimer = setTimeout(() => {
        this.memoryChangeDebounceTimer = null;
        if (!this.stopping) {
          this.realtime.broker.publish('gateway', 'memory.changed', { updatedAt: Date.now() });
        }
      }, 250);
      this.memoryChangeDebounceTimer.unref?.();
    });

    setPairingBroadcastSink((type, payload) => {
      if (type === 'channels.pairing.revoked' && payload.channel === 'weixin') {
        this.mcpSetup.revokeWeixinRequests(payload.accountId, payload.senderId);
      }
      this.emit(type, payload);
    });
    this.channelManager.setStatusChangeListener(() => this.channelExtensionCoordinator.scheduleChannelsStatusBroadcast());

    log.debug('Starting gateway service...');
    await this.localApps.recoverPendingReleases();

    const importOwners = ImportRepository.owners();
    const selectionOwners = ImportSelectionRepository.owners();
    if (importOwners.length || selectionOwners.length) {
      const { recoverCapabilityImports } = await import('../imports/runtime.js');
      await recoverCapabilityImports(importOwners, selectionOwners);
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
    if (isCloudCellMode()) {
      this.cloudStateSync.start();
      registerCloudCellCapabilitySetupRunner(async () => {
        const result = await applyXopcCloudCapabilitySetup(this);
        if (result.configured) {
          log.info(
            { selection: result.selection, missing: result.missing },
            'Auto-configured XOPC Cloud managed capabilities for Hosted Cell',
          );
          return true;
        }
        log.warn(
          { error: result.error, missing: result.missing },
          `XOPC Cloud capability auto-setup skipped: ${result.error}`,
        );
        return false;
      });
      if (catalog.source !== 'none') {
        void ensureCloudCellCapabilitiesConfigured().catch((err) => {
          log.warn({ err }, 'Initial XOPC Cloud capability auto-setup failed');
        });
      } else {
        void ensureCloudCellCatalogWarm();
      }
    }
    const defaultModel = getAgentDefaultModelRef();
    if (!isCloudCellMode() && defaultModel?.startsWith('xopc-cloud/') && catalog.source === 'none') {
      const readiness = await trace.measure('model-catalog.initial-refresh', () =>
        catalogCoordinator.ensure({ reason: 'startup', network: 'if-empty', timeoutMs: 10_000 }));
      if (readiness.error) {
        log.warn(
          { provider: 'xopc-cloud', phase: 'catalog_refresh', errorMessage: readiness.error.message },
          `Initial XOPC Cloud catalog refresh failed: ${readiness.error.message}`,
        );
      }
    }

    registerClarificationChannelRuntime({
      answerChoice: (requestId, choiceIndex, idempotencyKey, channelContext) =>
        this.agentRunner.answerClarificationChoice(requestId, choiceIndex, idempotencyKey, channelContext),
      answerDecision: (requestId, decision, idempotencyKey, channelContext) =>
        this.agentRunner.answerClarificationDecision(requestId, decision, idempotencyKey, {
          ...(channelContext ? { channelContext } : {}),
        }),
      answerText: (conversationId, text, idempotencyKey) =>
        this.agentRunner.answerClarificationText(conversationId, text, idempotencyKey),
    });

    this.ensureAgentService();
    this.secretRequests.startSweepTimer();
    this.agentRunner.recoverSessionInputs();
    this.sessionPreparations.start();
    this.connectionRecovery.start();
    this.chatSchedules.initialize();

    this.channelManager.setOutboundHooks({
      runMessageSending: (to, content, channel) =>
        this.agentService.outboundCoordinator.invokeOutboundMessageSending(to, content, channel),
      runMessageSent: (to, content, success, error, channel) =>
        this.agentService.outboundCoordinator.invokeOutboundMessageSent(to, content, success, error, channel),
    });
    this.channelManager.enableOutboundPersistence(getDefaultAgentId());

    const extensionLoader = this.channelExtensionCoordinator.extensionLoader;
    if (extensionLoader) {
      extensionLoader.setRuntimeContext({
        bus: this.bus,
        sessionManager: this.sessionIndex,
        scheduleWebchatContinuation: (conversationId: string, continuationMessage: string) => {
          queueMicrotask(() => {
            void this.agentRunner.drainScheduledWebchatContinuation(conversationId, continuationMessage);
          });
        },
      });
    }

    await trace.measure('extensions.load', () =>
      this.channelExtensionCoordinator.loadExtensionsAndRegisterChannels());

    const deferState = await this.channelExtensionCoordinator.startChannelsPhase1(trace);
    this.lastDeferredChannelConnectIds = deferState.lastDeferredChannelConnectIds;
    this.lastChannelConnectDeferMode = deferState.lastChannelConnectDeferMode;
    this.lastChannelConnectDeferSource = deferState.lastChannelConnectDeferSource;

    await trace.measure('sessions.initialize', () => this.sessionIndex.initialize());
    log.debug('Session manager initialized');

    this.proactiveAutomationCoordinator.wireAutomationDeps(this.agentService, true);
    this.sessionIndex.on('sessionUpdated', (data: { key: string; name?: string; tags?: string[] }) => {
      this.emit('session.updated', { key: data.key, name: data.name, tags: data.tags });
    });

    await this.proactiveAutomationCoordinator.initializeAutomationsAndProactivity(trace);

    await this.notesService.initialize();

    this.agentService.start().catch((err) => {
      log.error({ err }, 'Agent service error');
    });

    if (this.serviceConfig.deferChannelConnectUntilAfterHttp !== true) {
      this.startOutboundProcessor().catch((err) => {
        log.error({ err }, 'Outbound processor error');
      });
    }

    if (this.serviceConfig.enableHotReload !== false && !isCloudCellMode()) {
      this.configCoordinator.startHotReloader();
    }

    if (
      isCloudCellMode()
      || process.env.XOPC_DISABLE_UPDATE_CHECK === '1'
      || process.env.XOPC_DISABLE_UPDATE_CHECK === 'true'
    ) {
      this.stopGatewayUpdateCheck = null;
    } else {
      this.stopGatewayUpdateCheck = scheduleGatewayUpdateCheck({
        config: this.config,
        onUpdateAvailableChange: (update) => {
          this.emit('update.available', update);
        },
        triggerInProcessRestart: () => this.triggerGatewayProcessRestart(),
      });
    }

    if (!isCloudCellMode()) {
      wireTunnelEventsToGateway(this);
      wireP2pLinkEventsToGateway(this);
    }

    if (this.serviceConfig.deferChannelConnectUntilAfterHttp !== true) {
      this.markGatewayReady();
    } else {
      trace.mark('service.started-awaiting-http');
    }

    log.debug('Gateway service started');
  }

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
    if (!raw) return;
    const delayMs = Number.parseInt(raw, 10);
    if (!Number.isFinite(delayMs) || delayMs <= 0) return;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }

  private configureRealtimeExtensions(): void {
    this.realtime.setExtensions({
      directAuth: ({ token, clientId, clientKind }) => {
        const expected = this.auth.mode === 'token'
          ? this.auth.token
          : this.auth.mode === 'password'
            ? this.auth.password
            : undefined;
        if (!expected || !safeEqualSecret(token, expected)) return undefined;
        return {
          clientId,
          clientKind,
          principalId: 'owner',
          principalKind: 'owner',
          executionPrincipalId: 'owner',
          scopes: GATEWAY_SCOPES,
          expiresAt: Date.now() + 60_000,
        };
      },
      commandHandler: async (ctx, input) => {
        if (input.command === 'chat.abort') {
          const runId = typeof input.payload.runId === 'string' ? input.payload.runId.trim() : '';
          if (!runId) return { ok: false, code: 'BAD_REQUEST', message: 'Missing runId' };
          const result = await this.abortAgentRun(runId);
          return { ok: true, result };
        }
        if (input.command === 'session.read') {
          const conversationId = typeof input.payload.conversationId === 'string' ? input.payload.conversationId.trim() : '';
          const transcriptId = typeof input.payload.transcriptId === 'string' ? input.payload.transcriptId.trim() : '';
          const lastSeq = typeof input.payload.lastSeq === 'number' && Number.isFinite(input.payload.lastSeq)
            ? Math.max(0, Math.trunc(input.payload.lastSeq))
            : 0;
          if (!conversationId || !transcriptId) {
            return { ok: false, code: 'BAD_REQUEST', message: 'Missing conversationId or transcriptId' };
          }
          updateConversationReadCursor(conversationId, transcriptId, lastSeq);
          return { ok: true, result: { conversationId, transcriptId, lastSeq } };
        }
        if (input.command === 'chat.send') {
          const conversationId = typeof input.payload.conversationId === 'string' ? input.payload.conversationId.trim() : '';
          const content = typeof input.payload.content === 'string' ? input.payload.content : '';
          const clientMessageId = typeof input.payload.clientMessageId === 'string' && input.payload.clientMessageId.trim()
            ? input.payload.clientMessageId.trim()
            : input.commandId;
          if (!conversationId || !content.trim()) {
            return { ok: false, code: 'BAD_REQUEST', message: 'Missing conversationId or content' };
          }
          const delivery = input.payload.delivery === 'steer' ? 'steer' : 'next';
          const result = await this.submitSessionInput({
            conversationId,
            content,
            clientMessageId,
            delivery,
            origin: ctx.endpointId
              ? { type: 'endpoint', endpointId: ctx.endpointId }
              : { type: 'channel', channel: ctx.clientKind },
          });
          if (result.ok === false) {
            return {
              ok: false,
              code: result.code,
              message: 'Input was not accepted',
              result,
            };
          }
          return { ok: true, result };
        }
        return { ok: false, code: 'COMMAND_UNSUPPORTED', message: `Unsupported command ${input.command}` };
      },
    });
  }

  private markGatewayReady(): void {
    if (this.readiness.isReady()) return;
    this.readiness.markReady();
    if (this.setupCoordinator) {
      void this.setupCoordinator.mcpSetup.resumePending(true).catch((err) =>
        log.warn({ err, phase: 'mcp_setup_resume' }, 'MCP setup continuation could not be queued'));
    }
    this.startupTrace?.mark('ready');
    this.schedulePostReadySidecars();
  }

  private async runExposureAutoStartIfConfigured(): Promise<void> {
    const port = this.getEffectiveListenPort();
    await getExposureManager().autoStart(this.config, port, this.getAuthToken() ?? '');
  }

  async onHttpListening(): Promise<void> {
    await this.applyStartupReadyDelayForTesting();
    this.markGatewayReady();
    if (!isCloudCellMode()) {
      setActiveExternalMcpGatewayPort(this.getEffectiveListenPort());
      // Run remote exposure auto-start concurrently so a slow/unreachable tunnel
      // (e.g. frpc login timeout) never blocks deferred channel connects or outbound delivery.
      void this.runExposureAutoStartIfConfigured().catch((err) => {
        const em = err instanceof Error ? err.message : String(err);
        log.warn({ err, errorMessage: em, phase: 'exposure_autostart' }, `Exposure auto-start failed: ${em}`);
      });
    }

    if (this.serviceConfig.deferChannelConnectUntilAfterHttp !== true) {
      return;
    }
    try {
      await runDeferredChannelStartupAfterHttpListen({
        channelManager: this.channelManager,
        startupTrace: this.startupTrace,
        startOutboundProcessor: () => this.startOutboundProcessor(),
        emit: (type, payload) => this.emit(type, payload),
        getChannelsStatus: () => this.getChannelsStatus(),
        deferState: {
          lastDeferredChannelConnectIds: this.lastDeferredChannelConnectIds,
          lastChannelConnectDeferMode: this.lastChannelConnectDeferMode,
          lastChannelConnectDeferSource: this.lastChannelConnectDeferSource,
        },
      });
    } finally {
      this.markGatewayReady();
    }
  }

  private recordGracefulRestartSentinels(reason: 'graceful_restart' | 'update'): void {
    if (!isXopcDatabaseOpen()) return;
    try {
      const bootId = getGatewayBootId();
      const db = getSqliteDatabase();
      const activeRuns = db.prepare(`SELECT conversation_id, active_run_id, active_input_id
        FROM session_input_runtime WHERE active_run_id IS NOT NULL`).all() as Array<{
        conversation_id: string;
        active_run_id: string;
        active_input_id: string | null;
      }>;
      for (const row of activeRuns) {
        const transcriptId = readCurrentTranscriptId(db, row.conversation_id) ?? undefined;
        upsertRestartSentinel({
          conversationId: row.conversation_id,
          runId: row.active_run_id,
          inputId: row.active_input_id ?? undefined,
          transcriptId,
          bootId,
          reason,
        });
      }
      if (activeRuns.length > 0) {
        log.info({ count: activeRuns.length, bootId, reason }, 'Recorded graceful restart sentinels for active sessions');
      }
    } catch (err) {
      log.warn({ err }, 'Failed to record graceful restart sentinels');
    }
  }

  getPinnedBrowserSessionsCount(): number {
    return this.managedBrowserLive.getPinnedSessionCount();
  }

  /** Gracefully flush and close all managed browser sessions before Cloud Cell hibernation. */
  async shutdownManagedBrowsersForQuiesce(): Promise<void> {
    const managers = new Set(this.managedBrowserRuntimes.values());
    await Promise.all([...managers].map((manager) => manager.shutdown().catch(() => {})));
    await shutdownAllManagedChrome().catch(() => {});
  }

  /** Mark persistent state files dirty for debounced Cloud Cell sync (no-op in Local mode). */
  markCloudStateDirty(reason: string, opts?: { priority?: 'critical' | 'workspace' }): void {
    this.cloudStateSync.markDirty(reason, opts);
  }

  /** Runtime hooks shared by both Cloud Cell internal control mounts. */
  getCloudCellStateSyncHooks(): Pick<
    CloudCellRuntimeHooks,
    'syncStateFiles' | 'pruneStateSnapshots' | 'getStateSyncStatus'
  > {
    return {
      syncStateFiles: (opts) => this.cloudStateSync.syncNow(opts),
      pruneStateSnapshots: (timeoutMs) => this.cloudStateSync.pruneNow(timeoutMs),
      getStateSyncStatus: () => this.cloudStateSync.getStatus(),
    };
  }

  private async drainEmbeddedRunsBeforeRestart(maxWaitMs = 2_500): Promise<void> {
    const deadline = Date.now() + maxWaitMs;
    while (activeEmbeddedRunCount() > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  async stop(options?: { mode?: 'stop' | 'restart'; reason?: 'graceful_restart' | 'update' }): Promise<void> {
    await this.localApps.previews.close();
    if (!this.running) {
      await flushTracing(1_000);
      return;
    }
    const isRestart = options?.mode === 'restart';
    const restartReason = options?.reason ?? 'graceful_restart';
    const isUpdateRestart = isRestart && restartReason === 'update';
    this.stopping = true;
    if (isRestart) {
      if (isUpdateRestart) {
        this.agentRunner.inputs.beginRestartShutdown();
      }
      await this.drainEmbeddedRunsBeforeRestart();
      if (isUpdateRestart) {
        this.recordGracefulRestartSentinels('update');
      }
    }
    this.setupCoordinator.disposeMcpSetup();
    if (this.cloudStateSync.enabled && this.cloudStateSync.getStatus().dirty) {
      await this.cloudStateSync
        .syncNow({ reason: 'shutdown', timeoutMs: 8_000, force: false })
        .catch((err) => {
          const em = err instanceof Error ? err.message : String(err);
          log.warn({ err, errorMessage: em }, `Cloud Cell shutdown state sync failed: ${em}`);
        });
    }
    this.cloudStateSync.stop();
    this._mcpDrafts?.close();
    this._mcpDrafts = null;
    this.desktopPower.dispose();
    this.tuiTerminalWs.close();
    this.noteRecordingLiveStreams.close();
    this.noteRecordings.close();
    this.managedBrowserLive.close();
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

    setPairingBroadcastSink(null);
    this.channelExtensionCoordinator.clearChannelsStatusTimer();
    this.channelManager.setStatusChangeListener(undefined);
    this.stopRealtimeLogBridge?.();
    this.stopRealtimeLogBridge = null;
    this.clearLogMaintenanceTimers();
    this.stopMemoryChangeBridge?.();
    this.stopMemoryChangeBridge = null;
    if (this.memoryChangeDebounceTimer) {
      clearTimeout(this.memoryChangeDebounceTimer);
      this.memoryChangeDebounceTimer = null;
    }

    log.debug('Stopping gateway service...');
    this.readiness.markStarting();
    await this.endpointTools.locations.close();
    this.endpointTools.close();
    await this.endpointTools.terminals.whenStopped();
    await this.sideChats.disposeAll();
    this.realtime.close();
    this.voiceRealtime.close();

    await Promise.all([
      this.videoGenerationWorker.stop(),
      this.musicGenerationWorker.stop(),
      this.mediaGenerationDelivery.stop(),
      this.spaceWorker.stop(),
    ]);
    this.notificationService?.stop();

    await Promise.all([
      ...(isCloudCellMode() ? [] : [
        stopTailscaleExposure().catch((err) => {
          log.warn({ err }, 'Tailscale exposure shutdown failed');
        }),
        stopP2pLinkExposure().catch((err) => {
          log.warn({ err }, 'P2P link exposure shutdown failed');
        }),
      ]),
      this.configCoordinator.stopHotReloader(),
    ]);

    if (this.stopGatewayUpdateCheck) {
      this.stopGatewayUpdateCheck();
      this.stopGatewayUpdateCheck = null;
    }

    this.modelCatalogSync.stop();
    this.proactiveAutomationCoordinator.stopConnectors();

    registerClarificationChannelRuntime(null);
    this.connectionRecovery.stop();
    this.chatSchedules.stop();
    this.secretRequests.stopSweepTimer();
    this.agentRunner.disposeClarifications();
    commandRegistry().shutdown({ preserveDetached: isRestart });
    await abortAllEmbeddedRuns(isRestart ? 'gateway_restart' : 'parent_cancelled');
    evictAllEmbeddedSessionRunners(isRestart ? 'gateway_restart' : 'gateway_stop');
    await drainEmbeddedSessionRunnerShutdowns();
    if (isRestart) {
      await this.agentRunner.inputs.waitForActiveSettlements(1_500);
    }
    await this._agentService?.stop();
    if (!this._agentService) {
      await flushTracing(1_000);
    }

    this.running = false;
    this.bus.shutdown();

    this.lastDeferredChannelConnectIds = [];
    this.lastChannelConnectDeferMode = 'auto';
    this.lastChannelConnectDeferSource = 'off';

    await Promise.all([
      (async () => {
        await this.channelManager.stop();
        await this.channelExtensionCoordinator.extensionLoader?.shutdown();
      })(),
      this.proactiveAutomationCoordinator.stopAutomationsAndProactivity(),
    ]);
    this.stopTaskResultQueued?.();
    this.stopTaskResultQueued = null;

    buckets.destroyAll();
    closeXopcDatabase();
    rotateGatewayBootId();

    log.debug('Gateway service stopped');
  }

  private startOutboundProcessor(): Promise<void> {
    return this.channelExtensionCoordinator.startOutboundProcessor();
  }

  reloadConfig(): Promise<{ reloaded: boolean; error?: string }> {
    return this.configCoordinator.reloadConfig();
  }
  async afterWeixinCredentialsPersisted(): Promise<void> {
    await this.configCoordinator.afterWeixinCredentialsPersisted();
    this.markCloudStateDirty('weixin_credentials');
  }
  async afterFeishuCredentialsPersisted(): Promise<void> {
    await this.configCoordinator.afterFeishuCredentialsPersisted();
    this.markCloudStateDirty('feishu_credentials');
  }
  async saveConfig(
    config: Config,
    expectedConfig?: Config,
    beforeCommit?: () => void,
  ): Promise<{ saved: boolean; error?: string; persisted?: boolean; conflict?: boolean }> {
    const result = await this.configCoordinator.saveConfig(config, expectedConfig, beforeCommit);
    if (result.saved || result.persisted) {
      this.markCloudStateDirty('config');
    }
    return result;
  }
  async syncVoiceLanguage(language: ProductLanguage) {
    const result = await syncGatewayVoiceLanguage(
      this.config,
      (next) => this.saveConfig(next),
      language,
    );
    return result;
  }
  async setExtensionActivationTarget(
    extensionId: string,
    wanted: boolean,
  ): Promise<{ ok: boolean; error?: string; requiresGatewayRestart: boolean }> {
    const result = await this.configCoordinator.setExtensionActivationTarget(extensionId, wanted);
    if (result.ok) {
      this.markCloudStateDirty('extension_activation');
    }
    return result;
  }
  async updateConfig(updates: Partial<Config>): Promise<{ updated: boolean; error?: string }> {
    const result = await this.configCoordinator.updateConfig(updates);
    if (result.updated) {
      this.markCloudStateDirty('config_update');
    }
    return result;
  }

  sendMessage(channel: string, chatId: string, content: string): Promise<{ sent: boolean; messageId?: string }> {
    return this.channelExtensionCoordinator.sendMessage(channel, chatId, content);
  }
  getChannelsStatus() {
    return this.channelExtensionCoordinator.getChannelsStatus();
  }
  getRunningChannelIds(): string[] {
    return this.channelManager.getRunningChannels();
  }
  getChannelRuntimePlugin(channelId: string) {
    return this.channelManager.getPlugin(channelId);
  }
  restartChannel(channelId: string): Promise<void> {
    return this.channelExtensionCoordinator.restartChannel(channelId);
  }
  getChannelsHubMeta() {
    return this.channelExtensionCoordinator.getChannelsHubMeta();
  }

  requestConnectorLearning(
    connectionId: string,
    request?: Parameters<ConnectorLearningCoordinator['enqueueConnection']>[1],
  ): ReturnType<ConnectorLearningCoordinator['enqueueConnection']> {
    return this.proactiveAutomationCoordinator.requestConnectorLearning(connectionId, request);
  }
  requestConnectorLearningForToolkit(toolkit: string): ReturnType<ConnectorLearningCoordinator['enqueueToolkit']> {
    return this.proactiveAutomationCoordinator.requestConnectorLearningForToolkit(toolkit);
  }
  setConnectorLearningPaused(connectionId: string, paused: boolean): number {
    return this.proactiveAutomationCoordinator.setConnectorLearningPaused(connectionId, paused);
  }

  registerGatewayShutdownForRestart(
    handler: (opts?: { mode?: 'stop' | 'restart'; reason?: 'graceful_restart' | 'update' }) => Promise<void>,
  ): void {
    this.gatewayShutdownForRestart = handler;
  }

  triggerGracefulShutdown(options?: { mode?: 'stop' | 'restart'; reason?: 'graceful_restart' | 'update' }): {
    ok: boolean;
    mode: 'stop' | 'restart';
    message?: string;
  } {
    const mode = options?.mode === 'restart' ? 'restart' : 'stop';
    const shutdown = this.gatewayShutdownForRestart;
    if (!shutdown) {
      return {
        ok: false,
        mode,
        message: 'Graceful shutdown is not available in this process.',
      };
    }
    setImmediate(() => {
      void shutdown({ mode, reason: options?.reason }).finally(() => {
        process.exit(0);
      });
    });
    return { ok: true, mode };
  }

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
      void shutdown({ mode: 'restart', reason: 'update' }).finally(() => {
        process.exit(0);
      });
    });
    return { ok: true, mode: result.mode };
  }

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
    logs?: { dir: string; errors24h: number; stats: Record<string, number> };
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

  get isRunning(): boolean { return this.running; }
  getExtensionRegistry() { return this.channelExtensionCoordinator.extensionLoader?.getRegistry(); }
  getExtensionLoader(): ExtensionLoader | null { return this.channelExtensionCoordinator.extensionLoader; }
  getModelRegistry() {
    const { getModelRegistry } = require('../providers/index.js');
    return getModelRegistry();
  }
  invokeGatewayMethod(method: string, params: Record<string, unknown>): Promise<unknown> {
    return this.channelExtensionCoordinator.invokeGatewayMethod(method, params);
  }
  get currentConfig(): Config { return this.config; }
  get currentWorkspacePath(): string { return this.workspacePath; }
  get messageBusInstance(): MessageBus { return this.bus; }
  getEffectiveListenPort(): number {
    return resolveEffectiveGatewayPort(this.config, this.serviceConfig.listenPort);
  }
  get automationServiceInstance(): AutomationService { return this.automationService; }
  get chatScheduleServiceInstance(): ChatScheduleService { return this.chatSchedules; }
  get notesServiceInstance(): NotesService { return this.notesService; }
  get sessionIndexInstance(): SessionIndex { return this.sessionIndex; }
  get proactiveHubInstance(): ProactiveHubService { return this.proactiveAutomationCoordinator.proactiveHub; }

  async processDirect(
    content: string,
    conversationId = resolveAgentMainConversationId({ agentId: getDefaultAgentId() }),
  ): Promise<string> {
    return this.agentService.turnDispatcher.processDirect(
      content,
      conversationId,
      { type: 'system', source: 'internal' },
    );
  }

  publishConversationUnread(
    conversationId: string,
    reason: ConversationUnreadReason,
    fallbackDomain?: ConversationUnreadDomain | null,
  ): void {
    if (!conversationId || !isXopcDatabaseOpen()) return;
    try {
      const personal = getAssistantByConversation(conversationId);
      const includePreview = reason === 'assistant_reply' || reason === 'proactive' || reason === 'task_result' || reason === 'updated';
      const payload = buildConversationUnreadEventPayload(conversationId, reason, {
        fallbackDomain,
        assistantDisplayName: personal?.displayName ?? null,
        includePreview,
      });
      if (!payload) return;
      if (payload.reason === 'assistant_reply' && payload.unreadCount === 0) {
        payload.reason = 'user_message';
      }
      const fingerprint = `${payload.domain}:${payload.transcriptId}:${payload.lastSeq}:${payload.unreadCount}:${payload.totalDomainUnread}:${payload.reason}`;
      if (this.lastPublishedUnreadFingerprint.get(conversationId) === fingerprint) return;
      this.lastPublishedUnreadFingerprint.set(conversationId, fingerprint);
      if (this.lastPublishedUnreadFingerprint.size > 500) {
        const oldest = this.lastPublishedUnreadFingerprint.keys().next().value;
        if (oldest) this.lastPublishedUnreadFingerprint.delete(oldest);
      }
      this.realtime.broker.publish('sessions', 'session.unread.updated', payload);
    } catch {
      // Keep gateway event dispatch resilient when storage is unavailable.
    }
  }

  publishAllOrdinaryConversationsRead(): void {
    if (!isXopcDatabaseOpen()) return;
    try {
      for (const key of this.lastPublishedUnreadFingerprint.keys()) {
        const val = this.lastPublishedUnreadFingerprint.get(key);
        if (val?.startsWith('conversations:')) this.lastPublishedUnreadFingerprint.delete(key);
      }
      this.realtime.broker.publish('sessions', 'session.unread.updated', {
        conversationId: '',
        domain: 'conversations',
        transcriptId: '',
        lastSeq: 0,
        unreadCount: 0,
        totalDomainUnread: 0,
        unreadConversationCount: 0,
        reason: 'marked_read',
      });
    } catch {
      // Ignore broadcast failure during shutdown.
    }
  }

  emit(type: string, payload: unknown): void {
    if (type === 'session.transcript_updated' && payload && typeof payload === 'object' && typeof (payload as { key?: unknown }).key === 'string') {
      const event = payload as { key: string; outreachId?: unknown; deliveryId?: unknown; source?: unknown };
      if (event.source !== 'voice_omni_transcript') {
        this.voiceRealtime.refreshConversation(event.key);
      }
      const reason: ConversationUnreadReason = event.outreachId
        ? 'proactive'
        : event.deliveryId
          ? 'task_result'
          : 'assistant_reply';
      this.publishConversationUnread(event.key, reason);
    }
    if (type === 'assistant.unread.updated' && payload && typeof payload === 'object' && typeof (payload as { conversationId?: unknown }).conversationId === 'string') {
      this.publishConversationUnread((payload as { conversationId: string }).conversationId, 'marked_read', 'assistant');
    }
    if (type === 'config.reload') notifyUserContextChange({ kind: 'policy' });
    this.realtime.broker.publish('gateway', type, payload);
    if (
      type === 'spaces.layout.updated'
      || type.startsWith('local_app.')
      || type === 'session.updated'
      || type === 'session.created'
      || type === 'session.deleted'
      || type === 'project.updated'
    ) {
      this.realtime.broker.publish('sessions', type, payload);
    }
    let notificationPayload = payload;
    if (type === 'agent.run.ended' && payload && typeof payload === 'object') {
      const event = payload as { conversationId?: string; runId?: string; status?: string; target?: unknown };
      if (event.conversationId && event.runId && event.status) {
        this.managedBrowserLive.finishRun(event.conversationId, event.runId, event.status);
        if (stagedVaultSaves.has(event.conversationId)) {
          const activeWait = browserAssistance(event.conversationId);
          const activeInputForm = getActiveBrowserInputForm(event.conversationId);
          // Do not settle a newly staged save when the originating pre-resume run finishes.
          const isOriginatingRun =
            (activeWait?.originRunId === event.runId && activeWait.status !== 'completed')
            || activeInputForm?.originRunId === event.runId;
          if (!isOriginatingRun) {
            if (event.status === 'success') {
              try {
                stagedVaultSaves.settle(event.conversationId, 'accepted', this.browserVault);
              } catch (err) {
                log.warn({ err, conversationId: event.conversationId }, 'Failed to commit staged browser vault credential');
              }
            } else if (event.status === 'error' || event.status === 'aborted' || event.status === 'cancelled') {
              stagedVaultSaves.settle(event.conversationId, 'abandoned', this.browserVault);
            } else if (event.status === 'suspended') {
              if (
                (activeWait?.status === 'open' && activeWait.checkpoint.category === 'login')
                || activeInputForm?.category === 'credential'
              ) {
                stagedVaultSaves.settle(event.conversationId, 'rejected', this.browserVault);
              }
            }
          }
        }
      }
      void this.mobileAppBuilds.handleAgentRunEnded(event).catch((error) => {
        log.warn({ err: error, conversationId: event.conversationId, runId: event.runId }, 'Mobile app build completion hook failed');
      });
      if (
        event.status === 'success'
        && event.conversationId
        && event.runId
        && getAssistantByConversation(event.conversationId)
        && assistantRunDelegated(event.conversationId, event.runId)
      ) {
        return;
      }
      if (event.conversationId && getAssistantByConversation(event.conversationId)) {
        notificationPayload = { ...event, target: { kind: 'chat', conversationId: event.conversationId, personal: true } };
      }
    }
    this.createNotificationService().handleGatewayEvent(type, notificationPayload);
  }

  ingestAutomationEvent(event: AutomationEvent, options?: { targetAutomationIds?: string[] }) {
    return this.proactiveAutomationCoordinator.ingestAutomationEvent(event, options);
  }

  validateAuth(headers?: Record<string, string | string[] | undefined>): boolean {
    const token = extractToken(headers);
    return validateToken(this.auth, token);
  }

  getAuthMode(): 'none' | 'token' | 'password' | 'trusted-proxy' {
    return this.auth.mode;
  }

  getResolvedAuth(): ResolvedGatewayAuth {
    return this.auth;
  }

  getAuthToken(): string | undefined {
    return this.auth.mode === 'token' ? this.auth.token : undefined;
  }

  private scheduleLogMaintenance(): void {
    this.clearLogMaintenanceTimers();
    const runSafely = () => {
      if (this.stopping) return;
      void runLogMaintenance()
        .then(({ rotation, cleanup }) => {
          if (rotation.rotated > 0 || cleanup.deleted > 0) {
            log.info(
              {
                phase: 'gateway.logs.maintenance',
                rotated: rotation.rotated,
                compressed: rotation.compressed,
                deleted: cleanup.deleted,
              },
              `Log maintenance completed (rotated=${rotation.rotated}, deleted=${cleanup.deleted})`,
            );
          }
          if (rotation.errors.length > 0 || cleanup.errors.length > 0) {
            log.warn(
              {
                phase: 'gateway.logs.maintenance',
                errors: [...rotation.errors, ...cleanup.errors],
              },
              'Log maintenance completed with errors',
            );
          }
        })
        .catch((err) => {
          const em = err instanceof Error ? err.message : String(err);
          log.warn({ err, phase: 'gateway.logs.maintenance', errorMessage: em }, `Log maintenance failed: ${em}`);
        });
      void sweepStaleWorktrees({
        isConversationActive: (conversationId) => Boolean(this.getActiveWebchatRunId(conversationId)),
      }).catch((err) => {
        const em = err instanceof Error ? err.message : String(err);
        log.warn({ err, phase: 'gateway.worktree.gc', errorMessage: em }, `Worktree GC failed: ${em}`);
      });
    };

    // Defer initial maintenance slightly so gateway boot latency is unaffected.
    this.logMaintenanceStartupTimer = setTimeout(() => {
      this.logMaintenanceStartupTimer = null;
      runSafely();
    }, 15_000);
    this.logMaintenanceStartupTimer.unref?.();

    this.logMaintenanceInterval = setInterval(runSafely, 6 * 60 * 60 * 1_000);
    this.logMaintenanceInterval.unref?.();
  }

  private clearLogMaintenanceTimers(): void {
    if (this.logMaintenanceStartupTimer) {
      clearTimeout(this.logMaintenanceStartupTimer);
      this.logMaintenanceStartupTimer = null;
    }
    if (this.logMaintenanceInterval) {
      clearInterval(this.logMaintenanceInterval);
      this.logMaintenanceInterval = null;
    }
  }

  async refreshAuthToken(): Promise<string> {
    if (this.auth.mode !== 'token') {
      throw new Error('Cannot refresh token: auth mode is not token');
    }
    const newToken = crypto.randomBytes(24).toString('hex');
    this.auth.token = newToken;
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
