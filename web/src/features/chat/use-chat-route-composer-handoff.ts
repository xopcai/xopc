import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { NavigateFunction, SetURLSearchParams } from 'react-router-dom';

import { peekComposerAttachmentHandoff } from '@/features/chat/composer/composer-attachment-handoff';
import { takeComposerPayloadHandoff } from '@/features/chat/composer/composer-payload-handoff';
import type { ComposerSendHandler } from '@/features/chat/composer/composer.types';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import { fetchCommandsCached } from '@/features/chat/palette/command-palette-api';
import { wireTextForSlashCommandEntry } from '@/features/chat/palette/slash-command-wire-text';
import { buildComposerDraftSeed } from '@/features/chat/session/composer-handoff-params';
import type { ProjectSessionPreparation } from '@/features/chat/session/use-chat-session-init';

export function useChatRouteComposerHandoff({
  hasToken,
  personal,
  automationWorkspace,
  pathname,
  searchParams,
  setSearchParams,
  navigate,
  conversationId,
  chatConversationId,
  projectPreparation,
  showSessionLoading,
  sessionRoutePending,
  pushWelcomeDraftSeed,
}: {
  hasToken: boolean;
  personal: boolean;
  automationWorkspace: boolean;
  pathname: string;
  searchParams: URLSearchParams;
  setSearchParams: SetURLSearchParams;
  navigate: NavigateFunction;
  conversationId: string | null;
  chatConversationId: string | null;
  projectPreparation: ProjectSessionPreparation | null;
  showSessionLoading: boolean;
  sessionRoutePending: boolean;
  pushWelcomeDraftSeed: (text: string) => void;
}) {
  /** Dedupe applying the same `?skill=` / `?slash=` seed for a session (StrictMode-safe). */
  const routeComposerSeedMarkerRef = useRef<string | null>(null);

  const skillQuery = personal ? '' : searchParams.get('skill')?.trim() ?? '';
  const slashQuery = personal ? '' : searchParams.get('slash')?.trim() ?? '';

  useEffect(() => {
    if (!personal || (!searchParams.has('skill') && !searchParams.has('slash'))) return;
    const next = new URLSearchParams(searchParams);
    next.delete('skill');
    next.delete('slash');
    setSearchParams(next, { replace: true });
  }, [personal, searchParams, setSearchParams]);

  const draftQuery = searchParams.get(automationWorkspace ? 'chatDraft' : 'draft') ?? '';
  const autoSendQuery = searchParams.get('autoSend') === '1';
  const attachmentHandoffId = searchParams.get('attachmentHandoff');
  const attachmentsHandoffId = searchParams.get('attachmentsHandoff');

  const [launchFile, setLaunchFile] = useState<Pick<File, 'name' | 'type'> | null>(null);
  const launchFileSessionRef = useRef<string | null>(null);
  useEffect(() => {
    if (attachmentHandoffId) {
      const file = peekComposerAttachmentHandoff(attachmentHandoffId);
      if (file) setLaunchFile(file);
      launchFileSessionRef.current = chatConversationId;
      return;
    }
    if (launchFileSessionRef.current !== chatConversationId) {
      launchFileSessionRef.current = chatConversationId;
      setLaunchFile(null);
    }
  }, [attachmentHandoffId, chatConversationId]);

  useEffect(() => {
    routeComposerSeedMarkerRef.current = null;
  }, [conversationId]);

  useEffect(() => {
    if (!hasToken) return;
    if (!skillQuery && !slashQuery && !draftQuery && !(projectPreparation && attachmentsHandoffId)) return;
    if (autoSendQuery && !projectPreparation) return;
    if (showSessionLoading || sessionRoutePending) return;
    if (!conversationId && !projectPreparation) return;

    const preparedAttachments = projectPreparation && attachmentsHandoffId
      ? takeComposerPayloadHandoff(attachmentsHandoffId) ?? undefined
      : undefined;

    const stripRouteComposerParams = () => {
      const next = new URLSearchParams(searchParams);
      next.delete('skill');
      next.delete('slash');
      next.delete(automationWorkspace ? 'chatDraft' : 'draft');
      if (projectPreparation) {
        next.delete('autoSend');
        next.delete('attachmentsHandoff');
      }
      const qs = next.toString();
      navigate({ pathname, search: qs ? `?${qs}` : '' }, { replace: true });
    };

    const applyWireSeed = (text: string, marker: string) => {
      if (routeComposerSeedMarkerRef.current === marker) return;
      routeComposerSeedMarkerRef.current = marker;
      queueMicrotask(() => {
        if (preparedAttachments?.length) {
          dispatchFillChatComposer(text, preparedAttachments);
        } else {
          pushWelcomeDraftSeed(text);
        }
        stripRouteComposerParams();
      });
    };

    const composerDraftSeed = buildComposerDraftSeed(skillQuery, draftQuery);
    if (composerDraftSeed || preparedAttachments?.length) {
      const marker = `${conversationId}:draft:${composerDraftSeed}`;
      applyWireSeed(composerDraftSeed ?? '', marker);
      return;
    }

    if (skillQuery) {
      stripRouteComposerParams();
      return;
    }

    const slashNameRe = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
    if (!slashNameRe.test(slashQuery)) {
      stripRouteComposerParams();
      return;
    }
    const marker = `${conversationId}:slash:${slashQuery}`;
    if (routeComposerSeedMarkerRef.current === marker) return;
    queueMicrotask(() => {
      void (async () => {
        try {
          const cmds = await fetchCommandsCached();
          const needle = slashQuery.toLowerCase();
          const c = cmds.find(
            (x) =>
              x.name.toLowerCase() === needle ||
              (Array.isArray(x.aliases) && x.aliases.some((a) => a.toLowerCase() === needle)),
          );
          if (c) {
            if (routeComposerSeedMarkerRef.current === marker) return;
            routeComposerSeedMarkerRef.current = marker;
            pushWelcomeDraftSeed(wireTextForSlashCommandEntry(c));
          }
        } finally {
          stripRouteComposerParams();
        }
      })();
    });
  }, [
    hasToken,
    automationWorkspace,
    skillQuery,
    slashQuery,
    draftQuery,
    autoSendQuery,
    attachmentsHandoffId,
    projectPreparation,
    searchParams,
    showSessionLoading,
    sessionRoutePending,
    conversationId,
    navigate,
    pathname,
    pushWelcomeDraftSeed,
  ]);

  return {
    routeComposerSeedMarkerRef,
    skillQuery,
    draftQuery,
    autoSendQuery,
    attachmentsHandoffId,
    launchFile,
  };
}

export function useChatRouteAutoSend({
  hasToken,
  autoSendQuery,
  draftQuery,
  skillQuery,
  attachmentsHandoffId,
  showSessionLoading,
  sessionRoutePending,
  conversationId,
  modelConfigReady,
  modelConfigSaving,
  sending,
  streaming,
  searchParams,
  pathname,
  navigate,
  routeComposerSeedMarkerRef,
  onSend,
}: {
  hasToken: boolean;
  autoSendQuery: boolean;
  draftQuery: string;
  skillQuery: string;
  attachmentsHandoffId: string | null;
  showSessionLoading: boolean;
  sessionRoutePending: boolean;
  conversationId: string | null;
  modelConfigReady: boolean;
  modelConfigSaving: boolean;
  sending: boolean;
  streaming: boolean;
  searchParams: URLSearchParams;
  pathname: string;
  navigate: NavigateFunction;
  routeComposerSeedMarkerRef: MutableRefObject<string | null>;
  onSend: ComposerSendHandler;
}) {
  useEffect(() => {
    if (!autoSendQuery || (!draftQuery.trim() && !attachmentsHandoffId)) return;
    if (!hasToken || showSessionLoading || sessionRoutePending) return;
    if (!conversationId || !modelConfigReady || modelConfigSaving || sending || streaming) return;
    const message = buildComposerDraftSeed(skillQuery, draftQuery);
    const attachments = attachmentsHandoffId
      ? takeComposerPayloadHandoff(attachmentsHandoffId)
      : undefined;
    if (!message && !attachments?.length) return;
    const marker = `${conversationId}:auto-send:${message ?? ''}:${attachmentsHandoffId ?? ''}`;
    if (routeComposerSeedMarkerRef.current === marker) return;
    routeComposerSeedMarkerRef.current = marker;
    const next = new URLSearchParams(searchParams);
    next.delete('skill');
    next.delete('slash');
    next.delete('draft');
    next.delete('autoSend');
    next.delete('attachmentsHandoff');
    const query = next.toString();
    navigate({ pathname, search: query ? `?${query}` : '' }, { replace: true });
    void onSend(message ?? '', attachments ?? undefined);
  }, [
    hasToken,
    autoSendQuery,
    attachmentsHandoffId,
    draftQuery,
    onSend,
    navigate,
    pathname,
    routeComposerSeedMarkerRef,
    searchParams,
    conversationId,
    modelConfigReady,
    modelConfigSaving,
    sessionRoutePending,
    showSessionLoading,
    skillQuery,
    sending,
    streaming,
  ]);
}
