import {
  parseProductReferenceDeepLink,
  productReferenceOpenRoute,
} from '@xopcai/gateway-contract';

export interface XopcDeepLinkTarget {
  route: string;
  /** Keep live renderer state (for example an in-progress onboarding wizard) intact. */
  focusOnlyWhenReady?: boolean;
}

const MAX_CHAT_DRAFT_LENGTH = 4_096;
const UNSAFE_CHAT_DRAFT_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function xopcDeepLinkTarget(value: string): XopcDeepLinkTarget | null {
  try {
    const url = new URL(value);
    const allowDevScheme =
      process.env['XOPC_ENV'] === 'dev' || process.env['XOPC_PROFILE'] === 'dev';
    if (url.protocol !== 'xopc:' && !(allowDevScheme && url.protocol === 'xopc-dev:')) {
      return null;
    }
    const normalizedForOpen =
      url.protocol === 'xopc-dev:' ? value.replace(/^xopc-dev:/i, 'xopc:') : value;

    if (url.hostname === 'open') {
      const reference = parseProductReferenceDeepLink(normalizedForOpen);
      if (!reference) return null;
      const route = productReferenceOpenRoute({
        ...reference,
        title: reference.id,
        capabilities: ['open'],
      });
      return route ? { route } : null;
    }

    if (url.hostname === 'settings') {
      const path = url.pathname === '/' ? '' : url.pathname;
      return { route: `/settings${path}${url.search}${url.hash}` };
    }

    if (url.hostname === 'store' && url.pathname === '/install') {
      if (url.username || url.password || url.port || url.hash) return null;
      const type = url.searchParams.get('type')?.trim();
      const name = url.searchParams.get('name')?.trim();
      const version = url.searchParams.get('version')?.trim();
      if (type !== 'agent' || !name || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) return null;
      if (version && !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
        return null;
      }
      const params = new URLSearchParams({ storeInstall: name });
      if (version) params.set('storeVersion', version);
      return { route: `/capabilities/agents?${params.toString()}` };
    }

    if (url.hostname === 'chat' && url.pathname === '/new') {
      if (url.username || url.password || url.port || url.hash) return null;
      const draft = url.searchParams.get('draft')?.trim();
      if (
        !draft ||
        draft.length > MAX_CHAT_DRAFT_LENGTH ||
        UNSAFE_CHAT_DRAFT_CHARACTERS.test(draft)
      ) return null;
      const params = new URLSearchParams({ draft, projectScope: 'none' });
      return { route: `/chat/new?${params.toString()}` };
    }

    if (
      url.hostname === 'cloud' &&
      (url.pathname === '/model-connected' || url.pathname === '/tunnel-connected')
    ) {
      const requestId = url.searchParams.get('request_id')?.trim();
      if (!requestId) return null;
      const returnPath = url.searchParams.get('return_path')?.trim();
      if (
        returnPath &&
        returnPath.length <= 2_048 &&
        returnPath.startsWith('/') &&
        !returnPath.startsWith('//') &&
        !returnPath.includes('\\') &&
        !/[\u0000-\u001f\u007f]/.test(returnPath)
      ) {
        return { route: returnPath, focusOnlyWhenReady: true };
      }
      return {
        route: url.pathname === '/tunnel-connected'
          ? '/settings/remote-access?tab=public'
          : '/settings/capabilities/models',
        focusOnlyWhenReady: true,
      };
    }

    return null;
  } catch {
    return null;
  }
}

export function xopcDeepLinkToRoute(value: string): string | null {
  return xopcDeepLinkTarget(value)?.route ?? null;
}
