import { stat } from 'node:fs/promises';

import type { Hono } from 'hono';

import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { issueMediaPlaybackTicket } from '../../security/media-playback-ticket.js';

import { resolveScopedMediaReference } from '../../media-access.js';
import { MAX_WEBCHAT_ATTACHMENT_FILE_BYTES } from '../../chat-limits.js';
import { fileRangeResponse, isAudioVideoMime } from '../../../media-shared/http/file-response.js';
import {
  createS3PresignedGetUrl,
  getS3MediaObject,
  headS3MediaObject,
  resolveS3MediaStorageConfig,
} from '../../../media/blob-storage.js';
import { MEDIA_ARTIFACT_MAX_BYTES, mimeTypeFromMediaPath, saveMediaBuffer } from '../../../media/store.js';
import { createGatewayRouteLogger } from '../lib/route-logger.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const log = createGatewayRouteLogger('Media');

export function registerMediaRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  authenticated.post('/api/media/playback-ticket', deps.strictRateLimitMiddleware, async (c) => {
    const body = await c.req.json<{ path?: unknown }>().catch(() => null);
    if (typeof body?.path !== 'string') return c.json({ error: 'Missing media path' }, 400);
    const path = issueMediaPlaybackTicket(body.path, getGatewayPrincipal(c));
    if (!path) return c.json({ error: 'Playback is unavailable for this resource' }, 403);
    return c.json({ path }, 201, { 'Cache-Control': 'no-store' });
  });

  authenticated.post('/api/media', deps.strictRateLimitMiddleware, async (c) => {
    const form = await c.req.formData().catch(() => null);
    const file = form?.get('file');
    if (!(file instanceof Blob)) {
      return c.json({ ok: false, error: { message: 'Missing required file field: file' } }, 400);
    }
    if (file.size === 0) {
      return c.json({ ok: false, error: { message: 'Uploaded file is empty' } }, 400);
    }
    if (file.size > MAX_WEBCHAT_ATTACHMENT_FILE_BYTES) {
      return c.json({ ok: false, error: { message: 'Uploaded file exceeds 32 MB limit' } }, 413);
    }
    const name = 'name' in file && typeof file.name === 'string' && file.name.trim()
      ? file.name.trim()
      : `upload-${Date.now()}`;
    const saved = await saveMediaBuffer(Buffer.from(await file.arrayBuffer()), {
      bucket: 'inbound',
      contentType: file.type || 'application/octet-stream',
      maxBytes: MAX_WEBCHAT_ATTACHMENT_FILE_BYTES,
      originalFilename: name,
    });
    return c.json({
      ok: true,
      payload: {
        uri: saved.uri,
        mimeType: saved.contentType,
        name,
        size: saved.size,
      },
    }, 201);
  });

  authenticated.get('/api/media/read', async (c) => {
    const uriRaw = c.req.query('uri');
    if (!uriRaw || typeof uriRaw !== 'string') {
      return c.json({ ok: false, error: { message: 'Missing uri' } }, 400);
    }
    const conversationId = c.req.query('conversationId');
    const taskId = c.req.query('taskId');
    if (!conversationId && !taskId) {
      return c.json({ ok: false, error: { message: 'Missing media scope' } }, 400);
    }
    try {
      const parsed = await resolveScopedMediaReference(deps.service, uriRaw.trim(), { conversationId, taskId });
      const { path, bucket, id } = parsed;
      const maxBytes = bucket === 'outbound' ? MEDIA_ARTIFACT_MAX_BYTES : MAX_WEBCHAT_ATTACHMENT_FILE_BYTES;
      const contentType = mimeTypeFromMediaPath(path);
      if (c.req.query('playbackTicket') && !isAudioVideoMime(contentType)) throw new Error('Media unavailable');
      const isHtml = contentType === 'text/html';
      const s3Config = resolveS3MediaStorageConfig();

      if (c.req.query('presign') === '1' && s3Config) {
        const signed = createS3PresignedGetUrl(bucket, id, {
          config: s3Config,
          contentType: isHtml ? 'text/html; charset=utf-8' : contentType,
          ...(isHtml ? { contentDisposition: 'attachment' } : {}),
        });
        return c.json({ ok: true, url: signed.url, expiresInSeconds: signed.expiresInSeconds }, 200, {
          'Cache-Control': 'private, no-store',
        });
      }

      const headers: Record<string, string> = {
        'Cache-Control': c.req.query('playbackTicket') ? 'private, no-store' : 'private, max-age=3600',
        'Content-Type': isHtml ? 'text/html; charset=utf-8' : contentType,
        'X-Content-Type-Options': 'nosniff',
        ...(isHtml ? {
          'Content-Disposition': 'attachment',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        } : {}),
      };

      try {
        const file = await stat(path);
        if (!file.isFile() || file.size > maxBytes) throw new Error('Media unavailable');
        return fileRangeResponse(path, file.size, c.req.header('Range'), headers, c.req.method === 'HEAD');
      } catch (fsErr) {
        const code = (fsErr as NodeJS.ErrnoException | undefined)?.code;
        if (code !== 'ENOENT' || !s3Config) throw fsErr;
        if (c.req.method === 'HEAD') {
          const head = await headS3MediaObject({ bucket, id, maxBytes, config: s3Config });
          return new Response(null, {
            status: 200,
            headers: {
              ...headers,
              'Accept-Ranges': 'bytes',
              'Content-Length': String(head.size),
            },
          });
        }
        const remote = await getS3MediaObject({ bucket, id, maxBytes, config: s3Config });
        const rangeHeader = c.req.header('Range');
        if (rangeHeader) {
          const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
          if (!match || (!match[1] && !match[2])) {
            return new Response(null, {
              status: 416,
              headers: {
                'Accept-Ranges': 'bytes',
                'Content-Range': `bytes */${remote.size}`,
              },
            });
          }
          let start: number;
          let end: number;
          if (!match[1]) {
            const suffixLen = Number.parseInt(match[2]!, 10);
            if (!Number.isFinite(suffixLen) || suffixLen <= 0 || remote.size === 0) {
              return new Response(null, {
                status: 416,
                headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${remote.size}` },
              });
            }
            start = Math.max(0, remote.size - suffixLen);
            end = remote.size - 1;
          } else {
            start = Number.parseInt(match[1], 10);
            end = match[2] ? Math.min(remote.size - 1, Number.parseInt(match[2], 10)) : remote.size - 1;
          }
          if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= remote.size) {
            return new Response(null, {
              status: 416,
              headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${remote.size}` },
            });
          }
          const slice = remote.buffer.subarray(start, end + 1);
          return new Response(new Uint8Array(slice), {
            status: 206,
            headers: {
              ...headers,
              'Accept-Ranges': 'bytes',
              'Content-Range': `bytes ${start}-${end}/${remote.size}`,
              'Content-Length': String(slice.byteLength),
            },
          });
        }
        return new Response(new Uint8Array(remote.buffer), {
          status: 200,
          headers: {
            ...headers,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(remote.size),
          },
        });
      }
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.warn({ err, uri: uriRaw, errorMessage: em }, `Media read failed: ${em}`);
      return c.json({ ok: false, error: { message: 'Not found' } }, 404);
    }
  });
}
