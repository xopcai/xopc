import { create } from 'zustand';
import { useGatewayStore } from '@/stores/gateway-store';
import type { EmbeddedBrowserState } from '../../../../electron/browser/types';

export interface PendingEmbeddedBrowserGrant {
  grantId: string;
  tabId: string;
  workspaceTabId: string;
  conversationId: string;
  origin: string;
  mode: 'read' | 'act';
  expiresAt: number;
}

export const useEmbeddedBrowserStore = create<{
  tabs: Record<string, EmbeddedBrowserState>;
  pendingGrants: Record<string, PendingEmbeddedBrowserGrant>;
  update: (state: EmbeddedBrowserState) => void;
  setPendingGrant: (grant: PendingEmbeddedBrowserGrant) => void;
  clearPendingGrant: (conversationId: string, grantId?: string) => void;
}>((set) => ({
  tabs: {},
  pendingGrants: {},
  update: (state) =>
    set((current) => {
      const nextPending = { ...current.pendingGrants };
      const control = state.control;
      if (control?.status === 'pending' && control.grantId && control.conversationId && control.origin && control.mode) {
        nextPending[control.conversationId] = {
          grantId: control.grantId,
          tabId: state.id,
          workspaceTabId: state.workspaceTabId,
          conversationId: control.conversationId,
          origin: control.origin,
          mode: control.mode,
          expiresAt: control.expiresAt ?? Date.now() + 120_000,
        };
      } else {
        for (const [convId, grant] of Object.entries(nextPending)) {
          if (grant.tabId === state.id && (!control || control.status !== 'pending' || control.grantId !== grant.grantId)) {
            delete nextPending[convId];
          }
        }
      }
      return {
        tabs: { ...current.tabs, [state.workspaceTabId]: state },
        pendingGrants: nextPending,
      };
    }),
  setPendingGrant: (grant) =>
    set((current) => ({
      pendingGrants: { ...current.pendingGrants, [grant.conversationId]: grant },
    })),
  clearPendingGrant: (conversationId, grantId) =>
    set((current) => {
      const existing = current.pendingGrants[conversationId];
      if (!existing || (grantId && existing.grantId !== grantId)) return current;
      const next = { ...current.pendingGrants };
      delete next[conversationId];
      return { pendingGrants: next };
    }),
}));

export function removeEmbeddedBrowserState(workspaceTabId: string, expectedTabId?: string): boolean {
  const existing = useEmbeddedBrowserStore.getState().tabs[workspaceTabId];
  if (expectedTabId && existing && existing.id !== expectedTabId) return false;
  useEmbeddedBrowserStore.setState((current) => ({
    tabs: Object.fromEntries(Object.entries(current.tabs).filter(([id]) => id !== workspaceTabId)),
    pendingGrants: Object.fromEntries(
      Object.entries(current.pendingGrants).filter(([, grant]) => grant.workspaceTabId !== workspaceTabId),
    ),
  }));
  return true;
}

export async function closeEmbeddedBrowser(workspaceTabId: string) {
  const state = useEmbeddedBrowserStore.getState().tabs[workspaceTabId];
  if (state && window.electronAPI?.browser && !(await window.electronAPI.browser.close(state.id))) return false;
  removeEmbeddedBrowserState(workspaceTabId, state?.id);
  return true;
}

useGatewayStore.subscribe?.((state, previous) => {
  if (state.baseUrl !== previous.baseUrl || (previous.conversationId && state.conversationId !== previous.conversationId)) {
    useEmbeddedBrowserStore.setState({ tabs: {}, pendingGrants: {} });
    void window.electronAPI?.browser?.release().catch(() => {});
  }
});
