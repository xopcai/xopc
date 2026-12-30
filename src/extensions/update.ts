/**
 * Post-update extension sync — refresh lockfile-managed npm extensions.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import semver from 'semver';

import type { Config } from '../config/schema.js';
import { resolveBundledExtensionsDir, resolveExtensionsDir } from '../config/paths.js';
import type { UpdateChannel } from '../infra/update-channels.js';
import { createLogger } from '../utils/logger.js';
import type { InstallResult } from './install.js';
import {
  commitStagedExtensionInstall,
  finalizeStagedExtensionInstall,
  rollbackStagedExtensionInstall,
  stageExtensionNpm,
  type StagedExtensionInstall,
} from './install-transaction.js';
import {
  computeExtensionDirectoryIntegrity,
  getExtensionLockfileManager,
  type ExtensionLockEntry,
} from './lockfile.js';

const log = createLogger('ExtensionUpdate');

const MANIFEST = 'xopc.extension.json';

function readJsonObject(path: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(readFileSync(path, 'utf-8')) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : undefined;
  } catch {
    return undefined;
  }
}

function installedSnapshots(targetDir: string, extensionId: string): {
  manifest?: Record<string, unknown>;
  packageJson?: Record<string, unknown>;
} {
  const root = join(targetDir, extensionId);
  return {
    manifest: readJsonObject(join(root, MANIFEST)),
    packageJson: readJsonObject(join(root, 'package.json')),
  };
}

async function commitStagedWithLock(
  transaction: StagedExtensionInstall,
  lock: ReturnType<typeof getExtensionLockfileManager>,
  writeLock: () => Promise<void>,
): Promise<void> {
  const snapshot = await lock.load();
  let lockWriteStarted = false;
  try {
    commitStagedExtensionInstall(transaction, true);
    lockWriteStarted = true;
    await writeLock();
  } catch (error) {
    rollbackStagedExtensionInstall(transaction);
    if (lockWriteStarted) await lock.save(snapshot);
    throw error;
  }
  finalizeStagedExtensionInstall(transaction);
}

export type ExtensionUpdateLogger = {
  info?: (message: string) => void;
  warn?: (message: string) => void;
  error?: (message: string) => void;
};

export type ExtensionUpdateStatus = 'updated' | 'unchanged' | 'skipped' | 'error';

export type ExtensionUpdateTask = {
  extensionId: string;
  status: ExtensionUpdateStatus;
  message: string;
  currentVersion?: string;
  nextVersion?: string;
};

export type ExtensionChannelSyncSummary = {
  skippedBundled: string[];
  warnings: string[];
};

export type ExtensionPostUpdateResult = {
  status: 'ok' | 'error' | 'skipped';
  tasks: ExtensionUpdateTask[];
  channelSync?: ExtensionChannelSyncSummary;
};

function readInstalledExtensionVersion(targetDir: string, extensionId: string): string | undefined {
  const manifestPath = join(targetDir, extensionId, MANIFEST);
  if (!existsSync(manifestPath)) {
    return undefined;
  }
  try {
    const raw = JSON.parse(readFileSync(manifestPath, 'utf-8')) as { version?: string };
    const version = typeof raw.version === 'string' ? semver.valid(raw.version) : null;
    return version ?? undefined;
  } catch {
    return undefined;
  }
}

async function resolveNpmPackageForId(_extensionId: string): Promise<string | undefined> {
  return undefined;
}

async function upsertNpmExtensionLock(
  lock: ReturnType<typeof getExtensionLockfileManager>,
  targetDir: string,
  result: InstallResult,
  spec: string,
): Promise<void> {
  if (!result.extensionId) return;
  const resolved = spec;
  let ver = '0.0.0';
  try {
    const raw = readFileSync(join(targetDir, result.extensionId, MANIFEST), 'utf-8');
    const m = JSON.parse(raw) as { version?: string };
    const mv = typeof m.version === 'string' ? semver.valid(m.version) : null;
    if (mv) ver = mv;
  } catch {
    // keep registry / fallback version
  }
  await lock.upsert(result.extensionId, {
    name: result.extensionId,
    version: ver,
    resolved,
    source: 'npm',
    installedIntegrity: computeExtensionDirectoryIntegrity(join(targetDir, result.extensionId)),
    ...installedSnapshots(targetDir, result.extensionId),
  });
}

function listBundledExtensionIds(): Set<string> {
  const ids = new Set<string>();
  const bundledDir = resolveBundledExtensionsDir();
  if (!bundledDir || !existsSync(bundledDir)) {
    return ids;
  }
  for (const entry of readdirSync(bundledDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      ids.add(entry.name);
    }
  }
  return ids;
}

export async function syncExtensionsForUpdateChannel(params: {
  channel: UpdateChannel;
  config?: Config;
  logger?: ExtensionUpdateLogger;
}): Promise<{ skipIds: Set<string>; summary: ExtensionChannelSyncSummary }> {
  const logger = params.logger ?? {};
  const summary: ExtensionChannelSyncSummary = {
    skippedBundled: [],
    warnings: [],
  };
  const skipIds = new Set<string>();

  if (params.channel !== 'dev') {
    return { skipIds, summary };
  }

  const lock = getExtensionLockfileManager();
  const data = await lock.load();
  const bundledIds = listBundledExtensionIds();

  for (const extensionId of Object.keys(data.extensions)) {
    if (!bundledIds.has(extensionId)) {
      continue;
    }
    skipIds.add(extensionId);
    summary.skippedBundled.push(extensionId);
    logger.info?.(`Skipping "${extensionId}" on dev channel (bundled copy preferred).`);
  }

  return { skipIds, summary };
}

async function updateSingleExtension(params: {
  extensionId: string;
  entry: ExtensionLockEntry;
  targetDir: string;
  lock: ReturnType<typeof getExtensionLockfileManager>;
  timeoutMs?: number;
  logger?: ExtensionUpdateLogger;
}): Promise<ExtensionUpdateTask> {
  const { extensionId, entry, targetDir, lock, timeoutMs, logger } = params;
  const currentVersion = readInstalledExtensionVersion(targetDir, extensionId);

  if (entry.source !== 'npm') {
    return {
      extensionId,
      status: 'skipped',
      message: `Skipping "${extensionId}" (source: ${entry.source}).`,
    };
  }

  const spec = entry.resolved?.trim() || (await resolveNpmPackageForId(extensionId));
  if (!spec) {
    return {
      extensionId,
      status: 'skipped',
      message: `Skipping "${extensionId}" (could not resolve npm package).`,
    };
  }

  let transaction: StagedExtensionInstall;
  try {
    transaction = await stageExtensionNpm(spec, targetDir, timeoutMs);
    if (transaction.extensionId !== extensionId) {
      rollbackStagedExtensionInstall(transaction);
      throw new Error(`Expected extension ${extensionId}, received ${transaction.extensionId}`);
    }
    await commitStagedWithLock(transaction, lock, () => upsertNpmExtensionLock(
      lock,
      targetDir,
      { ok: true, extensionId: transaction.extensionId, targetDir: transaction.targetDir },
      spec,
    ));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger?.error?.(`Failed to update ${extensionId}: ${message}`);
    return {
      extensionId,
      status: 'error',
      message,
      currentVersion,
    };
  }

  const nextVersion =
    readInstalledExtensionVersion(targetDir, transaction.extensionId) ?? entry.version;
  const resolvedId = transaction.extensionId;
  const status =
    currentVersion && nextVersion && currentVersion === nextVersion ? 'unchanged' : 'updated';
  return {
    extensionId: resolvedId,
    status,
    currentVersion,
    nextVersion,
    message:
      status === 'unchanged'
        ? `${resolvedId} is up to date (${currentVersion}).`
        : `Updated ${resolvedId}: ${currentVersion ?? 'unknown'} -> ${nextVersion}.`,
  };
}

export async function updateNpmInstalledExtensions(params: {
  extensionIds?: string[];
  skipIds?: Set<string>;
  config?: Config;
  timeoutMs?: number;
  logger?: ExtensionUpdateLogger;
}): Promise<{ tasks: ExtensionUpdateTask[]; status: 'ok' | 'error' | 'skipped' }> {
  const logger = params.logger ?? {};
  const targetDir = resolveExtensionsDir();
  const lock = getExtensionLockfileManager();
  const data = await lock.load();

  const ids = params.extensionIds?.length
    ? params.extensionIds
    : Object.keys(data.extensions);

  if (ids.length === 0) {
    return { tasks: [], status: 'skipped' };
  }

  const tasks: ExtensionUpdateTask[] = [];
  let hasError = false;

  for (const extensionId of ids) {
    if (params.skipIds?.has(extensionId)) {
      tasks.push({
        extensionId,
        status: 'skipped',
        message: `Skipping "${extensionId}" (channel sync).`,
      });
      continue;
    }

    const entry = data.extensions[extensionId];
    if (!entry) {
      tasks.push({
        extensionId,
        status: 'skipped',
        message: `No lockfile entry for "${extensionId}".`,
      });
      continue;
    }

    const task = await updateSingleExtension({
      extensionId,
      entry,
      targetDir,
      lock,
      timeoutMs: params.timeoutMs,
      logger,
    });
    tasks.push(task);
    if (task.status === 'error') {
      hasError = true;
    } else if (task.status === 'updated') {
      log.info(
        { extensionId: task.extensionId, nextVersion: task.nextVersion },
        task.message,
      );
    }
  }

  return { tasks, status: hasError ? 'error' : 'ok' };
}

export async function runPostUpdateExtensionSync(params: {
  channel: UpdateChannel;
  config?: Config;
  timeoutMs?: number;
  logger?: ExtensionUpdateLogger;
}): Promise<ExtensionPostUpdateResult> {
  const logger = params.logger ?? {
    info: (message) => log.info(message),
    warn: (message) => log.warn(message),
    error: (message) => log.error(message),
  };

  const channelSyncResult = await syncExtensionsForUpdateChannel({
    channel: params.channel,
    config: params.config,
    logger,
  });

  const updateResult = await updateNpmInstalledExtensions({
    skipIds: channelSyncResult.skipIds,
    config: params.config,
    timeoutMs: params.timeoutMs,
    logger,
  });

  return {
    status: updateResult.status,
    tasks: updateResult.tasks,
    channelSync: channelSyncResult.summary,
  };
}
