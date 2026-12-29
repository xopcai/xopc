import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  browserScreenshotReferencesMediaUri,
  imageGenerationReferencesMediaUri,
  messagesReferenceMediaUri,
  saveMediaBuffer,
  turnOutcomeReferencesMediaUri,
} = vi.hoisted(() => ({
  browserScreenshotReferencesMediaUri: vi.fn(),
  imageGenerationReferencesMediaUri: vi.fn(),
  messagesReferenceMediaUri: vi.fn(),
  saveMediaBuffer: vi.fn(),
  turnOutcomeReferencesMediaUri: vi.fn().mockReturnValue(false),
}));

vi.mock('../../../../media/session-references.js', () => ({
  browserScreenshotReferencesMediaUri,
  imageGenerationReferencesMediaUri,
  messagesReferenceMediaUri,
  taskOutcomeReferencesMediaUri: vi.fn().mockReturnValue(false),
  taskResultReferencesMediaUri: vi.fn().mockReturnValue(false),
  turnOutcomeReferencesMediaUri,
}));

vi.mock('../../../../media/store.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../media/store.js')>();
  return { ...actual, saveMediaBuffer };
});

import { resolveMediaBufferPath } from '../../../../media/store.js';
import { registerMediaRoutes } from '../media.js';

function createApp() {
  const app = new Hono();
  registerMediaRoutes(app, {
    service: {
      sessionIndexInstance: {
        loadMessages: vi.fn().mockResolvedValue([]),
      },
    },
    strictRateLimitMiddleware: async (_c, next) => next(),
  } as never);
  return app;
}

describe('media routes', () => {
  const mediaPath = resolveMediaBufferPath('reply.mp3', 'tts');

  beforeEach(async () => {
    await mkdir(dirname(mediaPath), { recursive: true });
    await writeFile(mediaPath, '0123456789');
    browserScreenshotReferencesMediaUri.mockReset();
    browserScreenshotReferencesMediaUri.mockReturnValue(false);
    imageGenerationReferencesMediaUri.mockReset();
    imageGenerationReferencesMediaUri.mockReturnValue(false);
    turnOutcomeReferencesMediaUri.mockReset();
    turnOutcomeReferencesMediaUri.mockReturnValue(false);
    messagesReferenceMediaUri.mockReset();
    messagesReferenceMediaUri.mockReturnValue(true);
    saveMediaBuffer.mockReset();
    saveMediaBuffer.mockResolvedValue({
      id: 'voice---id.m4a',
      path: '/tmp/voice---id.m4a',
      size: 5,
      contentType: 'audio/mp4',
      bucket: 'inbound',
      uri: 'media://inbound/voice---id.m4a',
    });
  });

  afterEach(() => rm(mediaPath, { force: true }));

  it('returns full media with byte range metadata', async () => {
    const response = await createApp().request(
      '/api/media/read?uri=media%3A%2F%2Ftts%2Freply.mp3&conversationId=chat-1',
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Accept-Ranges')).toBe('bytes');
    expect(response.headers.get('Content-Length')).toBe('10');
    await expect(response.text()).resolves.toBe('0123456789');
  });

  it.each([
    ['bytes=2-5', 'bytes 2-5/10', '2345'],
    ['bytes=7-', 'bytes 7-9/10', '789'],
    ['bytes=-3', 'bytes 7-9/10', '789'],
    ['bytes=8-20', 'bytes 8-9/10', '89'],
  ])('serves a valid %s request with 206', async (range, contentRange, body) => {
    const response = await createApp().request(
      '/api/media/read?uri=media%3A%2F%2Ftts%2Freply.mp3&conversationId=chat-1',
      { headers: { Range: range } },
    );

    expect(response.status).toBe(206);
    expect(response.headers.get('Accept-Ranges')).toBe('bytes');
    expect(response.headers.get('Content-Range')).toBe(contentRange);
    expect(response.headers.get('Content-Length')).toBe(String(body.length));
    await expect(response.text()).resolves.toBe(body);
  });

  it.each(['bytes=10-', 'bytes=5-2', 'bytes=-0', 'items=0-1', 'bytes=0-1,3-4'])(
    'rejects an invalid %s request with 416',
    async (range) => {
      const response = await createApp().request(
        '/api/media/read?uri=media%3A%2F%2Ftts%2Freply.mp3&conversationId=chat-1',
        { headers: { Range: range } },
      );

      expect(response.status).toBe(416);
      expect(response.headers.get('Content-Range')).toBe('bytes */10');
      expect(response.headers.get('Accept-Ranges')).toBe('bytes');
    },
  );

  it('serves HTML media with sandbox CSP and attachment disposition', async () => {
    const htmlPath = resolveMediaBufferPath('report---1.html', 'outbound');
    await mkdir(dirname(htmlPath), { recursive: true });
    await writeFile(htmlPath, '<!doctype html><title>Report</title><p>Hello</p>');
    try {
      const response = await createApp().request(
        '/api/media/read?uri=media%3A%2F%2Foutbound%2Freport---1.html&conversationId=chat-1',
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
      expect(response.headers.get('Content-Disposition')).toBe('attachment');
      expect(response.headers.get('Content-Security-Policy')).toContain('sandbox');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
      await expect(response.text()).resolves.toContain('<p>Hello</p>');
    } finally {
      await rm(htmlPath, { force: true });
    }
  });

  it('persists multipart bytes and returns a media reference', async () => {
    const form = new FormData();
    form.append('file', new File(['voice'], 'voice.m4a', { type: 'audio/mp4' }));

    const response = await createApp().request('/api/media', { method: 'POST', body: form });

    expect(response.status).toBe(201);
    expect(saveMediaBuffer).toHaveBeenCalledWith(expect.any(Buffer), {
      bucket: 'inbound',
      contentType: 'audio/mp4',
      maxBytes: 32 * 1024 * 1024,
      originalFilename: 'voice.m4a',
    });
    await expect(response.json()).resolves.toEqual({
      ok: true,
      payload: {
        uri: 'media://inbound/voice---id.m4a',
        mimeType: 'audio/mp4',
        name: 'voice.m4a',
        size: 5,
      },
    });
  });

  it('serves completed image generation media URIs scoped to the conversation even if absent from messages', async () => {
    const jobId = 'a'.repeat(64);
    const id = `image-${jobId}-0.png`;
    const uri = `media://outbound/${id}`;
    const imagePath = resolveMediaBufferPath(id, 'outbound');
    await mkdir(dirname(imagePath), { recursive: true });
    await writeFile(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    messagesReferenceMediaUri.mockReturnValue(false);
    imageGenerationReferencesMediaUri.mockReturnValue(true);
    try {
      const response = await createApp().request(
        `/api/media/read?uri=${encodeURIComponent(uri)}&conversationId=chat-1`,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('image/png');
      expect(imageGenerationReferencesMediaUri).toHaveBeenCalledWith('chat-1', uri);
    } finally {
      await rm(imagePath, { force: true });
    }
  });

  it('serves media URIs referenced by a conversation turn_outcome deliverable', async () => {
    const uri = 'media://outbound/fallback-cat-1.png';
    const deliverablePath = resolveMediaBufferPath('fallback-cat-1.png', 'outbound');
    await mkdir(dirname(deliverablePath), { recursive: true });
    await writeFile(deliverablePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    messagesReferenceMediaUri.mockReturnValue(false);
    turnOutcomeReferencesMediaUri.mockReturnValue(true);

    try {
      const response = await createApp().request(
        `/api/media/read?uri=${encodeURIComponent(uri)}&conversationId=chat-1`,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('image/png');
      expect(turnOutcomeReferencesMediaUri).toHaveBeenCalledWith('chat-1', uri);
    } finally {
      await rm(deliverablePath, { force: true });
    }
  });

  it('serves conversation-scoped browser screenshots and supports S3 streaming fallback + presign', async () => {
    const uri = 'media://outbound/browser-shot-order---99.jpg';
    messagesReferenceMediaUri.mockReturnValue(false);
    browserScreenshotReferencesMediaUri.mockReturnValue(true);

    const prevStorage = process.env.XOPC_MEDIA_STORAGE;
    const prevBucket = process.env.XOPC_MEDIA_S3_BUCKET;
    const prevEndpoint = process.env.XOPC_MEDIA_S3_ENDPOINT;
    const prevKey = process.env.XOPC_MEDIA_S3_ACCESS_KEY_ID;
    const prevSecret = process.env.XOPC_MEDIA_S3_SECRET_ACCESS_KEY;

    process.env.XOPC_MEDIA_STORAGE = 's3';
    process.env.XOPC_MEDIA_S3_BUCKET = 'xopc-cloud';
    process.env.XOPC_MEDIA_S3_ENDPOINT = 'https://s3.test.local';
    process.env.XOPC_MEDIA_S3_ACCESS_KEY_ID = 'AKIA_TEST';
    process.env.XOPC_MEDIA_S3_SECRET_ACCESS_KEY = 'SECRET_TEST';

    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x11, 0x22]);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: { 'content-type': 'image/jpeg', 'content-length': String(jpegBytes.byteLength) },
        });
      }
      return new Response(new Uint8Array(jpegBytes), {
        status: 200,
        headers: { 'content-type': 'image/jpeg', 'content-length': String(jpegBytes.byteLength) },
      });
    });

    try {
      const headRes = await createApp().request(
        `/api/media/read?uri=${encodeURIComponent(uri)}&conversationId=chat-1`,
        { method: 'HEAD' },
      );
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get('Content-Length')).toBe(String(jpegBytes.byteLength));
      expect(fetchSpy).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ method: 'HEAD' }));

      const rangeRes = await createApp().request(
        `/api/media/read?uri=${encodeURIComponent(uri)}&conversationId=chat-1`,
        { headers: { Range: 'bytes=1-3' } },
      );
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get('Content-Range')).toBe(`bytes 1-3/${jpegBytes.byteLength}`);
      expect(Buffer.from(await rangeRes.arrayBuffer()).equals(jpegBytes.subarray(1, 4))).toBe(true);

      const streamRes = await createApp().request(
        `/api/media/read?uri=${encodeURIComponent(uri)}&conversationId=chat-1`,
      );
      expect(streamRes.status).toBe(200);
      expect(streamRes.headers.get('Content-Type')).toBe('image/jpeg');
      expect(streamRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(Buffer.from(await streamRes.arrayBuffer()).equals(jpegBytes)).toBe(true);

      const presignRes = await createApp().request(
        `/api/media/read?uri=${encodeURIComponent(uri)}&conversationId=chat-1&presign=1`,
      );
      expect(presignRes.status).toBe(200);
      expect(presignRes.headers.get('Cache-Control')).toBe('private, no-store');
      const body = await presignRes.json() as { ok: boolean; url: string; expiresInSeconds: number };
      expect(body.ok).toBe(true);
      expect(body.url).toContain('https://s3.test.local/xopc-cloud/media/outbound/browser-shot-order---99.jpg');
      expect(body.url).toContain('X-Amz-Signature=');
      expect(body.expiresInSeconds).toBe(300);
    } finally {
      fetchSpy.mockRestore();
      if (prevStorage === undefined) delete process.env.XOPC_MEDIA_STORAGE; else process.env.XOPC_MEDIA_STORAGE = prevStorage;
      if (prevBucket === undefined) delete process.env.XOPC_MEDIA_S3_BUCKET; else process.env.XOPC_MEDIA_S3_BUCKET = prevBucket;
      if (prevEndpoint === undefined) delete process.env.XOPC_MEDIA_S3_ENDPOINT; else process.env.XOPC_MEDIA_S3_ENDPOINT = prevEndpoint;
      if (prevKey === undefined) delete process.env.XOPC_MEDIA_S3_ACCESS_KEY_ID; else process.env.XOPC_MEDIA_S3_ACCESS_KEY_ID = prevKey;
      if (prevSecret === undefined) delete process.env.XOPC_MEDIA_S3_SECRET_ACCESS_KEY; else process.env.XOPC_MEDIA_S3_SECRET_ACCESS_KEY = prevSecret;
    }
  });
});
