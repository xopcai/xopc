import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { link, mkdir, open, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { AigcCreationKind } from '../../compliance/aigc-metadata.js';
import { fileRangeResponse } from '../../infra/http/file-response.js';
import { deleteMediaUris } from '../session-references.js';
import { buildMediaUri } from '../uri.js';

export async function generatedArtifactExists(path: string, maxBytes: number): Promise<boolean> {
  const info = await stat(path).catch(() => null);
  return Boolean(info?.isFile() && info.size > 0 && info.size <= maxBytes);
}

export async function deleteGeneratedArtifact(filename: string): Promise<void> {
  await deleteMediaUris([buildMediaUri('outbound', filename)], { strict: true });
}

export interface WriteGeneratedMediaArtifactOptions {
  maxBytes: number;
  sizeLimitError: string;
  publishMode: 'rename' | 'link';
  inspectAndFinalize: (file: FileHandle, size: number) => Promise<void>;
  /** Optional post-sync hook before publishing the `.part` file. Return `false` to abort publishing. */
  beforePublish?: (temporaryPath: string) => Promise<boolean | void>;
}

/**
 * Streams a remote media response into a private `.part` file with a strict byte cap,
 * runs format/compliance verification and `fsync`, and atomically publishes it.
 */
export async function writeGeneratedMediaArtifact(
  targetPath: string,
  body: ReadableStream<Uint8Array>,
  options: WriteGeneratedMediaArtifactOptions,
): Promise<void> {
  const temporary = `${targetPath}.${randomUUID()}.part`;
  await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 });
  let size = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > options.maxBytes) return callback(new Error(options.sizeLimitError));
      callback(null, chunk);
    },
  });
  try {
    await pipeline(
      Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]),
      limit,
      createWriteStream(temporary, { flags: 'wx', mode: 0o600 }),
    );
    // Windows requires a writable handle for fsync.
    const file = await open(temporary, 'r+');
    try {
      await options.inspectAndFinalize(file, size);
      await file.sync();
    } finally {
      await file.close();
    }
    if (options.beforePublish && (await options.beforePublish(temporary)) === false) {
      return;
    }
    if (options.publishMode === 'rename') {
      await rename(temporary, targetPath);
    } else {
      await link(temporary, targetPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error;
      });
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

export interface ReadGeneratedMediaArtifactOptions {
  maxBytes: number;
  contentType: string;
  downloadFilename: string;
  rangeHeader?: string;
  download?: boolean;
  headOnly?: boolean;
  aigcKind?: AigcCreationKind;
}

export async function readGeneratedMediaArtifact(
  path: string,
  options: ReadGeneratedMediaArtifactOptions,
): Promise<Response> {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile() || !info.size || info.size > options.maxBytes) {
    return new Response(null, { status: 404 });
  }

  const headers = new Headers({
    'Accept-Ranges': 'bytes',
    'Content-Type': options.contentType,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (options.aigcKind) headers.set('X-XOPC-AIGC-Kind', options.aigcKind);
  if (options.download) {
    headers.set('Content-Disposition', `attachment; filename="${options.downloadFilename}"`);
  }

  return fileRangeResponse(path, info.size, options.rangeHeader, headers, options.headOnly ?? false);
}
