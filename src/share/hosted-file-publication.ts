import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, realpath, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';

import { isPathUnderWorkspace } from '../gateway/workspace-editor-path.js';
import { resolveMimeType } from './share-store.js';
import type {
  HostedPublicationPublisher,
  HostedShareBinding,
  HostedShareBindingStore,
} from './hosted-session-share.js';

export const HOSTED_FILE_MAX_BYTES = 50 * 1024 * 1024;
export const HOSTED_MEDIA_MAX_BYTES = 100 * 1024 * 1024;

export const HOSTED_FILE_ARTIFACT_ALLOWED_MIMES = new Set<string>([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/ogg',
  'audio/webm',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

export type HostedFilePreviewMode =
  | 'inline_image'
  | 'inline_pdf'
  | 'inline_media'
  | 'markdown_doc'
  | 'download_only';

export interface HostedFileArtifactManifest {
  schemaVersion: 1;
  kind: 'file_artifact';
  title: string;
  snapshotAt: string;
  description?: string;
  sourceHint?: 'workspace' | 'space_library' | 'chat_attachment';
  file: {
    id: 'primary';
    fileName: string;
    mimeType: string;
    size: number;
    sha256: string;
  };
  preview: {
    mode: HostedFilePreviewMode;
  };
  aigc?: {
    generatedByAi: boolean;
    producer?: string;
  };
}

export interface HostedFileArtifactSnapshot {
  kind: 'file_artifact';
  sourceId: string;
  sourceVersion: string;
  title: string;
  manifest: HostedFileArtifactManifest;
  assets: Array<{ id: 'primary'; path: string; size: number }>;
}

export class HostedFileArtifactError extends Error {
  constructor(
    message: string,
    readonly code: 'unsupported_hosted_mime' | 'file_too_large_for_hosted' | 'invalid_hosted_file',
  ) {
    super(message);
    this.name = 'HostedFileArtifactError';
  }
}

export function isHostedFileArtifactEligible(mimeType: string, size: number): {
  eligible: boolean;
  reason?: 'unsupported_hosted_mime' | 'file_too_large_for_hosted';
  limitBytes?: number;
} {
  const normalized = normalizeMime(mimeType);
  if (!HOSTED_FILE_ARTIFACT_ALLOWED_MIMES.has(normalized)) {
    return { eligible: false, reason: 'unsupported_hosted_mime' };
  }
  const limitBytes = isMediaMime(normalized) ? HOSTED_MEDIA_MAX_BYTES : HOSTED_FILE_MAX_BYTES;
  if (size > limitBytes) {
    return { eligible: false, reason: 'file_too_large_for_hosted', limitBytes };
  }
  return { eligible: true, limitBytes };
}

export interface BuildHostedFileArtifactInput {
  workspaceRoot?: string;
  absolutePath: string;
  fileName?: string;
  mimeType?: string;
  title?: string;
  description?: string;
  sourceHint?: 'workspace' | 'space_library' | 'chat_attachment';
  sourceId?: string;
  generatedByAi?: boolean;
}

export class HostedFileArtifactBuilder {
  async build(input: BuildHostedFileArtifactInput): Promise<HostedFileArtifactSnapshot> {
    const absPath = resolve(input.absolutePath);
    const lst = await lstat(absPath).catch(() => null);
    if (!lst) throw new HostedFileArtifactError('File not found', 'invalid_hosted_file');
    if (lst.isSymbolicLink()) {
      throw new HostedFileArtifactError('Symbolic links are not allowed in hosted file shares', 'invalid_hosted_file');
    }
    const realAbs = await realpath(absPath);
    if (input.workspaceRoot) {
      const realRoot = await realpath(resolve(input.workspaceRoot));
      if (!isPathUnderWorkspace(realRoot, realAbs)) {
        throw new HostedFileArtifactError('File path escapes workspace boundary', 'invalid_hosted_file');
      }
    }
    const st = await stat(realAbs);
    if (!st.isFile()) {
      throw new HostedFileArtifactError('Target must be a regular file', 'invalid_hosted_file');
    }

    const displayFileName = sanitizeFileName(input.fileName ?? basename(realAbs));
    const mimeType = normalizeMime(input.mimeType ?? resolveMimeType(displayFileName));
    const check = isHostedFileArtifactEligible(mimeType, st.size);
    if (!check.eligible) {
      if (check.reason === 'file_too_large_for_hosted') {
        throw new HostedFileArtifactError(
          `File exceeds hosted share limit (${Math.round((check.limitBytes ?? HOSTED_FILE_MAX_BYTES) / (1024 * 1024))} MB)`,
          'file_too_large_for_hosted',
        );
      }
      throw new HostedFileArtifactError(
        `File type "${mimeType}" is not supported for hosted sharing`,
        'unsupported_hosted_mime',
      );
    }

    const sha256 = await checksumFile(realAbs);
    const title = (input.title?.trim() || displayFileName).slice(0, 200);
    const description = input.description?.trim() ? input.description.trim().slice(0, 1_000) : undefined;
    const manifest: HostedFileArtifactManifest = {
      schemaVersion: 1,
      kind: 'file_artifact',
      title,
      snapshotAt: new Date().toISOString(),
      ...(description ? { description } : {}),
      ...(input.sourceHint ? { sourceHint: input.sourceHint } : {}),
      file: {
        id: 'primary',
        fileName: displayFileName,
        mimeType,
        size: st.size,
        sha256,
      },
      preview: {
        mode: previewModeForMime(mimeType),
      },
      ...(input.generatedByAi !== undefined
        ? { aigc: { generatedByAi: input.generatedByAi, producer: 'xopc' } }
        : {}),
    };

    return {
      kind: 'file_artifact',
      sourceId: input.sourceId ?? realAbs,
      sourceVersion: `${st.mtimeMs}:${st.size}:${sha256.slice(0, 12)}`,
      title,
      manifest,
      assets: [{ id: 'primary', path: realAbs, size: st.size }],
    };
  }
}

export async function publishHostedFileArtifact(
  input: BuildHostedFileArtifactInput & {
    ttlMs?: number;
    maxViews?: number | null;
    workspaceRoot?: string;
    conversationId?: string;
    agentId?: string;
  },
  deps: {
    builder: HostedFileArtifactBuilder;
    publisher: HostedPublicationPublisher;
    bindings: HostedShareBindingStore;
  },
): Promise<{ binding: HostedShareBinding; snapshot: HostedFileArtifactSnapshot }> {
  const snapshot = await deps.builder.build(input);
  const result = await deps.publisher.createPublication(
    { kind: 'file_artifact', manifest: snapshot.manifest, assets: snapshot.assets },
    {
      ttlMs: input.ttlMs ?? 7 * 86_400_000,
      maxViews: input.maxViews !== undefined ? input.maxViews : null,
    },
  );
  const now = new Date().toISOString();
  const binding: HostedShareBinding = {
    ...result,
    kind: 'file_artifact',
    source: { kind: 'file', id: snapshot.sourceId, version: snapshot.sourceVersion },
    revisionSources: {
      [String(result.snapshotRevision)]: { kind: 'file', id: snapshot.sourceId, version: snapshot.sourceVersion },
    },
    workspaceContext: {
      workspaceRoot: input.workspaceRoot,
      conversationId: input.conversationId,
      agentId: input.agentId,
    },
    title: snapshot.title,
    description: snapshot.manifest.description ?? null,
    attachmentCount: 1,
    attachmentIds: ['primary'],
    createdAt: now,
    updatedAt: now,
    revoked: false,
  };
  await deps.bindings.upsert(binding);
  return { binding, snapshot };
}

function isMediaMime(mime: string): boolean {
  return mime.startsWith('audio/') || mime.startsWith('video/');
}

function normalizeMime(value: string): string {
  return value.split(';')[0]?.trim().toLowerCase() ?? 'application/octet-stream';
}

function previewModeForMime(mime: string): HostedFilePreviewMode {
  if (mime.startsWith('image/')) return 'inline_image';
  if (mime === 'application/pdf') return 'inline_pdf';
  if (mime.startsWith('audio/') || mime.startsWith('video/')) return 'inline_media';
  if (mime === 'text/markdown') return 'markdown_doc';
  return 'download_only';
}

function sanitizeFileName(value: string): string {
  return basename(value.replaceAll('\\', '/')).replace(/[\u0000-\u001f\u007f]/g, '_').trim().slice(0, 200) || 'file';
}

async function checksumFile(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
