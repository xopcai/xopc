import { useEffect } from 'react';

import { removeEmbeddedBrowserState, useEmbeddedBrowserStore } from '@/features/browser/browser-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

export function useBrowserEvents() {
  useEffect(() => window.electronAPI?.browser?.onEvent((event) => {
    if (event.kind === 'state') {
      useEmbeddedBrowserStore.getState().update(event.state);
      useRightWorkspaceStore.getState().updateBrowserTitle(event.state.workspaceTabId, event.state.title);
    } else if (event.kind === 'closed') {
      if (removeEmbeddedBrowserState(event.workspaceTabId, event.tabId)) {
        const workspace = useRightWorkspaceStore.getState();
        const targetScope = Object.entries(workspace.panes).find(([, pane]) =>
          pane.tabs.some((tab) => tab.id === event.workspaceTabId && tab.kind === 'browser'),
        )?.[0] ?? event.scope;
        if (workspace.panes[targetScope]?.tabs.some((tab) => tab.id === event.workspaceTabId)) {
          workspace.remove(event.workspaceTabId, targetScope);
        }
      }
    } else if (event.kind === 'focus-address') {
      window.dispatchEvent(new CustomEvent('browser-focus-address', { detail: event.workspaceTabId }));
    } else if (event.kind === 'overlay-stop') {
      window.dispatchEvent(new CustomEvent('browser-overlay-stop', { detail: event }));
    } else if (event.kind === 'overlay-takeover') {
      window.dispatchEvent(new CustomEvent('browser-overlay-takeover', { detail: event }));
    } else if (event.kind === 'open-managed-tab') {
      const workspace = useRightWorkspaceStore.getState();
      const pane = workspace.panes[event.scope];
      const activeTab = pane?.open && pane.activeId
        ? pane.tabs.find((tab) => tab.id === pane.activeId)
        : undefined;
      // Muse-aligned policy: do not auto-open the right workspace pane during background browsing.
      // Only follow managed tab switches if the user already has a browser tab open in the right pane.
      const followActiveBrowser = activeTab?.kind === 'browser';
      workspace.openManagedBrowserTab(event.workspaceTabId, event.scope, event.title, event.url, followActiveBrowser);
    } else if (event.kind === 'popup') {
      const store = useRightWorkspaceStore.getState();
      const count = Object.values(store.panes).flatMap((p) => p.tabs).filter((t) => t.kind === 'browser').length;
      if (count < 24) store.openBrowser(event.url, event.scope, event.sourceTabId);
    }
  }), []);
}
