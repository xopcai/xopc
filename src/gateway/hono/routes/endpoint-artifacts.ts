import type { Hono } from 'hono';

import {
  ArtifactBrokerError,
  LocalGatewayArtifactBroker,
  SANDBOX_ARTIFACT_MAX_BYTES,
  type ArtifactBroker,
} from '../../../endpoint-tools/artifact-broker.js';

export interface EndpointArtifactRouteHost {
  artifactBroker?: ArtifactBroker;
  endpointTools?: { artifactBroker?: ArtifactBroker };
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
      c.header('Content-Type', metadata.mimeType);
      c.header('Content-Length', String(metadata.size));
      c.header('ETag', `"${metadata.sha256}"`);
      c.header('Cache-Control', 'private, no-store');
      const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      return c.body(body);
    } catch (error) {
      const code = error instanceof ArtifactBrokerError ? error.code : 'DOWNLOAD_FAILED';
      const status = code === 'ARTIFACT_NOT_FOUND' ? 404 : 403;
      return c.json({ ok: false, error: { code, message: error instanceof Error ? error.message : 'Download failed' } }, status);
    }
  });
}
