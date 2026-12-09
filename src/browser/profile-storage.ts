import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { resolveStateDir } from '../config/paths.js';
import type { Config } from '../config/schema.js';
import { writeTextAtomic } from '../infra/write-file-atomic.js';

export const defaultBrowserProfilePath = () => join(resolveStateDir(), 'runtime', 'browser-profile', 'storage-state.json');

export function resolveBrowserProfilePath(config: Config['browser'], explicitPath?: string): string | undefined {
  const mode = config.profile?.storage ?? 'existing';
  if (mode === 'temporary') return undefined;
  if (mode === 'existing' && explicitPath) return resolve(explicitPath);
  const name = (process.env.XOPC_BROWSER_PROFILE ?? config.profile?.name ?? 'ephemeral').trim();
  if (name === 'ephemeral' || !/^[a-z0-9][a-z0-9._-]{0,47}$/i.test(name)) return undefined;
  return resolve(config.profile?.dir?.trim() || join(resolveStateDir(), 'browser-profiles'), `${name}.storage-state.json`);
}

const profileUsers = new Map<string, number>();
const clearingProfiles = new Set<string>();

export class BrowserProfileBusy extends Error {}

export function useBrowserProfile(path: string): () => void {
  if (clearingProfiles.has(path)) throw new BrowserProfileBusy('The browser profile is being cleared. Retry after it completes.');
  profileUsers.set(path, (profileUsers.get(path) ?? 0) + 1);
  return () => {
    const remaining = (profileUsers.get(path) ?? 1) - 1;
    if (remaining > 0) profileUsers.set(path, remaining);
    else profileUsers.delete(path);
  };
}

export function parseProfileOrigin(input: string): URL | undefined {
  const url = URL.parse(input);
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.pathname !== '/' || url.search || url.hash || url.username || url.password) return undefined;
  return url;
}

export async function clearBrowserProfileSite(path: string, site: URL): Promise<{ cookies: number; origins: number }> {
  if (profileUsers.has(path) || clearingProfiles.has(path)) {
    throw new BrowserProfileBusy('Stop tasks using this browser profile before clearing a site.');
  }
  clearingProfiles.add(path);
  try {
    const saved = await readFile(path, 'utf-8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!saved) return { cookies: 0, origins: 0 };
    const profile = JSON.parse(saved) as { cookies: Array<{ domain: string }>; origins: Array<{ origin: string }> };
    const cookies = profile.cookies.filter(cookie => {
      const domain = cookie.domain.toLowerCase();
      return domain !== site.hostname && !(domain.startsWith('.') && (site.hostname === domain.slice(1) || site.hostname.endsWith(domain)));
    });
    const origins = profile.origins.filter(entry => entry.origin !== site.origin);
    const removed = { cookies: profile.cookies.length - cookies.length, origins: profile.origins.length - origins.length };
    if (removed.cookies || removed.origins) await writeTextAtomic(path, JSON.stringify({ ...profile, cookies, origins }), { ensureDirMode: 0o700 });
    return removed;
  } finally {
    clearingProfiles.delete(path);
  }
}
