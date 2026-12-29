import type { Page } from 'playwright-core';
import { redactBrowserUrl } from '@xopcai/browser-control-contract';

export const PASSWORD_BULLET_MASK = '\u2022'.repeat(8);

export interface CapturedBrowserDialog {
  type: string;
  message: string;
  action: 'dismissed' | 'accepted';
  timestamp: number;
}

export interface ActionDeltaBaseline {
  url: string;
  tabCount: number;
  networkLogLen: number;
  dialogCount: number;
  consoleErrorCount?: number;
  downloadCount?: number;
  fileChooserCount?: number;
}

export interface FailedRequestSummary {
  method: string;
  url: string;
  status?: number;
}

export interface BrowserAuthNotice {
  kind: 'http-auth-error' | 'not-found-sign-in-prompt';
  httpStatus: number;
}

export interface BrowserBlockedPrintNotice {
  origin: string;
  count: number;
}

export interface BrowserPasskeyRequestNotice {
  origin: string;
  kind: 'get' | 'create';
}

export interface BrowserActionDelta {
  urlChanged?: { from: string; to: string };
  tabCountChanged?: { from: number; to: number };
  httpStatus?: number;
  authNotice?: BrowserAuthNotice;
  blockedPrint?: BrowserBlockedPrintNotice;
  blockedFileChooser?: number;
  passkeyRequest?: BrowserPasskeyRequestNotice;
  failedRequests: FailedRequestSummary[];
  dialogs: CapturedBrowserDialog[];
  consoleErrors?: string[];
  downloads?: string[];
  availablePlaybooks?: string[];
}

const IGNORED_DELTA_RESOURCE_TYPES = new Set(['image', 'font', 'media', 'stylesheet', 'other']);
const ARIA_BULLET_VALUE_RE = /(:\s+)(["']?)([\u2022\u25CF\u25E6\u25A0]+)\2(?=[ \t]*(?:$|\[))/gm;

/**
 * Normalize variable-length bullet masks (e.g. Blink's `•` password mask) inside
 * Playwright ARIA snapshots to a fixed 8-bullet string so password length cannot leak.
 */
export function maskPasswordBulletsInAriaSnapshot(snapshot: string): string {
  if (!snapshot) return snapshot;
  return snapshot.replace(ARIA_BULLET_VALUE_RE, (_m, sep: string, quote: string) => `${sep}${quote}${PASSWORD_BULLET_MASK}${quote}`);
}

/**
 * Idempotent init script injected into browser contexts to:
 * 1. Suppress `window.print()` so OS native print dialogs never block or steal focus.
 * 2. Track pending WebAuthn/Passkey (`navigator.credentials.get/create` with `publicKey`)
 *    requests so the agent immediately knows the page is waiting for biometric/security-key auth.
 */
export const BROWSER_RUNTIME_GUARD_INIT_SCRIPT = `(() => {
  const INSTALLED_KEY = Symbol.for('__xopc_runtime_guard_v1__');
  const STATE_KEY = Symbol.for('__xopc_runtime_guard_state__');
  const g = globalThis;
  if (g[INSTALLED_KEY]) return;
  g[INSTALLED_KEY] = true;

  const state = {
    blockedPrintCount: 0,
    blockedPrintOrigin: '',
    pendingPasskeyCount: 0,
    pendingPasskeyKind: '',
    pendingPasskeyOrigin: '',
  };
  g[STATE_KEY] = state;

  try {
    if (typeof g.print === 'function') {
      g.print = function xopcBlockedPrint() {
        state.blockedPrintCount += 1;
        state.blockedPrintOrigin = String(g.location && g.location.origin ? g.location.origin : '');
      };
    }
  } catch {}

  try {
    const creds = g.navigator && g.navigator.credentials;
    if (creds) {
      const wrapCredentialMethod = (kind) => {
        const orig = creds[kind];
        if (typeof orig !== 'function') return;
        creds[kind] = function xopcTrackedCredentialCall(options) {
          const isPasskey = Boolean(options && typeof options === 'object' && 'publicKey' in options && options.publicKey);
          if (!isPasskey) return orig.apply(this, arguments);
          state.pendingPasskeyCount += 1;
          state.pendingPasskeyKind = kind;
          state.pendingPasskeyOrigin = String(g.location && g.location.origin ? g.location.origin : '');
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            state.pendingPasskeyCount = Math.max(0, state.pendingPasskeyCount - 1);
            if (state.pendingPasskeyCount === 0) {
              state.pendingPasskeyKind = '';
              state.pendingPasskeyOrigin = '';
            }
          };
          try {
            const res = orig.apply(this, arguments);
            if (res && typeof res.then === 'function') {
              res.then(finish, finish);
            } else {
              finish();
            }
            return res;
          } catch (err) {
            finish();
            throw err;
          }
        };
      };
      wrapCredentialMethod('get');
      wrapCredentialMethod('create');
    }
  } catch {}
})();`;

/** Read and drain suppressed print counts + active pending Passkey state from the page. */
export async function readPageRuntimeGuardState(page: Page): Promise<{
  blockedPrint?: BrowserBlockedPrintNotice;
  passkeyRequest?: BrowserPasskeyRequestNotice;
}> {
  try {
    return await page.evaluate(() => {
      const g = globalThis as unknown as Record<PropertyKey, unknown> & { location?: { origin?: string } };
      const state = g[Symbol.for('__xopc_runtime_guard_state__')] as {
        blockedPrintCount: number;
        blockedPrintOrigin: string;
        pendingPasskeyCount: number;
        pendingPasskeyKind: string;
        pendingPasskeyOrigin: string;
      } | undefined;
      if (!state) return {};
      const out: {
        blockedPrint?: { origin: string; count: number };
        passkeyRequest?: { origin: string; kind: 'get' | 'create' };
      } = {};
      if (state.blockedPrintCount > 0) {
        out.blockedPrint = {
          origin: state.blockedPrintOrigin || String(g.location?.origin ?? ''),
          count: state.blockedPrintCount,
        };
        state.blockedPrintCount = 0;
      }
      if (state.pendingPasskeyCount > 0 && (state.pendingPasskeyKind === 'get' || state.pendingPasskeyKind === 'create')) {
        out.passkeyRequest = {
          origin: state.pendingPasskeyOrigin || String(g.location?.origin ?? ''),
          kind: state.pendingPasskeyKind,
        };
      }
      return out;
    });
  } catch {
    return {};
  }
}

export function computeBrowserActionDelta(params: {
  baseline: ActionDeltaBaseline;
  finalUrl: string;
  finalTabCount: number;
  mainDocHttpStatus?: number;
  recentNetworkEntries: ReadonlyArray<{
    url: string;
    method: string;
    status?: number;
    resourceType: string;
    failed?: boolean;
  }>;
  recentDialogs: readonly CapturedBrowserDialog[];
  recentConsoleErrors?: readonly string[];
  recentDownloads?: readonly string[];
  blockedFileChooserCount?: number;
}): BrowserActionDelta {
  const fromUrl = redactBrowserUrl(params.baseline.url);
  const toUrl = redactBrowserUrl(params.finalUrl);
  const urlChanged = fromUrl !== toUrl ? { from: fromUrl, to: toUrl } : undefined;
  const tabCountChanged = params.baseline.tabCount !== params.finalTabCount
    ? { from: params.baseline.tabCount, to: params.finalTabCount }
    : undefined;

  const failedRequests: FailedRequestSummary[] = [];
  for (const entry of params.recentNetworkEntries) {
    if (!entry.failed) continue;
    if (IGNORED_DELTA_RESOURCE_TYPES.has(entry.resourceType)) continue;
    failedRequests.push({
      method: entry.method,
      url: entry.url,
      ...(entry.status !== undefined ? { status: entry.status } : {}),
    });
    if (failedRequests.length >= 3) break;
  }

  const httpStatus = typeof params.mainDocHttpStatus === 'number' && params.mainDocHttpStatus >= 400
    ? params.mainDocHttpStatus
    : undefined;
  const authNotice: BrowserAuthNotice | undefined = (httpStatus === 401 || httpStatus === 403)
    ? { kind: 'http-auth-error', httpStatus }
    : undefined;

  const consoleErrors: string[] = [];
  if (params.recentConsoleErrors) {
    for (const err of params.recentConsoleErrors) {
      const cleaned = err.replace(/\s+/g, ' ').trim().slice(0, 140);
      if (cleaned && !consoleErrors.includes(cleaned)) {
        consoleErrors.push(cleaned);
        if (consoleErrors.length >= 3) break;
      }
    }
  }

  const downloads = params.recentDownloads?.filter(Boolean).slice(-3) ?? [];
  const blockedFileChooser = typeof params.blockedFileChooserCount === 'number' && params.blockedFileChooserCount > 0
    ? params.blockedFileChooserCount
    : undefined;

  return {
    ...(urlChanged ? { urlChanged } : {}),
    ...(tabCountChanged ? { tabCountChanged } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(authNotice ? { authNotice } : {}),
    ...(blockedFileChooser !== undefined ? { blockedFileChooser } : {}),
    failedRequests,
    dialogs: params.recentDialogs.slice(-3),
    ...(consoleErrors.length > 0 ? { consoleErrors } : {}),
    ...(downloads.length > 0 ? { downloads } : {}),
  };
}

/**
 * Bounded DOM probe executed ONLY on HTTP 404 pages to detect private resources
 * disguised as 404 with a visible sign-in prompt (e.g. private GitHub/Linear/Jira links).
 */
export async function probe404SignInPrompt(page: Page): Promise<boolean> {
  try {
    return await page.evaluate(() => {
      type AnyEl = {
        tagName?: string;
        disabled?: boolean;
        readOnly?: boolean;
        value?: string;
        textContent?: string | null;
        getAttribute?: (name: string) => string | null;
        getBoundingClientRect?: () => { width: number; height: number };
        checkVisibility?: (opts?: { opacityProperty?: boolean; visibilityProperty?: boolean }) => boolean;
      };
      const g = globalThis as unknown as {
        document?: { querySelectorAll?: (s: string) => ArrayLike<AnyEl> };
        location?: { href?: string };
        getComputedStyle?: (el: AnyEl) => { display?: string; visibility?: string; opacity?: string };
      };
      const doc = g.document;
      if (!doc?.querySelectorAll) return false;

      const MAX_SCAN = 250;
      const SIGN_IN_SEGMENTS = new Set(['login', 'signin', 'sign-in', 'log-in', 'auth', 'sso', 'oauth', 'oauth2', 'passport']);
      const NON_SIGN_IN_PREFIXES = new Set(['docs', 'help', 'blog', 'support', 'pricing', 'about', 'legal']);
      const SIGN_IN_TEXT = /^(sign[\s-]?in|log[\s-]?in|登录|立即登录|账号登录)(\s+(with\s+\S+|to\s+\S+|here|now|again))?$/i;

      const isVisible = (el: AnyEl): boolean => {
        if (el.disabled || el.getAttribute?.('aria-hidden') === 'true') return false;
        if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
          return false;
        }
        const rect = el.getBoundingClientRect?.();
        if (!rect || rect.width < 2 || rect.height < 2) return false;
        const style = g.getComputedStyle?.(el);
        return !style || (style.visibility !== 'hidden' && style.display !== 'none' && (style.opacity === '' || Number(style.opacity) > 0.05));
      };

      const isSignInHref = (raw: string | null | undefined): boolean => {
        if (!raw) return false;
        try {
          const url = new URL(raw, g.location?.href ?? 'http://localhost');
          if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
          const segs = url.pathname.toLowerCase().split('/').filter(Boolean).map((s) => s.replace(/\.(php|html?|aspx?|jsp|do)$/, ''));
          if (segs.length === 0 || NON_SIGN_IN_PREFIXES.has(segs[0]!)) return false;
          const head = segs.slice(0, 2);
          if (head.some((s) => SIGN_IN_SEGMENTS.has(s))) return true;
          const last = head[head.length - 1];
          return (head.length === 1 && last === 'session')
            || (last === 'new' && (head[head.length - 2] === 'session' || head[head.length - 2] === 'sessions'));
        } catch {
          return false;
        }
      };

      const inputs = doc.querySelectorAll('input');
      for (let i = 0; i < inputs.length && i < MAX_SCAN; i += 1) {
        const input = inputs[i]!;
        if (input.readOnly) continue;
        const type = (input.getAttribute?.('type') || 'text').toLowerCase();
        const ac = (input.getAttribute?.('autocomplete') || '').toLowerCase();
        if (ac.includes('new-password')) continue;
        if ((type === 'password' || ac.includes('current-password') || ac.includes('username') || ac.includes('webauthn')) && isVisible(input)) {
          return true;
        }
      }

      const forms = doc.querySelectorAll('form[action]');
      for (let i = 0; i < forms.length && i < MAX_SCAN; i += 1) {
        const form = forms[i]!;
        if (isSignInHref(form.getAttribute?.('action')) && isVisible(form)) return true;
      }

      const controls = doc.querySelectorAll('a[href], button, input[type="submit"], input[type="button"], [role="button"], [role="link"]');
      for (let i = 0; i < controls.length && i < MAX_SCAN; i += 1) {
        const el = controls[i]!;
        if ((el.tagName ?? '').toUpperCase() === 'A' && isSignInHref(el.getAttribute?.('href')) && isVisible(el)) {
          return true;
        }
        const primary = (((el.tagName ?? '').toUpperCase() === 'INPUT' ? el.value : el.textContent) || '').trim();
        const label = (primary || el.getAttribute?.('aria-label') || '').replace(/\s+/g, ' ').trim();
        if (label.length > 0 && label.length <= 40 && SIGN_IN_TEXT.test(label) && isVisible(el)) {
          return true;
        }
      }

      return false;
    });
  } catch {
    return false;
  }
}

/** Format a compact `[Delta: ...]` line for `factsHeader`, or `undefined` when nothing notable changed. */
export function formatBrowserActionDeltaLine(delta: BrowserActionDelta): string | undefined {
  const parts: string[] = [];
  if (delta.urlChanged) {
    parts.push(`Navigated: ${delta.urlChanged.from} -> ${delta.urlChanged.to}`);
  }
  if (delta.httpStatus !== undefined) {
    parts.push(`HTTP ${delta.httpStatus}`);
  }
  if (delta.authNotice) {
    if (delta.authNotice.kind === 'not-found-sign-in-prompt') {
      parts.push('AuthNotice: 404 shows sign-in prompt (private resource may require sign-in before assuming missing)');
    } else {
      parts.push(`AuthNotice: HTTP ${delta.authNotice.httpStatus} auth/permission error (verify sign-in state)`);
    }
  }
  if (delta.tabCountChanged) {
    parts.push(`Tabs: ${delta.tabCountChanged.from} -> ${delta.tabCountChanged.to}`);
  }
  if (delta.dialogs.length > 0) {
    parts.push(`Dialogs: ${delta.dialogs.map((d) => `${d.type}(${JSON.stringify(d.message.slice(0, 80))})`).join(', ')}`);
  }
  if (delta.blockedFileChooser && delta.blockedFileChooser > 0) {
    parts.push('BlockedFileChooser: suppressed OS file picker (use locator/ref.setInputFiles on the file input or upload button)');
  }
  if (delta.blockedPrint) {
    parts.push(`BlockedPrint: suppressed window.print() (${delta.blockedPrint.count}x; use PDF export instead)`);
  }
  if (delta.passkeyRequest) {
    parts.push(`Passkey: pending WebAuthn ${delta.passkeyRequest.kind} prompt on ${delta.passkeyRequest.origin} (ask user to complete via user.takeover)`);
  }
  if (delta.downloads && delta.downloads.length > 0) {
    parts.push(`Downloads: ${delta.downloads.join(', ')}`);
  }
  if (delta.failedRequests.length > 0) {
    parts.push(`Failed requests: ${delta.failedRequests.map((r) => `${r.method} ${r.url}${r.status ? ` (${r.status})` : ' (failed)'}`).join(', ')}`);
  }
  if (delta.consoleErrors && delta.consoleErrors.length > 0) {
    parts.push(`Console errors: ${delta.consoleErrors.map((e) => JSON.stringify(e)).join(', ')}`);
  }
  if (delta.availablePlaybooks && delta.availablePlaybooks.length > 0) {
    parts.push(`Playbooks: ${delta.availablePlaybooks.join(', ')}`);
  }
  if (parts.length === 0) return undefined;
  return `[Delta: ${parts.join(' | ')}]`;
}
