import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { parseSystemSettingsRoutePane } from '@xopcai/gateway-contract';

import { rememberLinkedChatPosition } from '@/features/chat/scroll/chat-scroll-anchor';
import { chatProductHref } from '@/features/chat/product-preview/product-preview-route';

import { withDetailReturnTo } from './navigation-return';
import { openExternalHttpLink, resolveAppLink, tryOpenDesktopSystemSettingsRoute } from './app-link';

export type OpenAppLinkResult =
  | { ok: true; kind: 'internal-route' | 'external-http' }
  | { ok: false; error: string };

export function useAppLinkOpener() {
  const location = useLocation();
  const navigate = useNavigate();

  return useCallback(async (href: string): Promise<OpenAppLinkResult> => {
    const intent = resolveAppLink(href);
    if (intent.kind === 'internal-route') {
      if (parseSystemSettingsRoutePane(intent.route)) {
        if (await tryOpenDesktopSystemSettingsRoute(intent.route)) {
          return { ok: true, kind: intent.kind };
        }
        navigate('/settings/system');
        return { ok: true, kind: intent.kind };
      }
      const backgroundPath = `${location.pathname}${location.search}`;
      const destination = withDetailReturnTo(chatProductHref(backgroundPath, intent.route), backgroundPath);
      const opensLinkedChat = destination.startsWith('/chat/') && destination.split('?')[0] !== location.pathname;
      const fromChat = location.pathname.startsWith('/chat/') || location.pathname === '/assistant';
      if (opensLinkedChat && fromChat) {
        rememberLinkedChatPosition(location.pathname, document.querySelector<HTMLElement>('[data-app-chat-scroll]'));
        navigate(destination, { state: { linkedChatOrigin: backgroundPath } });
      } else {
        navigate(destination);
      }
      return { ok: true, kind: intent.kind };
    }
    if (intent.kind === 'external-http') {
      const result = await openExternalHttpLink(intent.url);
      return result.ok ? { ok: true, kind: intent.kind } : result;
    }
    return { ok: false, error: 'Unsupported link' };
  }, [location.pathname, location.search, navigate]);
}
