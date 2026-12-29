import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join, parse as parsePath } from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  deleteS3MediaObject,
  getS3MediaObject,
  putS3MediaObject,
  resolveS3MediaStorageConfig,
} from './blob-storage.js';
import { getMediaBucketDir, getMediaDir, isPathInside } from './paths.js';
import { buildMediaUri } from './uri.js';
import type { MediaBucket, SavedMedia } from './types.js';

/** Default per-file cap for inbound staging (5 MiB). */
export const MEDIA_MAX_BYTES = 5 * 1024 * 1024;
export const MEDIA_ARTIFACT_MAX_BYTES = 50 * 1024 * 1024;

const MEDIA_DIR_MODE = 0o700;
const MEDIA_FILE_MODE = 0o644;

function formatMediaSize(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  const formattedMiB = Number.isInteger(mib) ? String(mib) : mib.toFixed(2);
  return `${formattedMiB} MiB (${bytes} bytes)`;
}

function mediaReadLimitError(id: string, actualBytes: number, maxBytes: number): Error {
  return Object.assign(new Error(
    `Media ${JSON.stringify(id)} exceeds read limit: ${formatMediaSize(actualBytes)}, limit ${formatMediaSize(maxBytes)}`,
  ), { code: 'MEDIA_READ_LIMIT', size: actualBytes, maxBytes });
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.svgz': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.zip': 'application/zip',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.json': 'application/json',
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
};

function sanitizeFilename(name: string): string {
  const base = name.replace(/[/\\?%*:|"<>]/g, '_').trim() || 'file';
  return base.slice(0, 60);
}

function extFromMime(mimeType: string | undefined, fallbackName?: string): string {
  if (mimeType) {
    const m = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
    if (m === 'image/jpeg') return '.jpg';
    if (m === 'image/png') return '.png';
    if (m === 'image/webp') return '.webp';
    if (m === 'image/gif') return '.gif';
    if (m === 'image/svg+xml') return '.svg';
    if (m === 'application/pdf') return '.pdf';
    if (m === 'audio/ogg') return '.ogg';
    if (m === 'audio/mpeg') return '.mp3';
    if (m === 'audio/wav') return '.wav';
    if (m === 'audio/webm') return '.webm';
    if (m === 'audio/mp4') return '.m4a';
    if (m === 'audio/aac') return '.aac';
    if (m === 'audio/flac') return '.flac';
    if (m === 'video/mp4') return '.mp4';
    if (m === 'video/quicktime') return '.mov';
    if (m === 'video/x-matroska') return '.mkv';
    if (m === 'text/plain') return '.txt';
    if (m === 'text/markdown') return '.md';
    if (m === 'text/html') return '.html';
  }
  const fromName = fallbackName ? extname(fallbackName).toLowerCase() : '';
  if (fromName && fromName.length <= 10) return fromName;
  return '.bin';
}

function buildSavedMediaId(opts: {
  baseId: string;
  ext: string;
  originalFilename?: string;
}): string {
  const ext = opts.ext.startsWith('.') ? opts.ext : `.${opts.ext}`;
  if (opts.originalFilename) {
    const stem = sanitizeFilename(parsePath(opts.originalFilename).name);
    if (stem) {
      return `${stem}---${opts.baseId}${ext}`;
    }
  }
  return `${opts.baseId}${ext}`;
}

function assertSafeMediaId(id: string, caller: string): void {
  if (!id || id.includes('/') || id.includes('\\') || id.includes('\0') || id === '..') {
    throw new Error(`${caller}: unsafe media id: ${JSON.stringify(id)}`);
  }
}

function assertSafeBucket(bucket: string): asserts bucket is MediaBucket {
  if (bucket !== 'inbound' && bucket !== 'tts' && bucket !== 'outbound') {
    throw new Error(`Unsupported media bucket: ${JSON.stringify(bucket)}`);
  }
}

export async function ensureMediaDir(): Promise<string> {
  const root = getMediaDir();
  await mkdir(root, { recursive: true, mode: MEDIA_DIR_MODE });
  return root;
}

export async function saveMediaBuffer(
  buffer: Buffer,
  opts?: {
    contentType?: string;
    bucket?: MediaBucket;
    maxBytes?: number;
    originalFilename?: string;
  },
): Promise<SavedMedia> {
  const bucket = opts?.bucket ?? 'inbound';
  const maxBytes = opts?.maxBytes ?? MEDIA_MAX_BYTES;
  if (buffer.byteLength > maxBytes) {
    throw new Error(`Media exceeds ${Math.floor(maxBytes / (1024 * 1024))}MB limit`);
  }

  const dir = getMediaBucketDir(bucket);
  const baseId = randomUUID();
  const ext = extFromMime(opts?.contentType, opts?.originalFilename);
  const id = buildSavedMediaId({ baseId, ext, originalFilename: opts?.originalFilename });
  assertSafeMediaId(id, 'saveMediaBuffer');

  const absPath = join(dir, id);
  if (!isPathInside(dir, absPath)) {
    throw new Error('Media path escapes bucket directory');
  }

  const contentType = opts?.contentType?.split(';')[0]?.trim() || MIME_BY_EXT[ext] || 'application/octet-stream';
  const s3Config = resolveS3MediaStorageConfig();
  if (s3Config) {
    await putS3MediaObject({
      bucket,
      id,
      buffer,
      contentType,
      config: s3Config,
    });
    // Best-effort local cache so same-instance callers reading `saved.path` keep working
    // without failing on read-only container filesystems.
    try {
      await ensureMediaDir();
      await mkdir(dir, { recursive: true, mode: MEDIA_DIR_MODE });
      await writeFile(absPath, buffer, { mode: MEDIA_FILE_MODE });
    } catch {
      // Ephemeral/read-only local cache is non-fatal when durable copy is already in S3.
    }
  } else {
    await ensureMediaDir();
    await mkdir(dir, { recursive: true, mode: MEDIA_DIR_MODE });
    await writeFile(absPath, buffer, { mode: MEDIA_FILE_MODE });
  }
  const uri = buildMediaUri(bucket, id);

  return {
    id,
    path: absPath,
    size: buffer.byteLength,
    contentType,
    bucket,
    uri,
  };
}

export function resolveMediaBufferPath(id: string, bucket: MediaBucket = 'inbound'): string {
  assertSafeBucket(bucket);
  assertSafeMediaId(id, 'resolveMediaBufferPath');
  const dir = getMediaBucketDir(bucket);
  const abs = join(dir, id);
  if (!isPathInside(dir, abs)) {
    throw new Error('Media path escapes bucket directory');
  }
  return abs;
}

export async function readMediaBuffer(
  id: string,
  bucket: MediaBucket = 'inbound',
  maxBytes = MEDIA_MAX_BYTES,
): Promise<{ id: string; path: string; buffer: Buffer; size: number }> {
  const path = resolveMediaBufferPath(id, bucket);
  try {
    const metadata = await stat(path);
    if (metadata.size > maxBytes) {
      throw mediaReadLimitError(id, metadata.size, maxBytes);
    }
    const buffer = await readFile(path);
    if (buffer.byteLength > maxBytes) {
      throw mediaReadLimitError(id, buffer.byteLength, maxBytes);
    }
    return { id, path, buffer, size: buffer.byteLength };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'ENOENT') throw err;
    const s3Config = resolveS3MediaStorageConfig();
    if (!s3Config) throw err;
    const fetched = await getS3MediaObject({ bucket, id, maxBytes, config: s3Config });
    return { id, path, buffer: fetched.buffer, size: fetched.size };
  }
}

export async function deleteMediaBuffer(id: string, bucket: MediaBucket = 'inbound'): Promise<void> {
  const path = resolveMediaBufferPath(id, bucket);
  await rm(path, { force: true });
  const s3Config = resolveS3MediaStorageConfig();
  if (s3Config) {
    await deleteS3MediaObject({ bucket, id, config: s3Config });
  }
}

export function mimeTypeFromMediaPath(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}
