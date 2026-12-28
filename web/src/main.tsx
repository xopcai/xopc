import { recordStartupPhase } from '@/lib/performance/diagnostics';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App, prepareInitialChatPage } from '@/app';
import { prefetchChatSession } from '@/features/chat/session/session-prefetch';
import { AppErrorBoundary, AppErrorFallback } from '@/components/errors/app-error-boundary';
import { installGlobalErrorRecovery } from '@/components/errors/global-error-recovery';
import { applyDocumentLocale } from '@/i18n/document-locale';
import { ensureLocaleLoaded } from '@/i18n/messages';
import { getLanguage } from '@/lib/storage';
import { initGatewayFromWindow, useGatewayStore } from '@/stores/gateway-store';
import { hydrateFontScaleFromStorage } from '@/stores/ui-preferences-store';
import { hydrateThemeFromStorage } from '@/stores/theme-store';

import '@/styles/globals.css';

async function bootstrap(): Promise<void> {
  const root = createRoot(document.getElementById('root')!);
  let fatalErrorShown = false;
  const showFatalError = (
    error: unknown,
    source: 'bootstrap' | 'window.error' | 'unhandledrejection',
  ) => {
    if (fatalErrorShown) return;
    fatalErrorShown = true;
    console.error(`Renderer fatal error (${source})`, error);
    root.render(<AppErrorFallback error={error} source={source} />);
  };
  installGlobalErrorRecovery(showFatalError);

  // Electron credentials arrive over IPC. Hydrate them before the first render so the
  // gateway-token landing does not flash between the startup page and the chat shell.
  try {
    const initialLanguage = getLanguage();
    const initialChat = /^#\/chat\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?(?:\?|$)/i.exec(location.hash)?.[1];
    const credentials = initGatewayFromWindow();
    // History only depends on credentials, not the locale or the route bundle.
    const history = credentials.then(() => {
      if (initialChat && useGatewayStore.getState().conversationId) return prefetchChatSession(initialChat);
    }).catch(() => undefined);
    const locale = ensureLocaleLoaded(initialLanguage);
    const route = initialChat ? prepareInitialChatPage().catch(() => {}) : undefined;
    await Promise.all([locale, credentials]);
    applyDocumentLocale(initialLanguage);
    hydrateThemeFromStorage();
    hydrateFontScaleFromStorage();
    recordStartupPhase('credentials_ready');
    if (initialChat && useGatewayStore.getState().conversationId) {
      // Do not hold the shell on a slow connection. Suspense handles the fallback.
      await Promise.race([Promise.all([route, history]), new Promise(resolve => setTimeout(resolve, 120))]);
    }
    root.render(
      <StrictMode>
        <AppErrorBoundary>
          <App />
        </AppErrorBoundary>
      </StrictMode>,
    );
  } catch (error) {
    showFatalError(error, 'bootstrap');
  }
}

void bootstrap();
