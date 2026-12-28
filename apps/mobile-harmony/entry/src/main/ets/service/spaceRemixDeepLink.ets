export function parseSpaceRemixDeepLinkUrl(uri: string): string | undefined {
  const trimmed = uri.trim();
  if (!trimmed.toLowerCase().startsWith('xopc://spaces/import')) return undefined;
  const queryStart = trimmed.indexOf('?');
  if (queryStart < 0) return '';
  const query = trimmed.slice(queryStart + 1);
  for (const pair of query.split('&')) {
    const eq = pair.indexOf('=');
    const key = eq >= 0 ? pair.slice(0, eq) : pair;
    if (key !== 'url' && key !== 'blueprintUrl') continue;
    const rawValue = eq >= 0 ? pair.slice(eq + 1) : '';
    try {
      return decodeURIComponent(rawValue.replace(/\+/g, ' ')).trim();
    } catch (_error) {
      return rawValue.trim();
    }
  }
  return '';
}

class XopcSpaceRemixDeepLinkInbox {
  private pendingUrl?: string;
  onImportUrl?: (url: string) => void;

  deliver(uri: string): boolean {
    const parsed = parseSpaceRemixDeepLinkUrl(uri);
    if (parsed === undefined) return false;
    this.pendingUrl = parsed;
    this.consume();
    return true;
  }

  consume(): void {
    if (this.pendingUrl === undefined || !this.onImportUrl) return;
    const url = this.pendingUrl;
    this.pendingUrl = undefined;
    this.onImportUrl(url);
  }
}

export const spaceRemixDeepLinkInbox: XopcSpaceRemixDeepLinkInbox = new XopcSpaceRemixDeepLinkInbox();
