import type { SessionInfo } from '@/features/chat/chat.types';
import type { LocalSessionOptions, SessionCreation, SessionInitialAgentConfig } from '@xopcai/gateway-contract';
import { findReusableLocalSessionDraft } from './local-session-drafts';
import type { SessionManager } from './session-manager';

export type NewChatResolution = { kind: 'create' | 'reuse'; conversationId: string; session: SessionInfo };

export async function resolveNewChatTarget(opts: {
  sessionMgr: SessionManager;
  agentId: string;
  projectId?: string | null;
  currentConversationId?: string | null;
  forceNew?: boolean;
  temporary?: boolean;
  agentSetup?: true;
  agentSetupLanguage?: SessionCreation['agentSetupLanguage'];
  initialAgentConfig?: SessionInitialAgentConfig;
  executionMode?: LocalSessionOptions['executionMode'];
  reuseLocalDraft?: boolean;
}): Promise<NewChatResolution> {
  if (
    opts.reuseLocalDraft
    && !opts.temporary
    && !opts.agentSetup
    && !opts.executionMode
  ) {
    const existing = await findReusableLocalSessionDraft({
      agentId: opts.agentId,
      projectId: opts.projectId,
    }).catch(() => undefined);
    if (existing) {
      return {
        kind: 'reuse',
        conversationId: existing.conversationId,
        session: {
          key: existing.conversationId,
          agentId: existing.creation.agentId,
          projectId: existing.creation.projectId ?? undefined,
          messageCount: 0,
          updatedAt: existing.createdAt,
          sourceChannel: 'webchat',
        },
      };
    }
  }
  const session = await opts.sessionMgr.createSession(opts);
  return { kind: 'create', conversationId: session.key, session };
}
