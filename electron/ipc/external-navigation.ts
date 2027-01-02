import { shell, type BrowserWindow } from 'electron';

import { decideElectronNavigation } from '../navigation-policy.js';

/**
 * Open published sites and off-origin http(s) links in the system browser instead of replacing
 * the app window / spawning an in-app BrowserWindow (e.g. chat markdown with target=_blank).
 */
export function attachExternalUrlHandlers(
  win: BrowserWindow,
  deps: {
    onDeepLink: (url: string) => void;
    onNavigateMainWindow: (route: string) => void;
  },
): void {
  const wc = win.webContents;
  const openExternal = (url: string) => {
    void shell.openExternal(url).catch(() => {
      // OS errors can include private permalinks or OAuth parameters.
      console.warn('[main] Failed to open external URL');
    });
  };

  wc.setWindowOpenHandler((details) => {
    const decision = decideElectronNavigation(wc.getURL(), details.url);
    if (decision.kind === 'internal-deep-link') {
      deps.onDeepLink(decision.url);
    } else if (decision.kind === 'same-origin' && decision.route) {
      deps.onNavigateMainWindow(decision.route);
    } else if (decision.kind === 'external-http') {
      openExternal(decision.url);
    }
    return { action: 'deny' };
  });

  wc.on('will-navigate', (event, navigationUrl) => {
    const decision = decideElectronNavigation(wc.getURL(), navigationUrl);
    if (decision.kind === 'same-origin' && !decision.route) return;

    event.preventDefault();
    if (decision.kind === 'internal-deep-link') {
      deps.onDeepLink(decision.url);
    } else if (decision.kind === 'same-origin' && decision.route) {
      deps.onNavigateMainWindow(decision.route);
    } else if (decision.kind === 'external-http') {
      openExternal(decision.url);
    }
  });
}
