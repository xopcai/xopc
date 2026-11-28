import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { attachmentMime } from '../common/attachments';

export interface MobileArtifactReadResult {
  ok: boolean;
  error?: string;
  bytes?: Uint8Array;
  mimeType?: string;
}

export interface MobileArtifactWriteResult {
  ok: boolean;
  error?: string;
}

function toHex(bytes: Uint8Array): string {
  let out: string = '';
  for (let i: number = 0; i < bytes.length; i++) {
    const b: string = bytes[i].toString(16);
    out += b.length === 1 ? '0' + b : b;
  }
  return out;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const md = cryptoFramework.createMd('SHA256');
  if (bytes.byteLength > 0) {
    await md.update({ data: bytes });
  }
  const digest = await md.digest();
  return toHex(digest.data);
}

export function normalizeArtifactSegments(rawPath: string): string[] | undefined {
  const trimmed: string = rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!trimmed || trimmed.length > 4096) return undefined;
  const segments: string[] = trimmed.split('/');
  for (let i: number = 0; i < segments.length; i++) {
    const seg: string = segments[i];
    if (!seg || seg === '.' || seg === '..' || seg.startsWith('.')) return undefined;
  }
  return segments;
}

function artifactRoot(context: common.UIAbilityContext): string {
  return context.filesDir + '/xopc-artifacts';
}

export async function readMobileArtifactFile(
  context: common.UIAbilityContext,
  segments: string[],
  maxBytes: number,
): Promise<MobileArtifactReadResult> {
  const root: string = artifactRoot(context);
  await fs.mkdir(root, true).catch((): void => {});
  const target: string = root + '/' + segments.join('/');
  let statInfo: fs.Stat;
  try {
    statInfo = await fs.stat(target);
  } catch (_err) {
    return { ok: false, error: 'ARTIFACT_NOT_FOUND' };
  }
  if (!statInfo.isFile()) {
    return { ok: false, error: 'ARTIFACT_NOT_FOUND' };
  }
  if (statInfo.size > maxBytes) {
    return { ok: false, error: 'ARTIFACT_TOO_LARGE' };
  }
  const handle = await fs.open(target, fs.OpenMode.READ_ONLY);
  try {
    const buffer = new ArrayBuffer(statInfo.size);
    const readCount: number = await fs.read(handle.fd, buffer);
    if (readCount !== statInfo.size) {
      return { ok: false, error: 'ARTIFACT_FILE_CHANGED' };
    }
    const fileName: string = segments[segments.length - 1];
    return {
      ok: true,
      bytes: new Uint8Array(buffer),
      mimeType: attachmentMime(fileName),
    };
  } finally {
    await fs.close(handle);
  }
}

export async function writeMobileArtifactFile(
  context: common.UIAbilityContext,
  segments: string[],
  bytes: Uint8Array,
): Promise<MobileArtifactWriteResult> {
  const root: string = artifactRoot(context);
  const parentSegments: string[] = segments.slice(0, segments.length - 1);
  const parentDir: string = parentSegments.length > 0 ? root + '/' + parentSegments.join('/') : root;
  await fs.mkdir(parentDir, true).catch((): void => {});
  const target: string = root + '/' + segments.join('/');
  const tempPath: string = parentDir + '/.xopc-artifact-' + Date.now().toString() + '.tmp';
  const handle = await fs.open(tempPath, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
  try {
    if (bytes.byteLength > 0) {
      await fs.write(handle.fd, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    }
  } finally {
    await fs.close(handle);
  }
  try {
    await fs.rename(tempPath, target);
    return { ok: true };
  } catch (_err) {
    await fs.unlink(tempPath).catch((): void => {});
    return { ok: false, error: 'ARTIFACT_IMPORT_FAILED' };
  }
}
