import { mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BROWSER_SCREENSHOT_FILE_PREFIX,
  buildS3ObjectKey,
  createS3PresignedGetUrl,
  getS3MediaObject,
  headS3MediaObject,
  pruneExpiredLocalBrowserScreenshots,
  resolveS3MediaStorageConfig,
} from '../blob-storage.js';
import { getMediaBucketDir } from '../paths.js';
import { deleteMediaBuffer, readMediaBuffer, saveMediaBuffer } from '../store.js';

const S3_ENV_KEYS = [
  'XOPC_MEDIA_STORAGE',
  'XOPC_MEDIA_S3_BUCKET',
  'XOPC_MEDIA_S3_REGION',
  'XOPC_MEDIA_S3_ENDPOINT',
  'XOPC_MEDIA_S3_ACCESS_KEY_ID',
  'XOPC_MEDIA_S3_SECRET_ACCESS_KEY',
  'XOPC_MEDIA_S3_SESSION_TOKEN',
  'XOPC_MEDIA_S3_PREFIX',
  'XOPC_MEDIA_S3_FORCE_PATH_STYLE',
  'XOPC_MEDIA_S3_SSE',
  'XOPC_MEDIA_S3_PRESIGN_TTL_SECONDS',
  'XOPC_MEDIA_LOCAL_TTL_DAYS',
  'XOPC_CLOUD_CELL',
  'XOPC_CLOUD_TENANT_ID',
  'XOPC_STATE_DIR',
] as const;

describe('media blob storage (local + S3)', () => {
  const savedEnv: Record<string, string | undefined> = {};
  let tempStateDir = '';

  beforeEach(async () => {
    for (const key of S3_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    tempStateDir = join(tmpdir(), `xopc-blob-storage-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
    process.env.XOPC_STATE_DIR = tempStateDir;
    await mkdir(tempStateDir, { recursive: true });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const key of S3_ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    if (tempStateDir) {
      await rm(tempStateDir, { recursive: true, force: true });
    }
  });

  it('returns null config by default in local mode', () => {
    expect(resolveS3MediaStorageConfig({})).toBeNull();
  });

  it('scopes S3 object keys under tenant prefix in Cloud Cell mode and clamps presign TTL', () => {
    const cfg = resolveS3MediaStorageConfig({
      XOPC_MEDIA_STORAGE: 's3',
      XOPC_MEDIA_S3_BUCKET: 'xopc-cloud-media',
      XOPC_MEDIA_S3_REGION: 'auto',
      XOPC_MEDIA_S3_ENDPOINT: 'https://r2.example.com/',
      XOPC_MEDIA_S3_ACCESS_KEY_ID: 'AKIAEXAMPLE',
      XOPC_MEDIA_S3_SECRET_ACCESS_KEY: 'secret-key-example',
      XOPC_MEDIA_S3_PRESIGN_TTL_SECONDS: '9999',
      XOPC_CLOUD_CELL: 'true',
      XOPC_CLOUD_TENANT_ID: 'tenant-42',
    });
    expect(cfg).not.toBeNull();
    expect(cfg!.forcePathStyle).toBe(true);
    expect(cfg!.presignTtlSeconds).toBe(900);
    expect(buildS3ObjectKey('outbound', 'browser-shot-order---123.jpg', cfg!)).toBe(
      'tenants/tenant-42/media/outbound/browser-shot-order---123.jpg',
    );

    const signed = createS3PresignedGetUrl('outbound', 'browser-shot-order---123.jpg', {
      config: cfg!,
      contentType: 'image/jpeg',
      now: new Date('2026-12-30T00:00:00.000Z'),
    });
    expect(signed.expiresInSeconds).toBe(900);
    const parsed = new URL(signed.url);
    expect(parsed.origin).toBe('https://r2.example.com');
    expect(parsed.pathname).toBe('/xopc-cloud-media/tenants/tenant-42/media/outbound/browser-shot-order---123.jpg');
    expect(parsed.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(parsed.searchParams.get('X-Amz-Signature')).toMatch(/^[a-f0-9]{64}$/);
  });

  it('writes to S3 on saveMediaBuffer, falls back to S3 on readMediaBuffer cache miss, and deletes from S3', async () => {
    process.env.XOPC_MEDIA_STORAGE = 's3';
    process.env.XOPC_MEDIA_S3_BUCKET = 'xopc-bucket';
    process.env.XOPC_MEDIA_S3_REGION = 'us-east-1';
    process.env.XOPC_MEDIA_S3_ENDPOINT = 'https://s3.mock.local';
    process.env.XOPC_MEDIA_S3_ACCESS_KEY_ID = 'AKIA_TEST';
    process.env.XOPC_MEDIA_S3_SECRET_ACCESS_KEY = 'SECRET_TEST';
    process.env.XOPC_MEDIA_S3_SSE = 'AES256';

    const objects = new Map<string, { body: Buffer; contentType: string; sse?: string }>();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIA_TEST\//);

      if (method === 'PUT') {
        const body = Buffer.from(init?.body as Uint8Array);
        objects.set(url, {
          body,
          contentType: headers.get('content-type') ?? 'application/octet-stream',
          sse: headers.get('x-amz-server-side-encryption') ?? undefined,
        });
        return new Response(null, { status: 200 });
      }
      if (method === 'GET') {
        const entry = objects.get(url);
        if (!entry) return new Response('Not Found', { status: 404 });
        return new Response(new Uint8Array(entry.body), {
          status: 200,
          headers: {
            'content-type': entry.contentType,
            'content-length': String(entry.body.byteLength),
          },
        });
      }
      if (method === 'DELETE') {
        objects.delete(url);
        return new Response(null, { status: 204 });
      }
      return new Response('Method Not Allowed', { status: 405 });
    });

    const payload = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03]);
    const saved = await saveMediaBuffer(payload, {
      bucket: 'outbound',
      contentType: 'image/jpeg',
      originalFilename: `${BROWSER_SCREENSHOT_FILE_PREFIX}order.jpg`,
    });
    expect(objects.size).toBe(1);
    const stored = [...objects.values()][0]!;
    expect(stored.sse).toBe('AES256');
    expect(stored.contentType).toBe('image/jpeg');

    // Simulate multi-instance cache miss by removing the local cached file.
    await rm(saved.path, { force: true });
    const loaded = await readMediaBuffer(saved.id, 'outbound');
    expect(loaded.buffer.equals(payload)).toBe(true);

    await deleteMediaBuffer(saved.id, 'outbound');
    expect(objects.size).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('prunes expired local browser screenshots while preserving other outbound files', async () => {
    const outDir = getMediaBucketDir('outbound');
    await mkdir(outDir, { recursive: true });

    const oldShot = join(outDir, `${BROWSER_SCREENSHOT_FILE_PREFIX}old---1.jpg`);
    const freshShot = join(outDir, `${BROWSER_SCREENSHOT_FILE_PREFIX}fresh---2.jpg`);
    const otherFile = join(outDir, 'user-report---3.pdf');

    await writeFile(oldShot, Buffer.alloc(1200));
    await writeFile(freshShot, Buffer.alloc(800));
    await writeFile(otherFile, Buffer.alloc(1500));

    const nowMs = Date.now();
    const tenDaysAgo = new Date(nowMs - 10 * 24 * 60 * 60 * 1000);
    await utimes(oldShot, tenDaysAgo, tenDaysAgo);
    await utimes(otherFile, tenDaysAgo, tenDaysAgo);

    const result = await pruneExpiredLocalBrowserScreenshots({
      force: true,
      nowMs,
      ttlDays: 7,
      maxTotalBytes: 10_000,
    });

    expect(result.deletedCount).toBe(1);
    expect(result.freedBytes).toBe(1200);
    await expect(readMediaBuffer(`${BROWSER_SCREENSHOT_FILE_PREFIX}fresh---2.jpg`, 'outbound')).resolves.toBeDefined();
    await expect(readMediaBuffer('user-report---3.pdf', 'outbound')).resolves.toBeDefined();
    await expect(readMediaBuffer(`${BROWSER_SCREENSHOT_FILE_PREFIX}old---1.jpg`, 'outbound')).rejects.toThrow();
  });

  it('enforces maxBytes on chunked S3 responses without Content-Length and supports HEAD', async () => {
    const cfg = resolveS3MediaStorageConfig({
      XOPC_MEDIA_STORAGE: 's3',
      XOPC_MEDIA_S3_BUCKET: 'xopc-bucket',
      XOPC_MEDIA_S3_ENDPOINT: 'https://s3.mock.local',
      XOPC_MEDIA_S3_ACCESS_KEY_ID: 'AKIA_TEST',
      XOPC_MEDIA_S3_SECRET_ACCESS_KEY: 'SECRET_TEST',
    })!;

    let chunksEmitted = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: { 'content-length': '64', 'content-type': 'image/jpeg' },
        });
      }
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksEmitted += 1;
          controller.enqueue(new Uint8Array(64));
          if (chunksEmitted >= 10) controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    });

    const head = await headS3MediaObject({ bucket: 'outbound', id: 'shot.jpg', maxBytes: 128, config: cfg });
    expect(head.size).toBe(64);
    await expect(
      headS3MediaObject({ bucket: 'outbound', id: 'shot.jpg', maxBytes: 32, config: cfg }),
    ).rejects.toThrow(/exceeds read limit/i);

    await expect(
      getS3MediaObject({ bucket: 'outbound', id: 'shot.jpg', maxBytes: 100, config: cfg }),
    ).rejects.toThrow(/exceeds read limit/i);
    expect(chunksEmitted).toBeLessThan(10);
  });
});
