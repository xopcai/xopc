import { createHash, createHmac } from 'node:crypto';
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { createLogger } from '../utils/logger.js';
import { getMediaBucketDir } from './paths.js';
import type { MediaBucket } from './types.js';

const log = createLogger('MediaBlobStorage');

const DEFAULT_S3_REGION = 'us-east-1';
const DEFAULT_PRESIGN_TTL_SECONDS = 300;
const MIN_PRESIGN_TTL_SECONDS = 60;
const MAX_PRESIGN_TTL_SECONDS = 900;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_LOCAL_SCREENSHOT_TTL_DAYS = 7;
const DEFAULT_LOCAL_SCREENSHOT_MAX_BYTES = 256 * 1024 * 1024;
const PRUNE_MIN_INTERVAL_MS = 5 * 60 * 1000;
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

export const BROWSER_SCREENSHOT_FILE_PREFIX = 'browser-shot-';

export interface S3MediaStorageConfig {
  bucket: string;
  region: string;
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  prefix: string;
  forcePathStyle: boolean;
  sse?: string;
  presignTtlSeconds: number;
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeS3Path(key: string): string {
  return key
    .split('/')
    .filter((segment) => segment.length > 0)
    .map(encodeRfc3986)
    .join('/');
}

function formatAmzDate(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

function deriveSigningKey(secretAccessKey: string, dateStamp: string, region: string): Buffer {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, 's3');
  return hmacSha256(kService, 'aws4_request');
}

function sanitizePrefix(raw: string): string {
  return raw
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part !== '.' && part !== '..')
    .join('/');
}

/**
 * Resolve S3-compatible media storage configuration from environment variables.
 * Returns `null` when running in default local filesystem mode.
 *
 * Environment variables:
 * - `XOPC_MEDIA_STORAGE=s3`
 * - `XOPC_MEDIA_S3_BUCKET` (required)
 * - `XOPC_MEDIA_S3_ACCESS_KEY_ID` (required)
 * - `XOPC_MEDIA_S3_SECRET_ACCESS_KEY` (required)
 * - `XOPC_MEDIA_S3_REGION` (default `us-east-1`)
 * - `XOPC_MEDIA_S3_ENDPOINT` (optional custom endpoint for R2 / OSS / MinIO)
 * - `XOPC_MEDIA_S3_SESSION_TOKEN` (optional temporary STS token)
 * - `XOPC_MEDIA_S3_PREFIX` (optional key prefix; tenant prefix is automatically scoped in Cloud Cell mode)
 * - `XOPC_MEDIA_S3_FORCE_PATH_STYLE` (`true` | `false`; defaults to `true` when custom endpoint is set)
 * - `XOPC_MEDIA_S3_SSE` (optional server-side encryption algorithm, e.g. `AES256`)
 * - `XOPC_MEDIA_S3_PRESIGN_TTL_SECONDS` (default `300`, range `60..900`)
 */
export function resolveS3MediaStorageConfig(
  env: NodeJS.ProcessEnv = process.env,
): S3MediaStorageConfig | null {
  const mode = (env.XOPC_MEDIA_STORAGE ?? '').trim().toLowerCase();
  if (mode !== 's3') return null;

  const bucket = (env.XOPC_MEDIA_S3_BUCKET ?? '').trim();
  const accessKeyId = (env.XOPC_MEDIA_S3_ACCESS_KEY_ID ?? '').trim();
  const secretAccessKey = (env.XOPC_MEDIA_S3_SECRET_ACCESS_KEY ?? '').trim();
  if (!bucket || !accessKeyId || !secretAccessKey) {
    throw new Error(
      'XOPC_MEDIA_STORAGE=s3 requires XOPC_MEDIA_S3_BUCKET, XOPC_MEDIA_S3_ACCESS_KEY_ID, and XOPC_MEDIA_S3_SECRET_ACCESS_KEY',
    );
  }

  const region = (env.XOPC_MEDIA_S3_REGION ?? DEFAULT_S3_REGION).trim() || DEFAULT_S3_REGION;
  const rawEndpoint = (env.XOPC_MEDIA_S3_ENDPOINT ?? '').trim();
  const endpoint = rawEndpoint
    ? rawEndpoint.replace(/\/+$/, '')
    : `https://s3.${region}.amazonaws.com`;

  const parsedEndpoint = new URL(endpoint);
  if (parsedEndpoint.protocol !== 'https:' && parsedEndpoint.protocol !== 'http:') {
    throw new Error(`Unsupported XOPC_MEDIA_S3_ENDPOINT protocol: ${parsedEndpoint.protocol}`);
  }

  const forcePathStyleRaw = (env.XOPC_MEDIA_S3_FORCE_PATH_STYLE ?? '').trim().toLowerCase();
  const forcePathStyle = forcePathStyleRaw === 'true'
    ? true
    : forcePathStyleRaw === 'false'
      ? false
      : Boolean(rawEndpoint);

  const sessionToken = (env.XOPC_MEDIA_S3_SESSION_TOKEN ?? '').trim() || undefined;
  const sseRaw = (env.XOPC_MEDIA_S3_SSE ?? '').trim();
  const sse = sseRaw || (!rawEndpoint ? 'AES256' : undefined);

  const rawTtl = Number.parseInt((env.XOPC_MEDIA_S3_PRESIGN_TTL_SECONDS ?? '').trim(), 10);
  const presignTtlSeconds = Number.isFinite(rawTtl)
    ? Math.max(MIN_PRESIGN_TTL_SECONDS, Math.min(MAX_PRESIGN_TTL_SECONDS, rawTtl))
    : DEFAULT_PRESIGN_TTL_SECONDS;

  const basePrefix = sanitizePrefix(env.XOPC_MEDIA_S3_PREFIX ?? 'media');
  const cloudTenant = env.XOPC_CLOUD_CELL === 'true'
    ? (env.XOPC_CLOUD_TENANT_ID ?? env.XOPC_WORKSPACE_ID ?? '').trim()
    : '';
  const tenantSegment = cloudTenant && SAFE_SEGMENT_RE.test(cloudTenant)
    ? `tenants/${cloudTenant}`
    : '';
  const prefix = [tenantSegment, basePrefix].filter(Boolean).join('/');

  return {
    bucket,
    region,
    endpoint,
    accessKeyId,
    secretAccessKey,
    ...(sessionToken ? { sessionToken } : {}),
    prefix,
    forcePathStyle,
    ...(sse ? { sse } : {}),
    presignTtlSeconds,
  };
}

export function isS3MediaStorageEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.XOPC_MEDIA_STORAGE ?? '').trim().toLowerCase() === 's3';
}

export function buildS3ObjectKey(
  bucket: MediaBucket,
  id: string,
  config: Pick<S3MediaStorageConfig, 'prefix'>,
): string {
  if (!id || id.includes('/') || id.includes('\\') || id.includes('\0') || id === '..') {
    throw new Error(`Unsafe media id for object storage: ${JSON.stringify(id)}`);
  }
  return [config.prefix, bucket, id].filter(Boolean).join('/');
}

function buildS3TargetUrl(config: S3MediaStorageConfig, key: string): { url: URL; canonicalUri: string } {
  const base = new URL(config.endpoint);
  const encodedKey = encodeS3Path(key);
  const basePath = base.pathname.replace(/\/+$/, '');

  if (config.forcePathStyle) {
    const canonicalUri = `${basePath}/${encodeRfc3986(config.bucket)}/${encodedKey}`;
    const url = new URL(base.origin + canonicalUri);
    return { url, canonicalUri };
  }

  const hostUrl = new URL(config.endpoint);
  hostUrl.hostname = `${config.bucket}.${hostUrl.hostname}`;
  const canonicalUri = `${basePath}/${encodedKey}`;
  const url = new URL(hostUrl.origin + canonicalUri);
  return { url, canonicalUri };
}

function buildSignedS3Headers(params: {
  method: 'GET' | 'PUT' | 'HEAD' | 'DELETE';
  config: S3MediaStorageConfig;
  canonicalUri: string;
  host: string;
  payloadHash: string;
  extraHeaders?: Record<string, string>;
  now?: Date;
}): Record<string, string> {
  const { amzDate, dateStamp } = formatAmzDate(params.now ?? new Date());
  const headers: Record<string, string> = {
    host: params.host,
    'x-amz-content-sha256': params.payloadHash,
    'x-amz-date': amzDate,
  };
  if (params.config.sessionToken) {
    headers['x-amz-security-token'] = params.config.sessionToken;
  }
  if (params.extraHeaders) {
    for (const [k, v] of Object.entries(params.extraHeaders)) {
      if (v) headers[k.toLowerCase()] = v.trim();
    }
  }

  const sortedKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k]}\n`).join('');
  const signedHeaders = sortedKeys.join(';');
  const canonicalRequest = [
    params.method,
    params.canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    params.payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${params.config.region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = deriveSigningKey(params.config.secretAccessKey, dateStamp, params.config.region);
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');

  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (k === 'host') continue;
    out[k] = v;
  }
  out.authorization = `AWS4-HMAC-SHA256 Credential=${params.config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return out;
}

/** Generate a short-lived private AWS SigV4 presigned GET URL for an S3-backed media object. */
export function createS3PresignedGetUrl(
  bucket: MediaBucket,
  id: string,
  options?: {
    config?: S3MediaStorageConfig;
    expiresInSeconds?: number;
    contentType?: string;
    contentDisposition?: string;
    now?: Date;
  },
): { url: string; expiresInSeconds: number } {
  const config = options?.config ?? resolveS3MediaStorageConfig();
  if (!config) {
    throw new Error('S3 media storage is not enabled');
  }
  const key = buildS3ObjectKey(bucket, id, config);
  const { url, canonicalUri } = buildS3TargetUrl(config, key);
  const expiresInSeconds = Math.max(
    MIN_PRESIGN_TTL_SECONDS,
    Math.min(MAX_PRESIGN_TTL_SECONDS, options?.expiresInSeconds ?? config.presignTtlSeconds),
  );
  const { amzDate, dateStamp } = formatAmzDate(options?.now ?? new Date());
  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;

  const queryParams: Array<[string, string]> = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${config.accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expiresInSeconds)],
    ['X-Amz-SignedHeaders', 'host'],
  ];
  if (config.sessionToken) {
    queryParams.push(['X-Amz-Security-Token', config.sessionToken]);
  }
  if (options?.contentType) {
    queryParams.push(['response-content-type', options.contentType]);
  }
  if (options?.contentDisposition) {
    queryParams.push(['response-content-disposition', options.contentDisposition]);
  }

  queryParams.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const canonicalQuery = queryParams.map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`).join('&');
  const canonicalHeaders = `host:${url.host}\n`;
  const canonicalRequest = [
    'GET',
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = deriveSigningKey(config.secretAccessKey, dateStamp, config.region);
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');

  return {
    url: `${url.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`,
    expiresInSeconds,
  };
}

export async function putS3MediaObject(params: {
  bucket: MediaBucket;
  id: string;
  buffer: Buffer;
  contentType: string;
  config?: S3MediaStorageConfig;
}): Promise<{ key: string }> {
  const config = params.config ?? resolveS3MediaStorageConfig();
  if (!config) throw new Error('S3 media storage is not enabled');
  const key = buildS3ObjectKey(params.bucket, params.id, config);
  const { url, canonicalUri } = buildS3TargetUrl(config, key);
  const extraHeaders: Record<string, string> = {
    'content-type': params.contentType,
  };
  if (config.sse) {
    extraHeaders['x-amz-server-side-encryption'] = config.sse;
  }
  const headers = buildSignedS3Headers({
    method: 'PUT',
    config,
    canonicalUri,
    host: url.host,
    payloadHash: sha256Hex(params.buffer),
    extraHeaders,
  });

  const res = await fetch(url, {
    method: 'PUT',
    headers,
    body: new Uint8Array(params.buffer),
    signal: AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 240);
    throw new Error(`S3 media PUT failed (${res.status}): ${detail || res.statusText}`);
  }
  return { key };
}

async function readResponseWithLimit(
  res: Response,
  id: string,
  maxBytes: number,
): Promise<Buffer> {
  const declaredLen = Number.parseInt(res.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw Object.assign(
      new Error(`Media ${JSON.stringify(id)} exceeds read limit: ${declaredLen} bytes, limit ${maxBytes} bytes`),
      { code: 'MEDIA_READ_LIMIT', size: declaredLen, maxBytes },
    );
  }
  if (!res.body) {
    return Buffer.alloc(0);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw Object.assign(
          new Error(`Media ${JSON.stringify(id)} exceeds read limit: ${total} bytes, limit ${maxBytes} bytes`),
          { code: 'MEDIA_READ_LIMIT', size: total, maxBytes },
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export async function headS3MediaObject(params: {
  bucket: MediaBucket;
  id: string;
  maxBytes: number;
  config?: S3MediaStorageConfig;
}): Promise<{ size: number; contentType?: string }> {
  const config = params.config ?? resolveS3MediaStorageConfig();
  if (!config) throw new Error('S3 media storage is not enabled');
  const key = buildS3ObjectKey(params.bucket, params.id, config);
  const { url, canonicalUri } = buildS3TargetUrl(config, key);
  const headers = buildSignedS3Headers({
    method: 'HEAD',
    config,
    canonicalUri,
    host: url.host,
    payloadHash: sha256Hex(''),
  });

  const res = await fetch(url, {
    method: 'HEAD',
    headers,
    signal: AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS),
  });
  if (res.status === 404) {
    throw Object.assign(new Error(`Media object not found: ${params.id}`), { code: 'ENOENT' });
  }
  if (!res.ok) {
    throw new Error(`S3 media HEAD failed (${res.status}): ${res.statusText}`);
  }
  const size = Number.parseInt(res.headers.get('content-length') ?? '', 10);
  if (!Number.isFinite(size) || size < 0 || size > params.maxBytes) {
    throw Object.assign(
      new Error(`Media ${JSON.stringify(params.id)} exceeds read limit or has invalid size`),
      { code: 'MEDIA_READ_LIMIT', size, maxBytes: params.maxBytes },
    );
  }
  return {
    size,
    contentType: res.headers.get('content-type') ?? undefined,
  };
}

export async function getS3MediaObject(params: {
  bucket: MediaBucket;
  id: string;
  maxBytes: number;
  config?: S3MediaStorageConfig;
}): Promise<{ buffer: Buffer; size: number; contentType?: string }> {
  const config = params.config ?? resolveS3MediaStorageConfig();
  if (!config) throw new Error('S3 media storage is not enabled');
  const key = buildS3ObjectKey(params.bucket, params.id, config);
  const { url, canonicalUri } = buildS3TargetUrl(config, key);
  const headers = buildSignedS3Headers({
    method: 'GET',
    config,
    canonicalUri,
    host: url.host,
    payloadHash: sha256Hex(''),
  });

  const res = await fetch(url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS),
  });
  if (res.status === 404) {
    throw Object.assign(new Error(`Media object not found: ${params.id}`), { code: 'ENOENT' });
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 240);
    throw new Error(`S3 media GET failed (${res.status}): ${detail || res.statusText}`);
  }
  const bytes = await readResponseWithLimit(res, params.id, params.maxBytes);
  return {
    buffer: bytes,
    size: bytes.byteLength,
    contentType: res.headers.get('content-type') ?? undefined,
  };
}

export async function deleteS3MediaObject(params: {
  bucket: MediaBucket;
  id: string;
  config?: S3MediaStorageConfig;
}): Promise<void> {
  const config = params.config ?? resolveS3MediaStorageConfig();
  if (!config) return;
  const key = buildS3ObjectKey(params.bucket, params.id, config);
  const { url, canonicalUri } = buildS3TargetUrl(config, key);
  const headers = buildSignedS3Headers({
    method: 'DELETE',
    config,
    canonicalUri,
    host: url.host,
    payloadHash: sha256Hex(''),
  });
  const res = await fetch(url, {
    method: 'DELETE',
    headers,
    signal: AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS),
  });
  if (!res.ok && res.status !== 404) {
    log.warn({ bucket: params.bucket, id: params.id, status: res.status }, `S3 media DELETE returned ${res.status}`);
  }
}

let lastLocalPruneAtMs = 0;

/**
 * Best-effort local disk TTL and quota cleanup for saved browser screenshots
 * (`browser-shot-*` inside the outbound bucket). Throttled so it never adds
 * hot-path overhead; disabled when `XOPC_MEDIA_LOCAL_TTL_DAYS=0`.
 */
export async function pruneExpiredLocalBrowserScreenshots(options?: {
  force?: boolean;
  nowMs?: number;
  ttlDays?: number;
  maxTotalBytes?: number;
  env?: NodeJS.ProcessEnv;
}): Promise<{ deletedCount: number; freedBytes: number }> {
  const nowMs = options?.nowMs ?? Date.now();
  if (!options?.force && nowMs - lastLocalPruneAtMs < PRUNE_MIN_INTERVAL_MS) {
    return { deletedCount: 0, freedBytes: 0 };
  }
  lastLocalPruneAtMs = nowMs;

  const env = options?.env ?? process.env;
  const rawTtl = Number.parseInt((env.XOPC_MEDIA_LOCAL_TTL_DAYS ?? '').trim(), 10);
  const ttlDays = options?.ttlDays ?? (Number.isFinite(rawTtl) ? rawTtl : DEFAULT_LOCAL_SCREENSHOT_TTL_DAYS);
  if (ttlDays <= 0) return { deletedCount: 0, freedBytes: 0 };

  const maxTotalBytes = options?.maxTotalBytes ?? DEFAULT_LOCAL_SCREENSHOT_MAX_BYTES;
  const cutoffMs = nowMs - ttlDays * 24 * 60 * 60 * 1000;
  const dir = getMediaBucketDir('outbound');

  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return { deletedCount: 0, freedBytes: 0 };
  }

  const entries: Array<{ path: string; size: number; mtimeMs: number }> = [];
  for (const name of names) {
    if (!name.startsWith(BROWSER_SCREENSHOT_FILE_PREFIX)) continue;
    const fullPath = join(dir, name);
    try {
      const info = await stat(fullPath);
      if (info.isFile()) {
        entries.push({ path: fullPath, size: info.size, mtimeMs: info.mtimeMs });
      }
    } catch {
      // Ignore concurrently deleted files.
    }
  }

  let deletedCount = 0;
  let freedBytes = 0;
  const remaining: typeof entries = [];

  for (const entry of entries) {
    if (entry.mtimeMs < cutoffMs) {
      await rm(entry.path, { force: true }).catch(() => {});
      deletedCount += 1;
      freedBytes += entry.size;
    } else {
      remaining.push(entry);
    }
  }

  let totalBytes = remaining.reduce((sum, item) => sum + item.size, 0);
  if (totalBytes > maxTotalBytes) {
    remaining.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of remaining) {
      if (totalBytes <= maxTotalBytes) break;
      await rm(entry.path, { force: true }).catch(() => {});
      totalBytes -= entry.size;
      deletedCount += 1;
      freedBytes += entry.size;
    }
  }

  return { deletedCount, freedBytes };
}
