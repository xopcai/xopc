import { createHash, randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, opendir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, parse, relative, sep } from 'node:path';
import {
  DEVICE_FOLDER_READ,
  deviceFolderDescriptors,
  deviceFolderGrantSchema,
  DEVICE_FOLDER_SEARCH,
  endpointArtifactExportDescriptor,
  endpointArtifactImportDescriptor,
  ENDPOINT_MAX_FILE_BYTES,
  type DeviceFolderGrant,
  type DeviceFolderSnapshot,
} from '@xopcai/endpoint-tools-protocol';
import type { EndpointToolDefinition } from '@xopcai/endpoint-tools-client';
import { z } from 'zod';

import { writeTextAtomic } from '../../src/infra/write-file-atomic.js';

const DESKTOP_ARTIFACT_MAX_BYTES = 100 * 1024 * 1024;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

const localGrantSchema = deviceFolderGrantSchema.safeExtend({ path: z.string().min(1).max(4096), identity: z.string().min(1) });
const localStateSchema = z.strictObject({ revision: z.number().int().nonnegative(), folders: z.array(localGrantSchema).max(20) });
type LocalGrant = z.infer<typeof localGrantSchema>;
type LocalState = z.infer<typeof localStateSchema>;
type FileRef = { folderId: string; path: string; identity: string; modifiedAt: number; size: number; expiresAt: number };

function fileIdentity(info: { dev: number; ino: number; birthtimeMs: number }): string {
  return `${info.dev}:${info.ino}:${info.birthtimeMs}`;
}

function inside(root: string, path: string): boolean {
  const child = relative(root, path);
  return !!child && !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep);
}

export class DesktopFolderStore {
  private updates = Promise.resolve();
  private readonly refs = new Map<string, FileRef>();

  constructor(private readonly settingsPath: () => string, private readonly mimeType: (extension: string) => string,
    private readonly previousSettingsPath?: string) {}

  private async load(): Promise<LocalState> {
    for (const path of [this.settingsPath(), this.previousSettingsPath]) {
      if (!path) continue;
      try { return localStateSchema.parse(JSON.parse(await readFile(path, 'utf8'))); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return { revision: 0, folders: [] };
  }

  async snapshot(): Promise<DeviceFolderSnapshot> {
    const state = await this.load();
    return { revision: state.revision, folders: state.folders.map(({ id, kind, label, access, mobileIds }) => ({
      id, kind, label, ...(access === 'gateway' ? { access } : { mobileIds }),
    })) };
  }

  change(input: { id?: string; kind?: DeviceFolderGrant['kind']; path?: string; revoke?: boolean },
    publish: (snapshot: DeviceFolderSnapshot) => Promise<void>): Promise<DeviceFolderSnapshot> {
    const task = this.updates.then(async () => {
      const state = await this.load();
      const previous = input.id ? state.folders.find(folder => folder.id === input.id) : state.folders.find(folder => folder.kind === input.kind && folder.kind !== 'custom');
      if (input.id && !previous) throw new Error('FOLDER_AUTHORIZATION_CHANGED');
      if (input.revoke && !previous) return this.snapshot();
      let folders = state.folders.filter(folder => folder.id !== previous?.id);
      if (!input.revoke) {
        const selectedPath = input.path ?? previous?.path;
        const kind = input.kind ?? previous?.kind;
        if (!selectedPath || !kind) throw new Error('FOLDER_AUTHORIZATION_CHANGED');
        if (input.id && previous?.access === 'gateway' && !input.path) return this.snapshot();
        const path = await realpath(selectedPath);
        if (path !== selectedPath) throw new Error('FOLDER_NOT_AVAILABLE');
        if (folders.some(folder => folder.path === path)) throw new Error('FOLDER_ALREADY_AUTHORIZED');
        if (path === parse(path).root || !basename(path) || basename(path).startsWith('.')) throw new Error('FOLDER_NOT_SUPPORTED');
        const metadata = await lstat(path);
        if (!metadata.isDirectory() || previous && !input.path && previous.identity !== fileIdentity(metadata)) throw new Error('FOLDER_NOT_AVAILABLE');
        if (folders.length >= 20) throw new Error('FOLDER_LIMIT_REACHED');
        folders = [...folders, { id: previous && !input.path ? previous.id : randomUUID(), kind, access: 'gateway',
          label: basename(path).slice(0, 120), path, identity: fileIdentity(metadata) }];
      }
      if (previous) for (const [ref, entry] of this.refs) if (entry.folderId === previous.id) this.refs.delete(ref);
      await writeTextAtomic(this.settingsPath(), JSON.stringify({ folders, revision: state.revision + 1 }), { mode: 0o600, ensureDirMode: 0o700 });
      const snapshot = await this.snapshot();
      await publish(snapshot);
      return snapshot;
    });
    this.updates = task.then(() => undefined, () => undefined);
    return task;
  }

  private async root(folderId: unknown): Promise<LocalGrant> {
    const folder = (await this.load()).folders.find(item => item.id === folderId);
    if (!folder) throw new Error('FOLDER_NOT_AUTHORIZED');
    const info = await lstat(folder.path);
    if (!info.isDirectory() || fileIdentity(info) !== folder.identity || await realpath(folder.path) !== folder.path) {
      throw new Error('FOLDER_NOT_AVAILABLE');
    }
    return folder;
  }

  private async fileAt(folder: LocalGrant, path: string) {
    if (!inside(folder.path, path) || await realpath(path) !== path) throw new Error('FILE_OUTSIDE_AUTHORIZED_FOLDER');
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1) throw new Error('FILE_NOT_AVAILABLE');
    return info;
  }

  private async search(args: Record<string, unknown>, signal: AbortSignal) {
    const folder = await this.root(args.folderId);
    const query = String(args.query).normalize('NFKC').toLowerCase().trim().split(/\s+/u);
    const after = typeof args.modifiedAfter === 'number' ? args.modifiedAfter : 0;
    const before = typeof args.modifiedBefore === 'number' ? args.modifiedBefore : Infinity;
    if (!query[0] || after > before) throw new Error('INVALID_FOLDER_SEARCH');
    const pending = [{ path: folder.path, depth: 0 }];
    const matches: Array<{ name: string; path: string; identity: string; modifiedAt: number; size: number }> = [];
    let entries = 0;
    let truncated = false;
    while (pending.length && !truncated) {
      signal.throwIfAborted();
      const next = pending.pop()!;
      if (await realpath(next.path).catch(() => '') !== next.path) continue;
      const stream = await opendir(next.path).catch(() => undefined);
      if (!stream) {
        if (next.depth === 0) throw new Error('FOLDER_NOT_AVAILABLE');
        continue;
      }
      for await (const entry of stream) {
        signal.throwIfAborted();
        if (++entries > 12_000) { truncated = true; break; }
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const path = join(next.path, entry.name);
        if (entry.isDirectory() && next.depth < 5) pending.push({ path, depth: next.depth + 1 });
        if (!entry.isFile() || !query.every(term => entry.name.normalize('NFKC').toLowerCase().includes(term))) continue;
        const info = await this.fileAt(folder, path).catch(() => undefined);
        if (!info || info.mtimeMs < after || info.mtimeMs > before) continue;
        matches.push({ name: entry.name.slice(0, 255), path, identity: fileIdentity(info), modifiedAt: Math.trunc(info.mtimeMs), size: info.size });
      }
    }
    signal.throwIfAborted();
    await this.root(folder.id);
    matches.sort((left, right) => right.modifiedAt - left.modifiedAt || left.name.localeCompare(right.name));
    const now = Date.now();
    for (const [ref, entry] of this.refs) if (entry.expiresAt <= now) this.refs.delete(ref);
    const files = matches.slice(0, 20).map(({ path, identity, ...item }) => {
      const ref = randomUUID();
      this.refs.set(ref, { folderId: folder.id, path, identity, modifiedAt: item.modifiedAt, size: item.size, expiresAt: now + 10 * 60_000 });
      return { ...item, ref };
    });
    while (this.refs.size > 400) this.refs.delete(this.refs.keys().next().value!);
    return { folderId: folder.id, folder: folder.label, files, truncated: truncated || matches.length > files.length };
  }

  private async read(args: Record<string, unknown>, signal: AbortSignal) {
    const folder = await this.root(args.folderId);
    const entry = this.refs.get(String(args.ref));
    if (!entry || entry.folderId !== folder.id || entry.expiresAt <= Date.now()) throw new Error('FILE_REFERENCE_EXPIRED');
    if (entry.size > ENDPOINT_MAX_FILE_BYTES) throw new Error('FILE_TOO_LARGE');
    await this.fileAt(folder, entry.path);
    const handle = await open(entry.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const matches = (info: Stats) =>
        info.isFile() && info.nlink === 1 && fileIdentity(info) === entry.identity
        && info.size === entry.size && Math.trunc(info.mtimeMs) === entry.modifiedAt;
      if (!matches(await handle.stat())) throw new Error('FILE_CHANGED');
      const bytes = Buffer.alloc(entry.size);
      try {
        let offset = 0;
        while (offset < bytes.length) {
          signal.throwIfAborted();
          const { bytesRead } = await handle.read({ buffer: bytes, offset, length: bytes.length - offset, position: offset });
          if (!bytesRead) break;
          offset += bytesRead;
        }
        if (offset !== bytes.length || !matches(await handle.stat()) || !matches(await this.fileAt(folder, entry.path))) {
          throw new Error('FILE_CHANGED');
        }
        signal.throwIfAborted();
        await this.root(folder.id);
        return { bytes, name: basename(entry.path), mimeType: this.mimeType(extname(entry.path).toLowerCase()) };
      } catch (error) {
        bytes.fill(0);
        throw error;
      }
    } finally {
      await handle.close();
    }
  }

  private async resolveArtifactFolder(
    workspaceId: unknown,
    rawRelativePath: unknown,
  ): Promise<{ folder: LocalGrant; subPath: string }> {
    if (typeof rawRelativePath !== 'string' || !rawRelativePath.trim() || rawRelativePath.length > 4096) {
      throw new Error('ARTIFACT_PATH_DENIED');
    }
    const normalized = rawRelativePath.trim().replaceAll('\\', '/').replace(/^\/+/, '');
    const segments = normalized.split('/');
    if (!normalized || segments.some(seg => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))) {
      throw new Error('ARTIFACT_PATH_DENIED');
    }
    if (typeof workspaceId === 'string' && workspaceId.trim()) {
      const folder = await this.root(workspaceId.trim()).catch(() => {
        throw new Error('ARTIFACT_WORKSPACE_DENIED');
      });
      return { folder, subPath: segments.join('/') };
    }
    const state = await this.load();
    if (segments.length >= 2) {
      const prefix = segments[0]!.toLowerCase();
      const matches = state.folders.filter(
        item => item.id.toLowerCase() === prefix || item.label.toLowerCase() === prefix || item.kind === prefix,
      );
      if (matches.length === 1) {
        const folder = await this.root(matches[0]!.id).catch(() => {
          throw new Error('ARTIFACT_WORKSPACE_DENIED');
        });
        return { folder, subPath: segments.slice(1).join('/') };
      }
    }
    if (state.folders.length === 1) {
      const folder = await this.root(state.folders[0]!.id).catch(() => {
        throw new Error('ARTIFACT_WORKSPACE_DENIED');
      });
      return { folder, subPath: segments.join('/') };
    }
    throw new Error('ARTIFACT_WORKSPACE_REQUIRED');
  }

  private async exportArtifact(args: Record<string, unknown>, signal: AbortSignal) {
    if (typeof args.uploadUrl !== 'string') return { ok: false as const, error: 'ARTIFACT_INVALID_UPLOAD_URL' };
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(args.uploadUrl);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return { ok: false as const, error: 'ARTIFACT_INVALID_UPLOAD_URL' };
      }
    } catch {
      return { ok: false as const, error: 'ARTIFACT_INVALID_UPLOAD_URL' };
    }

    let resolved: { folder: LocalGrant; subPath: string };
    try {
      resolved = await this.resolveArtifactFolder(args.workspaceId, args.relativePath);
    } catch (error) {
      const code = error instanceof Error && /^ARTIFACT_[A-Z_]+$/.test(error.message)
        ? error.message
        : 'ARTIFACT_PATH_DENIED';
      return { ok: false as const, error: code };
    }

    const { folder, subPath } = resolved;
    const targetPath = join(folder.path, ...subPath.split('/'));
    const maxBytes = typeof args.maxBytes === 'number' && Number.isFinite(args.maxBytes) && args.maxBytes > 0
      ? Math.min(Math.trunc(args.maxBytes), DESKTOP_ARTIFACT_MAX_BYTES)
      : DESKTOP_ARTIFACT_MAX_BYTES;

    let info: Stats;
    try {
      info = await this.fileAt(folder, targetPath);
    } catch (error) {
      const msg = error instanceof Error ? error.message : '';
      return {
        ok: false as const,
        error: msg === 'FILE_OUTSIDE_AUTHORIZED_FOLDER' ? 'ARTIFACT_PATH_DENIED' : 'ARTIFACT_NOT_FOUND',
      };
    }

    if (info.size > maxBytes) {
      return { ok: false as const, error: 'ARTIFACT_TOO_LARGE' };
    }

    const handle = await open(targetPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const bytes = Buffer.alloc(info.size);
    try {
      const expectedIdentity = fileIdentity(info);
      const expectedMtime = Math.trunc(info.mtimeMs);
      const matches = (statInfo: Stats) =>
        statInfo.isFile()
        && statInfo.nlink === 1
        && fileIdentity(statInfo) === expectedIdentity
        && statInfo.size === info.size
        && Math.trunc(statInfo.mtimeMs) === expectedMtime;
      if (!matches(await handle.stat())) {
        return { ok: false as const, error: 'ARTIFACT_FILE_CHANGED' };
      }
      let offset = 0;
      while (offset < bytes.length) {
        signal.throwIfAborted();
        const { bytesRead } = await handle.read({ buffer: bytes, offset, length: bytes.length - offset, position: offset });
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== bytes.length || !matches(await handle.stat()) || !matches(await this.fileAt(folder, targetPath))) {
        return { ok: false as const, error: 'ARTIFACT_FILE_CHANGED' };
      }
      await this.root(folder.id);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const mimeType = this.mimeType(extname(targetPath).toLowerCase()) || 'application/octet-stream';
      const response = await fetch(parsedUrl.href, {
        method: 'PUT',
        headers: {
          'Content-Type': mimeType,
          'X-Artifact-Sha256': sha256,
        },
        body: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        redirect: 'error',
        signal,
      });
      if (!response.ok) {
        return { ok: false as const, error: 'ARTIFACT_UPLOAD_FAILED' };
      }
      return {
        ok: true as const,
        result: {
          artifactUri: `artifact://sha256/${sha256}`,
          sha256,
          size: bytes.byteLength,
          mimeType,
        },
      };
    } finally {
      bytes.fill(0);
      await handle.close();
    }
  }

  private async importArtifact(args: Record<string, unknown>, signal: AbortSignal) {
    const expectedSha256 = typeof args.expectedSha256 === 'string' ? args.expectedSha256.trim() : '';
    const artifactUri = typeof args.artifactUri === 'string' ? args.artifactUri.trim() : '';
    if (!SHA256_HEX_RE.test(expectedSha256) || artifactUri !== `artifact://sha256/${expectedSha256}`) {
      return { ok: false as const, error: 'ARTIFACT_INVALID_DIGEST' };
    }
    if (typeof args.downloadUrl !== 'string') {
      return { ok: false as const, error: 'ARTIFACT_INVALID_DOWNLOAD_URL' };
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(args.downloadUrl);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return { ok: false as const, error: 'ARTIFACT_INVALID_DOWNLOAD_URL' };
      }
    } catch {
      return { ok: false as const, error: 'ARTIFACT_INVALID_DOWNLOAD_URL' };
    }

    let resolved: { folder: LocalGrant; subPath: string };
    try {
      resolved = await this.resolveArtifactFolder(args.workspaceId, args.relativePath);
    } catch (error) {
      const code = error instanceof Error && /^ARTIFACT_[A-Z_]+$/.test(error.message)
        ? error.message
        : 'ARTIFACT_PATH_DENIED';
      return { ok: false as const, error: code };
    }

    const { folder, subPath } = resolved;
    const targetPath = join(folder.path, ...subPath.split('/'));
    if (!inside(folder.path, targetPath)) {
      return { ok: false as const, error: 'ARTIFACT_PATH_DENIED' };
    }

    // Verify no ancestor directory inside the authorized folder is a symlink.
    const segments = subPath.split('/');
    let currentDir = folder.path;
    for (let i = 0; i < segments.length - 1; i += 1) {
      currentDir = join(currentDir, segments[i]!);
      const statInfo = await lstat(currentDir).catch(() => undefined);
      if (!statInfo) break;
      if (!statInfo.isDirectory() || statInfo.isSymbolicLink() || await realpath(currentDir) !== currentDir) {
        return { ok: false as const, error: 'ARTIFACT_PATH_DENIED' };
      }
    }
    const existingTarget = await lstat(targetPath).catch(() => undefined);
    if (existingTarget && (existingTarget.isSymbolicLink() || existingTarget.isDirectory())) {
      return { ok: false as const, error: 'ARTIFACT_PATH_DENIED' };
    }

    const expectedSize = typeof args.expectedSize === 'number' && Number.isFinite(args.expectedSize) && args.expectedSize >= 0
      ? Math.trunc(args.expectedSize)
      : undefined;
    const maxBytes = expectedSize !== undefined
      ? Math.min(expectedSize, DESKTOP_ARTIFACT_MAX_BYTES)
      : DESKTOP_ARTIFACT_MAX_BYTES;
    if (expectedSize !== undefined && expectedSize > DESKTOP_ARTIFACT_MAX_BYTES) {
      return { ok: false as const, error: 'ARTIFACT_TOO_LARGE' };
    }

    const response = await fetch(parsedUrl.href, { method: 'GET', redirect: 'error', signal });
    if (!response.ok) {
      return { ok: false as const, error: 'ARTIFACT_DOWNLOAD_FAILED' };
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    const reader = response.body?.getReader();
    if (reader) {
      try {
        while (true) {
          signal.throwIfAborted();
          const { done, value } = await reader.read();
          if (done) break;
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            value.fill(0);
            for (const c of chunks) c.fill(0);
            return { ok: false as const, error: 'ARTIFACT_TOO_LARGE' };
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
    }

    const bytes = Buffer.alloc(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
      chunk.fill(0);
    }

    try {
      if (expectedSize !== undefined && bytes.byteLength !== expectedSize) {
        return { ok: false as const, error: 'ARTIFACT_INTEGRITY_FAILED' };
      }
      const actualSha256 = createHash('sha256').update(bytes).digest('hex');
      if (actualSha256 !== expectedSha256) {
        return { ok: false as const, error: 'ARTIFACT_INTEGRITY_FAILED' };
      }

      const parentDir = dirname(targetPath);
      await mkdir(parentDir, { recursive: true });
      if (!inside(folder.path, targetPath) || (parentDir !== folder.path && !inside(folder.path, parentDir))) {
        return { ok: false as const, error: 'ARTIFACT_PATH_DENIED' };
      }
      if (await realpath(parentDir) !== parentDir) {
        return { ok: false as const, error: 'ARTIFACT_PATH_DENIED' };
      }
      await this.root(folder.id);

      const tempPath = join(parentDir, `.xopc-artifact-${randomUUID()}.tmp`);
      try {
        await writeFile(tempPath, bytes, { mode: 0o600, flag: 'wx' });
        await rename(tempPath, targetPath);
      } catch (err) {
        await unlink(tempPath).catch(() => {});
        throw err;
      }

      return {
        ok: true as const,
        result: {
          relativePath: subPath,
          sha256: actualSha256,
          size: bytes.byteLength,
        },
      };
    } finally {
      bytes.fill(0);
    }
  }

  definitions(): EndpointToolDefinition[] {
    const folderTools: EndpointToolDefinition[] = deviceFolderDescriptors().map(descriptor => ({
      descriptor,
      execute: async (args, context) => {
        try {
          if (descriptor.name === DEVICE_FOLDER_SEARCH) {
            return { content: [{ type: 'json', value: await this.search(args, context.signal) }] };
          }
          if (descriptor.name !== DEVICE_FOLDER_READ) throw new Error('UNKNOWN_FOLDER_TOOL');
          const file = await this.read(args, context.signal);
          try { return { content: [await context.uploadFile(file)] }; }
          finally { file.bytes.fill(0); }
        } catch (error) {
          context.signal.throwIfAborted();
          if (error instanceof Error && /^[A-Z_]+$/.test(error.message)) throw error;
          throw new Error('FOLDER_OR_FILE_NOT_AVAILABLE');
        }
      },
    }));

    const exportDescriptor = endpointArtifactExportDescriptor('desktop');
    const importDescriptor = endpointArtifactImportDescriptor('desktop');

    return [
      ...folderTools,
      {
        descriptor: exportDescriptor,
        execute: async (args, context) => {
          try {
            return { content: [{ type: 'json', value: await this.exportArtifact(args, context.signal) }] };
          } catch (error) {
            context.signal.throwIfAborted();
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_EXPORT_FAILED' } }] };
          }
        },
      },
      {
        descriptor: importDescriptor,
        execute: async (args, context) => {
          try {
            return { content: [{ type: 'json', value: await this.importArtifact(args, context.signal) }] };
          } catch (error) {
            context.signal.throwIfAborted();
            return { content: [{ type: 'json', value: { ok: false, error: 'ARTIFACT_IMPORT_FAILED' } }] };
          }
        },
      },
    ];
  }
}
