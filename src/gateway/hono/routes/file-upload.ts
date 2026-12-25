import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, open, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { FileResource } from '@xopcai/gateway-contract';
import { z } from 'zod';

import { FileServiceError, fileResourceFromPath, type ResolvedFileSpace } from '../../../files/file-service.js';
import { invalidateWorkspaceFileCache } from '../../workspace-file-search.js';
import { MAX_FILE_SPACE_UPLOAD_BYTES } from '../../chat-limits.js';

const chunkBytes = 256 * 1024;
const lifetime = 30 * 60_000;
const uploadSchema = z.object({
  uploadId: z.string().uuid(),
  name: z.string().min(1).max(255).regex(/^[^/\\\x00-\x1f]+$/),
  directory: z.string().max(4096),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().min(0).max(MAX_FILE_SPACE_UPLOAD_BYTES),
  offset: z.number().int().min(0).max(MAX_FILE_SPACE_UPLOAD_BYTES),
  data: z.string().max(4 * Math.ceil(chunkBytes / 3)),
});

export function parseUploadChunk(body: unknown) {
  const parsed = uploadSchema.safeParse(body);
  if (!parsed.success) throw new FileServiceError(400, 'Invalid upload metadata');
  const { offset, size, data, name } = parsed.data;
  const bytes = Buffer.from(data, 'base64');
  if (name !== name.trim() || name === '.' || name === '..' || offset > size || offset % chunkBytes ||
      (size && offset === size) || bytes.length !== Math.min(chunkBytes, size - offset) || bytes.toString('base64') !== data) {
    throw new FileServiceError(400, 'Invalid upload chunk');
  }
  return { ...parsed.data, bytes };
}

interface PendingUpload {
  expires: number;
  offset: number;
  chunks: Buffer[];
}
interface Receipt {
  expires: number;
  key: string;
  resource: FileResource;
}

// Owned by one Gateway. The route serializes mutations of the same target.
export class FileUploadBuffer {
  private pending = new Map<string, PendingUpload>();
  private receipts = new Map<string, Receipt>();
  private used = 0;
  private timer?: NodeJS.Timeout;

  private discard(key: string) {
    this.used -= this.pending.get(key)?.offset ?? 0;
    this.pending.delete(key);
  }

  private sweep() {
    const now = Date.now();
    for (const [key, item] of this.pending) if (item.expires <= now) this.discard(key);
    for (const [key, item] of this.receipts) if (item.expires <= now) this.receipts.delete(key);
    if (!this.pending.size && !this.receipts.size) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async accept(principal: string, space: ResolvedFileSpace, target: string, chunk: ReturnType<typeof parseUploadChunk>) {
    const { sha256, size, bytes, offset, uploadId } = chunk;
    const key = JSON.stringify([principal, space.id, target, size, sha256]);
    const operation = JSON.stringify([principal, uploadId]);
    const receipt = this.receipts.get(operation);
    if (receipt) {
      if (receipt.key !== key) throw new FileServiceError(409, 'Upload identity changed');
      return { offset: size, resource: receipt.resource };
    }
    const item = this.pending.get(key) ?? { expires: 0, offset: 0, chunks: [] };
    if (offset > item.offset) return { offset: item.offset };
    if (offset < item.offset) {
      if (!item.chunks[offset / chunkBytes]?.equals(bytes)) throw new FileServiceError(409, 'Upload chunk changed');
      return { offset: item.offset };
    }
    if (this.used + bytes.length > 128 * 1024 * 1024 || (!item.offset && this.pending.size >= 64)) {
      return null;
    }
    this.timer ??= setInterval(() => this.sweep(), 60_000).unref();
    item.chunks.push(bytes);
    item.offset += bytes.length;
    this.used += bytes.length;
    item.expires = Date.now() + lifetime;
    this.pending.set(key, item);
    if (item.offset < size) return { offset: item.offset };

    const hash = createHash('sha256');
    for (const part of item.chunks) hash.update(part);
    if (hash.digest('hex') !== sha256) {
      this.discard(key);
      throw new FileServiceError(400, 'Upload digest mismatch');
    }
    const temporary = join(dirname(target), '.xopc-upload-' + randomUUID());
    let created = false;
    try {
      const file = await open(temporary, 'wx', 0o600);
      created = true;
      try {
        await file.writeFile(item.chunks);
      } finally {
        await file.close();
      }
      try {
        await link(temporary, target);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOTSUP' && code !== 'EPERM' && code !== 'ENOSYS') throw error;
        await copyFile(temporary, target, constants.COPYFILE_EXCL);
      }
      const resource = await fileResourceFromPath(space, target);
      invalidateWorkspaceFileCache(space.root);
      if (this.receipts.size >= 1024) this.receipts.delete(this.receipts.keys().next().value!);
      this.receipts.set(operation, { expires: Date.now() + lifetime, key, resource });
      return { offset: size, resource };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new FileServiceError(409, 'File already exists');
      throw error;
    } finally {
      this.discard(key);
      if (created) await unlink(temporary).catch(() => {});
    }
  }
}
