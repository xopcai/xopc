import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { NavigateFunction } from 'react-router-dom';

import { peekComposerAttachmentHandoff } from '@/features/chat/composer/composer-attachment-handoff';
import type { ComposerSendHandler } from '@/features/chat/composer/composer.types';
import { fetchCommandsCached } from '@/features/chat/palette/command-palette-api';
import { wireTextForSlashCommandEntry } from '@/features/chat/palette/slash-command-wire-text';
import { buildComposerDraftSeed } from '@/features/chat/session/composer-handoff-params';
import type { ProjectSessionPreparation } from '@/features/chat/session/use-chat-session-init';

export function useChatRouteComposerHandoff({
  hasToken,
  automationWorkspace,
  pathname,
  searchParams,
  navigate,
  conversationId,
  chatConversationId,
  projectPreparation,
  showSessionLoading,
  sessionRoutePending,
  pushWelcomeDraftSeed,
}: {
  hasToken: boolean;
  automationWorkspace: boolean;
  pathname: string;
  searchParams: URLSearchParams;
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

  const skillQuery = searchParams.get('skill')?.trim() ?? '';
  const slashQuery = searchParams.get('slash')?.trim() ?? '';

  const draftQuery = searchParams.get(automationWorkspace ? 'chatDraft' : 'draft') ?? '';
  const autoSendQuery = searchParams.get('autoSend') === '1';
  const attachmentHandoffId = searchParams.get('attachmentHandoff');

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
    if (!skillQuery && !slashQuery && !draftQuery) return;
    if (autoSendQuery && !projectPreparation) return;
    if (showSessionLoading || sessionRoutePending) return;
    if (!conversationId && !projectPreparation) return;

    const stripRouteComposerParams = () => {
      const next = new URLSearchParams(searchParams);
      next.delete('skill');
      next.delete('slash');
      next.delete(automationWorkspace ? 'chatDraft' : 'draft');
      if (projectPreparation) {
        next.delete('autoSend');
      }
      const qs = next.toString();
      navigate({ pathname, search: qs ? `?${qs}` : '' }, { replace: true });
    };

    const applyWireSeed = (text: string, marker: string) => {
      if (routeComposerSeedMarkerRef.current === marker) return;
      routeComposerSeedMarkerRef.current = marker;
      queueMicrotask(() => {
        pushWelcomeDraftSeed(text);
        stripRouteComposerParams();
      });
    };

    const composerDraftSeed = buildComposerDraftSeed(skillQuery, draftQuery);
    if (composerDraftSeed) {
      const marker = `${conversationId}:draft:${composerDraftSeed}`;
      applyWireSeed(composerDraftSeed, marker);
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
    launchFile,
  };
}

export function useChatRouteAutoSend({
  hasToken,
  autoSendQuery,
  draftQuery,
  skillQuery,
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
    if (!autoSendQuery || !draftQuery.trim()) return;
    if (!hasToken || showSessionLoading || sessionRoutePending) return;
    if (!conversationId || !modelConfigReady || modelConfigSaving || sending || streaming) return;
    const message = buildComposerDraftSeed(skillQuery, draftQuery);
    if (!message) return;
    const marker = `${conversationId}:auto-send:${message}`;
    if (routeComposerSeedMarkerRef.current === marker) return;
    routeComposerSeedMarkerRef.current = marker;
    const next = new URLSearchParams(searchParams);
    next.delete('skill');
    next.delete('slash');
    next.delete('draft');
    next.delete('autoSend');
    const query = next.toString();
    navigate({ pathname, search: query ? `?${query}` : '' }, { replace: true });
    void onSend(message);
  }, [
    hasToken,
    autoSendQuery,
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
