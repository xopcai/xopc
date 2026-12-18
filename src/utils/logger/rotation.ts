/**
 * Log Rotation
 * Automatic log rotation based on size and retention policy
 */

import { readdirSync, statSync, unlinkSync, readFileSync } from 'fs';
import { writeFile } from 'fs/promises';
import { join } from 'path';
import { gzip } from 'zlib';
import { promisify } from 'util';
import type { RotationResult } from './types.js';
import { config, getLogDir } from './config.js';

const compressAsync = promisify(gzip);

/**
 * Get compressed log path
 */
function getCompressedLogPath(originalPath: string): string {
  return `${originalPath}.gz`;
}

/**
 * Rotate logs if they exceed max size
 */
export async function rotateLogs(options: { dryRun?: boolean; logDir?: string } = {}): Promise<RotationResult> {
  const dryRun = options.dryRun === true;
  const logDir = options.logDir ?? getLogDir();
  const result: RotationResult = {
    rotated: 0,
    deleted: 0,
    compressed: 0,
    errors: [],
    ...(dryRun ? { dryRun: true, candidates: [] } : {}),
  };

  try {
    const files = readdirSync(logDir);
    const maxSizeBytes = config.maxFileSizeMB * 1024 * 1024;

    for (const file of files) {
      if (!file.endsWith('.log') || file.endsWith('.gz')) continue;

      const filePath = join(logDir, file);
      let stats;
      try {
        stats = statSync(filePath);
      } catch {
        // File may have been concurrently rotated or deleted.
        continue;
      }
      if (!stats.isFile()) continue;

      if (stats.size >= maxSizeBytes) {
        if (dryRun) {
          result.candidates?.push(file);
          continue;
        }
        const compressedPath = getCompressedLogPath(filePath);
        
        try {
          const content = readFileSync(filePath);
          const compressed = await compressAsync(content);
          await writeFile(compressedPath, compressed);
          unlinkSync(filePath);
          result.compressed++;
          result.rotated++;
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
 * Clean old logs based on retention policy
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

    const files = readdirSync(logDir);

    for (const file of files) {
      if (!file.endsWith('.log') && !file.endsWith('.log.gz')) continue;

      const filePath = join(logDir, file);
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
  } catch (err) {
    result.errors.push(`Cleanup failed: ${err}`);
  }

  return result;
}
