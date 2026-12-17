import { lazy } from 'react';

let terminalTabImport: Promise<{ default: typeof import('./workspace-terminal-tab').WorkspaceTerminalTab }> | null = null;

function loadWorkspaceTerminalTab() {
  terminalTabImport ??= import('./workspace-terminal-tab').then((module) => ({
    default: module.WorkspaceTerminalTab,
  }));
  return terminalTabImport;
}

/** Pre-warm the xterm bundle during idle time so the first terminal tab opens without a chunk stall. */
export function preloadWorkspaceTerminalTab(): void {
  if (!window.electronAPI?.terminal || terminalTabImport) return;
  void loadWorkspaceTerminalTab().catch(() => {
    terminalTabImport = null;
  });
}

export const LazyWorkspaceTerminalTab = lazy(loadWorkspaceTerminalTab);
