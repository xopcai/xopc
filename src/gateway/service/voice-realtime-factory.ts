import { resolveEffectiveAgentProfileForSession } from '../../config/agent-profile.js';
import type { Config } from '../../config/schema.js';
import { resumeApprovedConnectorAction } from '../../connectors/approval-resume.js';
import type { ConnectionRecoveryService } from '../../connectors/connection-recovery-service.js';
import { projectForgottenHistoryMessages } from '../../memory-store/learning/forgotten-history.js';
import type { RealtimeRuntime } from '../../realtime/runtime.js';
import type { SessionIndex } from '../../session/index.js';
import { buildSessionDisplayMessages, isTranscriptCustomMessageEntry } from '../../session/session-context-for-llm.js';
import { VOICE_CHAT_MESSAGE_TYPE } from '../../session/voice-transcript.js';
import { getUserTimezone } from '../../user-model/profile.js';
import { getSessionConfig } from '../../storage/sqlite/config-repository.js';
import { decideConnectorApproval, getConnectorApproval } from '../../storage/sqlite/connector-repository.js';
import {
  bumpSessionInputRevision,
  findSessionInput,
  findSessionInputByRunId,
} from '../../storage/sqlite/session-input-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import {
  applyAutomaticVoiceLanguage,
  type ProductLanguage,
} from '../../voice/language-profile.js';
import { DurableVoiceAgentBroker } from '../../voice/realtime/agentBroker.js';
import { publishVoiceChatMessage } from '../../voice/realtime/chat-publication.js';
import { createGatewayVoiceFastPath } from '../../voice/realtime/fast-path-tools.js';
import { buildVoiceHistory, voiceMemoryBudget, voicePersonaBudget } from '../../voice/realtime/conversation-context.js';
import { buildVoiceMemoryContext } from '../../voice/realtime/memory-context.js';
import { buildVoicePersonaContext } from '../../voice/realtime/persona-context.js';
import { getP2pLinkService } from '../../p2p-link/p2p-link-service.js';
import { VoiceRealtimeRuntime } from '../../voice/realtime/runtime.js';
import { buildVoiceUserContext } from '../../voice/realtime/user-context.js';
import type { GatewayPrincipal } from '../security/gateway-principal.js';
import { TUNNEL_BROWSER_PREFIX } from '../security/tunnel-browser.js';
import type { GatewayAgentRunner } from './agent-runner.js';

export interface GatewayVoiceRealtimeDeps {
  getSessionIndex: () => SessionIndex;
  getConfig: () => Config;
  getAgentRunner: () => GatewayAgentRunner;
  getConnectionRecovery?: () => ConnectionRecoveryService;
  realtime: RealtimeRuntime;
  isPrincipalActive: (principalId: string) => boolean;
  emit: (type: string, payload: unknown) => void;
}

function buildVoiceApprovalActor(principalId: string): GatewayPrincipal {
  if (principalId === 'gateway-owner') {
    return { kind: 'owner', principalId: 'gateway-owner', scopes: ['gateway.admin'] };
  }
  if (principalId.startsWith('browser:') || principalId.startsWith(TUNNEL_BROWSER_PREFIX)) {
    return {
      kind: 'owner',
      principalId,
      browserSessionId: principalId.slice(principalId.indexOf(':') + 1),
      scopes: ['gateway.admin'],
    };
  }
  return {
    kind: 'device',
    principalId,
    scopes: ['agents.run', 'sessions.write', 'workspace.write'],
  };
}

export function createGatewayVoiceRealtimeRuntime(deps: GatewayVoiceRealtimeDeps): VoiceRealtimeRuntime {
  return new VoiceRealtimeRuntime({
    publishConversationContent: async (conversationId, transcriptId, publication) => {
      const sessionIndex = deps.getSessionIndex();
      await publishVoiceChatMessage(sessionIndex.getStore(), conversationId, transcriptId, publication);
      deps.emit('session.transcript_updated', { key: conversationId });
    },
    isPrincipalActive: deps.isPrincipalActive,
    getConversationContext: async (conversationId, expectedTranscriptId, baseInstructions, actions = false, excludeVoiceResultTurnIds) => {
      const sessionIndex = deps.getSessionIndex();
      const before = await sessionIndex.getSessionMetadata(conversationId);
      if (before?.transcriptId !== expectedTranscriptId) throw new Error('Conversation changed before voice connection');
      const loadedMessages = await sessionIndex.loadMessages(conversationId);
      const after = await sessionIndex.getSessionMetadata(conversationId);
      if (after?.transcriptId !== expectedTranscriptId) throw new Error('Conversation changed while loading voice context');
      const profile = resolveEffectiveAgentProfileForSession(conversationId);
      const workspaceId = getSessionConfig(conversationId)?.workingDirectoryOverride ?? profile.resolvedWorkspacePath;
      // No new utterance exists at call setup; a sentinel prevents treating an old user row as the current turn.
      const sentinel = { role: 'user' as const, content: '', timestamp: Date.now() };
      const messages = projectForgottenHistoryMessages([...loadedMessages, sentinel], {
        conversationId,
        agentId: profile.agentId,
        workspaceId,
        projectId: after?.projectId,
      }).filter((message) => message !== sentinel);
      let timezone: string | undefined;
      try { timezone = getUserTimezone(); } catch { /* fall back to host timezone */ }
      const user = buildVoiceUserContext({ getConfig: deps.getConfig, conversationId, history: messages });
      const persona = buildVoicePersonaContext({
        getConfig: deps.getConfig,
        conversationId,
        maxChars: voicePersonaBudget(baseInstructions, undefined, actions, user, timezone),
      });
      const rows = await sessionIndex.getStore().loadTranscriptRows(conversationId);
      const sharedChatRows = excludeVoiceResultTurnIds?.size
        ? rows.filter((row) => {
            if (!isTranscriptCustomMessageEntry(row) || row.customType !== VOICE_CHAT_MESSAGE_TYPE) return true;
            const details = row.details && typeof row.details === 'object' ? row.details as Record<string, unknown> : undefined;
            return !(details?.source === 'agent_result' && typeof details.turnId === 'string' && excludeVoiceResultTurnIds.has(details.turnId));
          })
        : rows;
      const context = {
        actions,
        timezone,
        user,
        identity: persona.block,
        history: messages,
        sharedChat: buildVoiceHistory(buildSessionDisplayMessages(sharedChatRows), 6_000),
        isCurrent: () => persona.isCurrent() && user?.isCurrent() !== false,
      };
      const memory = buildVoiceMemoryContext({
        getConfig: deps.getConfig,
        conversationId,
        workspaceId,
        projectId: after?.projectId,
        history: messages,
        maxChars: voiceMemoryBudget(baseInstructions, context),
      });
      return { ...context, ...(memory ? { memory } : {}) };
    },
    getSessionIdentity: async (conversationId) => (await deps.getSessionIndex().getSessionMetadata(conversationId))?.transcriptId,
    recordOmniTranscript: async (conversationId, callId, entry, expectedTranscriptId) => {
      await deps.getSessionIndex().appendTranscriptCustomMessageEntry(conversationId, {
        expectedTranscriptId,
        customType: 'voice_omni_transcript',
        content: entry.text,
        display: false,
        details: { callId, itemId: entry.itemId, role: entry.role, interrupted: entry.interrupted, engine: 'omni' },
      });
      deps.emit('session.transcript_updated', { key: conversationId, source: 'voice_omni_transcript' });
    },
    onConversationInput: (conversationId) => {
      bumpSessionInputRevision(getSqliteDatabase(), conversationId);
    },
    getConfig: deps.getConfig,
    sessionExists: async (conversationId) => Boolean(await deps.getSessionIndex().getSessionMetadata(conversationId)),
    sessionBusy: (conversationId) => {
      const runner = deps.getAgentRunner();
      return Boolean(runner.getActiveRunId(conversationId))
        || runner.inputs.snapshot(conversationId).inputs.some((input) => input.status === 'queued');
    },
    fastPath: createGatewayVoiceFastPath({ getConfig: deps.getConfig }),
    agentBroker: new DurableVoiceAgentBroker({
      submit: (input) => deps.getAgentRunner().submitSessionInput(input),
      find: findSessionInput,
      snapshot: (conversationId) => deps.getAgentRunner().inputs.snapshot(conversationId),
      onInputStateChange: (conversationId, listener) => deps.getAgentRunner().inputs.subscribeState(conversationId, listener),
      runTopic: (conversationId, runId) => {
        const origin = findSessionInputByRunId(conversationId, runId)?.origin;
        return `${origin?.type === 'channel' && origin.channel === 'voice' ? 'voice-run' : 'run'}:${runId}`;
      },
      currentSequence: (topic) => deps.realtime.broker.currentSequence(topic),
      subscribe: (topic, afterSeq, listener) => deps.realtime.broker.subscribe(topic, afterSeq, listener),
      cancelRun: async (runId) => (await deps.getAgentRunner().abortAgentRun(runId)).aborted,
    }),
    semanticTurnEvaluator: {
      async evaluate(context) {
        const p2p = getP2pLinkService();
        if (!p2p.isVoiceMediaAvailable()) throw new Error('xopc-link-daemon unavailable');
        const res = await p2p.evaluateVoiceTurn({
          text: context.text,
          silenceDurationMs: context.silenceDurationMs,
          speechDurationMs: context.speechDurationMs,
          isAssistantSpeaking: context.isAssistantSpeaking,
          vadMode: context.vadMode,
          recentTurns: context.recentTurns,
        });
        if (!res) throw new Error('xopc-link-daemon EOU returned empty');
        return {
          pEndOfTurn: res.pEndOfTurn,
          pBackchannel: res.pBackchannel,
          latencyMs: res.latencyMs,
        };
      },
    },
    voiceMediaDaemon: {
      isAvailable: () => getP2pLinkService().isVoiceMediaAvailable(),
      openSession: (input) => getP2pLinkService().openVoiceMediaSession(input),
      updateEpoch: (sessionId, epoch) => getP2pLinkService().updateVoiceMediaEpoch(sessionId, epoch),
      sendWebRtcSignal: (sessionId, signal) => getP2pLinkService().sendVoiceWebRtcSignal(sessionId, signal),
      closeSession: (sessionId) => getP2pLinkService().closeVoiceMediaSession(sessionId),
      getStats: (sessionId) => getP2pLinkService().getVoiceMediaStats(sessionId),
    },
    resolveApproval: async (input) => {
      const responseActor = buildVoiceApprovalActor(input.principalId);
      const ok = deps.getAgentRunner().answerClarificationDecision(
        input.requestId,
        input.decision === 'approve' ? 'approve' : 'deny',
        `voice-approval:${input.requestId}:${input.decision}`,
        {
          ...(input.conversationId ? { conversationId: input.conversationId } : {}),
          responseActor,
        },
      );
      if (ok) {
        return { ok: true, status: input.decision === 'approve' ? 'approved' : 'rejected' };
      }

      const connectorApproval = getConnectorApproval(input.requestId);
      if (connectorApproval) {
        if (!input.conversationId || connectorApproval.conversationId !== input.conversationId) {
          return { ok: false, status: 'error', message: 'Approval does not belong to this conversation' };
        }
        const nextDecision = input.decision === 'approve' ? 'approved' : 'denied';
        const decided = decideConnectorApproval(input.requestId, nextDecision);
        if (!decided || decided.status !== nextDecision) {
          return {
            ok: false,
            status: decided?.status === 'expired' ? 'expired' : 'error',
            message: 'Approval is no longer active or could not be resolved',
          };
        }
        const recovery = deps.getConnectionRecovery?.();
        if (recovery) {
          await resumeApprovedConnectorAction(decided, recovery);
        }
        return { ok: true, status: input.decision === 'approve' ? 'approved' : 'rejected' };
      }

      return { ok: false, status: 'error', message: 'Approval is no longer active or could not be resolved' };
    },
  });
}

export async function syncGatewayVoiceLanguage(
  config: Config,
  saveConfig: (next: Config) => Promise<{ saved: boolean; error?: string }>,
  language: ProductLanguage,
): Promise<{
  applied: boolean;
  language: ProductLanguage;
  mode: 'auto' | 'manual';
  error?: string;
}> {
  const mode = config.voice?.languageMode ?? 'auto';
  if (mode === 'manual') {
    return { applied: false, language, mode };
  }
  const changed = applyAutomaticVoiceLanguage(config, language);
  if (changed) {
    const saved = await saveConfig(config);
    if (!saved.saved) {
      return { applied: false, language, mode, error: saved.error ?? 'Failed to save voice language' };
    }
  }
  return { applied: changed, language, mode };
}
