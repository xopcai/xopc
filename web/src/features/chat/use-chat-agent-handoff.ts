import { useCallback, useEffect, useState } from 'react';
import type { NavigateFunction } from 'react-router-dom';

import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { transferComposerDraft } from '@/features/chat/composer/use-persisted-composer';
import type { SessionManager } from '@/features/chat/session/session-manager';
import type { useChatSession } from '@/features/chat/session/use-chat-session';
import { agentListDisplayName } from '@/features/settings/agents/agent-display-names';
import type { MessageBundle } from '@/i18n/messages';
import { dispatchAppEvent } from '@/lib/app-events';

type ChatSessionAgentsSlice = ReturnType<typeof useChatSession>['agents'];

export function useChatAgentHandoff({
  chatConversationId,
  sessionManager,
  agents,
  isSessionTransitioning,
  messageCount,
  userContextMode,
  streaming,
  sending,
  navigate,
  m,
}: {
  chatConversationId: string | null;
  sessionManager: SessionManager;
  agents: ChatSessionAgentsSlice;
  isSessionTransitioning: boolean;
  messageCount: number;
  userContextMode: string;
  streaming: boolean;
  sending: boolean;
  navigate: NavigateFunction;
  m: MessageBundle;
}) {
  const [handoffSubmitting, setHandoffSubmitting] = useState(false);
  const [handoffError, setHandoffError] = useState<string | null>(null);

  useEffect(() => {
    setHandoffError(null);
  }, [agents.pendingHandoffTargetAgentId]);

  const handleForkAssistantTurn = useCallback(async (lastTurnId: string) => {
    if (!chatConversationId) return;
    try {
      const fork = await sessionManager.forkSessionAtTurn(chatConversationId, lastTurnId);
      dispatchAppEvent('session-created', {
        key: fork.conversationId,
        conversationId: fork.conversationId,
      });
      showComposerNotification('success', m.chat.messageForkCreated);
      navigate(`/chat/${encodeURIComponent(fork.conversationId)}`);
    } catch (err) {
      showComposerNotification(
        'error',
        err instanceof Error ? err.message : m.chat.messageForkFailed,
      );
      throw err;
    }
  }, [chatConversationId, m.chat.messageForkCreated, m.chat.messageForkFailed, navigate, sessionManager]);

  const executeAgentHandoff = useCallback(async (targetAgentId: string, options?: { fromDialog?: boolean }) => {
    if (!chatConversationId || !targetAgentId || handoffSubmitting) return;
    setHandoffSubmitting(true);
    setHandoffError(null);
    try {
      const res = await sessionManager.handoffSessionToAgent(chatConversationId, {
        targetAgentId,
        confirmRestrictedContext: true,
      });
      await transferComposerDraft(chatConversationId, res.conversationId).catch(() => false);
      dispatchAppEvent('session-created', {
        key: res.conversationId,
        conversationId: res.conversationId,
      });
      dispatchAppEvent('session-updated', {
        key: chatConversationId,
        handoffUpdated: true,
      });
      const targetOpt = agents.selectableAgents.find((a) => a.id === targetAgentId);
      const targetName = targetOpt
        ? agentListDisplayName(targetOpt, m.agentsSettings)
        : targetAgentId;
      const toastText = res.selectedCount > 0
        ? m.chat.handoffCreatedWithCountToast
            .replace('{{count}}', String(res.selectedCount))
            .replace('{{target}}', targetName)
        : m.chat.handoffCreatedToast.replace('{{target}}', targetName);
      showComposerNotification('success', toastText);
      agents.completePendingHandoffNavigation(res.conversationId, targetAgentId);
    } catch (err) {
      const message = err instanceof Error ? err.message : m.chat.handoffFailedToast;
      if (options?.fromDialog) {
        setHandoffError(message);
      } else {
        showComposerNotification('error', message);
      }
    } finally {
      setHandoffSubmitting(false);
    }
  }, [
    agents,
    chatConversationId,
    handoffSubmitting,
    m.agentsSettings,
    m.chat.handoffCreatedToast,
    m.chat.handoffCreatedWithCountToast,
    m.chat.handoffFailedToast,
    sessionManager,
  ]);

  const handleConfirmAgentHandoff = useCallback(async () => {
    const targetAgentId = agents.pendingHandoffTargetAgentId;
    if (!targetAgentId) return;
    await executeAgentHandoff(targetAgentId, { fromDialog: true });
  }, [agents.pendingHandoffTargetAgentId, executeAgentHandoff]);

  const handleChatAgentSelect = useCallback((nextAgentId: string) => {
    const next = nextAgentId.trim().toLowerCase();
    if (!next) return;
    const hasConversationMessages = Boolean(
      chatConversationId && !isSessionTransitioning && messageCount > 0,
    );
    if (!hasConversationMessages || next === agents.displayAgentId) {
      agents.onChatAgentChange(next);
      return;
    }
    const targetOpt = agents.selectableAgents.find((a) => a.id === next);
    const needsConfirmation = Boolean(
      targetOpt?.execution
      || userContextMode === 'temporary'
      || userContextMode === 'off'
      || streaming
      || sending,
    );
    if (needsConfirmation) {
      agents.onChatAgentChange(next);
      return;
    }
    void executeAgentHandoff(next, { fromDialog: false });
  }, [
    agents,
    chatConversationId,
    executeAgentHandoff,
    isSessionTransitioning,
    messageCount,
    userContextMode,
    sending,
    streaming,
  ]);

  return {
    handoffSubmitting,
    handoffError,
    setHandoffError,
    handleForkAssistantTurn,
    handleConfirmAgentHandoff,
    handleChatAgentSelect,
  };
}
