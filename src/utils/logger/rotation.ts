/**
 * Log Rotation & Retention Maintenance
 * Automatic streaming compression and retention cleanup without blocking the event loop
 * or unlinking active file descriptors.
 */

import {
  createReadStream,
  createWriteStream,
  existsSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'fs';
import { join, resolve } from 'path';
import { pipeline } from 'stream/promises';
import { createGzip } from 'zlib';
import type { RotationResult } from './types.js';
import { config, getLogDir } from './config.js';
import { clearLogStoreCache } from './log-store.js';
import { getActiveLogFilePaths, rotateActiveFileStreams } from './streams.js';

function getCompressedLogPath(originalPath: string): string {
  return `${originalPath}.gz`;
}

/**
 * Compress a single closed log file using streaming gzip + atomic rename,
 * then unlink the uncompressed source.
 */
export async function compressLogFile(filePath: string): Promise<boolean> {
  if (!existsSync(filePath) || filePath.endsWith('.gz')) return false;
  const compressedPath = getCompressedLogPath(filePath);
  const tmpPath = `${compressedPath}.${process.pid}.${Date.now()}.tmp`;

  try {
    await pipeline(
      createReadStream(filePath),
      createGzip({ level: 6 }),
      createWriteStream(tmpPath),
    );
    renameSync(tmpPath, compressedPath);
    unlinkSync(filePath);
    clearLogStoreCache();
    return true;
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
}

/**
 * Rotate logs if they exceed max size.
 * Uses streaming gzip and avoids unlinking files currently held open by this process.
 */
export async function rotateLogs(options: {
  dryRun?: boolean;
  logDir?: string;
  maxFileSizeMB?: number;
} = {}): Promise<RotationResult> {
  const dryRun = options.dryRun === true;
  const logDir = options.logDir ?? getLogDir();
  const maxSizeMB = options.maxFileSizeMB ?? config.maxFileSizeMB;
  const result: RotationResult = {
    rotated: 0,
    deleted: 0,
    compressed: 0,
    errors: [],
    ...(dryRun ? { dryRun: true, candidates: [] } : {}),
  };

  try {
    const isDefaultDir = resolve(logDir) === resolve(getLogDir());
    if (!dryRun && isDefaultDir) {
      await rotateActiveFileStreams();
    }

    const activePaths = isDefaultDir ? getActiveLogFilePaths() : new Set<string>();
    const files = readdirSync(logDir);
    const maxSizeBytes = maxSizeMB * 1024 * 1024;

    for (const file of files) {
      if (!file.endsWith('.log') || file.endsWith('.gz')) continue;

      const filePath = join(logDir, file);
      const resolvedPath = resolve(filePath);
      if (activePaths.has(resolvedPath)) continue;

      let stats;
      try {
        stats = statSync(filePath);
      } catch {
        // File may have been concurrently rotated or deleted.
        continue;
      }
      if (!stats.isFile()) continue;

      // Also compress previously rolled-over timestamped segments (e.g. app-2026-12-29.120000.log)
      const isRolledSegment = /\.\d{6}(?:-\d+)?\.log$/.test(file);
      if (stats.size >= maxSizeBytes || isRolledSegment) {
        if (dryRun) {
          result.candidates?.push(file);
          continue;
        }

        try {
          const ok = await compressLogFile(filePath);
          if (ok) {
            result.compressed++;
            result.rotated++;
          }
        } catch (err) {
          result.errors.push(`Failed to compress ${file}: ${err}`);
        }
      }
    }
  } catch (err) {
    result.errors.push(`Rotation failed: ${err}`);
  }

  return result;
}

/**
 * Clean old logs based on retention policy.
 * Never deletes log files currently held open by this process.
 */
export function cleanOldLogs(
  keepDays: number = config.retentionDays,
  options: { dryRun?: boolean; logDir?: string } = {},
): RotationResult {
  const dryRun = options.dryRun === true;
  const logDir = options.logDir ?? getLogDir();
  const result: RotationResult = {
    rotated: 0,
    deleted: 0,
    compressed: 0,
    errors: [],
    ...(dryRun ? { dryRun: true, candidates: [] } : {}),
  };

  if (!Number.isFinite(keepDays) || keepDays < 0) {
    result.errors.push(`Invalid keepDays: ${String(keepDays)} (must be a non-negative number)`);
    return result;
  }

  try {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - Math.trunc(keepDays));

    const isDefaultDir = resolve(logDir) === resolve(getLogDir());
    const activePaths = isDefaultDir ? getActiveLogFilePaths() : new Set<string>();
    const files = readdirSync(logDir);

    for (const file of files) {
      if (!file.endsWith('.log') && !file.endsWith('.log.gz')) continue;

      const filePath = join(logDir, file);
      if (activePaths.has(resolve(filePath))) continue;

      let stats;
      try {
        stats = statSync(filePath);
      } catch {
        continue;
      }
      if (!stats.isFile()) continue;

      if (new Date(stats.mtime) < cutoff) {
        if (dryRun) {
          result.candidates?.push(file);
          continue;
        }
        try {
          unlinkSync(filePath);
          result.deleted++;
        } catch (err) {
          result.errors.push(`Failed to delete ${file}: ${err}`);
        }
      }
    }

    if (!dryRun && result.deleted > 0) {
      clearLogStoreCache();
    }
  } catch (err) {
    result.errors.push(`Cleanup failed: ${err}`);
  }

  return result;
}

let maintenanceInFlight: Promise<{ rotation: RotationResult; cleanup: RotationResult }> | null = null;

/**
 * Run automatic background log maintenance (rotate/compress oversized or rolled segments
 * and clean expired logs). Concurrent calls coalesce onto the active run.
 */
export async function runLogMaintenance(options?: {
  logDir?: string;
  keepDays?: number;
  maxFileSizeMB?: number;
}): Promise<{ rotation: RotationResult; cleanup: RotationResult }> {
  if (maintenanceInFlight && !options?.logDir) {
    return maintenanceInFlight;
  }

  const run = (async () => {
    const rotation = await rotateLogs({
      logDir: options?.logDir,
      maxFileSizeMB: options?.maxFileSizeMB,
    });
    const cleanup = cleanOldLogs(options?.keepDays ?? config.retentionDays, {
      logDir: options?.logDir,
    });
    return { rotation, cleanup };
  })();

  if (!options?.logDir) {
    maintenanceInFlight = run.finally(() => {
      if (maintenanceInFlight === run) {
        maintenanceInFlight = null;
      }
    });
    return maintenanceInFlight;
  }

  return run;
}
