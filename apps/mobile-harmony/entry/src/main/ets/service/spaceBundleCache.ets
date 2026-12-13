import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { sha256Hex } from './deviceArtifactFs';
import {
  safeSpaceSegment,
  sanitizeSpaceAssetPath,
  spaceMimeTypeForPath,
  utf8ToBytes,
  XopcSpaceBundleCacheCore,
  XopcSpaceBundleStorage,
  XopcSpaceCachedAsset,
} from '../common/spaceBundleCacheCore';
import { XopcSpaceOfflineRecordsStore } from '../common/spaceOfflineRecordsStore';
import { XopcSpaceUiGrant } from '../repository/spacesRepository';

interface SpaceBundleMetaJson {
  entrypoint?: string;
}

const syncMimeIndexCache: Map<string, Record<string, string>> = new Map<string, Record<string, string>>();

async function ensureDir(path: string): Promise<void> {
  await fs.mkdir(path, true).catch((): void => {});
}

async function writeBytesAtomic(filePath: string, bytes: Uint8Array): Promise<void> {
  const slash = filePath.lastIndexOf('/');
  if (slash > 0) {
    await ensureDir(filePath.slice(0, slash));
  }
  const tmpPath = filePath + '.' + Date.now().toString() + '.tmp';
  const handle = await fs.open(tmpPath, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
  try {
    if (bytes.byteLength > 0) {
      await fs.write(handle.fd, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    }
  } finally {
    await fs.close(handle);
  }
  await fs.rename(tmpPath, filePath);
}

function readBytesSync(filePath: string): Uint8Array | undefined {
  let statInfo: fs.Stat;
  try {
    statInfo = fs.statSync(filePath);
  } catch (_err) {
    return undefined;
  }
  if (!statInfo.isFile()) return undefined;
  let handle: fs.File | undefined = undefined;
  try {
    handle = fs.openSync(filePath, fs.OpenMode.READ_ONLY);
    const buffer = new ArrayBuffer(statInfo.size);
    if (statInfo.size > 0) {
      fs.readSync(handle.fd, buffer);
    }
    return new Uint8Array(buffer);
  } catch (_err) {
    return undefined;
  } finally {
    if (handle !== undefined) {
      try {
        fs.closeSync(handle);
      } catch (_closeErr) {}
    }
  }
}

async function readBytes(filePath: string): Promise<Uint8Array | undefined> {
  let statInfo: fs.Stat;
  try {
    statInfo = await fs.stat(filePath);
  } catch (_err) {
    return undefined;
  }
  if (!statInfo.isFile()) return undefined;
  const handle = await fs.open(filePath, fs.OpenMode.READ_ONLY);
  try {
    const buffer = new ArrayBuffer(statInfo.size);
    if (statInfo.size > 0) {
      await fs.read(handle.fd, buffer);
    }
    return new Uint8Array(buffer);
  } finally {
    await fs.close(handle);
  }
}

function bytesToUtf8(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      const b1 = bytes[++i];
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      const b1 = bytes[++i];
      const b2 = bytes[++i];
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 3 < bytes.length) {
      const b1 = bytes[++i];
      const b2 = bytes[++i];
      const b3 = bytes[++i];
      const cp = (((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)) - 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

class HarmonySpaceBundleStorage implements XopcSpaceBundleStorage {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = rootDir;
  }

  private releaseDir(scope: string, extensionId: string, releaseId: string): string {
    return this.rootDir + '/' + safeSpaceSegment(scope) + '/' + safeSpaceSegment(extensionId) + '/' + safeSpaceSegment(releaseId);
  }

  async sha256Hex(bytes: Uint8Array): Promise<string> {
    return sha256Hex(bytes);
  }

  async commitRelease(
    scope: string,
    extensionId: string,
    releaseId: string,
    files: Map<string, Uint8Array>,
    mimeIndex: Record<string, string>,
    entrypoint?: string,
  ): Promise<void> {
    const targetDir = this.releaseDir(scope, extensionId, releaseId);
    await ensureDir(targetDir);
    const entries: Array<[string, Uint8Array]> = [];
    files.forEach((bytes: Uint8Array, path: string): void => {
      entries.push([path, bytes]);
    });
    for (const entry of entries) {
      await writeBytesAtomic(targetDir + '/' + entry[0], entry[1]);
    }
    const cleanEntrypoint = (entrypoint ? sanitizeSpaceAssetPath(entrypoint) : undefined) ?? 'ui/index.html';
    const metaPayload: SpaceBundleMetaJson = { entrypoint: cleanEntrypoint };
    await writeBytesAtomic(targetDir + '/_meta.json', utf8ToBytes(JSON.stringify(metaPayload)));
    await writeBytesAtomic(targetDir + '/_mime.json', utf8ToBytes(JSON.stringify(mimeIndex)));
    syncMimeIndexCache.set(targetDir, mimeIndex);
  }

  async hasRelease(scope: string, extensionId: string, releaseId: string): Promise<boolean> {
    const marker = this.releaseDir(scope, extensionId, releaseId) + '/_mime.json';
    try {
      const statInfo = await fs.stat(marker);
      return statInfo.isFile();
    } catch (_err) {
      return false;
    }
  }

  async readEntrypoint(scope: string, extensionId: string, releaseId: string): Promise<string | undefined> {
    const dir = this.releaseDir(scope, extensionId, releaseId);
    const metaBytes = await readBytes(dir + '/_meta.json');
    if (!metaBytes) return undefined;
    try {
      const parsed = JSON.parse(bytesToUtf8(metaBytes)) as SpaceBundleMetaJson;
      if (typeof parsed.entrypoint === 'string') {
        return sanitizeSpaceAssetPath(parsed.entrypoint);
      }
    } catch (_err) {}
    return undefined;
  }

  async readFile(
    scope: string,
    extensionId: string,
    releaseId: string,
    relativePath: string,
  ): Promise<XopcSpaceCachedAsset | undefined> {
    const dir = this.releaseDir(scope, extensionId, releaseId);
    const bytes = await readBytes(dir + '/' + relativePath);
    if (!bytes) return undefined;
    let mimeType = spaceMimeTypeForPath(relativePath);
    const mimeBytes = await readBytes(dir + '/_mime.json');
    if (mimeBytes) {
      try {
        const mimeMap = JSON.parse(bytesToUtf8(mimeBytes)) as Record<string, string>;
        if (mimeMap[relativePath]) mimeType = mimeMap[relativePath];
      } catch (_err) {}
    }
    return { bytes, mimeType };
  }

  async listFilePaths(scope: string, extensionId: string, releaseId: string): Promise<string[]> {
    const dir = this.releaseDir(scope, extensionId, releaseId);
    const mimeBytes = await readBytes(dir + '/_mime.json');
    if (!mimeBytes) return [];
    try {
      const mimeMap = JSON.parse(bytesToUtf8(mimeBytes)) as Record<string, string>;
      return Object.keys(mimeMap);
    } catch (_err) {
      return [];
    }
  }

  async removeExtension(scope: string, extensionId: string): Promise<void> {
    const extDir = this.rootDir + '/' + safeSpaceSegment(scope) + '/' + safeSpaceSegment(extensionId);
    const prefix = extDir + '/';
    const doomed: string[] = [];
    syncMimeIndexCache.forEach((_v: Record<string, string>, key: string): void => {
      if (key.startsWith(prefix)) doomed.push(key);
    });
    for (const key of doomed) {
      syncMimeIndexCache.delete(key);
    }
    await fs.rmdir(extDir).catch((): void => {});
  }

  async removeScope(scope: string): Promise<void> {
    const scopeDir = this.rootDir + '/' + safeSpaceSegment(scope);
    const prefix = scopeDir + '/';
    const doomed: string[] = [];
    syncMimeIndexCache.forEach((_v: Record<string, string>, key: string): void => {
      if (key.startsWith(prefix)) doomed.push(key);
    });
    for (const key of doomed) {
      syncMimeIndexCache.delete(key);
    }
    await fs.rmdir(scopeDir).catch((): void => {});
  }
}

export function createHarmonySpaceBundleCache(context: common.UIAbilityContext): XopcSpaceBundleCacheCore {
  return new XopcSpaceBundleCacheCore(new HarmonySpaceBundleStorage(context.filesDir + '/xopc-space-bundles'));
}

export function clearSpaceBundleMemoryCache(): void {
  syncMimeIndexCache.clear();
}

export async function clearAllSpaceBundles(context: common.Context): Promise<void> {
  syncMimeIndexCache.clear();
  if (!context.filesDir) return;
  await fs.rmdir(context.filesDir + '/xopc-space-bundles').catch((): void => {});
  await fs.rmdir(context.filesDir + '/xopc-space-grants').catch((): void => {});
}

export function readHarmonySpaceAssetSync(
  context: common.UIAbilityContext,
  scope: string,
  extensionId: string,
  releaseId: string,
  relativePath: string,
): XopcSpaceCachedAsset | undefined {
  const cleanPath = sanitizeSpaceAssetPath(relativePath);
  if (!cleanPath) return undefined;
  const dir = context.filesDir + '/xopc-space-bundles/'
    + safeSpaceSegment(scope) + '/'
    + safeSpaceSegment(extensionId) + '/'
    + safeSpaceSegment(releaseId);
  const bytes = readBytesSync(dir + '/' + cleanPath);
  if (!bytes) return undefined;
  let mimeMap = syncMimeIndexCache.get(dir);
  if (!mimeMap) {
    const mimeBytes = readBytesSync(dir + '/_mime.json');
    if (mimeBytes) {
      try {
        mimeMap = JSON.parse(bytesToUtf8(mimeBytes)) as Record<string, string>;
        syncMimeIndexCache.set(dir, mimeMap);
      } catch (_err) {}
    }
  }
  const mimeType = (mimeMap && mimeMap[cleanPath]) ? mimeMap[cleanPath] : spaceMimeTypeForPath(cleanPath);
  return { bytes, mimeType };
}

function grantFilePath(context: common.UIAbilityContext, scope: string, extensionId: string): string {
  return context.filesDir + '/xopc-space-grants/' + safeSpaceSegment(scope) + '_' + safeSpaceSegment(extensionId) + '.json';
}

export function readCachedSpaceGrantSync(
  context: common.UIAbilityContext,
  scope: string,
  extensionId: string,
): XopcSpaceUiGrant | null {
  const raw = readBytesSync(grantFilePath(context, scope, extensionId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(bytesToUtf8(raw)) as XopcSpaceUiGrant;
    if (typeof parsed.granted === 'boolean' && Array.isArray(parsed.permissions)) {
      return parsed;
    }
  } catch (_err) {}
  return null;
}

export async function writeCachedSpaceGrant(
  context: common.UIAbilityContext,
  scope: string,
  extensionId: string,
  grant: XopcSpaceUiGrant,
): Promise<void> {
  try {
    await writeBytesAtomic(grantFilePath(context, scope, extensionId), utf8ToBytes(JSON.stringify(grant)));
  } catch (_err) {}
}

export class XopcPersistentSpaceRecordsStore {
  readonly store: XopcSpaceOfflineRecordsStore = new XopcSpaceOfflineRecordsStore();
  private readonly snapshotPath: string;
  private loaded: boolean = false;

  constructor(context: common.UIAbilityContext, scope: string) {
    this.snapshotPath = context.filesDir + '/xopc-space-records/' + safeSpaceSegment(scope) + '.json';
  }

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const raw = await readBytes(this.snapshotPath);
    if (raw) {
      this.store.importSnapshotJson(bytesToUtf8(raw));
    }
  }

  async persist(): Promise<void> {
    await writeBytesAtomic(this.snapshotPath, utf8ToBytes(this.store.exportSnapshotJson()));
  }
}
