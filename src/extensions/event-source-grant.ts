import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ZodObject } from 'zod';

import { registerBusinessEvent } from '../automations/events/event-catalog.js';
import { resolveExtensionsDir, resolveExtensionsLockPath } from '../config/paths.js';
import { computeExtensionDirectoryIntegrity, type ExtensionsLockfile } from './lockfile.js';

export interface SourceChange {
  nativeId: string;
  occurredAtMs?: number;
  version?: number;
  type?: string;
  resource: string;
  partition?: string;
  payload: Record<string, unknown>;
}

export interface EventSource {
  id: string;
  type: string;
  version: number;
  schema: ZodObject;
  snapshotOrderField?: string;
  resource?: string;
  aliases?: readonly string[];
  aliasesFor?: (resource: string) => readonly string[];
  canRead?: (resource: string) => boolean;
  watch?: (push: (item: SourceChange) => void, signal: AbortSignal) => void;
  read?: (cursor: string | undefined, signal: AbortSignal) => Promise<{ cursor: string; items: SourceChange[] }>;
}

/** Lightweight extension event-source registration into the unified automation event catalog. */
export function registerEventSource(extension: string, spec: EventSource, _hostGrant?: string): () => void {
  return registerBusinessEvent({
    type: spec.type,
    source: `extension:${extension}:${spec.id}`,
    schemaVersion: spec.version,
    payloadSchema: spec.schema,
    defaultTrust: 'connector',
    description: `Extension event source ${extension}:${spec.id}`,
    subjectKind: 'resource',
  });
}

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
