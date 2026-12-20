import { getEmbeddedExecutionSession } from '../../agent/embedded/execution-context.js';
import type { McpConversationSetup } from '../../agent/mcp/conversation-setup.js';
import { AgentService } from '../../agent/service.js';
import type { AutomationService } from '../../automations/index.js';
import type { ManagedBrowserLiveRuntime } from '../../browser/managed-live-runtime.js';
import type { BrowserRuntime } from '../../browser/runtime/browser-runtime.js';
import type { EmbeddedBrowserGrantRegistry } from '../../browser/embedded/grant-registry.js';
import type { BrowserSetupService } from '../../browser/setup/service.js';
import type { BrowserVaultService } from '../../browser/vault/browser-vault.js';
import type { ChannelManager } from '../../channels/manager.js';
import type { ChatPreviewService } from '../../chat-previews/index.js';
import { getAgentDefaultModelRef, type Config } from '../../config/schema.js';
import type { NoteRecordingsService } from '../../notes/recordings/index.js';
import type { EndpointToolRuntime } from '../../endpoint-tools/index.js';
import type { ExtensionLoader } from '../../extensions/index.js';
import type { MessageBus } from '../../infra/bus/index.js';
import type { LocalAppService } from '../../local-apps/index.js';
import { buildNoteAgentContext, type NotesService } from '../../notes/index.js';
import type { MatterInvestigatorService, ProactiveHubService } from '../../proactive-hub/index.js';
import type { ProjectService } from '../../projects/index.js';
import type { BrowserPreviewRuntime, BrowserPreviewTarget } from '../../realtime/browser-preview.js';
import type { RealtimeRuntime } from '../../realtime/runtime.js';
import type { SelfConfigService, UnifiedSetupSceneService } from '../../self-config/index.js';
import type { SessionIndex } from '../../session/index.js';
import type { TaskRetryInput } from '../../tasks/task-retry-service.js';
import { createLogger } from '../../utils/logger.js';
import type { ClarificationStreamEvent } from '../ephemeral-clarification-waiter.js';
import type { GatewayAgentRunner } from './agent-runner.js';

const log = createLogger('Gateway:AgentServiceFactory');

export interface GatewayAgentServiceFactoryDeps {
  bus: MessageBus;
  workspacePath: string;
  getConfig: () => Config;
  sessionIndex: SessionIndex;
  channelManager: ChannelManager;
  getExtensionLoader: () => ExtensionLoader | null;
  endpointTools: EndpointToolRuntime;
  realtime: RealtimeRuntime;
  browserPreviews: BrowserPreviewRuntime;
  managedBrowserLive: ManagedBrowserLiveRuntime;
  browserVault?: BrowserVaultService;
  managedBrowserRuntimes: Map<string, BrowserRuntime>;
  embeddedBrowserGrants?: EmbeddedBrowserGrantRegistry;
  automationService: AutomationService;
  calendarService?: import('../../calendar/index.js').CalendarService;
  chatSchedules?: import('../../chat-schedules/index.js').ChatScheduleService;
  notesService: NotesService;
  projects: ProjectService;
  noteRecordings: NoteRecordingsService;
  localApps: LocalAppService;
  chatPreviews: ChatPreviewService;
  agentRunner: GatewayAgentRunner;
  getProactiveHub: () => ProactiveHubService;
  getMatterInvestigator: () => MatterInvestigatorService;
  getBrowserSetup: () => BrowserSetupService;
  getMcpSetup: () => McpConversationSetup;
  getSelfConfig: () => SelfConfigService;
  getSetupScenes: () => UnifiedSetupSceneService;
  getRunningChannelIds: () => string[];
  dispatchTaskEvents: () => void;
  dispatchTaskRuns: () => void;
  retryTask: (input: TaskRetryInput) => ReturnType<typeof import('../../tasks/task-retry-service.js').retryTask>;
  refreshAgentCatalog: () => void;
  emit: (type: string, payload: unknown) => void;
}

export function createGatewayAgentService(deps: GatewayAgentServiceFactoryDeps): AgentService {
  let agentService!: AgentService;

  agentService = new AgentService(deps.bus, {
    workspace: deps.workspacePath,
    model: getAgentDefaultModelRef(),
    config: deps.getConfig(),
    sessionStore: deps.sessionIndex.getStore(),
    onSessionMetadataUpdated: (conversationId, patch) => {
      deps.sessionIndex.emit('sessionUpdated', { key: conversationId, name: patch?.name });
      deps.emit('session.updated', { key: conversationId, name: patch?.name });
    },
    onSessionTranscriptUpdated: (conversationId) => {
      deps.emit('session.transcript_updated', { key: conversationId });
    },
    onSkillsUpdated: (payload) => {
      deps.emit('config.reload', {
        section: 'skills',
        source: payload.reason === 'disk' ? 'skills-filesystem' : 'skills-config',
      });
    },
    extensionRegistry: deps.getExtensionLoader()?.getRegistry(),
    endpointTools: deps.endpointTools,
    embeddedBrowserGrants: deps.embeddedBrowserGrants,
    getAutomationService: () => deps.automationService,
    getCalendarService: () => deps.calendarService,
    getChatScheduleService: () => deps.chatSchedules,
    getProactiveHubService: () => deps.getProactiveHub(),
    getMatterInvestigator: () => deps.getMatterInvestigator(),
    onMatterMutated: (info) => {
      deps.emit('proactivity.follow_up.updated', info);
      if (info.kind === 'created') {
        void deps.getMatterInvestigator().investigate(info.matterId, { triggerReason: 'initial_check' }).catch((err) => {
          log.debug({ err, matterId: info.matterId, phase: 'matter_initial_check' }, 'Initial matter investigation deferred');
        });
      }
    },
    getBrowserSetupService: () => deps.getBrowserSetup(),
    getBrowserVault: () => deps.browserVault,
    getMcpSetupService: () => deps.getMcpSetup(),
    getSelfConfigService: () => deps.getSelfConfig(),
    getSetupSceneService: () => deps.getSetupScenes(),
    getCapabilityChannelState: () => ({
      channelSnapshot: deps.getExtensionLoader()?.getManifestSnapshot() ?? undefined,
      runningChannels: new Set(deps.getRunningChannelIds()),
    }),
    canConfigureEndpoint: (endpointId) => deps.realtime.canConfigureEndpoint(endpointId),
    deliverOutbound: (msg) => deps.channelManager.send(msg, { skipPersist: true, requireDelivery: true }),
    emitBrowserEvent: (type, payload) => {
      if (type === 'browser.assistance.required') {
        const { conversationId } = payload as { conversationId?: string };
        if (conversationId) deps.managedBrowserLive.notifyNeedsUser(conversationId);
        deps.emit(type, payload);
        return;
      }
      if (type === 'browser.managed.live') {
        const { conversationId, source, runtime } = payload as {
          conversationId: string;
          source?: Parameters<ManagedBrowserLiveRuntime['setSource']>[1];
          runtime?: BrowserRuntime;
        };
        if (source) {
          if (runtime) deps.managedBrowserRuntimes.set(conversationId, runtime);
          deps.managedBrowserLive.setSource(conversationId, source);
        } else {
          deps.managedBrowserRuntimes.delete(conversationId);
          deps.managedBrowserLive.clearSource(conversationId);
        }
        return;
      }
      if (type !== 'browser.preview.target') {
        deps.emit(type, payload);
        return;
      }
      const { conversationId, runId: providedRunId, source } = payload as Pick<BrowserPreviewTarget, 'conversationId'>
        & { runId?: string; source?: Omit<BrowserPreviewTarget, 'conversationId' | 'runId'> };
      const runId = providedRunId ?? deps.agentRunner.getActiveRunId(conversationId);
      if (!runId) return;
      if (source) deps.browserPreviews.setTarget({ conversationId, runId, ...source });
      else deps.browserPreviews.clearTarget(conversationId, runId);
    },
    getNotesService: () => deps.notesService,
    getProjectService: () => deps.projects,
    getLocalAppService: () => deps.localApps,
    getChatPreviewService: () => deps.chatPreviews,
    dispatchTaskEvents: () => deps.dispatchTaskEvents(),
    dispatchTaskRuns: () => deps.dispatchTaskRuns(),
    retryTask: (input) => deps.retryTask(input),
    onAgentCatalogMutate: () => deps.refreshAgentCatalog(),
    sourceContextResolver: async (binding) => {
      if (binding.kind === 'note') {
        const note = await deps.notesService.getNote(binding.sourceId);
        if (!note) return null;
        return buildNoteAgentContext({
          note,
          notesService: deps.notesService,
          recordings: await deps.noteRecordings.list(note.id).catch(() => []),
          config: deps.getConfig(),
        });
      }
      return null;
    },
    gatewayClarify: {
      requestClarification: (context, request) => {
        const executionConversationId = getEmbeddedExecutionSession() ?? context.conversationId;
        return deps.agentRunner.requestClarification({
          conversationId: executionConversationId,
          runId: context.runId,
          toolCallId: context.toolCallId,
          request,
          publishStreamFor: (_runId) => (event: ClarificationStreamEvent) => {
            agentService.turnDispatcher.enqueueWebchatStreamEvent(executionConversationId, event);
          },
        });
      },
    },
    gatewaySecretRequest: {
      requestSecret: (context, request) => {
        const executionConversationId = getEmbeddedExecutionSession() ?? context.conversationId;
        return deps.agentRunner.requestSecret({
          conversationId: executionConversationId,
          runId: context.runId,
          toolCallId: context.toolCallId,
          request,
          publishStreamFor: (_runId) => (event: ClarificationStreamEvent) => {
            agentService.turnDispatcher.enqueueWebchatStreamEvent(executionConversationId, event);
          },
        });
      },
      savePastedSecret: (context, input) => {
        const executionConversationId = getEmbeddedExecutionSession() ?? context.conversationId;
        return deps.agentRunner.savePastedSecret({
          conversationId: executionConversationId,
          toolCallId: context.toolCallId,
          value: input.value,
        });
      },
      consumeSecretRef: ({ ref, conversationId }) =>
        deps.agentRunner.secretRequests.consumeWithMetadata({ ref, conversationId }),
      restoreSecretRef: ({ ref, conversationId, metadata }) =>
        deps.agentRunner.secretRequests.restoreConsumed({ ref, conversationId, metadata }),
    },
  });

  agentService.setChannelManager(deps.channelManager);
  deps.channelManager.setSessionModelHooks({
    getModelForSession: (sk) => agentService.getModelForSession(sk),
    switchModelForSession: (sk, id) => agentService.switchModelForSession(sk, id),
  });

  return agentService;
}
