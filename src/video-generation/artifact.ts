import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import {
  appendMp4AigcMetadataToFile,
  type AigcCreationKind,
} from '../compliance/aigc-metadata.js';
import type { ResolvedCompliancePolicy } from '../compliance/profiles.js';
import { fileRangeResponse } from '../media-shared/http/file-response.js';
import { deleteMediaUris } from '../media/session-references.js';
import { buildMediaUri } from '../media/uri.js';
import { resolveMediaBufferPath } from '../media/store.js';

const VIDEO_ARTIFACT_MAX_BYTES = 256 * 1024 * 1024;

export function videoArtifactPath(jobId: string): string {
  return resolveMediaBufferPath(`wan-${jobId}.mp4`, 'outbound');
}

export async function deleteVideoArtifact(jobId: string): Promise<void> {
  await deleteMediaUris([buildMediaUri('outbound', `wan-${jobId}.mp4`)], { strict: true });
}

export async function videoArtifactExists(jobId: string): Promise<boolean> {
  const info = await stat(videoArtifactPath(jobId)).catch(() => null);
  return Boolean(info?.isFile() && info.size > 0 && info.size <= VIDEO_ARTIFACT_MAX_BYTES);
}

export async function storeVideoArtifact(
  jobId: string,
  response: Response,
  compliance?: {
    policy: ResolvedCompliancePolicy;
    isCloudOrigin?: boolean;
    contentProducerOverride?: string;
  },
): Promise<void> {
  const path = videoArtifactPath(jobId);
  const temporary = `${path}.${randomUUID()}.part`;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  let size = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > VIDEO_ARTIFACT_MAX_BYTES) return callback(new Error('Generated video exceeds the media size limit'));
      callback(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), limit, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }));
    // Windows requires a writable handle for fsync.
    const file = await open(temporary, 'r+');
    try {
      const header = Buffer.alloc(12);
      const { bytesRead } = await file.read(header);
      if (bytesRead < header.length || header.toString('ascii', 4, 8) !== 'ftyp') {
        throw new Error('Video provider returned an invalid MP4');
      }
      if (compliance) {
        await appendMp4AigcMetadataToFile(file, size, {
          policy: compliance.policy,
          produceId: `video:${jobId}`,
          isCloudOrigin: compliance.isCloudOrigin,
          contentProducerOverride: compliance.contentProducerOverride,
        });
      }
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function readVideoArtifact(
  jobId: string,
  rangeHeader?: string,
  download = false,
  headOnly = false,
  options?: { aigcKind?: AigcCreationKind },
): Promise<Response> {
  const path = videoArtifactPath(jobId);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile() || !info.size || info.size > VIDEO_ARTIFACT_MAX_BYTES) return new Response(null, { status: 404 });

  const headers = new Headers({
    'Accept-Ranges': 'bytes', 'Content-Type': 'video/mp4', 'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (options?.aigcKind) headers.set('X-XOPC-AIGC-Kind', options.aigcKind);
  if (download) headers.set('Content-Disposition', 'attachment; filename="generated-video.mp4"');

  return fileRangeResponse(path, info.size, rangeHeader, headers, headOnly);
}
