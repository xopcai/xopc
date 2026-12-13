export type MobileCacheCategory = 'mediaAndTemp' | 'chatAndMetadata' | 'spaceBundles';

export const MOBILE_CACHE_CATEGORIES: MobileCacheCategory[] = [
  'mediaAndTemp',
  'chatAndMetadata',
  'spaceBundles',
];

export const CHAT_MEDIA_MAX_DISK_BYTES: number = 64 * 1024 * 1024;
export const OPEN_FILES_MAX_COUNT: number = 16;
export const OPEN_FILES_MAX_AGE_MS: number = 7 * 24 * 60 * 60 * 1000;
export const ACTIVE_WRITE_GRACE_MS: number = 5 * 1000;
export const ORPHAN_TEMP_AGE_MS: number = 24 * 60 * 60 * 1000;

export const CHAT_HISTORY_DB_PREFIX: string = 'xopc-chat-history.db';
export const CHAT_MEDIA_SUBDIR: string = 'xopc-chat-media';
export const OPEN_FILES_SUBDIR: string = 'xopc-open-files';
export const CHARTS_SUBDIR: string = 'charts';
export const SPACE_BUNDLES_SUBDIR: string = 'xopc-space-bundles';
export const SPACE_GRANTS_SUBDIR: string = 'xopc-space-grants';

const EXPORT_TEMP_PREFIXES: string[] = [
  'chat-media-export-',
  'xopc-library-',
  'generated-video-export-',
  'xopc-music-export-',
  'xopc-qr-',
  'assistant-preview-',
];

const WEB_CACHE_SUBDIRS: string[] = [
  'web/Cache',
  'web/Code Cache',
];

export interface MobileCacheCategoryUsage {
  category: MobileCacheCategory;
  bytes: number;
  hasMemoryEntries: boolean;
}

export interface MobileCacheUsageSnapshot {
  categories: MobileCacheCategoryUsage[];
  totalBytes: number;
  scannedAtMs: number;
}

export interface MobileCacheClearResult {
  clearedCategories: MobileCacheCategory[];
  freedBytes: number;
  remainingBytes: number;
  skippedActiveCount: number;
  warnings: string[];
  snapshot: MobileCacheUsageSnapshot;
}

export interface MobileCacheHygieneResult {
  evictedMediaFiles: number;
  evictedOpenFiles: number;
  removedOrphanFiles: number;
  freedBytes: number;
  warnings: string[];
}

export interface MobileCacheFileStat {
  size: number;
  mtimeMs: number;
  isDirectory: boolean;
}

export interface MobileCacheHistoryStats {
  isEmpty: boolean;
  estimatedPayloadBytes: number;
}

export interface MobileCacheFsPort {
  cacheDir: string;
  filesDir: string;
  databaseDir: string;
  listDir(path: string): Promise<string[]>;
  stat(path: string): Promise<MobileCacheFileStat | undefined>;
  unlink(path: string): Promise<void>;
  rmdirRecursive(path: string): Promise<void>;
}

export interface MobileCacheActiveGuardPort {
  isVoiceCaptureActive(): boolean;
  isChatReadAloudActive(): boolean;
  isAssistantAudioActive(): boolean;
  isNoteRecordingPlaybackActive(): boolean;
  isFilePathActive?(path: string): boolean;
}

export interface MobileCacheStoresPort {
  clearChatMediaMemory(): void;
  hasChatMediaMemory?(): boolean;
  clearCapabilityIconMemory(): void;
  hasCapabilityIconMemory?(): boolean;
  clearWebStorage(): Promise<void>;
  getChatHistoryStats(): Promise<MobileCacheHistoryStats>;
  clearChatHistory(): Promise<void>;
  clearChatSessionCache(): Promise<void>;
  clearChatModelCache(): Promise<void>;
  clearChatStartersCache(): Promise<void>;
  clearListSnapshots(): void;
  hasMetadataMemory?(): boolean;
  clearSpaceBundleMemory(): void;
}

export interface MobileCacheFileEntry {
  path: string;
  size: number;
  mtimeMs: number;
}

type TempFileKind =
  | 'export'
  | 'chatMediaPlayback'
  | 'chatVoicePlayback'
  | 'speechPlayback'
  | 'assistantAudio'
  | 'noteClip'
  | 'voiceCapture';

interface TempFileEvaluation {
  matched: boolean;
  deletable: boolean;
  skippedActive: boolean;
}

interface MediaClearStats {
  skippedActiveCount: number;
}

interface DirAggregate {
  bytes: number;
  latestMtimeMs: number;
  hasActiveFile: boolean;
}

export function formatCacheBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes < 1000) {
    return '< 1 KB';
  }
  if (bytes < 999500) {
    return Math.round(bytes / 1000).toString() + ' KB';
  }
  const megabytes = bytes / 1000000;
  if (megabytes < 999.95) {
    return megabytes.toFixed(1) + ' MB';
  }
  const gigabytes = bytes / 1000000000;
  return gigabytes.toFixed(1) + ' GB';
}

export function selectChatMediaLruEvictions(
  entries: MobileCacheFileEntry[],
  maxBytes: number = CHAT_MEDIA_MAX_DISK_BYTES,
): MobileCacheFileEntry[] {
  let totalBytes = 0;
  for (const entry of entries) {
    totalBytes += Math.max(0, entry.size);
  }
  if (totalBytes <= maxBytes) {
    return [];
  }
  const sorted = entries.slice(0).sort((a: MobileCacheFileEntry, b: MobileCacheFileEntry): number => {
    if (a.mtimeMs !== b.mtimeMs) return a.mtimeMs - b.mtimeMs;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  const victims: MobileCacheFileEntry[] = [];
  for (const entry of sorted) {
    if (totalBytes <= maxBytes) break;
    victims.push(entry);
    totalBytes -= Math.max(0, entry.size);
  }
  return victims;
}

export function selectOpenFilesEvictions(
  entries: MobileCacheFileEntry[],
  nowMs: number,
  maxCount: number = OPEN_FILES_MAX_COUNT,
  maxAgeMs: number = OPEN_FILES_MAX_AGE_MS,
): MobileCacheFileEntry[] {
  const victims: MobileCacheFileEntry[] = [];
  const retained: MobileCacheFileEntry[] = [];
  for (const entry of entries) {
    const ageMs = nowMs - entry.mtimeMs;
    if (ageMs >= maxAgeMs) {
      victims.push(entry);
    } else {
      retained.push(entry);
    }
  }
  if (retained.length <= maxCount) {
    return victims;
  }
  const sorted = retained.sort((a: MobileCacheFileEntry, b: MobileCacheFileEntry): number => {
    if (a.mtimeMs !== b.mtimeMs) return a.mtimeMs - b.mtimeMs;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  const excess = sorted.length - maxCount;
  for (let index = 0; index < excess; index++) {
    victims.push(sorted[index]);
  }
  return victims;
}

function classifyCacheDirTempFile(name: string): TempFileKind | undefined {
  for (const prefix of EXPORT_TEMP_PREFIXES) {
    if (name.startsWith(prefix)) return 'export';
  }
  if (name.startsWith('chat-media-')) return 'chatMediaPlayback';
  if (name.startsWith('chat-voice-')) return 'chatVoicePlayback';
  if (name.startsWith('xopc-speech-')) return 'speechPlayback';
  if (name.startsWith('assistant-audio-')) return 'assistantAudio';
  if (name.startsWith('note-clip-')) return 'noteClip';
  if (name.startsWith('xopc-voice-')) return 'voiceCapture';
  return undefined;
}

function joinPath(base: string, child: string): string {
  if (!base) return child;
  return base.endsWith('/') ? base + child : base + '/' + child;
}

export class MobileCacheController {
  private readonly fsPort: MobileCacheFsPort;
  private readonly stores: MobileCacheStoresPort;
  private readonly guards: MobileCacheActiveGuardPort;
  private readonly now: () => number;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    fsPort: MobileCacheFsPort,
    stores: MobileCacheStoresPort,
    guards: MobileCacheActiveGuardPort,
    now: () => number = (): number => Date.now(),
  ) {
    this.fsPort = fsPort;
    this.stores = stores;
    this.guards = guards;
    this.now = now;
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const operation = this.queue.then(task);
    this.queue = operation.then((): void => {}, (_error: Error): void => {});
    return operation;
  }

  scanUsage(): Promise<MobileCacheUsageSnapshot> {
    return this.serialize((): Promise<MobileCacheUsageSnapshot> => this.scanUsageUnlocked());
  }

  clearCategory(category: MobileCacheCategory): Promise<MobileCacheClearResult> {
    return this.clearCategories([category]);
  }

  clearAll(): Promise<MobileCacheClearResult> {
    return this.clearCategories(MOBILE_CACHE_CATEGORIES.slice(0));
  }

  clearCategories(categories: MobileCacheCategory[]): Promise<MobileCacheClearResult> {
    return this.serialize((): Promise<MobileCacheClearResult> => this.clearCategoriesUnlocked(categories));
  }

  performStartupHygiene(): Promise<MobileCacheHygieneResult> {
    return this.serialize((): Promise<MobileCacheHygieneResult> => this.performStartupHygieneUnlocked());
  }

  private isPathActive(path: string): boolean {
    return this.guards.isFilePathActive !== undefined ? this.guards.isFilePathActive(path) : false;
  }

  private evaluateTempFile(
    name: string,
    fullPath: string,
    mtimeMs: number,
    nowMs: number,
    orphanOnly: boolean,
  ): TempFileEvaluation {
    const kind = classifyCacheDirTempFile(name);
    if (!kind) {
      return { matched: false, deletable: false, skippedActive: false };
    }
    const ageMs = nowMs - mtimeMs;
    if (this.isPathActive(fullPath)) {
      return { matched: true, deletable: false, skippedActive: true };
    }
    if (kind === 'voiceCapture') {
      if (this.guards.isVoiceCaptureActive() || ageMs < ORPHAN_TEMP_AGE_MS) {
        return { matched: true, deletable: false, skippedActive: true };
      }
      return { matched: true, deletable: true, skippedActive: false };
    }
    if (kind === 'speechPlayback' && this.guards.isChatReadAloudActive()) {
      return { matched: true, deletable: false, skippedActive: true };
    }
    if (kind === 'assistantAudio' && this.guards.isAssistantAudioActive()) {
      return { matched: true, deletable: false, skippedActive: true };
    }
    if (kind === 'noteClip' && this.guards.isNoteRecordingPlaybackActive()) {
      return { matched: true, deletable: false, skippedActive: true };
    }
    const minAgeMs = orphanOnly ? ORPHAN_TEMP_AGE_MS : ACTIVE_WRITE_GRACE_MS;
    if (ageMs < minAgeMs) {
      return { matched: true, deletable: false, skippedActive: !orphanOnly };
    }
    return { matched: true, deletable: true, skippedActive: false };
  }

  private async measureDirectoryRecursive(dirPath: string): Promise<number> {
    if (!dirPath) return 0;
    const rootStat = await this.fsPort.stat(dirPath);
    if (!rootStat) return 0;
    if (!rootStat.isDirectory) return Math.max(0, rootStat.size);
    let total = 0;
    const entries = await this.fsPort.listDir(dirPath);
    for (const name of entries) {
      const childPath = joinPath(dirPath, name);
      const childStat = await this.fsPort.stat(childPath);
      if (!childStat) continue;
      if (childStat.isDirectory) {
        total += await this.measureDirectoryRecursive(childPath);
      } else {
        total += Math.max(0, childStat.size);
      }
    }
    return total;
  }

  private async aggregateDirectory(dirPath: string): Promise<DirAggregate> {
    const result: DirAggregate = { bytes: 0, latestMtimeMs: 0, hasActiveFile: false };
    const rootStat = await this.fsPort.stat(dirPath);
    if (!rootStat) return result;
    result.latestMtimeMs = rootStat.mtimeMs;
    if (!rootStat.isDirectory) {
      result.bytes = Math.max(0, rootStat.size);
      result.hasActiveFile = this.isPathActive(dirPath);
      return result;
    }
    const entries = await this.fsPort.listDir(dirPath);
    for (const name of entries) {
      const childPath = joinPath(dirPath, name);
      const childStat = await this.fsPort.stat(childPath);
      if (!childStat) continue;
      if (childStat.mtimeMs > result.latestMtimeMs) {
        result.latestMtimeMs = childStat.mtimeMs;
      }
      if (childStat.isDirectory) {
        const sub = await this.aggregateDirectory(childPath);
        result.bytes += sub.bytes;
        if (sub.latestMtimeMs > result.latestMtimeMs) {
          result.latestMtimeMs = sub.latestMtimeMs;
        }
        if (sub.hasActiveFile) result.hasActiveFile = true;
      } else {
        result.bytes += Math.max(0, childStat.size);
        if (this.isPathActive(childPath)) result.hasActiveFile = true;
      }
    }
    return result;
  }

  private async scanMediaAndTempBytes(nowMs: number): Promise<number> {
    const cacheDir = this.fsPort.cacheDir;
    if (!cacheDir) return 0;
    let total = 0;
    total += await this.measureDirectoryRecursive(joinPath(cacheDir, CHAT_MEDIA_SUBDIR));
    total += await this.measureDirectoryRecursive(joinPath(cacheDir, OPEN_FILES_SUBDIR));
    total += await this.measureDirectoryRecursive(joinPath(cacheDir, CHARTS_SUBDIR));
    for (const webSubdir of WEB_CACHE_SUBDIRS) {
      total += await this.measureDirectoryRecursive(joinPath(cacheDir, webSubdir));
    }
    const topEntries = await this.fsPort.listDir(cacheDir);
    for (const name of topEntries) {
      const fullPath = joinPath(cacheDir, name);
      const statInfo = await this.fsPort.stat(fullPath);
      if (!statInfo || statInfo.isDirectory) continue;
      const evaluation = this.evaluateTempFile(name, fullPath, statInfo.mtimeMs, nowMs, false);
      if (evaluation.deletable) {
        total += Math.max(0, statInfo.size);
      }
    }
    return total;
  }

  private async measureHistoryDbBytesInDir(dirPath: string): Promise<number> {
    if (!dirPath) return 0;
    const entries = await this.fsPort.listDir(dirPath);
    let total = 0;
    for (const name of entries) {
      if (!name.startsWith(CHAT_HISTORY_DB_PREFIX)) continue;
      const fullPath = joinPath(dirPath, name);
      const statInfo = await this.fsPort.stat(fullPath);
      if (statInfo && !statInfo.isDirectory) {
        total += Math.max(0, statInfo.size);
      }
    }
    return total;
  }

  private async scanChatAndMetadataBytes(): Promise<number> {
    let stats: MobileCacheHistoryStats = { isEmpty: true, estimatedPayloadBytes: 0 };
    try {
      stats = await this.stores.getChatHistoryStats();
    } catch (_) {
      return 0;
    }
    if (stats.isEmpty) {
      return 0;
    }
    const dbDir = this.fsPort.databaseDir;
    if (dbDir) {
      const rdbBytes = await this.measureHistoryDbBytesInDir(joinPath(dbDir, 'rdb'));
      if (rdbBytes > 0) return rdbBytes;
      const directBytes = await this.measureHistoryDbBytesInDir(dbDir);
      if (directBytes > 0) return directBytes;
    }
    return Math.max(0, stats.estimatedPayloadBytes);
  }

  private async scanSpaceBundlesBytes(): Promise<number> {
    const filesDir = this.fsPort.filesDir;
    if (!filesDir) return 0;
    let total = 0;
    total += await this.measureDirectoryRecursive(joinPath(filesDir, SPACE_BUNDLES_SUBDIR));
    total += await this.measureDirectoryRecursive(joinPath(filesDir, SPACE_GRANTS_SUBDIR));
    return total;
  }

  private async scanUsageUnlocked(): Promise<MobileCacheUsageSnapshot> {
    const scannedAtMs = this.now();
    const mediaBytes = await this.scanMediaAndTempBytes(scannedAtMs);
    const chatBytes = await this.scanChatAndMetadataBytes();
    const spaceBytes = await this.scanSpaceBundlesBytes();

    const mediaUsage: MobileCacheCategoryUsage = {
      category: 'mediaAndTemp',
      bytes: mediaBytes,
      hasMemoryEntries: (this.stores.hasChatMediaMemory ? this.stores.hasChatMediaMemory() : false)
        || (this.stores.hasCapabilityIconMemory ? this.stores.hasCapabilityIconMemory() : false),
    };
    const chatUsage: MobileCacheCategoryUsage = {
      category: 'chatAndMetadata',
      bytes: chatBytes,
      hasMemoryEntries: this.stores.hasMetadataMemory ? this.stores.hasMetadataMemory() : false,
    };
    const spaceUsage: MobileCacheCategoryUsage = {
      category: 'spaceBundles',
      bytes: spaceBytes,
      hasMemoryEntries: false,
    };

    return {
      categories: [mediaUsage, chatUsage, spaceUsage],
      totalBytes: mediaBytes + chatBytes + spaceBytes,
      scannedAtMs,
    };
  }

  private async clearDirectoryContents(
    dirPath: string,
    warnings: string[],
    respectActivePaths: boolean,
  ): Promise<number> {
    if (!dirPath) return 0;
    const rootStat = await this.fsPort.stat(dirPath);
    if (!rootStat || !rootStat.isDirectory) return 0;
    let skippedActive = 0;
    const entries = await this.fsPort.listDir(dirPath);
    for (const name of entries) {
      const childPath = joinPath(dirPath, name);
      const childStat = await this.fsPort.stat(childPath);
      if (!childStat) continue;
      if (childStat.isDirectory) {
        try {
          await this.fsPort.rmdirRecursive(childPath);
        } catch (error) {
          warnings.push('rmdir:' + childPath + ':' + (error as Error).message);
        }
      } else {
        if (respectActivePaths && this.isPathActive(childPath)) {
          skippedActive++;
          continue;
        }
        try {
          await this.fsPort.unlink(childPath);
        } catch (error) {
          warnings.push('unlink:' + childPath + ':' + (error as Error).message);
        }
      }
    }
    return skippedActive;
  }

  private async clearMediaAndTemp(warnings: string[]): Promise<MediaClearStats> {
    const cacheDir = this.fsPort.cacheDir;
    let skippedActiveCount = 0;
    if (cacheDir) {
      skippedActiveCount += await this.clearDirectoryContents(joinPath(cacheDir, CHAT_MEDIA_SUBDIR), warnings, true);
      skippedActiveCount += await this.clearDirectoryContents(joinPath(cacheDir, OPEN_FILES_SUBDIR), warnings, false);
      skippedActiveCount += await this.clearDirectoryContents(joinPath(cacheDir, CHARTS_SUBDIR), warnings, false);
      for (const webSubdir of WEB_CACHE_SUBDIRS) {
        await this.clearDirectoryContents(joinPath(cacheDir, webSubdir), warnings, false);
      }

      const nowMs = this.now();
      const topEntries = await this.fsPort.listDir(cacheDir);
      for (const name of topEntries) {
        const fullPath = joinPath(cacheDir, name);
        const statInfo = await this.fsPort.stat(fullPath);
        if (!statInfo || statInfo.isDirectory) continue;
        const evaluation = this.evaluateTempFile(name, fullPath, statInfo.mtimeMs, nowMs, false);
        if (!evaluation.matched) continue;
        if (evaluation.skippedActive) {
          skippedActiveCount++;
          continue;
        }
        if (evaluation.deletable) {
          try {
            await this.fsPort.unlink(fullPath);
          } catch (error) {
            warnings.push('unlink:' + fullPath + ':' + (error as Error).message);
          }
        }
      }
    }

    try {
      this.stores.clearChatMediaMemory();
    } catch (error) {
      warnings.push('clearChatMediaMemory:' + (error as Error).message);
    }
    try {
      this.stores.clearCapabilityIconMemory();
    } catch (error) {
      warnings.push('clearCapabilityIconMemory:' + (error as Error).message);
    }
    try {
      await this.stores.clearWebStorage();
    } catch (error) {
      warnings.push('clearWebStorage:' + (error as Error).message);
    }

    return { skippedActiveCount };
  }

  private async clearChatAndMetadata(warnings: string[]): Promise<void> {
    try {
      await this.stores.clearChatHistory();
    } catch (error) {
      warnings.push('clearChatHistory:' + (error as Error).message);
    }
    try {
      await this.stores.clearChatSessionCache();
    } catch (error) {
      warnings.push('clearChatSessionCache:' + (error as Error).message);
    }
    try {
      await this.stores.clearChatModelCache();
    } catch (error) {
      warnings.push('clearChatModelCache:' + (error as Error).message);
    }
    try {
      await this.stores.clearChatStartersCache();
    } catch (error) {
      warnings.push('clearChatStartersCache:' + (error as Error).message);
    }
    try {
      this.stores.clearListSnapshots();
    } catch (error) {
      warnings.push('clearListSnapshots:' + (error as Error).message);
    }
  }

  private async clearSpaceBundles(warnings: string[]): Promise<void> {
    const filesDir = this.fsPort.filesDir;
    if (filesDir) {
      const bundlesDir = joinPath(filesDir, SPACE_BUNDLES_SUBDIR);
      const grantsDir = joinPath(filesDir, SPACE_GRANTS_SUBDIR);
      try {
        if (await this.fsPort.stat(bundlesDir)) {
          await this.fsPort.rmdirRecursive(bundlesDir);
        }
      } catch (error) {
        warnings.push('rmdir:' + bundlesDir + ':' + (error as Error).message);
      }
      try {
        if (await this.fsPort.stat(grantsDir)) {
          await this.fsPort.rmdirRecursive(grantsDir);
        }
      } catch (error) {
        warnings.push('rmdir:' + grantsDir + ':' + (error as Error).message);
      }
    }
    try {
      this.stores.clearSpaceBundleMemory();
    } catch (error) {
      warnings.push('clearSpaceBundleMemory:' + (error as Error).message);
    }
  }

  private bytesForCategories(snapshot: MobileCacheUsageSnapshot, selected: Set<MobileCacheCategory>): number {
    let total = 0;
    for (const item of snapshot.categories) {
      if (selected.has(item.category)) {
        total += item.bytes;
      }
    }
    return total;
  }

  private async clearCategoriesUnlocked(rawCategories: MobileCacheCategory[]): Promise<MobileCacheClearResult> {
    const selected = new Set<MobileCacheCategory>();
    const ordered: MobileCacheCategory[] = [];
    for (const category of MOBILE_CACHE_CATEGORIES) {
      if (rawCategories.includes(category) && !selected.has(category)) {
        selected.add(category);
        ordered.push(category);
      }
    }

    const before = await this.scanUsageUnlocked();
    const warnings: string[] = [];
    let skippedActiveCount = 0;

    if (selected.has('mediaAndTemp')) {
      const mediaResult = await this.clearMediaAndTemp(warnings);
      skippedActiveCount += mediaResult.skippedActiveCount;
    }
    if (selected.has('chatAndMetadata')) {
      await this.clearChatAndMetadata(warnings);
    }
    if (selected.has('spaceBundles')) {
      await this.clearSpaceBundles(warnings);
    }

    const after = await this.scanUsageUnlocked();
    const beforeSelected = this.bytesForCategories(before, selected);
    const afterSelected = this.bytesForCategories(after, selected);

    return {
      clearedCategories: ordered,
      freedBytes: Math.max(0, beforeSelected - afterSelected),
      remainingBytes: after.totalBytes,
      skippedActiveCount,
      warnings,
      snapshot: after,
    };
  }

  private async performStartupHygieneUnlocked(): Promise<MobileCacheHygieneResult> {
    const warnings: string[] = [];
    let evictedMediaFiles = 0;
    let evictedOpenFiles = 0;
    let removedOrphanFiles = 0;
    let freedBytes = 0;
    const cacheDir = this.fsPort.cacheDir;
    if (!cacheDir) {
      return { evictedMediaFiles, evictedOpenFiles, removedOrphanFiles, freedBytes, warnings };
    }

    const nowMs = this.now();

    // 1. Prune xopc-chat-media/ to 64 MB LRU cap.
    const chatMediaDir = joinPath(cacheDir, CHAT_MEDIA_SUBDIR);
    const mediaEntries: MobileCacheFileEntry[] = [];
    const mediaNames = await this.fsPort.listDir(chatMediaDir);
    for (const name of mediaNames) {
      const fullPath = joinPath(chatMediaDir, name);
      const statInfo = await this.fsPort.stat(fullPath);
      if (!statInfo || statInfo.isDirectory) continue;
      if (this.isPathActive(fullPath)) continue;
      mediaEntries.push({ path: fullPath, size: Math.max(0, statInfo.size), mtimeMs: statInfo.mtimeMs });
    }
    const mediaVictims = selectChatMediaLruEvictions(mediaEntries, CHAT_MEDIA_MAX_DISK_BYTES);
    for (const victim of mediaVictims) {
      try {
        await this.fsPort.unlink(victim.path);
        evictedMediaFiles++;
        freedBytes += victim.size;
      } catch (error) {
        warnings.push('hygiene-media:' + victim.path + ':' + (error as Error).message);
      }
    }

    // 2. Prune xopc-open-files/ to 16 entries and 7-day max age.
    const openFilesDir = joinPath(cacheDir, OPEN_FILES_SUBDIR);
    const openEntries: MobileCacheFileEntry[] = [];
    const openIsDir = new Map<string, boolean>();
    const openNames = await this.fsPort.listDir(openFilesDir);
    for (const name of openNames) {
      const fullPath = joinPath(openFilesDir, name);
      const statInfo = await this.fsPort.stat(fullPath);
      if (!statInfo) continue;
      if (statInfo.isDirectory) {
        const aggregate = await this.aggregateDirectory(fullPath);
        if (aggregate.hasActiveFile) continue;
        openEntries.push({ path: fullPath, size: aggregate.bytes, mtimeMs: aggregate.latestMtimeMs });
        openIsDir.set(fullPath, true);
      } else {
        if (this.isPathActive(fullPath)) continue;
        openEntries.push({ path: fullPath, size: Math.max(0, statInfo.size), mtimeMs: statInfo.mtimeMs });
        openIsDir.set(fullPath, false);
      }
    }
    const openVictims = selectOpenFilesEvictions(openEntries, nowMs, OPEN_FILES_MAX_COUNT, OPEN_FILES_MAX_AGE_MS);
    for (const victim of openVictims) {
      try {
        if (openIsDir.get(victim.path) === true) {
          await this.fsPort.rmdirRecursive(victim.path);
        } else {
          await this.fsPort.unlink(victim.path);
        }
        evictedOpenFiles++;
        freedBytes += victim.size;
      } catch (error) {
        warnings.push('hygiene-open-files:' + victim.path + ':' + (error as Error).message);
      }
    }

    // 3. Sweep 24h+ orphan temporary files in cacheDir (strict allowlist + active guards).
    const topEntries = await this.fsPort.listDir(cacheDir);
    for (const name of topEntries) {
      const fullPath = joinPath(cacheDir, name);
      const statInfo = await this.fsPort.stat(fullPath);
      if (!statInfo || statInfo.isDirectory) continue;
      const evaluation = this.evaluateTempFile(name, fullPath, statInfo.mtimeMs, nowMs, true);
      if (!evaluation.deletable) continue;
      try {
        await this.fsPort.unlink(fullPath);
        removedOrphanFiles++;
        freedBytes += Math.max(0, statInfo.size);
      } catch (error) {
        warnings.push('hygiene-orphan:' + fullPath + ':' + (error as Error).message);
      }
    }

    return {
      evictedMediaFiles,
      evictedOpenFiles,
      removedOrphanFiles,
      freedBytes,
      warnings,
    };
  }
}
