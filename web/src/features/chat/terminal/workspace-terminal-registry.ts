const transcriptIdByTerminalKey = new Map<string, string>();
const disposedTerminalKeys = new Set<string>();

export function formatTerminalCwd(cwd: string): string {
  return cwd.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
}

export function terminalCwdBasename(cwd: string): string {
  const normalized = cwd.replace(/[\\/]+$/, '');
  if (!normalized) return cwd;
  const parts = normalized.split(/[\\/]/);
  return parts.at(-1) || normalized;
}

export function registerWorkspaceTerminalTranscript(terminalKey: string, transcriptId: string): void {
  if (disposedTerminalKeys.has(terminalKey)) {
    disposedTerminalKeys.delete(terminalKey);
    void window.electronAPI?.terminal?.dispose(transcriptId, terminalKey).catch(() => undefined);
    return;
  }
  transcriptIdByTerminalKey.set(terminalKey, transcriptId);
}

export function disposeWorkspaceTerminal(terminalKey: string): void {
  const transcriptId = transcriptIdByTerminalKey.get(terminalKey);
  transcriptIdByTerminalKey.delete(terminalKey);
  if (!transcriptId) {
    disposedTerminalKeys.add(terminalKey);
    return;
  }
  disposedTerminalKeys.delete(terminalKey);
  void window.electronAPI?.terminal?.dispose(transcriptId, terminalKey).catch(() => undefined);
}

export function isWorkspaceTerminalDisposed(terminalKey: string): boolean {
  return disposedTerminalKeys.has(terminalKey);
}

export function clearDisposedWorkspaceTerminal(terminalKey: string): void {
  disposedTerminalKeys.delete(terminalKey);
}

export function resetWorkspaceTerminalRegistryForTests(): void {
  transcriptIdByTerminalKey.clear();
  disposedTerminalKeys.clear();
}
