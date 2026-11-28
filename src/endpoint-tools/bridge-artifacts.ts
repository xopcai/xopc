import { createHash, randomUUID } from 'node:crypto';
import { constants, mkdirSync, realpathSync, type Stats } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { EndpointToolDefinition } from '@xopcai/endpoint-tools-client';
import {
  endpointArtifactExportDescriptor,
  endpointArtifactImportDescriptor,
} from '@xopcai/endpoint-tools-protocol';

const BRIDGE_ARTIFACT_MAX_BYTES = 100 * 1024 * 1024;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

const DEFAULT_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.csv': 'text/csv',
  '.gif': 'image/gif',
  '.html': 'text/html',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.tar': 'application/x-tar',
  '.txt': 'text/plain',
  '.webp': 'image/webp',
  '.xml': 'application/xml',
  '.zip': 'application/zip',
};

function insideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return Boolean(rel) && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
}

function normalizeRelativeSegments(raw: unknown): string[] | null {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 4096) return null;
  const normalized = raw.trim().replaceAll('\\', '/').replace(/^\/+/, '');
  const segments = normalized.split('/');
  if (!normalized || segments.some((seg) => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))) {
    return null;
  }
  return segments;
}

export interface BridgeArtifactToolsOptions {
  rootDir: string;
  maxBytes?: number;
  mimeType?: (extension: string) => string | undefined;
}

/**
 * Exposes `bridge.artifact.export` and `bridge.artifact.import` confined to an explicitly
 * configured directory on a headless `device-host` / hardware bridge node.
 */
export function createBridgeArtifactDefinitions(options: BridgeArtifactToolsOptions): EndpointToolDefinition[] {
  const preparedRoot = resolve(options.rootDir);
  mkdirSync(preparedRoot, { recursive: true });
  const canonicalRoot = realpathSync(preparedRoot);
  const configuredMaxBytes = Math.min(
    Math.max(1, Math.trunc(options.maxBytes ?? BRIDGE_ARTIFACT_MAX_BYTES)),
    BRIDGE_ARTIFACT_MAX_BYTES,
  );
  const resolveMime = (ext: string) =>
    options.mimeType?.(ext) ?? DEFAULT_MIME_BY_EXT[ext] ?? 'application/octet-stream';

  const assertRootIntact = async () => {
    const info = await lstat(canonicalRoot).catch(() => undefined);
    if (!info || !info.isDirectory() || info.isSymbolicLink() || await realpath(canonicalRoot) !== canonicalRoot) {
      throw new Error('ARTIFACT_WORKSPACE_DENIED');
    }
  };

  const exportDef: EndpointToolDefinition = {
    descriptor: endpointArtifactExportDescriptor('bridge'),
    async execute(args, context) {
      try {
        if (typeof args.uploadUrl !== 'string') {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_INVALID_UPLOAD_URL' } }] };
        }
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(args.uploadUrl);
          if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_INVALID_UPLOAD_URL' } }] };
          }
        } catch {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_INVALID_UPLOAD_URL' } }] };
        }

        const segments = normalizeRelativeSegments(args.relativePath);
        if (!segments) {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_PATH_DENIED' } }] };
        }
        await assertRootIntact();
        const targetPath = join(canonicalRoot, ...segments);
        if (!insideRoot(canonicalRoot, targetPath) || await realpath(targetPath).catch(() => '') !== targetPath) {
          const exists = await lstat(targetPath).catch(() => undefined);
          return {
            content: [{ type: 'json', value: { ok: false, error: exists ? 'ARTIFACT_PATH_DENIED' : 'ARTIFACT_NOT_FOUND' } }],
          };
        }

        const info = await lstat(targetPath).catch(() => undefined);
        if (!info || !info.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_NOT_FOUND' } }] };
        }

        const limit = typeof args.maxBytes === 'number' && Number.isFinite(args.maxBytes) && args.maxBytes > 0
          ? Math.min(Math.trunc(args.maxBytes), configuredMaxBytes)
          : configuredMaxBytes;
        if (info.size > limit) {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_TOO_LARGE' } }] };
        }

        const handle = await open(targetPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        const bytes = Buffer.alloc(info.size);
        try {
          const sameFile = (st: Stats) =>
            st.isFile() && st.nlink === 1 && st.dev === info.dev && st.ino === info.ino && st.size === info.size;
          if (!sameFile(await handle.stat())) {
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_FILE_CHANGED' } }] };
          }
          let offset = 0;
          while (offset < bytes.length) {
            context.signal.throwIfAborted();
            const { bytesRead } = await handle.read({ buffer: bytes, offset, length: bytes.length - offset, position: offset });
            if (!bytesRead) break;
            offset += bytesRead;
          }
          if (offset !== bytes.length || !sameFile(await handle.stat())) {
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_FILE_CHANGED' } }] };
          }
          await assertRootIntact();

          const sha256 = createHash('sha256').update(bytes).digest('hex');
          const mimeType = resolveMime(extname(targetPath).toLowerCase());
          const res = await fetch(parsedUrl.href, {
            method: 'PUT',
            headers: {
              'Content-Type': mimeType,
              'X-Artifact-Sha256': sha256,
            },
            body: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
            redirect: 'error',
            signal: context.signal,
          });
          if (!res.ok) {
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_UPLOAD_FAILED' } }] };
          }
          return {
            content: [{
              type: 'json',
              value: {
                ok: true,
                result: {
                  artifactUri: `artifact://sha256/${sha256}`,
                  sha256,
                  size: bytes.byteLength,
                  mimeType,
                },
              },
            }],
          };
        } finally {
          bytes.fill(0);
          await handle.close();
        }
      } catch (error) {
        context.signal.throwIfAborted();
        const code = error instanceof Error && /^ARTIFACT_[A-Z_]+$/.test(error.message)
          ? error.message
          : 'ARTIFACT_EXPORT_FAILED';
        return { content: [{ type: 'json', value: { ok: false, error: code } }] };
      }
    },
  };

  const importDef: EndpointToolDefinition = {
    descriptor: endpointArtifactImportDescriptor('bridge'),
    async execute(args, context) {
      try {
        const expectedSha256 = typeof args.expectedSha256 === 'string' ? args.expectedSha256.trim() : '';
        const artifactUri = typeof args.artifactUri === 'string' ? args.artifactUri.trim() : '';
        if (!SHA256_HEX_RE.test(expectedSha256) || artifactUri !== `artifact://sha256/${expectedSha256}`) {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_INVALID_DIGEST' } }] };
        }
        if (typeof args.downloadUrl !== 'string') {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_INVALID_DOWNLOAD_URL' } }] };
        }
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(args.downloadUrl);
          if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_INVALID_DOWNLOAD_URL' } }] };
          }
        } catch {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_INVALID_DOWNLOAD_URL' } }] };
        }

        const segments = normalizeRelativeSegments(args.relativePath);
        if (!segments) {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_PATH_DENIED' } }] };
        }
        await assertRootIntact();
        const targetPath = join(canonicalRoot, ...segments);
        if (!insideRoot(canonicalRoot, targetPath)) {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_PATH_DENIED' } }] };
        }

        let currentDir = canonicalRoot;
        for (let i = 0; i < segments.length - 1; i += 1) {
          currentDir = join(currentDir, segments[i]!);
          const st = await lstat(currentDir).catch(() => undefined);
          if (!st) break;
          if (!st.isDirectory() || st.isSymbolicLink() || await realpath(currentDir) !== currentDir) {
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_PATH_DENIED' } }] };
          }
        }
        const existingTarget = await lstat(targetPath).catch(() => undefined);
        if (existingTarget && (existingTarget.isSymbolicLink() || existingTarget.isDirectory())) {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_PATH_DENIED' } }] };
        }

        const expectedSize = typeof args.expectedSize === 'number' && Number.isFinite(args.expectedSize) && args.expectedSize >= 0
          ? Math.trunc(args.expectedSize)
          : undefined;
        if (expectedSize !== undefined && expectedSize > configuredMaxBytes) {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_TOO_LARGE' } }] };
        }
        const limit = expectedSize !== undefined ? Math.min(expectedSize, configuredMaxBytes) : configuredMaxBytes;

        const res = await fetch(parsedUrl.href, { method: 'GET', redirect: 'error', signal: context.signal });
        if (!res.ok) {
          return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_DOWNLOAD_FAILED' } }] };
        }

        const chunks: Uint8Array[] = [];
        let total = 0;
        const reader = res.body?.getReader();
        if (reader) {
          try {
            while (true) {
              context.signal.throwIfAborted();
              const { done, value } = await reader.read();
              if (done) break;
              total += value.byteLength;
              if (total > limit) {
                value.fill(0);
                for (const c of chunks) c.fill(0);
                return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_TOO_LARGE' } }] };
              }
              chunks.push(value);
            }
          } finally {
            reader.releaseLock();
          }
        }

        const bytes = Buffer.alloc(total);
        let offset = 0;
        for (const c of chunks) {
          bytes.set(c, offset);
          offset += c.byteLength;
          c.fill(0);
        }

        try {
          if (expectedSize !== undefined && bytes.byteLength !== expectedSize) {
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_INTEGRITY_FAILED' } }] };
          }
          const actualSha256 = createHash('sha256').update(bytes).digest('hex');
          if (actualSha256 !== expectedSha256) {
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_INTEGRITY_FAILED' } }] };
          }

          const parentDir = dirname(targetPath);
          await mkdir(parentDir, { recursive: true });
          if (await realpath(parentDir) !== parentDir) {
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_PATH_DENIED' } }] };
          }
          await assertRootIntact();

          const tempPath = join(parentDir, `.xopc-bridge-artifact-${randomUUID()}.tmp`);
          try {
            await writeFile(tempPath, bytes, { mode: 0o600, flag: 'wx' });
            await rename(tempPath, targetPath);
          } catch (err) {
            await unlink(tempPath).catch(() => {});
            throw err;
          }

          return {
            content: [{
              type: 'json',
              value: {
                ok: true,
                result: {
                  relativePath: segments.join('/'),
                  sha256: actualSha256,
                  size: bytes.byteLength,
                },
              },
            }],
          };
        } finally {
          bytes.fill(0);
        }
      } catch (error) {
        context.signal.throwIfAborted();
        const code = error instanceof Error && /^ARTIFACT_[A-Z_]+$/.test(error.message)
          ? error.message
          : 'ARTIFACT_IMPORT_FAILED';
        return { content: [{ type: 'json', value: { ok: false, error: code } }] };
      }
    },
  };

  return [exportDef, importDef];
}
