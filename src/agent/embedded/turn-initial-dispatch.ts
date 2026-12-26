import type { Agent, AgentMessage } from '@earendil-works/pi-agent-core';

import type { BrainStorageProvider } from '../../brain/storage.types.js';
import { getBrowserResumeInput } from '../../browser/assistance.js';
import { isNaturalVoiceDelegation, VOICE_AGENT_INSTRUCTION_TYPE } from '../../session/voice-transcript.js';
import { getClarificationResumeInput } from '../../storage/sqlite/clarification-wait-repository.js';
import { getConnectionResumeInput } from '../../storage/sqlite/connection-wait-repository.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/index.js';
import { getSecretResumeInput } from '../../storage/sqlite/secret-request-repository.js';
import { findSessionInputByRunId } from '../../storage/sqlite/session-input-repository.js';
import { getMcpSetupResumeInput } from '../mcp/continuation-input.js';
import {
  ACCEPTANCE_REPAIR_READ_TOOLS,
  canResumeAfterModelFailure,
  RECOVERY_READ_TOOLS as RESUMABLE_MISSING_READ_TOOLS,
} from '../orchestration/turn-recovery.js';
import type { RunXopcEmbeddedTurnParams } from './types.js';

export function userMessageToPromptText(message: AgentMessage): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((block): block is { type: 'text'; text: string } => {
        return !!block && typeof block === 'object' && (block as { type?: string }).type === 'text';
      })
      .map((block) => block.text)
      .join('');
  }
  return '';
}

interface DispatchableSession {
  agent: Agent;
  prompt(text: string, options?: { images?: RunXopcEmbeddedTurnParams['images'] }): Promise<void>;
  sendCustomMessage(
    message: { customType: string; content: string; display: boolean },
    options?: { triggerTurn?: boolean },
  ): Promise<void>;
}

export interface TurnInitialDispatcher {
  readonly hasResumeInput: boolean;
  dispatch(): Promise<void>;
}

/**
 * Resolves which of the 8 initial turn entry paths should execute
 * (connection/clarification/secret/browser resume, task continuation,
 * restart continuation, resumeLastUserMessage, natural voice delegation,
 * or standard user prompt).
 */
export async function createTurnInitialDispatcher(deps: {
  session: DispatchableSession;
  conversationId: string;
  runId: string;
  userMessage: AgentMessage;
  params: Pick<
    RunXopcEmbeddedTurnParams,
    'images' | 'recoveryMessage' | 'recoveryReason' | 'resumeLastUserMessage'
  >;
  restartContinuation?: { recoveryNote?: string };
  brainStorage?: BrainStorageProvider;
}): Promise<TurnInitialDispatcher> {
  const { session, conversationId, runId, userMessage, params, restartContinuation, brainStorage } = deps;
  const connectionResume = (brainStorage
    ? await brainStorage.turnState.getConnectionResumeInput(conversationId, runId)
    : getConnectionResumeInput(conversationId, runId)) ?? getMcpSetupResumeInput(conversationId, runId);
  const clarificationResume = brainStorage
    ? await brainStorage.turnState.getClarificationResumeInput(conversationId, runId)
    : getClarificationResumeInput(conversationId, runId);
  const secretResume = brainStorage
    ? await brainStorage.turnState.getSecretResumeInput(conversationId, runId)
    : getSecretResumeInput(conversationId, runId);
  const browserResume = getBrowserResumeInput(conversationId, runId);
  const hasResumeInput = Boolean(
    params.resumeLastUserMessage
    || params.recoveryMessage
    || restartContinuation
    || connectionResume
    || clarificationResume
    || secretResume
    || browserResume,
  );

  const dispatch = async (): Promise<void> => {
    if (connectionResume) {
      await session.sendCustomMessage({ customType: 'connection_resume', content: connectionResume.content, display: false }, { triggerTurn: true });
    } else if (clarificationResume) {
      await session.sendCustomMessage({ customType: 'clarification_resume', content: clarificationResume.content, display: false }, { triggerTurn: true });
    } else if (secretResume) {
      await session.sendCustomMessage({ customType: 'secret_resume', content: secretResume.content, display: false }, { triggerTurn: true });
    } else if (browserResume) {
      await session.sendCustomMessage({ customType: 'browser_resume', content: browserResume.content, display: false }, { triggerTurn: true });
    } else if (params.recoveryMessage && !params.resumeLastUserMessage) {
      const repair = ['acceptance_repair', 'model_failure'].includes(params.recoveryReason ?? '');
      if (!canResumeAfterModelFailure(session.agent.state.messages, {
        ...(repair ? { allowFailedReadTools: ACCEPTANCE_REPAIR_READ_TOOLS } : {}),
        ...(repair || params.recoveryReason === 'process_restart' ? { allowMissingReadTools: RESUMABLE_MISSING_READ_TOOLS } : {}),
      })) throw new Error('Cannot resume because a tool outcome is unconfirmed');
      await session.sendCustomMessage({ customType: 'task_continuation', content: params.recoveryMessage, display: false }, { triggerTurn: true });
    } else if (restartContinuation) {
      const promptText = userMessageToPromptText(userMessage).trim();
      const lastUser = session.agent.state.messages.findLast((item) => item.role === 'user');
      const alreadyPersisted = Boolean(lastUser && userMessageToPromptText(lastUser).trim() === promptText);
      if (alreadyPersisted) {
        const continuationText = restartContinuation.recoveryNote
          ?? 'The Gateway restarted cleanly while this turn was in progress. Continue from confirmed tool results without repeating completed operations.';
        await session.sendCustomMessage(
          { customType: 'restart_continuation', content: continuationText, display: false },
          { triggerTurn: true },
        );
      } else {
        const images = params.images ?? [];
        await session.prompt(userMessageToPromptText(userMessage), images.length > 0 ? { images } : undefined);
      }
    } else if (params.resumeLastUserMessage) {
      await session.agent.continue();
    } else {
      const text = userMessageToPromptText(userMessage);
      const images = params.images ?? [];
      const input = brainStorage
        ? await brainStorage.sessions.findSessionInputByRunId(conversationId, runId)
        : (isXopcDatabaseOpen() ? findSessionInputByRunId(conversationId, runId) : undefined);
      const voiceInput = input && input.clientMessageId && input.origin
        ? { clientMessageId: input.clientMessageId, origin: input.origin }
        : undefined;
      if (isNaturalVoiceDelegation(voiceInput)) {
        await session.sendCustomMessage({ customType: VOICE_AGENT_INSTRUCTION_TYPE, content: text, display: false }, { triggerTurn: true });
      } else {
        await session.prompt(text, images.length > 0 ? { images } : undefined);
      }
    }
  };

  return { hasResumeInput, dispatch };
}
