import type { Hono } from 'hono';

import {
  ArtifactBrokerError,
  LocalGatewayArtifactBroker,
  SANDBOX_ARTIFACT_MAX_BYTES,
  type ArtifactBroker,
} from '../../../endpoint-tools/artifact-broker.js';
import type { AuthenticatedRouteDeps } from './deps.js';

export interface EndpointArtifactRouteHost {
  artifactBroker?: ArtifactBroker;
  endpointTools?: { artifactBroker?: ArtifactBroker };
}

function resolveAnyBroker(service: EndpointArtifactRouteHost): ArtifactBroker | undefined {
  return service.artifactBroker ?? service.endpointTools?.artifactBroker;
}

function sanitizeDownloadFileName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f"\\/]/g, '_').trim().slice(0, 180);
  return cleaned || undefined;
}

function contentDispositionAttachment(fileName: string): string {
  const asciiFallback = fileName.replace(/[^\x20-\x7e]/g, '_') || 'artifact.bin';
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

async function readBoundedRequestBytes(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ArtifactBrokerError('ARTIFACT_TOO_LARGE', 'Artifact upload exceeds maximum allowed bytes');
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

function resolveLocalBroker(service: EndpointArtifactRouteHost): LocalGatewayArtifactBroker | undefined {
  const candidate = service.artifactBroker ?? service.endpointTools?.artifactBroker;
  return candidate instanceof LocalGatewayArtifactBroker ? candidate : undefined;
}

/**
 * Capability-token presigned upload/download routes mirroring S3/R2 presigned URLs.
 * Security relies on single-use / short-TTL 256-bit random tokens issued only by the Brain's ArtifactBroker.
 */
export function registerPublicEndpointArtifactRoutes(app: Hono, service: EndpointArtifactRouteHost): void {
  app.put('/api/endpoint-artifacts/presigned/:token', async (c) => {
    const broker = resolveLocalBroker(service);
    if (!broker) {
      return c.json({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'Local artifact broker is not active' } }, 404);
    }
    const token = c.req.param('token');
    const slotLimit = broker.getUploadSlotMaxBytes(token) ?? SANDBOX_ARTIFACT_MAX_BYTES;
    const declaredLength = Number(c.req.header('content-length') ?? 0);
    if (Number.isFinite(declaredLength) && declaredLength > slotLimit) {
      return c.json({ ok: false, error: { code: 'ARTIFACT_TOO_LARGE', message: 'Artifact exceeds slot limit' } }, 413);
    }
    try {
      const bytes = await readBoundedRequestBytes(c.req.raw.body, slotLimit);
      const uploaded = await broker.receivePresignedUpload({
        token,
        bytes,
        mimeType: c.req.header('content-type'),
      });
      c.header('Cache-Control', 'no-store');
      c.header('ETag', `"${uploaded.sha256}"`);
      return c.json({ ok: true, sha256: uploaded.sha256, size: uploaded.size }, 200);
    } catch (error) {
      const code = error instanceof ArtifactBrokerError ? error.code : 'UPLOAD_FAILED';
      const status = code === 'ARTIFACT_TOO_LARGE'
        ? 413
        : code === 'ARTIFACT_TOKEN_INVALID' || code === 'ARTIFACT_TOKEN_EXPIRED'
          ? 403
          : 400;
      return c.json({ ok: false, error: { code, message: error instanceof Error ? error.message : 'Upload failed' } }, status);
    }
  });

  app.get('/api/endpoint-artifacts/presigned/:token', async (c) => {
    const broker = resolveLocalBroker(service);
    if (!broker) {
      return c.json({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'Local artifact broker is not active' } }, 404);
    }
    const token = c.req.param('token');
    try {
      const { bytes, metadata } = await broker.readPresignedDownload(token);
      const requestedName = sanitizeDownloadFileName(c.req.query('filename'));
      c.header('Content-Type', metadata.mimeType);
      c.header('Content-Length', String(metadata.size));
      c.header('ETag', `"${metadata.sha256}"`);
      c.header('Cache-Control', 'private, no-store');
      if (requestedName) {
        c.header('Content-Disposition', contentDispositionAttachment(requestedName));
      }
      const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      return c.body(body);
    } catch (error) {
      const code = error instanceof ArtifactBrokerError ? error.code : 'DOWNLOAD_FAILED';
      const status = code === 'ARTIFACT_NOT_FOUND' ? 404 : 403;
      return c.json({ ok: false, error: { code, message: error instanceof Error ? error.message : 'Download failed' } }, status);
    }
  });
}

/**
 * Authenticated user-facing route issuing short-lived download grants for exported artifacts.
 * Works uniformly with `LocalGatewayArtifactBroker` and cloud `S3ArtifactBroker`.
 */
export function registerAuthenticatedEndpointArtifactRoutes(
  authenticated: Hono,
  deps: AuthenticatedRouteDeps,
): void {
  authenticated.post('/api/endpoint-tools/artifacts/:sha256/download-grant', async (c) => {
    const broker = resolveAnyBroker(deps.service);
    if (!broker) {
      return c.json({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'Artifact broker is not active' } }, 404);
    }
    const sha256 = c.req.param('sha256').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(sha256)) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid artifact sha256' } }, 400);
    }
    const body = await c.req.json().catch(() => ({})) as { fileName?: string };
    const safeFileName = sanitizeDownloadFileName(typeof body.fileName === 'string' ? body.fileName : undefined);
    try {
      const grant = await broker.createDownloadGrant(`artifact://sha256/${sha256}`, { ttlMs: 60_000 });
      let downloadUrl = grant.downloadUrl;
      if (safeFileName && downloadUrl.includes('/api/endpoint-artifacts/presigned/')) {
        const separator = downloadUrl.includes('?') ? '&' : '?';
        downloadUrl = `${downloadUrl}${separator}filename=${encodeURIComponent(safeFileName)}`;
      }
      return c.json({
        ok: true,
        payload: {
          artifactUri: grant.artifactUri,
          downloadUrl,
          mimeType: grant.mimeType,
          expectedSize: grant.expectedSize,
          expiresAt: grant.expiresAt,
        },
      });
    } catch (error) {
      const code = error instanceof ArtifactBrokerError ? error.code : 'DOWNLOAD_GRANT_FAILED';
      const status = code === 'ARTIFACT_NOT_FOUND' ? 404 : 400;
      return c.json({ ok: false, error: { code, message: error instanceof Error ? error.message : 'Download grant failed' } }, status);
    }
  });
}
