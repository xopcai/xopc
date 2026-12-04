import type { AgentService } from '../../agent/service.js';
import type { AutomationEvent } from '../../automations/index.js';
import type { Config } from '../../config/schema.js';
import {
  DiscussionLiveWorker,
  DiscussionOrganizer,
  DiscussionOrganizerWorker,
  DiscussionSealer,
  DiscussionService,
  type DiscussionCapture,
} from '../../discussions/index.js';
import { collectMediaUrisFromMessages, deleteMediaUris } from '../../media/session-references.js';
import type { NotesService } from '../../notes/index.js';
import type { ProjectService } from '../../projects/index.js';
import type { RealtimeRuntime } from '../../realtime/runtime.js';
import type { SessionIndex } from '../../session/index.js';
import { getSessionConfig } from '../../storage/sqlite/config-repository.js';
import {
  EphemeralSideChatManager,
  SideChatPromotionService,
  SideChatRunService,
  resolveSideChatDefaultModelRef,
  resolveSideChatDefaultThinkingLevel,
} from '../side-chat/index.js';
import type { GatewayAgentRunner } from './agent-runner.js';

export interface DiscussionSuiteDeps {
  notes: NotesService;
  projects: ProjectService;
  getConfig: () => Config;
  emit: (type: string, payload: unknown) => void;
  ingestAutomationEvent: (event: AutomationEvent) => unknown;
}

export function createGatewayDiscussionSuite(deps: DiscussionSuiteDeps): {
  discussions: DiscussionService;
  discussionWorker: DiscussionOrganizerWorker;
  discussionLiveWorker: DiscussionLiveWorker;
  discussionSealer: DiscussionSealer;
} {
  const emitDiscussion = (capture: DiscussionCapture) => {
    deps.emit('discussion.updated', capture);
  };
  const discussions = new DiscussionService(
    deps.notes,
    deps.projects,
    (type, payload) => {
      deps.emit(type, payload);
    },
  );
  const discussionWorker = new DiscussionOrganizerWorker(
    new DiscussionOrganizer({
      notes: deps.notes,
      projects: deps.projects,
      getConfig: deps.getConfig,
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
        deps.emit('discussion.completed', payload);
        deps.ingestAutomationEvent({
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
  const discussionLiveWorker = new DiscussionLiveWorker({
    notes: deps.notes,
    projects: deps.projects,
    getConfig: deps.getConfig,
    onDiscussionUpdated: emitDiscussion,
    onTranscriptUpdated: (segment) => {
      const capture = discussions.get(segment.discussionId);
      const transcript = discussions.transcript(segment.discussionId);
      void capture.then((detail) => {
        if (!detail || !transcript) return;
        deps.emit('discussion.segment.updated', {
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
  const discussionSealer = new DiscussionSealer({
    processRecordingJob: () => discussions.processRecordingJob(),
    notes: deps.notes,
    getConfig: deps.getConfig,
    onUpdated: emitDiscussion,
  });

  return { discussions, discussionWorker, discussionLiveWorker, discussionSealer };
}

export interface SideChatSuiteDeps {
  sessionIndex: SessionIndex;
  agentRunner: GatewayAgentRunner;
  realtime: RealtimeRuntime;
  getAgentService: () => AgentService;
  getWorkspacePath: () => string;
}

export function createGatewaySideChatSuite(deps: SideChatSuiteDeps): {
  sideChats: EphemeralSideChatManager;
  sideChatRuns: SideChatRunService;
  sideChatPromotions: SideChatPromotionService;
} {
  let sideChatRuns: SideChatRunService | undefined;
  const sideChats = new EphemeralSideChatManager({
    getParentMetadata: (conversationId) => deps.sessionIndex.getSessionMetadata(conversationId),
    getParentConfig: async (conversationId) => getSessionConfig(conversationId),
    loadParentMessages: (conversationId) => deps.sessionIndex.getStore().load(conversationId),
    getDefaultModelRef: (conversationId) =>
      resolveSideChatDefaultModelRef(conversationId, (id) => deps.getAgentService().getModelForSession(id)),
    getDefaultThinkingLevel: (conversationId) =>
      resolveSideChatDefaultThinkingLevel(conversationId, (id) => deps.getAgentService().getThinkingLevelForSession(id)),
    getSessionModelRef: (conversationId) => deps.getAgentService().getModelForSession(conversationId),
    getSessionThinkingLevel: (conversationId) => deps.getAgentService().getThinkingLevelForSession(conversationId),
    getWorkspacePath: (metadata) => metadata.cwd || deps.getWorkspacePath(),
    onBeforeDispose: async (sideChatId, clientInstanceId, messages) => {
      await sideChatRuns?.cancelRun(sideChatId, clientInstanceId);
      await deleteMediaUris(collectMediaUrisFromMessages(messages));
    },
    onExpired: (sideChatId, clientInstanceId, reason) => {
      const topic = `side-chat:${clientInstanceId}:${sideChatId}`;
      deps.realtime.broker.publish(topic, 'expired', { reason });
      deps.realtime.completeTopic(topic);
    },
  });
  sideChatRuns = new SideChatRunService({
    manager: sideChats,
    getAgentService: deps.getAgentService,
    agentRunner: deps.agentRunner,
    publishRealtime: (topic, event, data) => deps.realtime.broker.publish(topic, event, data),
    completeRealtimeTopic: (topic) => deps.realtime.completeTopic(topic),
  });
  const sideChatPromotions = new SideChatPromotionService({
    manager: sideChats,
    sessionIndex: deps.sessionIndex,
    getAgentService: deps.getAgentService,
  });

  return { sideChats, sideChatRuns, sideChatPromotions };
}
