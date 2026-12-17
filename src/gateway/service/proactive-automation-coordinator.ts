import { listAgentEntries, resolveDefaultAgentId } from '../../agent/agent-scope.js';
import { inferMemorySensitivity } from '../../agent/memory/sensitivity.js';
import { weixinPrivateIdentity } from '../../agent/mcp/weixin-setup-scope.js';
import type { AgentService } from '../../agent/service.js';
import type { AutomationAction } from '../../automations/domain/types.js';
import {
  type AutomationEvent,
  type AutomationEventEnvelope,
  type AutomationRun,
  type AutomationRunDeliveryContext,
  type AutomationService,
} from '../../automations/index.js';
import type { ChannelManager } from '../../channels/manager.js';
import { getDefaultBrowserWorkflowStore, runBrowserWorkflow } from '../../browser/workflow/index.js';
import type { Config } from '../../config/schema.js';
import { ManagedComposioEventPoller } from '../../connectors/composio-managed-events.js';
import { synthesizeConnectedSources } from '../../connectors/cross-source-synthesis.js';
import {
  startConnectorLearningCoordinator,
  type ConnectorLearningCoordinator,
} from '../../connectors/learning-coordinator.js';
import { startConnectorSupervisor, type ConnectorSupervisor } from '../../connectors/supervisor.js';
import { HomeCapabilityPreflightService } from '../../home-intelligence/capability-preflight.js';
import { HomeAdviceGenerator } from '../../home-intelligence/generator.js';
import { HomeIntelligenceHost } from '../../home-intelligence/host.js';
import { HomeSnapshotBuilder } from '../../home-intelligence/snapshot.js';
import {
  startConnectedKnowledgeCoordinator,
  type ConnectedKnowledgeCoordinator,
} from '../../knowledge/index.js';
import { listKnowledgeItems } from '../../knowledge-memory/index.js';
import { runMemoryMaintenance } from '../../memory-maintenance/index.js';
import { runDreamingConsolidation } from '../../memory-store/index.js';
import { synthesizeNextTurnTendencies } from '../next-turn-suggestions/tendency-learner.js';
import type { NotificationService } from '../../notifications/service.js';
import { reconcileProactivityAutomation } from '../../proactive-hub/proactivity/automation.js';
import { listInterestCandidates, userText } from '../../proactive-hub/proactivity/repository.js';
import { ProactivityService, type ProactiveOutreachNotificationDetails } from '../../proactive-hub/proactivity/service.js';
import { getAssistant, resolveAssistantOwnerId } from '../../assistant/repository.js';
import {
  CalendarTemporalSignalProducer,
  collectReadOnlyInvestigationContext,
  collectSignalReadOnlyContext,
  generateDailyBriefing,
  listBufferedDigestCandidates,
  LocalEnvironmentSignalProducer,
  MatterInvestigatorService,
  ProactiveHubService,
  reconcileProactivePulseAutomations,
  WebWatchSignalProducer,
  type ProactiveItem,
  type WatchedFolderDescriptor,
} from '../../proactive-hub/index.js';
import { getProactivitySettings } from '../../proactive-hub/proactivity/settings.js';
import {
  isOpportunityEligibleForPrivateDraft,
  preparePrivateDraftForOpportunity,
} from '../../home-intelligence/draft-preparer.js';
import type { ProjectService } from '../../projects/index.js';
import type { RealtimeRuntime } from '../../realtime/runtime.js';
import { resolveAgentMainConversationId } from '../../routing/agent-session-key.js';
import { getDefaultAgentId } from '../../routing/resolve-route.js';
import type { SessionIndex } from '../../session/index.js';
import { onSessionTranscriptUpdate } from '../../session/transcript-events.js';
import { getSessionMetadata, listSessionMetadata } from '../../storage/sqlite/session-repository.js';
import { readCurrentTranscriptId } from '../../storage/sqlite/session-instance-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { TaskApplicationService, TaskRepository } from '../../tasks/index.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import { resolveKnowledgeReadPolicy } from '../../user-context/config.js';
import { getUserProfileSnapshot } from '../../user-model/profile.js';
import { createLogger } from '../../utils/logger.js';
import type { VoiceRealtimeRuntime } from '../../voice/realtime/runtime.js';
import type { WorkDiscoveryService } from '../../work-discovery/service.js';
import { prepareAutomationAgentSession } from '../automation-agent-session.js';
import { deliverAutomationCompletion } from '../automation-completion-delivery.js';
import { reconcileHomeIntelligenceAutomation } from '../home-intelligence-automation-reconciler.js';
import { reconcileMemoryMaintenanceAutomations } from '../memory-maintenance-automation-reconciler.js';
import type { GatewayStartupTrace } from '../startup-trace.js';
import type { GatewayAgentRunner } from './agent-runner.js';

const log = createLogger('Gateway:ProactiveAutomation');

export function resolveHomeIntelligenceLocale(config: Config): 'zh' | 'en' {
  try {
    const profileLocale = getUserProfileSnapshot().locale?.trim().toLowerCase();
    if (profileLocale?.startsWith('zh')) return 'zh';
    if (profileLocale?.startsWith('en')) return 'en';
  } catch {
    // Fall back to config or runtime locale when user model is unavailable.
  }
  const responseLanguage = config.userContext.preferences.responseLanguage;
  if (responseLanguage.toLowerCase().startsWith('zh')) return 'zh';
  if (responseLanguage.toLowerCase().startsWith('en')) return 'en';
  try {
    const runtimeLocale = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase();
    if (runtimeLocale.startsWith('zh')) return 'zh';
  } catch {
    // Ignore Intl errors in constrained environments.
  }
  return 'en';
}

function isSafeHomeExcerpt(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const sensitivity = inferMemorySensitivity(trimmed);
  return sensitivity !== 'secret' && sensitivity !== 'regulated';
}

function readRecentSessionExcerpt(conversationId: string): string | undefined {
  try {
    const db = getSqliteDatabase();
    const transcriptId = readCurrentTranscriptId(db, conversationId);
    if (!transcriptId) return undefined;
    const rows = db.prepare(`
      SELECT payload_json
      FROM transcript_entries
      WHERE transcript_id = ? AND role IN ('user', 'assistant')
      ORDER BY seq DESC
      LIMIT 4
    `).all(transcriptId) as Array<{ payload_json: string }>;
    const snippets: string[] = [];
    for (const row of rows.reverse()) {
      const parsed = JSON.parse(row.payload_json) as { role?: string; content?: unknown };
      const text = userText(parsed).replace(/\s+/gu, ' ').trim();
      if (!text || !isSafeHomeExcerpt(text)) continue;
      snippets.push(text.slice(0, 140));
    }
    if (!snippets.length) return undefined;
    return snippets.slice(-2).join(' / ').slice(0, 320);
  } catch {
    return undefined;
  }
}

function listRecentNotesForHome(): Array<{ id: string; title: string; snippet?: string; updatedAt: number }> {
  try {
    const db = getSqliteDatabase();
    const rows = db.prepare(`
      SELECT note_id, title, snippet, updated_at
      FROM notes
      WHERE status IN ('inbox', 'processed')
      ORDER BY updated_at DESC
      LIMIT 8
    `).all() as Array<{ note_id: string; title: string | null; snippet: string | null; updated_at: number }>;
    return rows.flatMap((row) => {
      const title = (row.title ?? '').trim();
      const snippet = (row.snippet ?? '').replace(/\s+/gu, ' ').trim();
      const combined = `${title} ${snippet}`.trim();
      if (!combined || !isSafeHomeExcerpt(combined)) return [];
      return [{
        id: row.note_id,
        title: title || snippet.slice(0, 60),
        ...(snippet ? { snippet: snippet.slice(0, 320) } : {}),
        updatedAt: row.updated_at,
      }];
    });
  } catch {
    return [];
  }
}

function listHighConfidenceInterestsForHome(
  ownerId: string,
  config: Config,
): Array<{ id: string; subject: string; summary: string; updatedAt: number; expiresAt: number }> {
  try {
    const personal = getAssistant(ownerId);
    if (!personal || !resolveUserContextSessionAccess(config, personal.conversationId).userModel) {
      return [];
    }
    return listInterestCandidates(personal.conversationId)
      .filter((item) => item.status === 'candidate' && item.independentDays >= 2)
      .filter((item) => isSafeHomeExcerpt(`${item.subject} ${item.summary}`))
      .map((item) => ({
        id: item.id,
        subject: item.subject,
        summary: item.summary,
        updatedAt: item.lastSupportedAt,
        expiresAt: item.expiresAt,
      }));
  } catch {
    return [];
  }
}

export interface GatewayProactiveAutomationDeps {
  getConfig: () => Config;
  saveConfig: (cfg: Config) => Promise<{ saved: boolean; error?: string }>;
  getWorkspacePath: () => string;
  isStopping: () => boolean;
  agentRunner: GatewayAgentRunner;
  voiceRealtime: VoiceRealtimeRuntime;
  realtime: RealtimeRuntime;
  sessionIndex: SessionIndex;
  projects: ProjectService;
  channelManager: ChannelManager;
  automationService: AutomationService;
  getAgentService: () => AgentService;
  getWorkDiscovery: () => WorkDiscoveryService | undefined;
  getNotificationService: () => NotificationService;
  dispatchTaskRuns: () => void;
  emit: (type: string, payload: unknown) => void;
}

export class GatewayProactiveAutomationCoordinator {
  readonly personalProactivity: ProactivityService;
  readonly proactiveHub: ProactiveHubService;
  readonly localSignalProducer: LocalEnvironmentSignalProducer;
  readonly calendarSignalProducer: CalendarTemporalSignalProducer;
  readonly webWatchProducer: WebWatchSignalProducer;
  readonly matterInvestigator: MatterInvestigatorService;

  private homeIntelligenceHost: HomeIntelligenceHost | null = null;
  private connectorSupervisor: ConnectorSupervisor | null = null;
  private connectorLearningCoordinator: ConnectorLearningCoordinator | null = null;
  private managedComposioEventPoller?: ManagedComposioEventPoller;
  private connectedKnowledgeCoordinator: ConnectedKnowledgeCoordinator | null = null;
  private stopSessionTranscriptAutomationEvents: (() => void) | null = null;

  constructor(private readonly deps: GatewayProactiveAutomationDeps) {
    const isConversationAvailable = (conversationId: string): boolean =>
      !this.deps.isStopping()
      && !this.deps.agentRunner.hasActiveRun(conversationId)
      && !this.deps.agentRunner.inputs.isAcceptingInput(conversationId)
      && (!this.deps.voiceRealtime.hasConversation(conversationId)
        || this.deps.voiceRealtime.canPublishReply(conversationId));

    this.personalProactivity = new ProactivityService({
      getConfig: () => this.deps.getConfig(),
      isAvailable: isConversationAvailable,
      notify: (conversationId, outreachId, details) => {
        this.deps.emit('session.transcript_updated', { key: conversationId, outreachId });
        if (details?.text) {
          const personal = getAssistant(resolveAssistantOwnerId());
          this.deps.emit('assistant.reply.delivered', {
            conversationId,
            deliveryId: `reply:proactive:${outreachId}`,
            text: details.text,
            ...(personal?.displayName ? { displayName: personal.displayName } : {}),
          });
          if (details.authority === 'user_explicit') {
            void this.deliverPersonalOutreachWeixin(conversationId, outreachId, details).catch((err) => {
              log.debug({ err, outreachId, phase: 'proactive_personal_weixin' }, 'Skipped companion Weixin proactive alert');
            });
          }
        }
      },
      onFollowUpUpdated: (change) => {
        this.deps.emit('proactivity.follow_up.updated', change);
        this.deps.emit('task.changed', { taskId: change.taskId });
      },
      onBeforePublishOneShot: (info) => {
        this.proactiveHub.retireCoveredTaskWait(info.taskId, info.waitId, info.now);
      },
      investigateReadOnly: (thread, existing, now) => collectReadOnlyInvestigationContext({
        ownerId: thread.owner_id,
        thread,
        config: this.deps.getConfig(),
        existing,
        now,
      }),
    });

    this.proactiveHub = new ProactiveHubService({
      getConfig: () => this.deps.getConfig(),
      isConversationAvailable,
      onPublishEvent: (type, payload) => this.deps.emit(type, payload),
      onConversationEscalated: (conversationId, itemId, item) => {
        this.deps.emit('session.transcript_updated', { key: conversationId, outreachId: itemId });
        this.deps.emit('assistant.reply.delivered', {
          conversationId,
          deliveryId: `reply:${itemId}`,
          text: `${item.title}\n${item.summary}`,
        });
        void this.deliverTierSWeixinAlert(conversationId, item).catch((err) => {
          log.debug({ err, itemId, phase: 'proactive_weixin_escalation' }, 'Skipped companion Weixin escalation');
        });
      },
      readAuthorizedContext: (signal) => collectSignalReadOnlyContext({
        ownerId: signal.ownerId || resolveAssistantOwnerId(),
        signal,
        config: this.deps.getConfig(),
      }),
      executeApprovedAction: async (item, resolution) => {
        const personal = getAssistant(item.ownerId);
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
            ? `Verified facts:\n${item.preparedPayload.verifiedFacts.map((fact) => `- ${fact}`).join('\n')}`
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
        this.deps.dispatchTaskRuns();
        this.deps.emit('task.changed', { taskId: created.model.task.id });
        return {
          kind: isDraftApproval ? 'approve_draft' : 'create_task',
          taskId: created.model.task.id,
          summary: created.model.task.title,
          executedAt: Date.now(),
        };
      },
    });

    this.localSignalProducer = new LocalEnvironmentSignalProducer({
      ingestEvent: (event) => {
        this.ingestAutomationEvent(event);
      },
      extraFolders: (): readonly WatchedFolderDescriptor[] => {
        try {
          return this.deps.projects
            .list({ status: ['active', 'planned'], limit: 25 })
            .items
            .flatMap((project) => {
              const dir = (project.effectiveWorkspaceRoot ?? project.workspaceRoot)?.trim();
              if (!dir) return [];
              return [{
                id: `project:${project.id}`,
                path: dir,
                label: project.name,
                projectId: project.id,
              }];
            });
        } catch {
          return [];
        }
      },
    });

    this.calendarSignalProducer = new CalendarTemporalSignalProducer({
      ingestEvent: (event) => {
        this.ingestAutomationEvent(event);
      },
    });

    this.webWatchProducer = new WebWatchSignalProducer({
      getConfig: () => this.deps.getConfig(),
      ingestEvent: (event) => {
        this.ingestAutomationEvent(event);
      },
    });

    this.matterInvestigator = new MatterInvestigatorService({
      getConfig: () => this.deps.getConfig(),
      isConversationAvailable,
      webWatchProducer: this.webWatchProducer,
      onPublishEvent: (type, payload) => this.deps.emit(type, payload),
      onChatMessageDelivered: (conversationId, outreachId) => {
        this.deps.emit('session.transcript_updated', { key: conversationId, outreachId });
      },
    });
  }

  get homeIntelligence(): HomeIntelligenceHost {
    if (!this.homeIntelligenceHost) throw new Error('Home intelligence is not running');
    return this.homeIntelligenceHost;
  }

  get optionalHomeIntelligence(): HomeIntelligenceHost | null {
    return this.homeIntelligenceHost;
  }

  initializeHomeIntelligenceHost(): HomeIntelligenceHost {
    const homeCapabilities = new HomeCapabilityPreflightService({
      config: () => this.deps.getConfig(),
      agentId: () => resolveDefaultAgentId(),
      skills: (agentId) => this.deps.getAgentService().getAgentSkillAvailability(agentId).skills,
      principalId: 'local-owner',
    });
    this.homeIntelligenceHost = new HomeIntelligenceHost(getSqliteDatabase(), {
      principal: { ownerId: 'local-owner', workspaceId: this.deps.getWorkspacePath() },
      automations: this.deps.automationService,
      stopRoutineConversation: async (conversationId) => {
        const active = this.deps.agentRunner.listActiveRuns().filter((run) => run.conversationId === conversationId);
        const stopped = await Promise.all(active.map((run) => this.deps.agentRunner.abortAgentRun(run.runId)));
        return stopped.every((result) => result.idle);
      },
      canObserve: (id) => resolveUserContextSessionAccess(this.deps.getConfig(), id).crossSessionHistory,
      snapshot: new HomeSnapshotBuilder({
        projects: () => this.deps.projects.list({ limit: 500 }).items,
        tasks: () => new TaskRepository().list({ limit: 200 }),
        knowledge: () => listKnowledgeItems({ statuses: ['active'], limit: 200 }),
        knowledgePolicy: () => {
          const cfg = this.deps.getConfig();
          return cfg.userContext.knowledgeMemory.enabled
            ? resolveKnowledgeReadPolicy(cfg.userContext.knowledgeMemory)
            : { scopes: [], contentSources: [] };
        },
        sessions: () => listSessionMetadata({ limit: 50, excludeArchived: true }).items,
        sessionExcerpt: (conversationId) => {
          const cfg = this.deps.getConfig();
          if (!resolveUserContextSessionAccess(cfg, conversationId).crossSessionHistory) return undefined;
          return readRecentSessionExcerpt(conversationId);
        },
        notes: () => listRecentNotesForHome(),
        interests: () => listHighConfidenceInterestsForHome(resolveAssistantOwnerId(), this.deps.getConfig()),
      }),
      generator: new HomeAdviceGenerator(() => this.deps.getConfig()),
      capabilities: () => homeCapabilities.inventory(),
      resolveCapabilities: (requirements, options) => homeCapabilities.resolve(requirements, options),
      publish: (type, payload) => {
        this.deps.realtime.broker.publish('gateway', type, payload);
        if (type === 'home.advisor.updated') {
          const locale = resolveHomeIntelligenceLocale(this.deps.getConfig());
          const advisor = this.homeIntelligenceHost?.getAdvisor(locale);
          if (advisor?.state === 'ready' && isOpportunityEligibleForPrivateDraft(advisor.primary)) {
            void preparePrivateDraftForOpportunity({
              ownerId: resolveAssistantOwnerId(),
              opportunity: advisor.primary,
              locale,
            }).catch((err) => {
              log.debug({ err, opportunityId: advisor.primary.id, phase: 'draft_first_prepare' }, 'Skipped automatic private draft preparation');
            });
          }
        }
      },
      notifyOpportunity: (payload) => this.deps.emit('home.opportunity.ready', payload),
      locale: () => resolveHomeIntelligenceLocale(this.deps.getConfig()),
      enabled: () => {
        const cfg = this.deps.getConfig();
        return cfg.userContext.enabled && cfg.userContext.homeIntelligence.enabled;
      },
      dispatchTaskRuns: () => this.deps.dispatchTaskRuns(),
    });
    return this.homeIntelligenceHost;
  }

  startHomeIntelligenceHost(): void {
    this.homeIntelligenceHost?.start();
  }

  stopHomeIntelligenceHost(): void {
    this.homeIntelligenceHost?.stop();
    this.homeIntelligenceHost = null;
  }

  wireAutomationDeps(agentService: AgentService, includeEventProjection: boolean): void {
    this.deps.automationService.setDeps({
      getConfig: () => this.deps.getConfig(),
      agentService: {
        sessionConfig: agentService.sessionConfig,
        ...(agentService.turnDispatcher ? {
          turnDispatcher: {
            processDirect: (message, conversationId, origin, _attachments, thinking, options) =>
              agentService.turnDispatcher.processDirect(message, conversationId, origin, undefined, thinking, options),
          },
        } : {}),
        getModelForSession: (conversationId) => agentService.getModelForSession(conversationId),
      },
      getDefaultAgentId: () => getDefaultAgentId(),
      isAgentAvailable: (id) => listAgentEntries().some((agent) => agent.id === id && agent.enabled !== false),
      prepareAgentSession: (input) => prepareAutomationAgentSession(
        this.deps.sessionIndex.getStore(),
        this.deps.projects,
        input,
      ),
      executeTaskCommand: ({ taskId, idempotencyKey, command, triggerEvent }) => {
        const task = new TaskRepository().get(taskId);
        if (!task) return { ok: false, reason: 'not_found' };
        const result = new TaskApplicationService().execute({
          taskId,
          idempotencyKey,
          expectedVersion: task.version,
          command,
          actor: { kind: 'system', id: 'automation' },
          ...(triggerEvent ? { triggerContext: { automationTrigger: triggerEvent } } : {}),
        });
        if (result.ok && result.runId) this.deps.dispatchTaskRuns();
        if (result.ok === false) return { ok: false, reason: result.reason };
        return { ok: true, ...(result.runId ? { runId: result.runId } : {}) };
      },
      executeRoutine: (input) => {
        const routines = this.homeIntelligenceHost?.routines;
        if (!routines) throw new Error('Routine execution is unavailable');
        return routines.execute(input);
      },
      executeBrowserWorkflow: async ({ action, run, signal, selfHeal }) => {
        const runtime = agentService.getBrowserRuntime();
        const store = getDefaultBrowserWorkflowStore();
        const outcome = await runBrowserWorkflow({
          workflowId: action.workflowId,
          store,
          runtime,
          taskKey: `automation:${run.automationId}:${run.id}`,
          params: action.params,
          closeSessionOnFinish: true,
          signal,
          ...(selfHeal ? {
            selfHeal: async (ctx) => selfHeal(ctx.healPrompt),
          } : {}),
        });
        if (outcome.ok) {
          return {
            status: 'succeeded',
            summary: outcome.summary,
            ...(outcome.conversationId ? { conversationId: outcome.conversationId } : {}),
            model: outcome.mode === 'cache_hit'
              ? 'deterministic:browser-workflow'
              : (outcome.model ?? 'self-healed:browser-workflow'),
          };
        }
        return {
          status: outcome.errorCode === 'ABORTED' ? 'cancelled' : outcome.errorCode === 'TIMEOUT' ? 'timeout' : 'failed',
          error: outcome.errorMessage || outcome.summary,
        };
      },
      executeSystemAction: (input) => this.executeSystemAutomationAction(input),
      onWeixinRunCompleted: (conversationId, principalId, run) => this.deliverWeixinAutomation(conversationId, principalId, run),
      onRunCompleted: (run, context) => this.handleAutomationRunCompleted(run, context),
      onAutomationChanged: (automationId, trigger) => {
        this.deps.realtime.broker.publish('resources:automations', 'automation.changed', { automationId });
        const conversationId = trigger?.payload?.conversationId;
        if (trigger?.source === 'sessions' && trigger.type === 'session.transcript.updated' && typeof conversationId === 'string') {
          this.deps.realtime.broker.publish('sessions', 'session.automation.queued', { conversationId });
        }
      },
      onDeliveryChanged: runId => {
        this.deps.realtime.broker.publish('resources:automations', 'automation.delivery.changed', { runId });
      },
      onRunsRead: automationId => {
        this.deps.realtime.broker.publish('resources:automations', 'automation.runs.read', { automationId });
      },
      ...(includeEventProjection
        ? {
            onEvent: (event: AutomationEventEnvelope) => this.projectAutomationEvent(event),
            onReliabilityAttention: (input: unknown) => this.deps.emit('automation.attention.required', input),
          }
        : {}),
    });
  }

  async initializeAutomationsAndProactivity(trace: GatewayStartupTrace): Promise<void> {
    this.startSessionTranscriptEventIngestion();
    await trace.measure('automations.initialize', () => this.deps.automationService.initialize());
    await trace.measure('homeIntelligence.reconcileAutomation', () =>
      reconcileHomeIntelligenceAutomation(this.deps.automationService));
    this.personalProactivity.start();
    this.proactiveHub.start();
    await trace.measure('personalProactivity.reconcile', () =>
      reconcileProactivityAutomation(this.deps.automationService));
    await trace.measure('proactivePulse.reconcile', () =>
      reconcileProactivePulseAutomations(this.deps.automationService));
    this.personalProactivity.tick();
    this.proactiveHub.tick();
    await trace.measure('memoryMaintenance.reconcile', () => this.reconcileMemoryMaintenanceAutomations());
  }

  startConnectors(): void {
    this.connectorSupervisor = startConnectorSupervisor({
      getConfig: () => this.deps.getConfig(),
      saveConfig: (cfg) => this.deps.saveConfig(cfg),
    });
    this.connectorLearningCoordinator = startConnectorLearningCoordinator({
      getConfig: () => this.deps.getConfig(),
      resolveAgentId: () => resolveDefaultAgentId(),
      emit: (type, payload) => this.deps.emit(type, payload),
    });
    this.managedComposioEventPoller = new ManagedComposioEventPoller({
      getConfig: () => this.deps.getConfig(),
      ingestEvent: (event) => this.ingestAutomationEvent(event),
      requestLearning: (toolkit) => { this.requestConnectorLearningForToolkit(toolkit); },
      setLearningPaused: (connectionId, paused) => { this.setConnectorLearningPaused(connectionId, paused); },
    });
    this.managedComposioEventPoller.start();
    this.connectedKnowledgeCoordinator = startConnectedKnowledgeCoordinator({
      resolvePipelineOptions: () => ({
        agentId: resolveDefaultAgentId(),
        workspaceId: this.deps.getWorkspacePath(),
      }),
    });
  }

  stopConnectors(): void {
    this.connectorSupervisor?.stop();
    this.connectorSupervisor = null;
    this.connectorLearningCoordinator?.stop();
    this.connectorLearningCoordinator = null;
    this.managedComposioEventPoller?.stop();
    this.managedComposioEventPoller = undefined;
    this.connectedKnowledgeCoordinator?.stop();
    this.connectedKnowledgeCoordinator = null;
  }

  async stopAutomationsAndProactivity(): Promise<void> {
    this.proactiveHub.stop();
    await this.personalProactivity.stop();
    await this.deps.automationService.stop();
    this.stopSessionTranscriptAutomationEvents?.();
    this.stopSessionTranscriptAutomationEvents = null;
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

  async reconcileMemoryMaintenanceAutomations(): Promise<void> {
    await reconcileMemoryMaintenanceAutomations({
      config: this.deps.getConfig(),
      automationService: this.deps.automationService,
    });
  }

  executeSystemAutomationAction(input: {
    capability: Extract<AutomationAction, { kind: 'system' }>['capability'];
    runId: string;
  }): { summary: string } {
    if (input.capability === 'proactivity.tick') {
      this.localSignalProducer.scanOnce();
      this.calendarSignalProducer.scanOnce();
      void this.webWatchProducer.scanDue().catch((err) => {
        log.debug({ err, phase: 'web_watch_scan' }, 'Deferred web watch scan');
      });
      void this.matterInvestigator.scanDue().catch((err) => {
        log.debug({ err, phase: 'matter_scan' }, 'Deferred matter investigation scan');
      });
      this.personalProactivity.tick();
      this.proactiveHub.tick();
      return { summary: 'Personal attention and proactive hub checks queued' };
    }
    if (input.capability === 'proactive.pulse.flush') {
      const ownerId = resolveAssistantOwnerId();
      // Snapshot buffered digest signals BEFORE flushDigest() drains them so the daily briefing includes them.
      const bufferedDigestItems = listBufferedDigestCandidates(ownerId);
      const digest = this.proactiveHub.flushDigest();
      const settings = getProactivitySettings(ownerId);
      const locale = resolveHomeIntelligenceLocale(this.deps.getConfig());
      let localHour = new Date().getUTCHours();
      try {
        localHour = Number(new Intl.DateTimeFormat('en-GB', {
          timeZone: settings.timezone,
          hour: '2-digit',
          hourCycle: 'h23',
        }).format(Date.now()));
      } catch {
        // Fall back to UTC hour if settings.timezone is an invalid IANA string.
      }
      const window = localHour < 14 ? 'morning' : 'evening';
      const advisor = (() => {
        try { return this.homeIntelligenceHost?.getAdvisor(locale); } catch { return undefined; }
      })();
      const briefing = generateDailyBriefing({
        ownerId,
        window,
        locale,
        timezone: settings.timezone,
        advisor,
        bufferedDigestItems,
      });
      if (briefing) {
        this.deps.emit('proactive.briefing.ready', {
          briefingId: briefing.id,
          window: briefing.window,
          headline: briefing.headline,
          itemCount: briefing.itemCount,
        });
      }
      return {
        summary: briefing
          ? `Daily briefing (${briefing.window}) ready: ${briefing.id}${digest ? ` + pulse digest ${digest.id}` : ''}`
          : digest
            ? `Pulse digest created: ${digest.id}`
            : 'Daily briefing and pulse digest buffer were empty',
      };
    }
    if (input.capability === 'home.advisor.refresh') {
      const generationId = this.homeIntelligence.requestRefresh('scheduled_refresh', `automation:${input.runId}`);
      return { summary: generationId === 'disabled' ? 'Home AI suggestions are disabled' : `Home advice refresh queued: ${generationId}` };
    }
    const config = this.deps.getConfig();
    const maintenance = config.userContext.userModel.maintenance;
    if (!config.userContext.enabled || !config.userContext.userModel.enabled || !maintenance.enabled) {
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
      void runDreamingConsolidation({
        config,
        agentId: resolveDefaultAgentId(),
        trigger: 'scheduled',
      }).then((dream) => {
        this.deps.emit('memory.dreaming.completed', dream);
      }).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        log.warn({ err, jobType }, `Scheduled Dreaming 2.0 consolidation failed: ${message}`);
      });
      void synthesizeConnectedSources({
        config,
        agentId: resolveDefaultAgentId(),
        trigger: 'maintenance',
      }).then((synthesis) => {
        if (!synthesis.skipped) {
          this.deps.emit('understanding.cross_source.completed', synthesis);
        }
      }).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        log.warn({ err, jobType }, `Scheduled cross-source synthesis failed: ${message}`);
      });
      void synthesizeNextTurnTendencies({ config }).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        log.warn({ err, jobType }, `Scheduled next-turn tendency synthesis failed: ${message}`);
      });
    }
    return { summary: `Memory maintenance completed: ${JSON.stringify(result.metrics)}` };
  }

  ingestAutomationEvent(event: AutomationEvent, options?: { targetAutomationIds?: string[] }) {
    return this.deps.automationService.ingestEvent(event, options?.targetAutomationIds);
  }

  private async deliverPersonalOutreachWeixin(
    conversationId: string,
    outreachId: string,
    details: ProactiveOutreachNotificationDetails,
  ): Promise<void> {
    const destination = weixinPrivateIdentity(conversationId, this.deps.getConfig());
    if (!destination) return;
    const prefix = details.subject?.trim() ? `【跟进提醒 · ${details.subject.trim()}】\n` : '【跟进提醒】\n';
    await this.deps.channelManager.send({
      channel: 'weixin',
      chat_id: destination.peerId,
      content: `${prefix}${details.text}`.slice(0, 2000),
      type: 'message',
      metadata: {
        accountId: destination.accountId,
        conversationId,
        outreachId,
        strictWeixinIdentity: true,
      },
    }, { skipPersist: true, requireDelivery: true });
  }

  private async deliverTierSWeixinAlert(conversationId: string, item: ProactiveItem): Promise<void> {
    const destination = weixinPrivateIdentity(conversationId, this.deps.getConfig());
    if (!destination) return;
    await this.deps.channelManager.send({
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

  private async deliverWeixinAutomation(conversationId: string, principalId: string, run: AutomationRun): Promise<void> {
    const destination = weixinPrivateIdentity(conversationId, this.deps.getConfig());
    if (!destination || destination.principalId !== principalId) {
      throw new Error('The original Weixin notification identity is unavailable or revoked.');
    }
    await this.deps.channelManager.send({
      channel: 'weixin',
      chat_id: destination.peerId,
      content: `${run.automationName} · ${run.status}\n${run.summary ?? run.error ?? '运行结束，无可用结果。'}`,
      type: 'message',
      metadata: { accountId: destination.accountId, conversationId, automationRunId: run.id, strictWeixinIdentity: true },
    }, { skipPersist: true, requireDelivery: true });
  }

  private async handleAutomationRunCompleted(
    run: AutomationRun,
    context: AutomationRunDeliveryContext,
  ): Promise<void> {
    deliverAutomationCompletion(run, context, this.deps.getNotificationService(), (type, payload) => this.deps.emit(type, payload));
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

  private projectAutomationEvent(event: AutomationEventEnvelope): void {
    if (event.source === 'tasks' || event.source === 'projects') {
      this.personalProactivity.ingestEvent(event);
    } else {
      this.proactiveHub.ingestEvent(event);
    }
    this.matterInvestigator.wakeByEvent(event);
    if (event.source === 'local_apps') this.deps.emit(event.type, event.payload);
    if (event.type === 'project.deleted' && typeof event.payload.projectId === 'string') {
      const runIds = event.payload.deletedUnderstandingRunIds;
      if (Array.isArray(runIds) && runIds.every((id) => typeof id === 'string')) {
        this.deps.getWorkDiscovery()?.abortDeletedProjectRuns(event.payload.projectId, runIds);
      }
    }
    if (
      event.type === 'note.created'
      || event.type === 'note.updated'
      || event.type === 'note.deleted'
      || event.type === 'task.changed.v2'
      || event.type === 'task.deleted.v1'
      || event.type === 'project.changed'
      || event.type === 'project.created'
      || event.type === 'project.deleted'
    ) {
      const note = event.type.startsWith('note.');
      const project = event.type.startsWith('project.');
      const payload = event.payload as Record<string, unknown>;
      if (typeof payload.sourceEventId === 'string') {
        this.deps.realtime.broker.publish(
          note ? 'resources:notes' : project ? 'resources:projects' : 'resources:tasks',
          'resource.changed',
          {
            eventId: payload.sourceEventId,
            kind: note ? 'note' : project ? 'project' : 'task',
            id: note ? payload.noteId : project ? payload.projectId : payload.taskId,
            revision: note ? payload.revision : payload.version,
            operation: event.type === 'task.deleted.v1' || event.type.endsWith('.deleted')
              ? 'deleted'
              : event.type.endsWith('.created')
                ? 'created'
                : 'updated',
            ...(typeof payload.operationId === 'string' ? { operationId: payload.operationId } : {}),
          },
        );
      }
    }
    if (event.type.startsWith('task.')) this.deps.emit(event.type, event.payload);
    const config = this.deps.getConfig();
    if (
      config.userContext.homeIntelligence.refreshOnContextChange
      && ((event.type.startsWith('task.') && event.type !== 'task.collaboration_entry_added')
        || event.type.startsWith('project.'))
    ) {
      const payload = event.payload as Record<string, unknown>;
      const objectId = event.type.startsWith('task.') ? payload.taskId : payload.projectId;
      const revision = payload.version ?? payload.revision ?? 'unknown';
      this.homeIntelligenceHost?.requestRefresh(
        event.type.startsWith('task.') ? 'task_changed' : 'project_changed',
        `domain:${event.type}:${String(objectId)}:${String(revision)}`,
      );
    }
  }
}
