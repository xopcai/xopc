import {
  parseProductReferenceDeepLink,
  parseSystemSettingsRoutePane,
  productReferenceOpenRoute,
  type SystemSettingsPaneId,
} from '@xopcai/gateway-contract';

const INTERNAL_ROUTE_ROOTS = new Set([
  'agents',
  'apps',
  'capabilities',
  'personal',
  'user-model',
  'automations',
  'channels',
  'chat',
  'connectors',
  'mcp-setup',
  'configuration',
  'extensions',
  'local-apps',
  'notes',
  'onboarding',
  'open',
  'projects',
  'settings',
  'space',
  'skills',
  'tasks',
  'you',
]);

export type AppLinkIntent =
  | { kind: 'internal-route'; route: string }
  | { kind: 'external-http'; url: string }
  | { kind: 'blocked' };

function normalizeInternalRoute(raw: string): string | null {
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  const root = raw.slice(1).split(/[/?#]/, 1)[0] ?? '';
  return root && INTERNAL_ROUTE_ROOTS.has(root) ? raw : null;
}

function xopcSettingsRoute(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'xopc:' || url.username || url.password) return null;
    if (url.hostname === 'app') return normalizeInternalRoute(`${url.pathname}${url.search}${url.hash}`);
    if (url.hostname !== 'settings') return null;
    const path = url.pathname === '/' ? '' : url.pathname;
    return normalizeInternalRoute(`/settings${path}${url.search}${url.hash}`);
  } catch {
    return null;
  }
}

export function resolveAppLink(raw: string, currentHref = window.location.href): AppLinkIntent {
  const href = raw.trim();
  if (!href) return { kind: 'blocked' };

  const productReference = parseProductReferenceDeepLink(href);
  if (productReference) {
    let route = productReferenceOpenRoute({
      ...productReference,
      title: productReference.id,
      capabilities: ['open'],
    });
    if (route && productReference.kind === 'automation') {
      const query = new URL(href).searchParams;
      const runId = query.get('runId') || query.get('run');
      if (query.get('view') === 'run' || runId) {
        const target = new URL(route, 'https://xopc.local');
        target.searchParams.set('view', 'run');
        if (runId) target.searchParams.set('run', runId);
        route = `${target.pathname}${target.search}`;
      }
    }
    return route ? { kind: 'internal-route', route } : { kind: 'blocked' };
  }

  const settingsRoute = xopcSettingsRoute(href);
  if (settingsRoute) return { kind: 'internal-route', route: settingsRoute };

  if (href.startsWith('#/')) {
    const route = normalizeInternalRoute(href.slice(1));
    return route ? { kind: 'internal-route', route } : { kind: 'blocked' };
  }

  if (href.startsWith('/')) {
    const route = normalizeInternalRoute(href);
    return route ? { kind: 'internal-route', route } : { kind: 'blocked' };
  }

  try {
    const url = new URL(href, currentHref);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return { kind: 'blocked' };
    if (url.username || url.password) return { kind: 'blocked' };

    const current = new URL(currentHref);
    if (url.origin === current.origin && url.hash.startsWith('#/')) {
      const route = normalizeInternalRoute(url.hash.slice(1));
      if (route) return { kind: 'internal-route', route };
    }
    return { kind: 'external-http', url: url.toString() };
  } catch {
    return { kind: 'blocked' };
  }
}

export type AppLinkLabels = {
  open: string;
  destinations: Record<string, string>;
};

export function withAppLinkLabel(intent: AppLinkIntent, label: string): AppLinkIntent {
  if (intent.kind === 'internal-route' && /^\/(?:tasks\/)?automations\?/.test(intent.route) && /^(?:查看(?:运行情况|执行情况|运行结果|执行结果)|View (?:run|execution|progress|results?)|Track run)$/i.test(label)) {
    const target = new URL(intent.route, 'https://xopc.local');
    target.searchParams.set('view', 'run');
    return { kind: 'internal-route', route: `${target.pathname}${target.search}` };
  }
  return intent;
}

export function decorateAppLinks(
  root: HTMLElement,
  labels?: AppLinkLabels,
  isWorkspaceLink?: (anchor: HTMLAnchorElement) => boolean,
): void {
  for (const anchor of root.querySelectorAll<HTMLAnchorElement>('a')) {
    if (isWorkspaceLink?.(anchor)) continue;
    let intent = resolveAppLink(anchor.getAttribute('href') ?? '');
    const label = anchor.dataset.xopcLinkLabel ?? anchor.textContent?.trim() ?? '';
    intent = withAppLinkLabel(intent, label);
    anchor.dataset.xopcLinkKind = intent.kind;
    if (intent.kind === 'blocked') {
      // Unsupported targets (including auto-linked email addresses) are content,
      // not actionable UI. Keep their visible text without exposing an internal
      // availability state in the assistant response.
      anchor.replaceWith(...Array.from(anchor.childNodes));
      continue;
    }
    if (intent.kind === 'internal-route') {
      anchor.setAttribute('href', `#${intent.route}`);
      anchor.removeAttribute('target');
      if (labels) {
        const root = intent.route.slice(1).split(/[/?#]/, 1)[0] ?? '';
        const label = labels.destinations[root] ?? labels.open;
        const original = anchor.dataset.xopcLinkLabel ?? anchor.textContent?.trim() ?? '';
        anchor.dataset.xopcLinkLabel = original;
        if (/^(?:xopc:\/\/|#\/)/i.test(original) || /^(?:Open(?: in xopc)?|打开)$/i.test(original)) {
          anchor.textContent = label;
        }
        if (!anchor.title) anchor.title = label;
      }
      continue;
    }
    anchor.target = '_blank';
    const rel = new Set(anchor.rel.split(/\s+/).filter(Boolean));
    rel.add('noopener');
    rel.add('noreferrer');
    anchor.rel = [...rel].join(' ');
  }
}

export type OpenExternalHttpLinkResult = { ok: true } | { ok: false; error: string };

export async function openExternalHttpLink(url: string): Promise<OpenExternalHttpLinkResult> {
  const intent = resolveAppLink(url);
  if (intent.kind !== 'external-http') {
    return { ok: false, error: 'Only external HTTP(S) links can be opened' };
  }

  const electronOpen = window.electronAPI?.shell?.openExternalUrl;
  if (electronOpen) {
    return electronOpen(intent.url);
  }

  window.open(intent.url, '_blank', 'noopener,noreferrer');
  return { ok: true };
}

const GUIDED_DESKTOP_PANES = new Set<SystemSettingsPaneId>(['fullDisk', 'accessibility', 'screen']);

/**
 * Opens an allowlisted OS System Settings pane directly when running inside Electron desktop.
 * Returns `true` when the native settings panel was opened, or `false` on web / unsupported platforms.
 */
export async function openDesktopSystemSettingsPane(pane: SystemSettingsPaneId): Promise<boolean> {
  const systemApi = window.electronAPI?.system;
  if (!systemApi?.openPrivacy) return false;
  if (GUIDED_DESKTOP_PANES.has(pane) && systemApi.openPermissionGuide) {
    try {
      const guided = await systemApi.openPermissionGuide(pane as 'fullDisk' | 'accessibility' | 'screen');
      if (guided?.ok) return true;
    } catch {
      /* Fall back to direct system privacy pane */
    }
  }
  try {
    const result = await systemApi.openPrivacy(pane);
    return Boolean(result?.ok);
  } catch {
    return false;
  }
}

export async function tryOpenDesktopSystemSettingsRoute(route: string): Promise<boolean> {
  const pane = parseSystemSettingsRoutePane(route);
  if (!pane) return false;
  return openDesktopSystemSettingsPane(pane);
}
