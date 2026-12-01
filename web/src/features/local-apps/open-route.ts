import type { LocalApp } from './api';

export function localAppOpenRoute(
  app: Pick<LocalApp, 'id' | 'extensionId' | 'installationState' | 'enabled' | 'status'>,
): string {
  if (app.installationState === 'installed' && app.enabled && app.status === 'installed') {
    return `/apps/run/${encodeURIComponent(app.extensionId)}`;
  }
  return `/apps/${encodeURIComponent(app.id)}`;
}
