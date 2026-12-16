import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { resolveExtensionsDir, resolveExtensionsLockPath } from '../config/paths.js';
import type { EventSource } from '../event-center/registry.js';
import { computeExtensionDirectoryIntegrity, type ExtensionsLockfile } from './lockfile.js';

/** Only the same verified installation and configuration can resume persisted subscriptions. */
export function verifiedEventSourceGrant(
  id: string,
  dir: string,
  config: Record<string, unknown>,
  source: EventSource,
) {
  if (resolve(dir) !== resolve(resolveExtensionsDir(), id)) return;
  try {
    const lock: ExtensionsLockfile = JSON.parse(readFileSync(resolveExtensionsLockPath(), 'utf8'));
    const entry = lock.extensions[id];
    if (
      !entry?.installedAt ||
      !entry.installedIntegrity ||
      computeExtensionDirectoryIntegrity(dir) !== entry.installedIntegrity
    )
      return;
    return createHash('sha256')
      .update(
        JSON.stringify([
          id,
          entry.installedAt,
          entry.installedIntegrity,
          config,
          source.id,
          source.type,
          source.version,
          source.resource,
          source.aliases,
          source.snapshotOrderField,
        ]),
      )
      .digest('hex');
  } catch {
    // Unverifiable installations receive a fresh, non-transferable grant.
    return;
  }
}
