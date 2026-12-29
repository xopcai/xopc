/**
 * Streaming gzip compression for rotated log files.
 * Kept as a leaf module so both `streams.ts` and `rotation.ts` can compress closed segments
 * without creating a circular dependency.
 */

import {
  createReadStream,
  createWriteStream,
  existsSync,
  renameSync,
  unlinkSync,
} from 'fs';
import { pipeline } from 'stream/promises';
import { createGzip } from 'zlib';

import { clearLogStoreCache } from './log-store.js';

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
