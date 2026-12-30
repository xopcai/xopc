import { useEffect } from 'react';
import {
  BrowserInputFormViewSchema,
  BrowserTakeoverViewSchema,
  type BrowserInputFormStartData,
  type BrowserInputFormView,
  type BrowserInputGenericCredentialOption,
  type BrowserTakeoverView,
} from '@xopcai/gateway-contract';
import { create } from 'zustand';

import { subscribeRealtimeTopic } from '@/features/gateway/gateway-realtime';

import {
  fetchConversationBrowserInteractions,
  type StageBrowserInputPageResponse,
  type SubmitBrowserInputFormResponse,
} from './browser-interaction-api';

export type BrowserInputModalSession =
  | {
      kind: 'direct_form';
      conversationId: string;
      formId: string;
      data: BrowserInputFormStartData;
      zh: boolean;
      onSubmitted?: (result: SubmitBrowserInputFormResponse) => void;
    }
  | {
      kind: 'stage_page';
      conversationId: string;
      formId: string;
      pageId: string;
      pageTitle: string;
      data: BrowserInputFormStartData;
      zh: boolean;
      onStaged?: (result: StageBrowserInputPageResponse) => void;
    }
  | {
      kind: 'bind_credential';
      conversationId: string;
      formId: string;
      siteHost: string;
      credential: BrowserInputGenericCredentialOption;
      zh: boolean;
      onBound?: (result: SubmitBrowserInputFormResponse) => void;
    };

interface BrowserInteractionStoreState {
  inputFormsById: Record<string, BrowserInputFormView>;
  takeoversById: Record<string, BrowserTakeoverView>;
  activeTakeoverByConversation: Record<string, string>;
  modal: BrowserInputModalSession | null;
  upsertInputForm: (view: BrowserInputFormView) => void;
  upsertTakeover: (view: BrowserTakeoverView) => void;
  hydrateConversation: (conversationId: string) => Promise<void>;
  openModal: (modal: BrowserInputModalSession) => void;
  closeModal: (formId?: string) => void;
}

export const useBrowserInteractionStore = create<BrowserInteractionStoreState>((set) => ({
  inputFormsById: {},
  takeoversById: {},
  activeTakeoverByConversation: {},
  modal: null,

  upsertInputForm: (view) =>
    set((state) => {
      const prev = state.inputFormsById[view.formId];
      if (prev && prev.revision > view.revision) return state;
      const shouldCloseModal = state.modal?.formId === view.formId && view.status !== 'init';
      return {
        inputFormsById: { ...state.inputFormsById, [view.formId]: view },
        ...(shouldCloseModal ? { modal: null } : {}),
      };
    }),

  upsertTakeover: (view) =>
    set((state) => {
      const prev = state.takeoversById[view.assistanceId];
      if (prev && prev.revision > view.revision) return state;
      const nextActive = { ...state.activeTakeoverByConversation };
      if (view.phase === 'pending' || view.phase === 'controlling' || view.phase === 'in_progress') {
        nextActive[view.conversationId] = view.assistanceId;
      } else if (nextActive[view.conversationId] === view.assistanceId) {
        delete nextActive[view.conversationId];
      }
      return {
        takeoversById: { ...state.takeoversById, [view.assistanceId]: view },
        activeTakeoverByConversation: nextActive,
      };
    }),

  hydrateConversation: async (conversationId) => {
    try {
      const payload = await fetchConversationBrowserInteractions(conversationId);
      const { upsertInputForm, upsertTakeover } = useBrowserInteractionStore.getState();
      for (const form of payload.inputForms) upsertInputForm(form);
      for (const tk of payload.takeovers) upsertTakeover(tk);
    } catch {
      // Best-effort hydration on conversation open; realtime updates continue independently.
    }
  },

  openModal: (modal) => set({ modal }),
  closeModal: (formId) =>
    set((state) => {
      if (!state.modal) return state;
      if (formId && state.modal.formId !== formId) return state;
      return { modal: null };
    }),
}));

const activeSubscriptions = new Map<string, { refs: number; unsub: () => void }>();

/**
 * Subscribe to `browser_input_form` and `browser_takeover` realtime events for a conversation
 * and hydrate persisted state once per conversation mount.
 */
export function useConversationBrowserInteractions(conversationId: string | null | undefined, enabled = true): void {
  useEffect(() => {
    if (!enabled || !conversationId) return;
    const existing = activeSubscriptions.get(conversationId);
    if (existing) {
      existing.refs += 1;
      return () => {
        existing.refs -= 1;
        if (existing.refs <= 0) {
          existing.unsub();
          activeSubscriptions.delete(conversationId);
        }
      };
    }

    void useBrowserInteractionStore.getState().hydrateConversation(conversationId);
    const unsub = subscribeRealtimeTopic(`session:${conversationId}`, {
      onEvent: (event) => {
        if (event.event === 'browser_input_form') {
          const parsed = BrowserInputFormViewSchema.safeParse(event.data);
          if (parsed.success) useBrowserInteractionStore.getState().upsertInputForm(parsed.data);
        } else if (event.event === 'browser_takeover') {
          const parsed = BrowserTakeoverViewSchema.safeParse(event.data);
          if (parsed.success) useBrowserInteractionStore.getState().upsertTakeover(parsed.data);
        }
      },
      onGap: () => {
        void useBrowserInteractionStore.getState().hydrateConversation(conversationId);
      },
    });
    const entry = { refs: 1, unsub };
    activeSubscriptions.set(conversationId, entry);

    return () => {
      entry.refs -= 1;
      if (entry.refs <= 0) {
        entry.unsub();
        activeSubscriptions.delete(conversationId);
      }
    };
  }, [conversationId, enabled]);
}
