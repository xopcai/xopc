/** True when running inside Electron with preload bridge (not gateway-only web). */
export function isElectron(): boolean {
  return typeof window !== 'undefined' && Boolean(window.electronAPI);
}

/** True for Cmd+Click on macOS or Ctrl+Click on Windows/Linux inside Electron. */
export function isElectronPrimaryModClick(
  event: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>,
): boolean {
  if (!isElectron() || event.button !== 0 || event.shiftKey || event.altKey) return false;
  const isMac = window.electronAPI?.platform
    ? window.electronAPI.platform === 'darwin'
    : typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
  return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}
