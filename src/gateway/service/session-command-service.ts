import { getExternalTurnReplacement } from '../../storage/sqlite/session-turn-replace-repository.js';
import { runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { recordDeviceExecutionActor } from '../../endpoint-tools/execution-actor.js';
import type { GatewayPrincipal } from '../security/gateway-principal.js';
import type { SessionCreation, SessionInputCommand, SessionMaterializeCommand, ModelThinkingValue, SecretRequestView } from '@xopcai/gateway-contract';

import type { AgentSourceContext } from '../../agent/source-context/types.js';
import { getExternalAgent, getExternalAgentDriver, getExternalConversationAgent } from '../../agent/external/index.js';
import { resolveProjectAgentId } from '../../projects/index.js';
import { resolveModel } from '../../providers/index.js';
import { getModelThinking } from '../../providers/model-thinking.js';
import { withModelConfigLock } from '../../session/model-config-lock.js';
import { normalizeWorkingDirectoryInput } from '../../session/session-workspace.js';
import {
  acceptSessionCommand, getSessionPreparation, matchSessionInputReceipt, sessionCommandHash,
  SessionCommandError, type SessionInputReceipt,
} from '../../storage/sqlite/session-creation-repository.js';
import type { GatewayService } from '../service.js';
import { getSessionMetadata } from '../../storage/sqlite/session-repository.js';
import { getAssistantByConversation } from '../../assistant/repository.js';
import { resolveEffectiveAgentConfigForAgent, resolveEffectiveAgentConfigForSession } from '../../config/agent-profile.js';

function validateCreation(service: GatewayService, creation: SessionCreation): SessionCreation['execution'] {
  if (creation.workingDirectory !== undefined) {
    if (creation.projectId) throw new Error('A project controls the working directory');
    const normalized = normalizeWorkingDirectoryInput(creation.workingDirectory);
    if (normalized.ok === false) throw new Error(normalized.error);
  }
  const project = creation.projectId ? service.projects.get(creation.projectId) : null;
  if (creation.projectId && !project) throw new Error('Project not found');
  const agentId = resolveProjectAgentId({ config: service.currentConfig, projects: service.projects,
    explicitAgentId: creation.agentId, projectId: creation.projectId ?? undefined });
  if (agentId !== creation.agentId) throw new Error('Invalid agent identity');
  if (creation.execution && !project?.workspaceRoot?.trim()) throw new Error('Project requires a workspace');
  const externalAgent = getExternalAgent(agentId);
  if (externalAgent) {
    const driver = getExternalAgentDriver(externalAgent.execution.kind);
    if (!driver.capabilities.managesOwnModel) {
      const model = resolveModel(creation.model);
      if (!getModelThinking(model).options.includes(creation.thinkingLevel as ModelThinkingValue)) throw new Error('Unsupported model thinking level');
    }
  } else {
    const model = resolveModel(creation.model);
    if (!getModelThinking(model).options.includes(creation.thinkingLevel as ModelThinkingValue)) throw new Error('Unsupported model thinking level');
  }
  return project?.workspaceRoot?.trim() ? { mode: 'local_checkout' } : null;
}

export async function receiveSessionCommand(service: GatewayService, conversationId: string, principal: GatewayPrincipal,
  command: SessionInputCommand | SessionMaterializeCommand,
  prepareSourceContexts: () => Promise<AgentSourceContext[]> = async () => [],
  view: 'full' | 'compact' = 'full') {
  const { principalId } = principal;
  const receive = () => withModelConfigLock(conversationId, async () => {
    const personal = getAssistantByConversation(conversationId);
    if (personal && 'creation' in command && command.creation.agentId !== personal.agentId) {
      throw new SessionCommandError('BAD_REQUEST', 'Personal AI identity is fixed');
    }
    const externalAgent = 'creation' in command
      ? getExternalAgent(command.creation.agentId)
      : getExternalConversationAgent(conversationId);
    const managesOwnModel = externalAgent
      ? getExternalAgentDriver(externalAgent.execution.kind).capabilities.managesOwnModel
      : false;
    const configuredThinking = managesOwnModel ? undefined : ('creation' in command
      ? resolveEffectiveAgentConfigForAgent(command.creation.agentId)
      : resolveEffectiveAgentConfigForSession(conversationId)).config.runtime.thinkingLevel;
    if (configuredThinking && 'creation' in command && command.creation.thinkingLevel !== configuredThinking) {
      throw new SessionCommandError('BAD_REQUEST', `This agent uses thinking ${configuredThinking}`);
    }
    const clientMessageId = 'commandId' in command ? command.commandId : command.clientMessageId;
    const existing = matchSessionInputReceipt(conversationId, clientMessageId, principalId, sessionCommandHash(command));
    if (existing) return sessionCommandSnapshot(service, existing, view);
    if (getExternalTurnReplacement(conversationId)) {
      throw new SessionCommandError('SESSION_BUSY', 'External turn replacement is pending recovery.');
    }
    if ('kind' in command && command.kind === 'append') {
      const session = getSessionMetadata(conversationId);
      if (!session) throw new SessionCommandError('NOT_FOUND', 'Conversation not found');
      if (session.transcriptId !== command.expectedTranscriptId) throw new SessionCommandError('SESSION_CHANGED', 'Conversation transcript changed');
    }
    if (service.voiceRealtime?.hasConversation(conversationId)) throw new SessionCommandError('SESSION_BUSY', 'End the voice call before sending text');
    let defaultExecution: SessionCreation['execution'] = null;
    if ('creation' in command) {
      try { defaultExecution = validateCreation(service, command.creation); }
      catch (error) { throw new SessionCommandError('BAD_REQUEST', error instanceof Error ? error.message : 'Invalid creation configuration'); }
    }
    const preparedInput = 'input' in command ? await service.prepareSessionCommandInput({
      conversationId, clientMessageId, delivery: command.kind === 'start' ? 'next' : command.delivery,
      interrupt: command.kind === 'append' ? command.interrupt : undefined,
      expectedTranscriptId: command.kind === 'append' ? command.expectedTranscriptId : undefined,
      content: command.input.content, attachments: command.input.attachments, contextRefs: command.input.contextRefs,
      replyTo: command.input.replyTo,
      sourceContexts: await prepareSourceContexts(),
      thinking: configuredThinking ?? (command.kind === 'start' ? command.creation.thinkingLevel : (await service.sessions.getAgentConfig(conversationId)).thinkingLevel),
      origin: command.origin.type === 'endpoint' ? { type: 'endpoint', endpointId: command.origin.endpointId } : command.origin,
    }) : undefined;
    let cancelledSecrets: SecretRequestView[] = [];
    const receipt = runSqliteWriteTransaction(() => {
      const accepted = acceptSessionCommand({
        conversationId,
        principalId,
        command,
        preparedInput,
        defaultExecution,
        attachProject: (id, projectId) => service.projects.attachSession(id, projectId),
        onSecretRequestsCancelled: (requests) => {
          cancelledSecrets = requests;
        },
      });
      if ('input' in command) recordDeviceExecutionActor(conversationId, clientMessageId, principal);
      return accepted;
    });
    if (cancelledSecrets.length > 0) {
      service.publishSecretRequestsUpdated?.(cancelledSecrets);
    }
    if ('kind' in command && command.kind === 'append' && receipt.inputId) {
      await service.dispatchAcceptedSessionInput(conversationId, receipt.inputId);
    }
    return sessionCommandSnapshot(service, receipt, view);
  });
  return service.withSessionInputSubmission(conversationId, receive);
}

export async function sessionCommandSnapshot(service: GatewayService, receipt: SessionInputReceipt, view: 'full' | 'compact' = 'full') {
  const { principalId: _principal, requestHash: _hash, ...identity } = receipt;
  const inputState = service.getSessionInputState(receipt.conversationId);
  const metadata = view === 'compact' ? getSessionMetadata(receipt.conversationId) : null;
  return {
    receipt: { ...identity, lifecycle: getSessionPreparation(receipt.conversationId)?.state ?? 'ready' },
    session: view === 'compact'
      ? metadata && { key: metadata.key, transcriptId: metadata.transcriptId }
      : await service.sessions.getSession(receipt.conversationId),
    agentConfig: await service.sessions.getAgentConfig(receipt.conversationId),
    inputState,
    effectiveDelivery: inputState.inputs.find(input => input.id === receipt.inputId)?.effectiveDelivery ?? 'next',
    preparation: getSessionPreparation(receipt.conversationId),
  };
}
