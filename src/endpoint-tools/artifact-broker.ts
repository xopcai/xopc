import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { artifactUriSchema, type ArtifactUri } from '@xopcai/endpoint-tools-protocol';

export const SANDBOX_ARTIFACT_MAX_BYTES = 100 * 1024 * 1024;
const DEFAULT_PRESIGNED_TTL_MS = 5 * 60_000;

export interface ArtifactMetadata {
  artifactUri: ArtifactUri;
  sha256: string;
  size: number;
  mimeType: string;
  createdAt: number;
}

export interface PresignedUploadSlot {
  slotId: string;
  uploadUrl: string;
  expiresAt: number;
  maxBytes: number;
}

export interface PresignedDownloadGrant {
  artifactUri: ArtifactUri;
  downloadUrl: string;
  expectedSha256: string;
  expectedSize: number;
  mimeType: string;
  expiresAt: number;
}

/**
 * Pluggable artifact broker port (ADR 0004):
 * - Standalone / dev Gateway uses `LocalGatewayArtifactBroker` (content-addressed disk + HTTP presigned tokens).
 * - `xopc-cloud` injects an S3 / R2 / OSS presigned-URL broker without changing Agent tools.
 */
export interface ArtifactBroker {
  createUploadSlot(params?: { maxBytes?: number; ttlMs?: number; endpointId?: string }): Promise<PresignedUploadSlot>;
  finalizeUpload(
    slotId: string,
    reported: { artifactUri: string; sha256: string; size: number; mimeType: string },
  ): Promise<ArtifactMetadata>;
  createDownloadGrant(
    artifactUri: string,
    params?: { ttlMs?: number; endpointId?: string },
  ): Promise<PresignedDownloadGrant>;
  getMetadata(artifactUri: string): Promise<ArtifactMetadata | undefined>;
}

export class ArtifactBrokerError extends Error {
  constructor(
    readonly code:
      | 'ARTIFACT_TOKEN_INVALID'
      | 'ARTIFACT_TOKEN_EXPIRED'
      | 'ARTIFACT_TOO_LARGE'
      | 'ARTIFACT_UPLOAD_INCOMPLETE'
      | 'ARTIFACT_INTEGRITY_MISMATCH'
      | 'ARTIFACT_NOT_FOUND',
    message: string,
  ) {
    super(message);
    this.name = 'ArtifactBrokerError';
  }
}

interface UploadSlotRecord {
  slotId: string;
  token: string;
  expiresAt: number;
  maxBytes: number;
  stagingPath: string;
  uploaded?: {
    sha256: string;
    size: number;
    mimeType: string;
  };
}

interface DownloadGrantRecord {
  token: string;
  artifactUri: ArtifactUri;
  sha256: string;
  expiresAt: number;
}

function safeEqualToken(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export class LocalGatewayArtifactBroker implements ArtifactBroker {
  private readonly casDir: string;
  private readonly stagingDir: string;
  private readonly metaDir: string;
  private readonly uploadSlotsById = new Map<string, UploadSlotRecord>();
  private readonly uploadSlotsByToken = new Map<string, UploadSlotRecord>();
  private readonly downloadGrantsByToken = new Map<string, DownloadGrantRecord>();
  private readonly metadataCache = new Map<ArtifactUri, ArtifactMetadata>();

  constructor(
    private readonly options: {
      rootDir: string;
      resolveBaseUrl: (context?: { endpointId?: string }) => string;
    },
  ) {
    this.casDir = join(options.rootDir, 'cas');
    this.stagingDir = join(options.rootDir, 'staging');
    this.metaDir = join(options.rootDir, 'meta');
  }

  private pruneExpired(now = Date.now()): void {
    for (const [id, slot] of this.uploadSlotsById) {
      if (slot.expiresAt <= now) {
        this.uploadSlotsById.delete(id);
        this.uploadSlotsByToken.delete(slot.token);
        void unlink(slot.stagingPath).catch(() => {});
      }
    }
    for (const [token, grant] of this.downloadGrantsByToken) {
      if (grant.expiresAt <= now) {
        this.downloadGrantsByToken.delete(token);
      }
    }
  }

  private blobPath(sha256: string): string {
    return join(this.casDir, sha256.slice(0, 2), sha256);
  }

  private metaPath(sha256: string): string {
    return join(this.metaDir, `${sha256}.json`);
  }

  async createUploadSlot(params?: { maxBytes?: number; ttlMs?: number; endpointId?: string }): Promise<PresignedUploadSlot> {
    const now = Date.now();
    this.pruneExpired(now);
    await mkdir(this.stagingDir, { recursive: true, mode: 0o700 });

    const slotId = randomUUID();
    const token = randomBytes(32).toString('base64url');
    const maxBytes = Math.max(1, Math.min(SANDBOX_ARTIFACT_MAX_BYTES, params?.maxBytes ?? SANDBOX_ARTIFACT_MAX_BYTES));
    const expiresAt = now + (params?.ttlMs ?? DEFAULT_PRESIGNED_TTL_MS);
    const stagingPath = join(this.stagingDir, `${slotId}.part`);

    const record: UploadSlotRecord = {
      slotId,
      token,
      expiresAt,
      maxBytes,
      stagingPath,
    };
    this.uploadSlotsById.set(slotId, record);
    this.uploadSlotsByToken.set(token, record);

    const base = this.options.resolveBaseUrl({ endpointId: params?.endpointId }).replace(/\/+$/, '');
    return {
      slotId,
      uploadUrl: `${base}/api/endpoint-artifacts/presigned/${encodeURIComponent(token)}`,
      expiresAt,
      maxBytes,
    };
  }

  /**
   * Called by the Gateway HTTP `PUT /api/endpoint-artifacts/presigned/:token` route.
   * Consumes the one-time upload token and records the server-verified SHA-256 digest.
   */
  async receivePresignedUpload(params: {
    token: string;
    bytes: Uint8Array;
    mimeType?: string;
    now?: number;
  }): Promise<{ sha256: string; size: number }> {
    const now = params.now ?? Date.now();
    const slot = this.uploadSlotsByToken.get(params.token);
    if (!slot || !safeEqualToken(slot.token, params.token)) {
      throw new ArtifactBrokerError('ARTIFACT_TOKEN_INVALID', 'Invalid or already consumed presigned upload token');
    }
    // Single-use token consumption before async I/O prevents concurrent replay.
    this.uploadSlotsByToken.delete(params.token);
    if (slot.expiresAt <= now) {
      this.uploadSlotsById.delete(slot.slotId);
      throw new ArtifactBrokerError('ARTIFACT_TOKEN_EXPIRED', 'Presigned upload token has expired');
    }
    if (params.bytes.byteLength > slot.maxBytes) {
      this.uploadSlotsById.delete(slot.slotId);
      throw new ArtifactBrokerError('ARTIFACT_TOO_LARGE', 'Artifact exceeds the slot byte budget');
    }

    await mkdir(dirname(slot.stagingPath), { recursive: true, mode: 0o700 });
    await writeFile(slot.stagingPath, params.bytes, { mode: 0o600 });
    const sha256 = createHash('sha256').update(params.bytes).digest('hex');
    slot.uploaded = {
      sha256,
      size: params.bytes.byteLength,
      mimeType: params.mimeType?.split(';', 1)[0]?.trim() || 'application/octet-stream',
    };
    return { sha256, size: params.bytes.byteLength };
  }

  getUploadSlotMaxBytes(token: string, now = Date.now()): number | undefined {
    const slot = this.uploadSlotsByToken.get(token);
    if (!slot || slot.expiresAt <= now) return undefined;
    return slot.maxBytes;
  }

  async finalizeUpload(
    slotId: string,
    reported: { artifactUri: string; sha256: string; size: number; mimeType: string },
  ): Promise<ArtifactMetadata> {
    const slot = this.uploadSlotsById.get(slotId);
    this.uploadSlotsById.delete(slotId);
    if (slot) this.uploadSlotsByToken.delete(slot.token);

    if (!slot?.uploaded) {
      if (slot) await unlink(slot.stagingPath).catch(() => {});
      throw new ArtifactBrokerError('ARTIFACT_UPLOAD_INCOMPLETE', 'Endpoint did not upload bytes to the presigned slot');
    }

    const parsedUri = artifactUriSchema.safeParse(reported.artifactUri);
    if (
      !parsedUri.success
      || slot.uploaded.sha256 !== reported.sha256
      || slot.uploaded.size !== reported.size
      || parsedUri.data !== `artifact://sha256/${slot.uploaded.sha256}`
    ) {
      await unlink(slot.stagingPath).catch(() => {});
      throw new ArtifactBrokerError(
        'ARTIFACT_INTEGRITY_MISMATCH',
        'Server-computed SHA-256 or byte size does not match endpoint report',
      );
    }

    const finalBlobPath = this.blobPath(slot.uploaded.sha256);
    await mkdir(dirname(finalBlobPath), { recursive: true, mode: 0o700 });
    await mkdir(this.metaDir, { recursive: true, mode: 0o700 });
    await rename(slot.stagingPath, finalBlobPath);

    const metadata: ArtifactMetadata = {
      artifactUri: parsedUri.data,
      sha256: slot.uploaded.sha256,
      size: slot.uploaded.size,
      mimeType: reported.mimeType || slot.uploaded.mimeType,
      createdAt: Date.now(),
    };
    this.metadataCache.set(metadata.artifactUri, metadata);
    await writeFile(this.metaPath(metadata.sha256), JSON.stringify(metadata), { mode: 0o600 });
    return metadata;
  }

  async getMetadata(rawUri: string): Promise<ArtifactMetadata | undefined> {
    const parsed = artifactUriSchema.safeParse(rawUri);
    if (!parsed.success) return undefined;
    const cached = this.metadataCache.get(parsed.data);
    if (cached) return cached;
    const sha256 = parsed.data.slice('artifact://sha256/'.length);
    try {
      const raw = JSON.parse(await readFile(this.metaPath(sha256), 'utf8')) as ArtifactMetadata;
      await stat(this.blobPath(sha256));
      this.metadataCache.set(parsed.data, raw);
      return raw;
    } catch {
      return undefined;
    }
  }

  async createDownloadGrant(
    rawUri: string,
    params?: { ttlMs?: number; endpointId?: string },
  ): Promise<PresignedDownloadGrant> {
    const now = Date.now();
    this.pruneExpired(now);
    const meta = await this.getMetadata(rawUri);
    if (!meta) {
      throw new ArtifactBrokerError('ARTIFACT_NOT_FOUND', `Unknown artifact handle: ${rawUri}`);
    }
    const token = randomBytes(32).toString('base64url');
    const expiresAt = now + (params?.ttlMs ?? DEFAULT_PRESIGNED_TTL_MS);
    this.downloadGrantsByToken.set(token, {
      token,
      artifactUri: meta.artifactUri,
      sha256: meta.sha256,
      expiresAt,
    });
    const base = this.options.resolveBaseUrl({ endpointId: params?.endpointId }).replace(/\/+$/, '');
    return {
      artifactUri: meta.artifactUri,
      downloadUrl: `${base}/api/endpoint-artifacts/presigned/${encodeURIComponent(token)}`,
      expectedSha256: meta.sha256,
      expectedSize: meta.size,
      mimeType: meta.mimeType,
      expiresAt,
    };
  }

  async readPresignedDownload(token: string, now = Date.now()): Promise<{ bytes: Buffer; metadata: ArtifactMetadata }> {
    const grant = this.downloadGrantsByToken.get(token);
    if (!grant || !safeEqualToken(grant.token, token)) {
      throw new ArtifactBrokerError('ARTIFACT_TOKEN_INVALID', 'Invalid presigned download token');
    }
    if (grant.expiresAt <= now) {
      this.downloadGrantsByToken.delete(token);
      throw new ArtifactBrokerError('ARTIFACT_TOKEN_EXPIRED', 'Presigned download token has expired');
    }
    const metadata = await this.getMetadata(grant.artifactUri);
    if (!metadata) {
      throw new ArtifactBrokerError('ARTIFACT_NOT_FOUND', 'Artifact blob is missing');
    }
    const bytes = await readFile(this.blobPath(metadata.sha256));
    return { bytes, metadata };
  }

  async clearStaging(): Promise<void> {
    this.uploadSlotsById.clear();
    this.uploadSlotsByToken.clear();
    this.downloadGrantsByToken.clear();
    await rm(this.stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}
