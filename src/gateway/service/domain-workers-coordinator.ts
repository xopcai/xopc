import type { AgentService } from '../../agent/service.js';
import type { Config } from '../../config/schema.js';
import { collectMediaUrisFromMessages, deleteMediaUris } from '../../media/session-references.js';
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
