const EXTENSION_NAV_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const EXTENSION_NAV_UNSAFE_RE = /[\u0000-\u001F\u007F\\]/;
const EXTENSION_NAV_ENCODED_TRAVERSAL_RE = /%2e|%2f|%5c/i;

export function validateExtensionNavigationPath(extensionId: string, rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) return '';
  if (
    EXTENSION_NAV_SCHEME_RE.test(trimmed) ||
    EXTENSION_NAV_UNSAFE_RE.test(trimmed) ||
    trimmed.startsWith('//') ||
    trimmed.includes('..')
  ) {
    return null;
  }
  const normalized = trimmed.startsWith('/') ? trimmed : '/' + trimmed;
  const queryIndex = normalized.indexOf('?');
  const hashIndex = normalized.indexOf('#');
  let cutIndex = normalized.length;
  if (queryIndex >= 0 && queryIndex < cutIndex) cutIndex = queryIndex;
  if (hashIndex >= 0 && hashIndex < cutIndex) cutIndex = hashIndex;
  const pathname = normalized.slice(0, cutIndex);
  if (EXTENSION_NAV_ENCODED_TRAVERSAL_RE.test(pathname)) return null;
  const encoded = encodeURIComponent(extensionId);
  const allowedPrefixes: string[] = [
    '/chat',
    '/notes',
    '/tasks',
    '/projects',
    '/extensions/' + extensionId,
    '/extensions/' + encoded,
    '/apps/' + extensionId,
    '/apps/' + encoded,
  ];
  for (let i = 0; i < allowedPrefixes.length; i++) {
    const prefix = allowedPrefixes[i];
    if (pathname === prefix || pathname.startsWith(prefix + '/')) {
      return normalized;
    }
  }
  return null;
}

interface SpaceBusinessArrivalEntry {
  accountScope: string;
  extensionId: string;
  recordId: string;
  expiresAtMs: number;
}

export class XopcSpaceBusinessArrivalStore {
  private current: SpaceBusinessArrivalEntry | null = null;

  record(accountScope: string, extensionId: string, recordId: string, nowMs: number = Date.now()): void {
    this.current = {
      accountScope,
      extensionId,
      recordId,
      expiresAtMs: nowMs + 60000,
    };
  }

  consume(accountScope: string, extensionId: string, nowMs: number = Date.now()): string | null {
    const entry = this.current;
    if (!entry) return null;
    if (entry.expiresAtMs < nowMs) {
      this.current = null;
      return null;
    }
    if (entry.accountScope !== accountScope || entry.extensionId !== extensionId) {
      return null;
    }
    this.current = null;
    return entry.recordId;
  }

  clear(): void {
    this.current = null;
  }
}

export const spaceBusinessArrivalStore = new XopcSpaceBusinessArrivalStore();
