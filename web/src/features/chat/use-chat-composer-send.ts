import { serializeUserTurnDocument } from '@xopcai/gateway-contract';
import { useCallback, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import type { NavigateFunction } from 'react-router-dom';

import { hasCachedExternalRuntimeCommand } from '@/features/chat/api/registry-api';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import {
  MAX_COMPOSER_CONTEXT_REFS,
  type ComposerContextRef,
  type ComposerDraft,
  type ComposerSendHandler,
} from '@/features/chat/composer/composer.types';
import { useProjectSessionComposer } from '@/features/chat/composer/use-project-session-composer';
import { pageContextDrafts, type PageContextDraft } from '@/features/chat/context/page-context-draft';
import type { Message } from '@/features/chat/messages/messages.types';
import {
  extractUserMessagePlainText,
  messageAttachmentsToWire,
} from '@/features/chat/messages/user-message-plain-text';
import { userMessageTurnTarget } from '@/features/chat/messages/user-round-index';
import { startsWithRegisteredSlashCommand } from '@/features/chat/palette/slash-command-wire';
import { chatRunManager } from '@/features/chat/session/chat-run-manager';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { newChatHrefForProject } from '@/features/chat/session/composer-handoff-params';
import { parseLeadingSlashCommand } from '@/features/chat/session/slash-command-semantics';
import type { useChatSession } from '@/features/chat/session/use-chat-session';
import { isVideoDraftConfirmation } from '@/features/chat/video/chat-video-generation';
import { fetchProject, type Project } from '@/features/projects/api';
import type { MessageBundle } from '@/i18n/messages';
import type { StoredLanguage } from '@/lib/storage';

const EXTERNAL_HOST_SLASH_NAMES = new Set([
  'new',
  'reset',
  'restart',
  'abort',
  'stop',
  'cancel',
  'watch',
  'schedule',
]);

/**
 * Whether a leading slash command should be treated as a host command incompatible with a
 * pending page context draft. External runtimes own their native slash commands (and any
 * non-host fallback slash command), so only active host fallbacks block page context.
 */
export function isHostSlashCommandBlockingPageContext(
  text: string,
  options?: {
    isExternalAgent?: boolean;
    externalAgentId?: string | null;
    externalSupportsCompact?: boolean;
  },
): boolean {
  if (!options?.isExternalAgent) {
    return startsWithRegisteredSlashCommand(text);
  }
  const parsed = parseLeadingSlashCommand(text);
  if (!parsed) return false;
  if (hasCachedExternalRuntimeCommand(options.externalAgentId, parsed.name)) {
    return false;
  }
  if (parsed.name === 'compact') {
    return options.externalSupportsCompact === true;
  }
  return EXTERNAL_HOST_SLASH_NAMES.has(parsed.name);
}

type ChatSessionSlices = ReturnType<typeof useChatSession>;

export function useChatComposerSend({
  beforeSend,
  prepareSendContext,
  sendScopeRef,
  language,
  m,
  session,
  stream,
  followUp,
  displayAgentId,
  isExternalAgent,
  externalSupportsCompact,
  chatConversationId,
  messageCount,
  scopedProject,
  isSessionTransitioning,
  canChangeWorkingDirectory,
  editingUserTurn,
  pageContextDraft,
  pageContextKey,
  pendingVideoDraft,
  confirmVideoDraft,
  reserveReplySpace,
  navigate,
}: {
  beforeSend?: () => Promise<boolean>;
  prepareSendContext?: () => Promise<ComposerContextRef | null>;
  sendScopeRef: MutableRefObject<number>;
  language: StoredLanguage;
  m: MessageBundle;
  session: ChatSessionSlices['session'];
  stream: ChatSessionSlices['stream'];
  followUp: ChatSessionSlices['followUp'];
  displayAgentId: string;
  isExternalAgent?: boolean;
  externalSupportsCompact?: boolean;
  chatConversationId: string | null;
  messageCount: number;
  scopedProject: Project | null;
  isSessionTransitioning: boolean;
  canChangeWorkingDirectory: boolean;
  editingUserTurn: { kind: 'editTurn'; turnId: string } | null;
  pageContextDraft: PageContextDraft | undefined;
  pageContextKey: string | null;
  pendingVideoDraft: unknown;
  confirmVideoDraft: () => boolean | Promise<boolean>;
  reserveReplySpace: (anchorKey: string) => void;
  navigate: NavigateFunction;
}) {
  const contextSwitchSourceRef = useRef<string | null | undefined>(undefined);
  const [updatingContext, setUpdatingContext] = useState(false);

  useLayoutEffect(() => {
    if (chatConversationId && chatConversationId !== contextSwitchSourceRef.current) {
      contextSwitchSourceRef.current = undefined;
    }
  }, [chatConversationId]);

  const prepareContext = useCallback(async (refs: ComposerContextRef[] | undefined) => {
    const scope = sendScopeRef.current;
    if (beforeSend && !(await beforeSend())) return null;
    if (scope !== sendScopeRef.current) return null;
    if (!prepareSendContext) return { refs };
    const ref = await prepareSendContext();
    if (scope !== sendScopeRef.current) return null;
    if (!ref) {
      showComposerNotification(
        'error',
        language === 'zh'
          ? '上下文暂不可用，请重试。'
          : 'Context is unavailable. Try again.',
      );
      return null;
    }
    const existing = refs?.find((other) => other.kind === ref.kind && other.sourceId === ref.sourceId);
    if (existing) {
      return { refs: refs?.map((other) => (other === existing ? { ...ref, refId: existing.refId } : other)) };
    }
    if ((refs?.length ?? 0) >= MAX_COMPOSER_CONTEXT_REFS) {
      showComposerNotification('warning', m.chat.commandPalette.contextLimitReached, {
        max: MAX_COMPOSER_CONTEXT_REFS - 1,
      });
      return null;
    }
    return { refs: [...(refs ?? []), ref] };
  }, [beforeSend, language, m.chat.commandPalette.contextLimitReached, prepareSendContext, sendScopeRef]);

  const handleComposerSend = useCallback(
    (...[text, attachments, thinkingLevel, refs, sendOptions]: Parameters<ComposerSendHandler>) => {
      const dispatch = (contextRefs: ComposerContextRef[] | undefined) => {
        if (
          pageContextDraft
          && (
            editingUserTurn
            || isHostSlashCommandBlockingPageContext(text, {
              isExternalAgent,
              externalAgentId: displayAgentId,
              externalSupportsCompact,
            })
          )
        ) {
          useChatSessionStore.getState().setShellError(m.chat.pageContext.pending);
          return false;
        }
        if (editingUserTurn) {
          return stream.replaceLatestUserTurn(
            editingUserTurn.turnId,
            text,
            attachments,
            thinkingLevel,
            contextRefs,
            sendOptions?.submittedAt,
          );
        }
        if (
          pendingVideoDraft
          && !attachments?.length
          && !contextRefs?.length
          && !pageContextDraft
          && isVideoDraftConfirmation(text)
        ) {
          return confirmVideoDraft();
        }
        let dispatched = false;
        const acceptance = stream.sendMessage(
          text,
          attachments,
          thinkingLevel,
          contextRefs,
          undefined,
          pageContextDraft?.envelope,
          (clientSubmissionId, messageRenderKey) => {
            dispatched = true;
            reserveReplySpace(messageRenderKey ?? clientSubmissionId);
            sendOptions?.onDispatched?.({ clientSubmissionId, messageRenderKey });
          },
          undefined,
          sendOptions?.submittedAt,
          sendOptions?.replyTo ?? null,
        );
        if (!dispatched) return acceptance;
        if (pageContextKey && pageContextDraft) pageContextDrafts.remove(pageContextKey, pageContextDraft);
        return true;
      };
      if (!beforeSend && !prepareSendContext) return dispatch(refs);
      return prepareContext(refs).then((prepared) => (prepared ? dispatch(prepared.refs) : false));
    },
    [
      beforeSend,
      prepareSendContext,
      prepareContext,
      displayAgentId,
      isExternalAgent,
      externalSupportsCompact,
      editingUserTurn,
      stream.replaceLatestUserTurn,
      stream.sendMessage,
      pageContextDraft,
      pageContextKey,
      m.chat.pageContext.pending,
      reserveReplySpace,
      pendingVideoDraft,
      confirmVideoDraft,
    ],
  );

  const projectComposer = useProjectSessionComposer({
    preparation: session.projectPreparation,
    draftProject: session.localDraft ? scopedProject : null,
    conversationId: chatConversationId,
    ready: session.modelConfigReady && !isSessionTransitioning,
    onSend: handleComposerSend,
  });

  const handleEditUserMessage = useCallback((message: Message) => {
    const target = userMessageTurnTarget(message);
    if (!target || !session.conversationId) return;
    const generation = chatRunManager.getGeneration(session.conversationId);
    const runId = chatRunManager.getResumeRunId(session.conversationId);
    void followUp.beginEditTurn(target, {
      text: message.userTurnDocument
        ? serializeUserTurnDocument(message.userTurnDocument)
        : extractUserMessagePlainText(message.content),
      attachments: messageAttachmentsToWire(message.attachments) ?? [],
      contextRefs: message.contextRefs?.flatMap((ref) => (ref.kind === 'mcp_resource' ? [] : [{
        refId: ref.refId,
        kind: ref.kind,
        sourceId: ref.sourceId,
        expectedVersion: ref.version,
        title: ref.title,
        fileKind: ref.fileKind,
      }])) ?? [],
    }).then((accepted) => {
      if (accepted) stream.settleStoppedRun(generation, runId);
    });
  }, [followUp.beginEditTurn, stream.settleStoppedRun, session.conversationId]);

  const handleReacquireEdit = useCallback((draft: ComposerDraft) => {
    if (followUp.composerMode.kind === 'editFollowUp') {
      void followUp.beginEditFollowUp(followUp.composerMode.inputId);
    } else if (followUp.composerMode.kind === 'editTurn' && session.conversationId) {
      const generation = chatRunManager.getGeneration(session.conversationId);
      const runId = chatRunManager.getResumeRunId(session.conversationId);
      void followUp.beginEditTurn(followUp.composerMode.turnId, draft)
        .then((accepted) => {
          if (accepted) stream.settleStoppedRun(generation, runId);
        });
    }
  }, [followUp.composerMode, followUp.beginEditFollowUp, followUp.beginEditTurn, session.conversationId, stream.settleStoppedRun]);

  const handleProjectChange = useCallback(async (projectId: string | null) => {
    if (updatingContext || projectComposer.busy) return;
    if (session.projectPreparation) {
      setUpdatingContext(true);
      try {
        const targetProject = projectId ? await fetchProject(projectId) : null;
        if (targetProject?.workspaceRoot?.trim()) {
          projectComposer.preserveUnboundDraftOnce();
          navigate(newChatHrefForProject(targetProject.id), {
            replace: true,
            state: {
              forceNewChat: true,
              agentId: displayAgentId,
              temporary: session.userContextMode === 'temporary',
              prefetchedProject: targetProject,
            },
          });
        } else {
          await session.createNewSession({
            forceNew: true,
            projectId: targetProject?.id ?? null,
            temporary: session.userContextMode === 'temporary',
            replaceNavigate: true,
            onBeforeNavigate: projectComposer.registerDraftHandoffTarget,
          });
        }
      } catch (error) {
        showComposerNotification('error', m.chat.composerContext.changeFailed, {
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        setUpdatingContext(false);
      }
      return;
    }
    if (stream.sending || stream.streaming || isSessionTransitioning) return;
    if (chatConversationId && messageCount === 0) {
      setUpdatingContext(true);
      try {
        await session.onSessionProjectChange(projectId);
      } catch (error) {
        showComposerNotification('error', m.chat.composerContext.changeFailed, {
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        setUpdatingContext(false);
      }
      return;
    }
    if (contextSwitchSourceRef.current !== undefined) return;
    contextSwitchSourceRef.current = chatConversationId;
    setUpdatingContext(true);
    try {
      if (projectId) {
        navigate(newChatHrefForProject(projectId), {
          state: {
            forceNewChat: true,
            agentId: displayAgentId,
            temporary: session.userContextMode === 'temporary',
          },
        });
      } else {
        await session.createNewSession({
          forceNew: true,
          projectId,
          temporary: session.userContextMode === 'temporary',
        });
      }
    } catch (error) {
      contextSwitchSourceRef.current = undefined;
      showComposerNotification('error', m.chat.composerContext.changeFailed, {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setUpdatingContext(false);
    }
  }, [
    chatConversationId,
    isSessionTransitioning,
    m.chat.composerContext.changeFailed,
    messageCount,
    updatingContext,
    projectComposer.busy,
    projectComposer.preserveUnboundDraftOnce,
    projectComposer.registerDraftHandoffTarget,
    session.createNewSession,
    session.onSessionProjectChange,
    session.projectPreparation,
    session.userContextMode,
    stream.sending,
    stream.streaming,
    navigate,
    displayAgentId,
  ]);

  const handleRemoveProject = useCallback(() => handleProjectChange(null), [handleProjectChange]);

  const handleComposerWorkspaceChange = useCallback(async (path: string) => {
    if (updatingContext || isSessionTransitioning || stream.sending || stream.streaming || !canChangeWorkingDirectory) return;
    setUpdatingContext(true);
    try {
      await session.onSessionWorkingDirectoryChange(path);
    } finally {
      setUpdatingContext(false);
    }
  }, [
    updatingContext,
    isSessionTransitioning,
    stream.sending,
    stream.streaming,
    canChangeWorkingDirectory,
    session.onSessionWorkingDirectoryChange,
  ]);

  return {
    updatingContext,
    prepareContext,
    handleComposerSend,
    projectComposer,
    handleEditUserMessage,
    handleReacquireEdit,
    handleProjectChange,
    handleRemoveProject,
    handleComposerWorkspaceChange,
  };
}
