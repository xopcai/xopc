import { beginJourney } from '@/lib/performance/diagnostics';
import { SessionLoadQueue } from './session-load-queue';

import { hydrateConversationUiSurfaces } from '@/features/chat/ui-surface/ui-surface-store';
import { fetchAgentRuntimeModelsCached, fetchConfiguredModelsCached } from '../api/registry-api';
import { patchSessionAgentConfigView } from './patch-session-agent-config-view';
import { useCallback, useRef, type RefObject } from 'react';

import type { SessionInfo } from '@/features/chat/chat.types';
import { chooseModelThinking, modelPreferenceForAgent, type LocalSessionOptions } from '@xopcai/gateway-contract';
import { type Message } from '@/features/chat/messages/messages.types';
import { modelSupportsReasoning } from '@/features/chat/model/model-capabilities';
import { isViewingSession, resolveViewConversationId } from '@/features/chat/session/chat-session-view';
import {
  shouldShowHistoryLoading,
  useChatSessionStore,
  isSessionSliceLive,
  type SessionSnapshotRequest,
} from '@/features/chat/session/chat-session-store';
import { buildSessionNotFoundErrorPayload } from '@/features/chat/messages/agent-run-error-parser';
import { openNewChatHandoff } from '@/features/chat/session/new-chat-handoff';
import type { SessionManager } from '@/features/chat/session/session-manager';
import {
  readNewSessionPreferences,
  rememberAgentModel,
  rememberLastChatScope,
} from '@/features/chat/session/new-session-preferences';
import { fetchProject, type Project } from '@/features/projects/api';

export function useChatSessionLoad(deps: {
  sessionMgrRef: RefObject<SessionManager>;
  routeConversationIdRef: RefObject<string | null>;
  sendingRef: RefObject<boolean>;
  streamingRef: RefObject<boolean>;
  loadingSessionRef: RefObject<boolean>;
  thinkingSupportGenRef: RefObject<number>;

  navigateToSession: (key: string, replace?: boolean, search?: string) => void;
  resolveAgentIdForPost: () => string | undefined;
  detachForNewConversation: () => void;

  conversationId: string | null;
  sessionAgentId: string;
  externalAgentId?: string;
  currentProjectId: string | null;
  taskId?: string;
  hasMore: boolean;
}) {
  const {
    sessionMgrRef,
    routeConversationIdRef,
    sendingRef,
    streamingRef,
    loadingSessionRef,
    thinkingSupportGenRef,
    navigateToSession,
    resolveAgentIdForPost,
    detachForNewConversation,
    conversationId,
    sessionAgentId,
    externalAgentId,
    currentProjectId,
    taskId,
    hasMore,
  } = deps;

  const store = () => useChatSessionStore.getState();

  const loadQueueRef = useRef(new SessionLoadQueue());
  const activeLoadsRef = useRef(0);
  const sessionNamePollGenRef = useRef(0);

  const refreshModelThinkingSupport = useCallback((modelId: string, externalAgentIdOverride?: string | null): Promise<void> => {
    const resolvedExternalAgentId = externalAgentIdOverride === undefined
      ? externalAgentId
      : (externalAgentIdOverride ?? undefined);
    const key = store().focusedConversationId;
    if (!modelId.trim() && !resolvedExternalAgentId) {
      const gen = ++thinkingSupportGenRef.current;
      if (gen === thinkingSupportGenRef.current && key) {
        store().patchSessionMeta(key, { modelSupportsThinking: false });
      }
      return Promise.resolve();
    }
    const gen = ++thinkingSupportGenRef.current;
    return modelSupportsReasoning(modelId, resolvedExternalAgentId).then((supports) => {
      if (gen !== thinkingSupportGenRef.current) return;
      const focused = store().focusedConversationId;
      if (focused && focused === key && (store().sessions[focused]?.model === modelId || Boolean(resolvedExternalAgentId))) {
        store().patchSessionMeta(focused, { modelSupportsThinking: supports });
      }
    });
  }, [thinkingSupportGenRef, externalAgentId]);

  const applySessionAgentConfig = useCallback(
    async (key: string) => {
      try {
        const cfg = await sessionMgrRef.current.loadSessionAgentConfig(key);
        patchSessionAgentConfigView(key, cfg);
        void refreshModelThinkingSupport(cfg.model);
      } catch {
        /* ignore */
      }
    },
    [sessionMgrRef, refreshModelThinkingSupport],
  );

  const pollSessionNameAfterTurn = useCallback(() => {
    const key = store().focusedConversationId;
    if (!key) return;
    const existingName = store().sessions[key]?.name;
    if (existingName?.trim()) return;

    const gen = ++sessionNamePollGenRef.current;
    const maxAttempts = 5;
    const delaysMs = [700, 900, 900, 1000, 1000];

    const pollAttempt = (attempt: number): void => {
      if (attempt >= maxAttempts) return;
      if (gen !== sessionNamePollGenRef.current) return;
      if (store().focusedConversationId !== key) return;
      if (store().sessions[key]?.name?.trim()) return;
      window.setTimeout(() => {
        if (gen !== sessionNamePollGenRef.current) return;
        if (store().focusedConversationId !== key) return;
        if (store().sessions[key]?.name?.trim()) return;
        void sessionMgrRef.current
          .fetchSessionName(key)
          .then((name) => {
            if (gen !== sessionNamePollGenRef.current) return;
            if (name) {
              store().patchSessionMeta(key, { name });
              return;
            }
            pollAttempt(attempt + 1);
          })
          .catch(() => {
            pollAttempt(attempt + 1);
          });
      }, delaysMs[attempt] ?? 900);
    };

    pollAttempt(0);
  }, [sessionMgrRef]);

  const isStillViewingSession = useCallback(
    (chatId: string) =>
      isViewingSession({
        chatId,
        routeConversationId: routeConversationIdRef.current,
      }),
    [routeConversationIdRef],
  );

  const applyLoadedSessionSnapshot = useCallback(
    (chatId: string, data: { messages: Message[]; hasMore: boolean; name?: string; nextBeforeCursor?: string }, request?: SessionSnapshotRequest) => {
      const snap = store().sessions[chatId];
      // A request begun during a run may finish after its final message was committed.
      // Applying that older snapshot would briefly remove the completed turn.
      if (request && snap?.messages !== request.messages && !isSessionSliceLive(snap)) return false;
      store().mergeCommittedFromServer(chatId, data.messages, data.hasMore, request?.completedRunId, request?.recoveringRunId, data.nextBeforeCursor);
      if (data.name !== undefined) {
        store().patchSessionMeta(chatId, { name: data.name || null });
      }
      return true;
    },
    [],
  );

  const loadSessionById = useCallback(
    async (key: string, offset = 0, beforeCursor?: string | null): Promise<Message[] | undefined> => {
      const mark = beginJourney('session_load');
      const runBody = async (
        k: string,
        o: number,
        cursor?: string | null,
      ): Promise<Message[] | undefined> => {
        const initialLoad = o === 0 && !cursor;
        // Clarification is hydrated independently from the gateway; transcript refreshes must not clear it.
        activeLoadsRef.current++;
        loadingSessionRef.current = true;
        mark('request_started');
        const markHistoryLoading =
          initialLoad && shouldShowHistoryLoading(store().sessions[k]?.historyStatus);
        if (markHistoryLoading) {
          store().setSessionHistoryStatus(k, 'loading');
        }
        if (initialLoad) {
          void hydrateConversationUiSurfaces(k);
        }
        // Observe rejection immediately: history can fail or become obsolete before config settles.
        const configRequest = initialLoad
          ? Promise.resolve().then(() => sessionMgrRef.current.loadSessionAgentConfig(k))
            .then(config => { mark('config_received'); return { config }; }, error => ({ error }))
          : undefined;
        try {
          const slice = store().sessions[k];
          const request = { messages: slice?.messages };
          const liveLoadOptions = initialLoad && isSessionSliceLive(slice)
            ? { sessionLiveAtRequest: true }
            : undefined;
          const {
            messages: loaded,
            hasMore: more,
            name,
            nextBeforeCursor,
          } = liveLoadOptions
            ? await sessionMgrRef.current.loadSession(k, o, cursor, taskId, request.messages, liveLoadOptions)
            : await sessionMgrRef.current.loadSession(k, o, cursor, taskId, request.messages);
          mark('history_received');
          if (initialLoad) {
            if (!applyLoadedSessionSnapshot(k, { messages: loaded, hasMore: more, name, nextBeforeCursor }, request)) {
              return store().sessions[k]?.messages;
            }
            if (!isStillViewingSession(k)) {
              return loaded;
            }
            mark('history_committed');
            const result = await configRequest!;
            if ('error' in result) throw result.error;
            const cfg = result.config;
            if (!isStillViewingSession(k)) return loaded;
            patchSessionAgentConfigView(k, cfg);
            return loaded;
          }
          if (!isStillViewingSession(k)) {
            return undefined;
          }
          // A reset, compaction or second reader may have replaced this page while in flight.
          // Live appends and completion keep the leading row and cursor intact.
          const current = store().sessions[k];
          if (current?.beforeCursor !== (cursor ?? undefined)
            || current?.messages[0]?.renderKey !== request.messages?.[0]?.renderKey) return undefined;
          store().prependHistoryMessages(k, loaded, more, nextBeforeCursor);
          return undefined;
        } catch (error) {
          mark('failed');
          if (routeConversationIdRef.current && !isStillViewingSession(k)) return undefined;
          if (o === 0 && !cursor) {
            const message = error instanceof Error ? error.message : 'Failed to load session';
            store().setShellError(
              /^HTTP 404\b/.test(message)
                ? JSON.stringify(buildSessionNotFoundErrorPayload(message))
                : 'Failed to load session',
            );
            const routedViewKey = resolveViewConversationId(routeConversationIdRef.current);
            if (routedViewKey && routedViewKey === k) {
              return undefined;
            }
            const sessions = await sessionMgrRef.current.loadSessions().catch(() => [] as SessionInfo[]);
            const withMsgs = sessions.filter((s) => (s.messageCount ?? 0) > 0);
            const target = withMsgs[0] ?? sessions[0];
            if (target) {
              navigateToSession(target.key, true);
              return await runBody(target.key, 0, null);
            } else {
              const aid = resolveAgentIdForPost();
              void openNewChatHandoff({
                sessionMgr: sessionMgrRef.current,
                agentId: aid,
                currentConversationId: null,
                routeConversationId: null,
                reuseLocalDraft: true,
                navigateToSession,
                replaceNavigate: true,
                onOpened: (key) => {
                  store().setCommittedSnapshot(key, { messages: [], hasMore: false, name: null });
                  void applySessionAgentConfig(key);
                },
              });
            }
          }
          return undefined;
        } finally {
          activeLoadsRef.current--;
          loadingSessionRef.current = activeLoadsRef.current > 0;
          mark('settled');
          if (markHistoryLoading && store().sessions[k]?.historyStatus === 'loading') {
            store().setSessionHistoryStatus(k, 'unknown');
          }
        }
      };

      return loadQueueRef.current.run(key, () => runBody(key, offset, beforeCursor));
    },
    [
      routeConversationIdRef,
      isStillViewingSession,
      sendingRef,
      streamingRef,
      loadingSessionRef,
      navigateToSession,
      applySessionAgentConfig,
      resolveAgentIdForPost,
      sessionMgrRef,
      taskId,
      applyLoadedSessionSnapshot,
    ],
  );

  const loadMoreMessages = useCallback(async () => {
    const key = conversationId;
    if (!key || !hasMore || !isStillViewingSession(key)) return;
    const state = store();
    const slice = state.sessions[key];
    if (!slice?.hasMore || state.loadingHistory.has(key)) return;
    state.setLoadingMore(key, true);
    try {
      await loadSessionById(key, slice.messages.length, slice.beforeCursor);
    } finally {
      store().setLoadingMore(key, false);
    }
  }, [conversationId, hasMore, isStillViewingSession, loadSessionById]);

  const updateModelConfig = useCallback(async (modelId: string, level?: string) => {
    if (!conversationId) throw new Error('No active session');
    const current = store().sessions[conversationId];
    if (current?.modelConfigSaving) throw new Error('Model configuration is being saved');
    if (current?.model === modelId && level !== undefined && current.thinkingLevel === level) return;
    store().patchSessionMeta(conversationId, { modelConfigSaving: true });
    try {
      store().setShellError(null);
      if (level === undefined) {
        const models = externalAgentId
          ? (await fetchAgentRuntimeModelsCached(externalAgentId)).models
          : await fetchConfiguredModelsCached();
        const model = models.find((item) => item.id === modelId);
        if (model?.thinking) {
          const remembered = modelPreferenceForAgent(readNewSessionPreferences(), sessionAgentId)?.thinkingByModel?.[modelId];
          level = chooseModelThinking(model.thinking, current?.thinkingLevel, remembered);
        }
      }
      const cfg = taskId
        ? await sessionMgrRef.current.patchTaskConversationModel(taskId, modelId, level, current?.configVersion)
        : await sessionMgrRef.current.patchSessionAgentConfig(conversationId, {
            model: modelId, thinkingLevel: level, configVersion: current?.configVersion, expectedAgentId: sessionAgentId,
          });
      patchSessionAgentConfigView(conversationId, cfg);
      if (externalAgentId || cfg.model.includes('/')) {
        rememberAgentModel(sessionAgentId, { modelRef: cfg.model, thinkingLevel: cfg.thinkingLevel });
      }
      if (cfg.model !== current?.model) void refreshModelThinkingSupport(cfg.model);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to update model configuration';
      store().setShellError(message);
      const cfg = await sessionMgrRef.current.loadSessionAgentConfig(conversationId).catch(() => null);
      if (cfg) patchSessionAgentConfigView(conversationId, cfg);
      throw error;
    } finally {
      store().patchSessionMeta(conversationId, { modelConfigSaving: false });
    }
  }, [conversationId, sessionAgentId, externalAgentId, taskId, sessionMgrRef, refreshModelThinkingSupport]);

  const onSessionModelChange = updateModelConfig;
  const onSessionThinkingLevelChange = useCallback(async (level: string) => {
    const model = conversationId ? store().sessions[conversationId]?.model : undefined;
    if (model) await updateModelConfig(model, level);
  }, [conversationId, updateModelConfig]);
  const onSessionWorkingDirectoryChange = useCallback(
    async (path: string) => {
      const nextPath = path.trim();
      if (!conversationId || !nextPath) return;
      try {
        store().setShellError(null);
        await sessionMgrRef.current.patchSessionAgentConfig(conversationId, {
          workingDirectory: nextPath,
        });
        await applySessionAgentConfig(conversationId);
      } catch (error) {
        store().setShellError(error instanceof Error ? error.message : 'Failed to update working directory');
        throw error;
      }
    },
    [applySessionAgentConfig, conversationId, sessionMgrRef],
  );
  const onSessionServiceTierChange = useCallback(
    async (tier: string) => {
      if (!conversationId) return;
      try {
        store().setShellError(null);
        const cfg = await sessionMgrRef.current.patchSessionAgentConfig(conversationId, {
          serviceTier: tier,
        });
        patchSessionAgentConfigView(conversationId, cfg);
      } catch (error) {
        store().setShellError(error instanceof Error ? error.message : 'Failed to update speed tier');
        throw error;
      }
    },
    [conversationId, sessionMgrRef],
  );
  const onSessionProjectChange = useCallback(
    async (projectId: string | null, prefetchedProject?: Project | null) => {
      if (!conversationId) return;
      store().setShellError(null);
      const targetProject = projectId
        ? (prefetchedProject && prefetchedProject.id === projectId ? prefetchedProject : await fetchProject(projectId))
        : null;
      const result = await sessionMgrRef.current.updateEmptySessionProject(conversationId, targetProject);
      patchSessionAgentConfigView(conversationId, result.config);
      rememberLastChatScope(result.projectId);
    },
    [conversationId, sessionMgrRef],
  );
  const onEmptySessionAgentChange = useCallback(
    async (targetConversationId: string, agentId: string, nextExternalAgentId?: string | null): Promise<boolean> => {
      if (!targetConversationId) return false;
      const previousModel = store().sessions[targetConversationId]?.model;
      store().patchSessionMeta(targetConversationId, { model: '' });
      try {
        store().setShellError(null);
        const result = await sessionMgrRef.current.updateEmptySessionAgent(targetConversationId, agentId);
        patchSessionAgentConfigView(targetConversationId, result.config);
        void refreshModelThinkingSupport(result.config.model, nextExternalAgentId ?? null);
        return true;
      } catch {
        if (previousModel && !store().sessions[targetConversationId]?.model) {
          store().patchSessionMeta(targetConversationId, { model: previousModel });
        }
        return false;
      }
    },
    [refreshModelThinkingSupport, sessionMgrRef],
  );
  const createNewSession = useCallback(
    async (opts?: {
      forceNew?: boolean;
      projectId?: string | null;
      temporary?: boolean;
      executionMode?: LocalSessionOptions['executionMode'];
      replaceNavigate?: boolean;
      onBeforeNavigate?: (key: string) => void;
    }): Promise<string> => {
      store().setShellError(null);
      const aid = resolveAgentIdForPost();
      const modelPreference = modelPreferenceForAgent(
        readNewSessionPreferences(),
        aid ?? 'main',
      );
      return await openNewChatHandoff({
        sessionMgr: sessionMgrRef.current,
        agentId: aid,
        currentConversationId: conversationId,
        routeConversationId: conversationId,
        forceNew: opts?.forceNew,
        temporary: opts?.temporary,
        reuseLocalDraft: !opts?.onBeforeNavigate && !opts?.temporary && !opts?.executionMode,
        executionMode: opts?.executionMode,
        projectId: opts?.projectId === undefined ? currentProjectId : opts.projectId,
        initialAgentConfig: modelPreference
          ? {
              model: modelPreference.modelRef,
              ...(modelPreference.thinkingLevel
                ? { thinkingLevel: modelPreference.thinkingLevel }
                : {}),
            }
          : undefined,
        navigateToSession,
        replaceNavigate: opts?.replaceNavigate,
        onOpened: (key) => {
          opts?.onBeforeNavigate?.(key);
          detachForNewConversation();
          store().setCommittedSnapshot(key, { messages: [], hasMore: false, name: null });
          void applySessionAgentConfig(key);
        },
      });
    },
    [
      detachForNewConversation,
      navigateToSession,
      resolveAgentIdForPost,
      currentProjectId,
      conversationId,
      sessionMgrRef,
      applySessionAgentConfig,
    ],
  );

  const resetCurrentSession = useCallback(async () => {
    if (!conversationId) return;
    store().setShellError(null);
    try {
      await sessionMgrRef.current.resetSession(conversationId);
      detachForNewConversation();
      store().setCommittedSnapshot(conversationId, {
        messages: [],
        hasMore: false,
        name: null,
      });
      void applySessionAgentConfig(conversationId);
    } catch (error) {
      store().setShellError(error instanceof Error ? error.message : 'Failed to reset session');
    }
  }, [applySessionAgentConfig, conversationId, detachForNewConversation, sessionMgrRef]);

  return {
    refreshModelThinkingSupport,
    pollSessionNameAfterTurn,
    applyLoadedSessionSnapshot,
    loadSessionById,
    loadMoreMessages,
    onSessionModelChange,
    onSessionThinkingLevelChange,
    onSessionWorkingDirectoryChange,
    onSessionServiceTierChange,
    onSessionProjectChange,
    onEmptySessionAgentChange,
    createNewSession,
    resetCurrentSession,
  };
}
