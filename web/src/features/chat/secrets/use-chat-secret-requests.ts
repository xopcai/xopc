import {
  secretRequestViewSchema,
  type SecretRequestView,
  type SecretSubmissionPayload,
} from '@xopcai/gateway-contract';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';

import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { readLocalSessionDraft } from '@/features/chat/session/local-session-drafts';
import { subscribeRealtimeTopic } from '@/features/gateway/gateway-realtime';
import { messages } from '@/i18n/messages';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

import {
  fetchSessionSecretRequests,
  submitSecretRequestResponse,
} from './secret-request-api';
import { secretRequestErrorMessage } from './secret-request-utils';

export type SecretRequestSubmitResult =
  | { ok: true }
  | { ok: false; error: string };

export function useChatSecretRequests(options: {
  conversationId: string | null;
  decodedKey: string | undefined;
  conversationIdRef: MutableRefObject<string | null>;
  sendingRef: MutableRefObject<boolean>;
  streamingRef: MutableRefObject<boolean>;
  shouldApplyStreamUpdate: (streamConversationId: string) => boolean;
}) {
  const {
    conversationId,
    decodedKey,
    conversationIdRef,
    sendingRef,
    streamingRef,
    shouldApplyStreamUpdate,
  } = options;

  const gatewayIdentity = useGatewayStore((state) => state.conversationId);
  const scopeRef = useRef({ gateway: gatewayIdentity, conversationId });
  if (scopeRef.current.gateway !== gatewayIdentity || scopeRef.current.conversationId !== conversationId) {
    scopeRef.current = { gateway: gatewayIdentity, conversationId };
  }
  const captureScope = useCallback(() => {
    const scope = scopeRef.current;
    return () =>
      scopeRef.current === scope &&
      conversationIdRef.current === scope.conversationId &&
      useGatewayStore.getState().conversationId === scope.gateway;
  }, [conversationIdRef]);

  const [requests, setRequests] = useState<SecretRequestView[]>([]);
  const [submittingById, setSubmittingById] = useState<Record<string, boolean>>({});
  const [errorsById, setErrorsById] = useState<Record<string, string | null>>({});

  const refreshGenerationRef = useRef(0);
  const authoritativeSupportsRef = useRef<Map<string, boolean>>(new Map());
  const inFlightRef = useRef<Set<string>>(new Set());

  const clearVisibleSecretRequests = useCallback(() => {
    refreshGenerationRef.current++;
    authoritativeSupportsRef.current.clear();
    inFlightRef.current.clear();
    setRequests([]);
    setSubmittingById({});
    setErrorsById({});
  }, []);

  const refreshSecretRequests = useCallback(
    async (key: string) => {
      if (!key || key !== conversationIdRef.current) return;
      const isCurrentScope = captureScope();
      const generation = ++refreshGenerationRef.current;
      const isDraft = await readLocalSessionDraft(key).catch(() => undefined);
      if (isDraft || !isCurrentScope()) return;
      const fetched = await fetchSessionSecretRequests(key);
      if (
        fetched === null ||
        !isCurrentScope() ||
        generation !== refreshGenerationRef.current ||
        conversationIdRef.current !== key
      ) {
        return;
      }
      const nextAuthMap = new Map<string, boolean>();
      for (const req of fetched) {
        nextAuthMap.set(req.requestId, req.supportsReference);
      }
      authoritativeSupportsRef.current = nextAuthMap;
      setRequests(fetched);
      setErrorsById((prev) => {
        let changed = false;
        const next: Record<string, string | null> = { ...prev };
        for (const req of fetched) {
          if (req.status !== 'pending' && next[req.requestId]) {
            delete next[req.requestId];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    },
    [captureScope, conversationIdRef],
  );

  const mergeRealtimeSecretRequest = useCallback(
    (incoming: SecretRequestView) => {
      if (incoming.conversationId !== conversationIdRef.current) return;
      // Invalidate older in-flight GET responses so stale state cannot overwrite this realtime update.
      refreshGenerationRef.current++;
      // Never enable reference mode solely from an unverified realtime broadcast.
      const authoritativeSupports = authoritativeSupportsRef.current.get(incoming.requestId) ?? false;
      const sanitized: SecretRequestView = {
        ...incoming,
        supportsReference: authoritativeSupports,
      };
      setRequests((prev) => {
        const index = prev.findIndex((item) => item.requestId === sanitized.requestId);
        if (index >= 0) {
          const current = prev[index];
          if (
            sanitized.updatedAt < current.updatedAt &&
            sanitized.status === current.status
          ) {
            return prev;
          }
          const next = [...prev];
          next[index] = sanitized;
          return next;
        }
        const next = [...prev, sanitized];
        next.sort((a, b) => a.createdAt - b.createdAt || a.requestId.localeCompare(b.requestId));
        return next;
      });
      if (sanitized.status !== 'pending') {
        setErrorsById((prev) => {
          if (!prev[sanitized.requestId]) return prev;
          const next = { ...prev };
          delete next[sanitized.requestId];
          return next;
        });
      }
    },
    [conversationIdRef],
  );

  useLayoutEffect(() => {
    clearVisibleSecretRequests();
  }, [conversationId, gatewayIdentity, clearVisibleSecretRequests]);

  useEffect(() => {
    if (!conversationId || conversationId !== decodedKey) return;
    void refreshSecretRequests(conversationId);
  }, [conversationId, decodedKey, gatewayIdentity, refreshSecretRequests]);

  useEffect(() => {
    const handleSecretEvent = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      const parsed = secretRequestViewSchema.safeParse(detail);
      if (!parsed.success) return;
      const key = conversationIdRef.current;
      if (!key || parsed.data.conversationId !== key) return;
      mergeRealtimeSecretRequest(parsed.data);
      void refreshSecretRequests(key);
    };

    const handleInputState = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      const key = conversationIdRef.current;
      if (
        key &&
        detail &&
        typeof detail === 'object' &&
        (detail as { conversationId?: unknown }).conversationId === key
      ) {
        void refreshSecretRequests(key);
      }
    };

    const handleReconnect = () => {
      const key = conversationIdRef.current;
      if (key) {
        void refreshSecretRequests(key);
      }
    };

    window.addEventListener('secret-request-created', handleSecretEvent);
    window.addEventListener('secret-request-updated', handleSecretEvent);
    window.addEventListener('session-input-state', handleInputState);
    window.addEventListener('gateway-realtime-connected', handleReconnect);
    return () => {
      window.removeEventListener('secret-request-created', handleSecretEvent);
      window.removeEventListener('secret-request-updated', handleSecretEvent);
      window.removeEventListener('session-input-state', handleInputState);
      window.removeEventListener('gateway-realtime-connected', handleReconnect);
    };
  }, [conversationIdRef, mergeRealtimeSecretRequest, refreshSecretRequests]);

  useEffect(() => {
    if (!conversationId || conversationId !== decodedKey) return;
    return subscribeRealtimeTopic(`session:${conversationId}`, {
      onEvent: (message) => {
        if (message.event !== 'secret_request') return;
        const parsed = secretRequestViewSchema.safeParse(message.data);
        if (!parsed.success) return;
        if (parsed.data.conversationId !== conversationId) return;
        mergeRealtimeSecretRequest(parsed.data);
        void refreshSecretRequests(conversationId);
      },
    });
  }, [conversationId, decodedKey, mergeRealtimeSecretRequest, refreshSecretRequests]);

  const makeOnSecretRequest = useCallback(
    (chatId: string) => (payload: SecretRequestView) => {
      if (!shouldApplyStreamUpdate(chatId)) return;
      sendingRef.current = false;
      streamingRef.current = false;
      useChatSessionStore.getState().setSessionFlags(chatId, { sending: false, streaming: false });
      useChatSessionStore.getState().setSessionProgress(chatId, null);
      mergeRealtimeSecretRequest(payload);
      void refreshSecretRequests(chatId);
    },
    [
      shouldApplyStreamUpdate,
      sendingRef,
      streamingRef,
      mergeRealtimeSecretRequest,
      refreshSecretRequests,
    ],
  );

  const refreshForSession = useCallback(
    (chatId: string) => {
      if (chatId && chatId === conversationIdRef.current) {
        void refreshSecretRequests(chatId);
      }
    },
    [conversationIdRef, refreshSecretRequests],
  );

  const clearError = useCallback((requestId: string) => {
    setErrorsById((prev) => {
      if (!prev[requestId]) return prev;
      const next = { ...prev };
      delete next[requestId];
      return next;
    });
  }, []);

  const respond = useCallback(
    async (
      requestId: string,
      payload: SecretSubmissionPayload,
    ): Promise<SecretRequestSubmitResult> => {
      if (inFlightRef.current.has(requestId)) {
        return { ok: false, error: '' };
      }
      const isCurrentScope = captureScope();
      inFlightRef.current.add(requestId);
      setSubmittingById((prev) => ({ ...prev, [requestId]: true }));
      setErrorsById((prev) => ({ ...prev, [requestId]: null }));

      const fallbackError = messages(useLocaleStore.getState().language).chat.secretRequest.genericSubmitError;
      try {
        const { result } = await submitSecretRequestResponse(requestId, payload);
        if (!isCurrentScope()) {
          return { ok: false, error: '' };
        }
        if (result?.ok === true) {
          authoritativeSupportsRef.current.set(result.request.requestId, result.request.supportsReference);
          setRequests((prev) => {
            const index = prev.findIndex((item) => item.requestId === result.request.requestId);
            if (index < 0) return [...prev, result.request];
            const next = [...prev];
            next[index] = result.request;
            return next;
          });
          setErrorsById((prev) => {
            if (!prev[requestId]) return prev;
            const next = { ...prev };
            delete next[requestId];
            return next;
          });
          return { ok: true };
        }
        const errorText = secretRequestErrorMessage(result, fallbackError);
        setErrorsById((prev) => ({ ...prev, [requestId]: errorText }));
        return { ok: false, error: errorText };
      } catch {
        if (isCurrentScope()) {
          setErrorsById((prev) => ({ ...prev, [requestId]: fallbackError }));
        }
        return { ok: false, error: fallbackError };
      } finally {
        inFlightRef.current.delete(requestId);
        if (isCurrentScope()) {
          setSubmittingById((prev) => {
            if (!prev[requestId]) return prev;
            const next = { ...prev };
            delete next[requestId];
            return next;
          });
        }
      }
    },
    [captureScope],
  );

  const pending = useMemo(
    () => requests.filter((req) => req.status === 'pending'),
    [requests],
  );
  const answered = useMemo(
    () => requests.filter((req) => req.status !== 'pending'),
    [requests],
  );

  return {
    requests,
    pending,
    answered,
    submittingById,
    errorsById,
    respond,
    clearError,
    makeOnSecretRequest,
    refreshForSession,
    clearVisibleSecretRequests,
  };
}
