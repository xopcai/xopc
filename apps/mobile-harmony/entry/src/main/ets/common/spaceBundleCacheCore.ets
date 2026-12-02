import { XopcSpaceBundleManifest } from './spacesModels';

export interface XopcSpaceCachedAsset {
  bytes: Uint8Array;
  mimeType: string;
}

export interface XopcSpaceBundleStorage {
  sha256Hex(bytes: Uint8Array): Promise<string>;
  commitRelease(
    scope: string,
    extensionId: string,
    releaseId: string,
    files: Map<string, Uint8Array>,
    mimeIndex: Record<string, string>,
    entrypoint?: string,
  ): Promise<void>;
  hasRelease(scope: string, extensionId: string, releaseId: string): Promise<boolean>;
  readEntrypoint?(scope: string, extensionId: string, releaseId: string): Promise<string | undefined>;
  readFile(
    scope: string,
    extensionId: string,
    releaseId: string,
    relativePath: string,
  ): Promise<XopcSpaceCachedAsset | undefined>;
  listFilePaths?(scope: string, extensionId: string, releaseId: string): Promise<string[]>;
  removeExtension?(scope: string, extensionId: string): Promise<void>;
  removeScope(scope: string): Promise<void>;
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function utf8ToBytes(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

export function decodeBase64ToBytes(encoded: string): Uint8Array {
  const cleaned = encoded.replace(/[\r\n\s]/g, '');
  if (cleaned.length % 4 !== 0) {
    throw new Error('INVALID_BASE64_LENGTH');
  }
  const output: number[] = [];
  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = BASE64_CHARS.indexOf(cleaned.charAt(i));
    const c1 = BASE64_CHARS.indexOf(cleaned.charAt(i + 1));
    const p2 = cleaned.charAt(i + 2);
    const p3 = cleaned.charAt(i + 3);
    const c2 = p2 === '=' ? 0 : BASE64_CHARS.indexOf(p2);
    const c3 = p3 === '=' ? 0 : BASE64_CHARS.indexOf(p3);
    if (c0 < 0 || c1 < 0 || (p2 !== '=' && c2 < 0) || (p3 !== '=' && c3 < 0)) {
      throw new Error('INVALID_BASE64_CHAR');
    }
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    output.push((triple >> 16) & 0xff);
    if (p2 !== '=') output.push((triple >> 8) & 0xff);
    if (p3 !== '=') output.push(triple & 0xff);
  }
  return new Uint8Array(output);
}

export function sanitizeSpaceAssetPath(rawPath: string): string | undefined {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalized) return undefined;
  const segments = normalized.split('/').filter((seg: string): boolean => seg.length > 0);
  if (segments.length === 0 || segments[0] !== 'ui') return undefined;
  for (const segment of segments) {
    if (segment === '.' || segment === '..' || segment.startsWith('.')) {
      return undefined;
    }
  }
  return segments.join('/');
}

export function spaceMimeTypeForPath(path: string): string {
  const dot = path.lastIndexOf('.');
  const ext = dot >= 0 ? path.slice(dot + 1).toLowerCase() : '';
  if (ext === 'html') return 'text/html; charset=utf-8';
  if (ext === 'css') return 'text/css; charset=utf-8';
  if (ext === 'js' || ext === 'mjs') return 'application/javascript; charset=utf-8';
  if (ext === 'json') return 'application/json; charset=utf-8';
  if (ext === 'svg') return 'image/svg+xml';
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  return 'application/octet-stream';
}

export function safeSpaceSegment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, '_');
  return cleaned.length > 0 ? cleaned : 'default';
}

export class XopcSpaceBundleCacheCore {
  private readonly storage: XopcSpaceBundleStorage;

  constructor(storage: XopcSpaceBundleStorage) {
    this.storage = storage;
  }

  async store(bundle: XopcSpaceBundleManifest, scope: string): Promise<void> {
    const verifiedFiles = new Map<string, Uint8Array>();
    const mimeIndex: Record<string, string> = {};

    for (const file of bundle.files) {
      const cleanPath = sanitizeSpaceAssetPath(file.path);
      if (!cleanPath) {
        throw new Error('INVALID_ASSET_PATH:' + file.path);
      }
      const rawBytes = file.encoding === 'base64'
        ? decodeBase64ToBytes(file.content)
        : utf8ToBytes(file.content);
      const actualHash = (await this.storage.sha256Hex(rawBytes)).toLowerCase();
      if (actualHash !== file.sha256.toLowerCase()) {
        throw new Error('CHECKSUM_MISMATCH:' + cleanPath);
      }
      verifiedFiles.set(cleanPath, rawBytes);
      mimeIndex[cleanPath] = file.mimeType || spaceMimeTypeForPath(cleanPath);
    }

    const cleanEntrypoint = sanitizeSpaceAssetPath(bundle.entrypoint) ?? 'ui/index.html';
    await this.storage.commitRelease(scope, bundle.extensionId, bundle.releaseId, verifiedFiles, mimeIndex, cleanEntrypoint);
  }

  async hasBundle(scope: string, extensionId: string, releaseId: string): Promise<boolean> {
    return this.storage.hasRelease(scope, extensionId, releaseId);
  }

  async readEntrypoint(scope: string, extensionId: string, releaseId: string): Promise<string> {
    if (!this.storage.readEntrypoint) return 'ui/index.html';
    const raw = await this.storage.readEntrypoint(scope, extensionId, releaseId);
    return (raw ? sanitizeSpaceAssetPath(raw) : undefined) ?? 'ui/index.html';
  }

  async readAsset(
    scope: string,
    extensionId: string,
    releaseId: string,
    relativePath: string,
  ): Promise<XopcSpaceCachedAsset | undefined> {
    const cleanPath = sanitizeSpaceAssetPath(relativePath);
    if (!cleanPath) return undefined;
    return this.storage.readFile(scope, extensionId, releaseId, cleanPath);
  }

  async readAllAssets(
    scope: string,
    extensionId: string,
    releaseId: string,
  ): Promise<Map<string, XopcSpaceCachedAsset>> {
    const out = new Map<string, XopcSpaceCachedAsset>();
    if (!this.storage.listFilePaths) return out;
    const paths = await this.storage.listFilePaths(scope, extensionId, releaseId);
    for (const rawPath of paths) {
      const cleanPath = sanitizeSpaceAssetPath(rawPath);
      if (!cleanPath) continue;
      const asset = await this.storage.readFile(scope, extensionId, releaseId, cleanPath);
      if (asset) out.set(cleanPath, asset);
    }
    return out;
  }

  async removeExtension(scope: string, extensionId: string): Promise<void> {
    if (this.storage.removeExtension) {
      await this.storage.removeExtension(scope, extensionId);
    }
  }

  async removeScope(scope: string): Promise<void> {
    await this.storage.removeScope(scope);
  }
}

export class XopcInMemorySpaceBundleStorage implements XopcSpaceBundleStorage {
  private readonly releases: Map<string, Map<string, XopcSpaceCachedAsset>> = new Map();
  private readonly entrypoints: Map<string, string> = new Map();
  private readonly hasher: (bytes: Uint8Array) => Promise<string>;

  constructor(hasher: (bytes: Uint8Array) => Promise<string>) {
    this.hasher = hasher;
  }

  private releaseKey(scope: string, extensionId: string, releaseId: string): string {
    return safeSpaceSegment(scope) + '|' + safeSpaceSegment(extensionId) + '|' + safeSpaceSegment(releaseId);
  }

  async sha256Hex(bytes: Uint8Array): Promise<string> {
    return this.hasher(bytes);
  }

  async commitRelease(
    scope: string,
    extensionId: string,
    releaseId: string,
    files: Map<string, Uint8Array>,
    mimeIndex: Record<string, string>,
    entrypoint?: string,
  ): Promise<void> {
    const bucket = new Map<string, XopcSpaceCachedAsset>();
    files.forEach((bytes: Uint8Array, path: string): void => {
      bucket.set(path, {
        bytes: bytes.slice(),
        mimeType: mimeIndex[path] || spaceMimeTypeForPath(path),
      });
    });
    const key = this.releaseKey(scope, extensionId, releaseId);
    this.releases.set(key, bucket);
    this.entrypoints.set(key, entrypoint ?? 'ui/index.html');
  }

  async hasRelease(scope: string, extensionId: string, releaseId: string): Promise<boolean> {
    return this.releases.has(this.releaseKey(scope, extensionId, releaseId));
  }

  async readEntrypoint(scope: string, extensionId: string, releaseId: string): Promise<string | undefined> {
    return this.entrypoints.get(this.releaseKey(scope, extensionId, releaseId));
  }

  async readFile(
    scope: string,
    extensionId: string,
    releaseId: string,
    relativePath: string,
  ): Promise<XopcSpaceCachedAsset | undefined> {
    return this.releases.get(this.releaseKey(scope, extensionId, releaseId))?.get(relativePath);
  }

  async listFilePaths(scope: string, extensionId: string, releaseId: string): Promise<string[]> {
    const bucket = this.releases.get(this.releaseKey(scope, extensionId, releaseId));
    if (!bucket) return [];
    const paths: string[] = [];
    bucket.forEach((_v, key: string): void => {
      paths.push(key);
    });
    return paths;
  }

  async removeExtension(scope: string, extensionId: string): Promise<void> {
    const prefix = safeSpaceSegment(scope) + '|' + safeSpaceSegment(extensionId) + '|';
    const doomed: string[] = [];
    this.releases.forEach((_v, k): void => {
      if (k.startsWith(prefix)) doomed.push(k);
    });
    for (const key of doomed) {
      this.releases.delete(key);
    }
  }

  async removeScope(scope: string): Promise<void> {
    const prefix = safeSpaceSegment(scope) + '|';
    const keys: string[] = [];
    this.releases.forEach((_v, key: string): void => {
      if (key.startsWith(prefix)) keys.push(key);
    });
    for (const key of keys) {
      this.releases.delete(key);
    }
  }
}
