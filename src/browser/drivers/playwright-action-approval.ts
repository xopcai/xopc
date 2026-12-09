import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { basename } from 'node:path';

import { mimeTypeFromMediaPath } from '../../media/store.js';
import { containsApiKeyPattern } from '../url-policy.js';
import { isSensitiveUploadPath } from '../upload-staging.js';
import { inspectBrowserApprovalTarget } from './browser-approval-dom.js';

export function actionFingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function approvalDestination(raw: string): URL | undefined {
  const target = URL.parse(raw);
  if (!target || !['http:', 'https:'].includes(target.protocol) || target.username || target.password
    || target.search || target.hash || raw.length > 1000 || containsApiKeyPattern(raw)) return undefined;
  return target;
}

type ApprovalForm = { kind: 'form'; marker: string; action: string; label: string; body: string; summary: [string, string][] };
type ApprovalUpload = { kind: 'upload'; marker: string; action: string; origin: string; name: string; accept: string; multiple: boolean };

export const inspectApprovalTarget = inspectBrowserApprovalTarget as (
  element: unknown, options: { action: 'click' | 'upload'; approvedBody?: string; approvedAction?: string },
) => ApprovalForm | ApprovalUpload | undefined;

export async function readApprovedUploadFiles(paths: string[]) {
  const maxBytes = 20 * 1024 * 1024;
  if (!paths.length || paths.length > 10) return undefined;
  const files: Array<{ name: string; mimeType: string; buffer: Buffer }> = [];
  let total = 0;
  try {
    for (const path of paths) {
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await handle.stat();
        const resolved = await realpath(path);
        if (isSensitiveUploadPath(resolved)) return undefined;
        const name = basename(path);
        if (!info.isFile() || total + info.size > maxBytes || name.length > 160 || /[\x00-\x1f\x7f]/.test(name)) return undefined;
        const buffer = Buffer.alloc(info.size + 1);
        const bytes = (await handle.read({ buffer, position: 0 })).bytesRead;
        if (bytes !== info.size) return undefined;
        total += bytes;
        files.push({ name, mimeType: mimeTypeFromMediaPath(path), buffer: buffer.subarray(0, bytes) });
      } finally {
        await handle.close();
      }
    }
  } catch {
    return undefined;
  }
  return { files, fingerprint: actionFingerprint(files.map(file => [file.name, file.mimeType, createHash('sha256').update(file.buffer).digest('hex')])) };
}
