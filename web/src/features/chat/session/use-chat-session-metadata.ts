import { useEffect } from 'react';
import useSWR from 'swr';
import type {
  SessionHandoffFromMeta,
  SessionHandoffLinkMeta,
  SessionIdentityInput,
} from '@xopcai/gateway-contract';

import { getSessionDetail } from '@/features/sessions/session-api';
import { readLocalSessionDraft } from '@/features/chat/session/local-session-drafts';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { useGatewayStore } from '@/stores/gateway-store';

export interface ChatSessionMetadata {
  pinned: boolean;
  archived: boolean;
  identity?: SessionIdentityInput;
  ownerAgentId: string | null;
  sessionType: string | null;
  sourceNoteId: string | null;
  sourceNoteTitle: string | null;
  parentConversationId: string | null;
  originatedFromAssistant: boolean;
  forkedFromSessionName: string | null;
  handoffFrom: SessionHandoffFromMeta | null;
  handoffs: SessionHandoffLinkMeta[];
}

function parseHandoffFrom(raw: unknown): SessionHandoffFromMeta | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.conversationId !== 'string' || !rec.conversationId.trim()) return null;
  if (typeof rec.agentId !== 'string' || !rec.agentId.trim()) return null;
  return {
    conversationId: rec.conversationId.trim(),
    agentId: rec.agentId.trim(),
    ...(typeof rec.agentName === 'string' && rec.agentName.trim() ? { agentName: rec.agentName.trim() } : {}),
    ...(typeof rec.name === 'string' && rec.name.trim() ? { name: rec.name.trim() } : {}),
    ...(typeof rec.contextPreview === 'string' && rec.contextPreview.trim()
      ? { contextPreview: rec.contextPreview.trim() }
      : {}),
    createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : '',
    selectedCount: typeof rec.selectedCount === 'number' ? rec.selectedCount : 0,
    omittedCount: typeof rec.omittedCount === 'number' ? rec.omittedCount : 0,
  };
}

function parseHandoffs(raw: unknown): SessionHandoffLinkMeta[] {
  if (!Array.isArray(raw)) return [];
  const out: SessionHandoffLinkMeta[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.conversationId !== 'string' || !rec.conversationId.trim()) continue;
    if (typeof rec.targetAgentId !== 'string' || !rec.targetAgentId.trim()) continue;
    out.push({
      conversationId: rec.conversationId.trim(),
      targetAgentId: rec.targetAgentId.trim(),
      ...(typeof rec.targetAgentName === 'string' && rec.targetAgentName.trim()
        ? { targetAgentName: rec.targetAgentName.trim() }
        : {}),
      createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : '',
    });
  }
  return out;
}

/** Read execution bindings from the session's authoritative metadata. */
export function useChatSessionMetadata(conversationId: string | null | undefined) {
  const token = useGatewayStore((s) => s.conversationId);
  const trimmedKey = conversationId?.trim() || null;
  const localDraft = useChatSessionStore((s) => trimmedKey ? s.sessions[trimmedKey]?.localDraft : undefined);

  const metadata = useSWR(
    token && trimmedKey && localDraft !== true ? ['chat-session-meta', trimmedKey, token] : null,
    async (): Promise<ChatSessionMetadata | undefined> => {
      if (await readLocalSessionDraft(trimmedKey!)) return undefined;
      const detail = await getSessionDetail(trimmedKey!, { limit: 0 });
      const sessionType =
        typeof detail.sessionType === 'string' && detail.sessionType.trim()
          ? detail.sessionType.trim()
          : null;
      const ownerAgentId =
        typeof detail.routing?.agentId === 'string' && detail.routing.agentId.trim()
          ? detail.routing.agentId.trim()
          : null;
      const rawSourceBinding = detail.customData?.sourceBinding;
      const sourceBinding = rawSourceBinding && typeof rawSourceBinding === 'object'
        ? rawSourceBinding as Record<string, unknown>
        : null;
      const sourceNoteId =
        sourceBinding?.kind === 'note' && typeof sourceBinding.sourceId === 'string' && sourceBinding.sourceId.trim()
          ? sourceBinding.sourceId.trim()
          : null;
      const parentConversationId =
        typeof detail.parentConversationId === 'string' && detail.parentConversationId.trim()
          ? detail.parentConversationId.trim()
          : null;
      const rawForkedFromSessionName = detail.customData?.forkedFromSessionName;
      return {
        pinned: detail.status === 'pinned',
        archived: detail.status === 'archived',
        identity: { sourceChannel: detail.sourceChannel, sessionType: detail.sessionType, customData: detail.customData },
        ownerAgentId,
        sessionType,
        sourceNoteId,
        sourceNoteTitle: null,
        parentConversationId,
        originatedFromAssistant: detail.originatedFromAssistant === true,
        forkedFromSessionName:
          typeof rawForkedFromSessionName === 'string' && rawForkedFromSessionName.trim()
            ? rawForkedFromSessionName.trim()
            : null,
        handoffFrom: parseHandoffFrom(detail.customData?.handoffFrom),
        handoffs: parseHandoffs(detail.customData?.handoffs),
      };
    },
    { revalidateOnFocus: false },
  );

  const { mutate } = metadata;
  useEffect(() => {
    if (!trimmedKey) return;
    const onSessionUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ key?: string; pinned?: boolean; status?: string; handoffUpdated?: boolean }>).detail;
      if (detail?.key !== trimmedKey) return;
      if (detail.handoffUpdated) {
        void mutate();
        return;
      }
      if (typeof detail.status === 'string') {
        const archived = detail.status === 'archived';
        void mutate(current => current ? { ...current, archived } : current, { revalidate: current => !current });
        return;
      }
      if (typeof detail.pinned !== 'boolean') return;
      const { pinned } = detail;
      void mutate(current => current ? { ...current, pinned } : current, { revalidate: current => !current });
    };
    window.addEventListener('session-updated', onSessionUpdated);
    return () => window.removeEventListener('session-updated', onSessionUpdated);
  }, [trimmedKey, mutate]);

  return metadata;
}
