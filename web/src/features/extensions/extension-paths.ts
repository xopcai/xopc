import type { PageContribution } from './types';

/** Router path for an extension page (matches `ExtensionPage` URL resolution). */
export function extensionPagePath(extensionId: string, page: PageContribution): string {
  const isPersonalApp = extensionId.startsWith('local-');
  const short = page.id.startsWith(`${extensionId}.`)
    ? page.id.slice(extensionId.length + 1)
    : page.id;
  if (isPersonalApp) {
    if (page.path.startsWith('/apps/run/')) {
      return page.path;
    }
    return `/apps/run/${encodeURIComponent(extensionId)}/${encodeURIComponent(short)}`;
  }
  if (page.path.startsWith('/extensions/')) {
    return page.path;
  }
  return `/extensions/${extensionId}/${short}`;
}
