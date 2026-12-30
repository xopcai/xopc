import { common } from '@kit.AbilityKit';
import { webview } from '@kit.ArkWeb';
import { fileIo as fs } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  MobileCacheActiveGuardPort,
  MobileCacheCategory,
  MobileCacheClearResult,
  MobileCacheController,
  MobileCacheFileStat,
  MobileCacheFsPort,
  MobileCacheHistoryStats,
  MobileCacheHygieneResult,
  MobileCacheStoresPort,
  MobileCacheUsageSnapshot,
} from '../common/mobileCacheCore';
import { assistantAudioAutoplay } from './assistantAudioAutoplay';
import { clearCapabilityIconCache, hasCapabilityIconCache } from './capabilityIcon';
import { clearAssistantAvatarCache, hasAssistantAvatarCache } from './assistantAvatar';
import { chatHistoryCache } from './chatHistoryCache';
import { clearChatMediaCache, hasChatMediaMemoryCache } from './chatMedia';
import { isChatMediaPlaybackPathActive } from './chatMediaPlayback';
import { chatModelCache } from './chatModelCache';
import { chatReadAloud } from './chatReadAloud';
import { chatSessionCache } from './chatSessionCache';
import { chatStartersService } from './chatStartersService';
import { clearAllListSnapshots, hasAnyListSnapshots } from './listSnapshots';
import { noteRecordingPlayback } from './noteRecordingPlayback';
import { clearSpaceBundleMemoryCache } from './spaceBundleCache';
import { voiceCapture } from './voiceCapture';

const STARTUP_HYGIENE_DELAY_MS: number = 4000;

function normalizeStatMtimeMs(mtime: number): number {
  return mtime > 100000000000 ? mtime : mtime * 1000;
}

class HarmonyMobileCacheFs implements MobileCacheFsPort {
  readonly cacheDir: string;
  readonly filesDir: string;
  readonly databaseDir: string;

  constructor(context: common.Context) {
    this.cacheDir = context.cacheDir || '';
    this.filesDir = context.filesDir || '';
    this.databaseDir = context.databaseDir || '';
  }

  async listDir(path: string): Promise<string[]> {
    if (!path) return [];
    try {
      return await fs.listFile(path);
    } catch (_) {
      return [];
    }
  }

  async stat(path: string): Promise<MobileCacheFileStat | undefined> {
    if (!path) return undefined;
    try {
      const info = await fs.stat(path);
      return {
        size: Math.max(0, info.size),
        mtimeMs: normalizeStatMtimeMs(info.mtime),
        isDirectory: info.isDirectory(),
      };
    } catch (_) {
      return undefined;
    }
  }

  async unlink(path: string): Promise<void> {
    if (!path) return;
    await fs.unlink(path);
  }

  async rmdirRecursive(path: string): Promise<void> {
    if (!path) return;
    try {
      await fs.rmdir(path);
    } catch (_) {
      // Fallback: remove children manually when rmdir fails on non-empty nested directories.
      const entries = await this.listDir(path);
      for (const name of entries) {
        const child = path.endsWith('/') ? path + name : path + '/' + name;
        const info = await this.stat(child);
        if (!info) continue;
        if (info.isDirectory) await this.rmdirRecursive(child);
        else { try { await fs.unlink(child); } catch (_unlinkErr) {} }
      }
      try { await fs.rmdir(path); } catch (_rmdirErr) {}
    }
  }
}

class HarmonyMobileCacheGuards implements MobileCacheActiveGuardPort {
  isVoiceCaptureActive(): boolean {
    return voiceCapture.state !== 'idle';
  }

  isChatReadAloudActive(): boolean {
    return chatReadAloud.state !== 'idle';
  }

  isAssistantAudioActive(): boolean {
    return assistantAudioAutoplay.isActive();
  }

  isNoteRecordingPlaybackActive(): boolean {
    return noteRecordingPlayback.loading
      || !!noteRecordingPlayback.recordingId
      || noteRecordingPlayback.player.state !== 'idle';
  }

  isFilePathActive(path: string): boolean {
    return isChatMediaPlaybackPathActive(path);
  }
}

class HarmonyMobileCacheStores implements MobileCacheStoresPort {
  clearChatMediaMemory(): void {
    clearChatMediaCache();
  }

  hasChatMediaMemory(): boolean {
    return hasChatMediaMemoryCache();
  }

  clearCapabilityIconMemory(): void {
    clearCapabilityIconCache();
    clearAssistantAvatarCache();
  }

  hasCapabilityIconMemory(): boolean {
    return hasCapabilityIconCache() || hasAssistantAvatarCache();
  }

  async clearWebStorage(): Promise<void> {
    try {
      webview.WebStorage.deleteAllData();
    } catch (_) {
      // ArkWeb storage may be uninitialized before any Web component is created.
    }
  }

  getChatHistoryStats(): Promise<MobileCacheHistoryStats> {
    return chatHistoryCache.stats();
  }

  clearChatHistory(): Promise<void> {
    return chatHistoryCache.clearAll();
  }

  clearChatSessionCache(): Promise<void> {
    return chatSessionCache.clearAll();
  }

  clearChatModelCache(): Promise<void> {
    return chatModelCache.clearAll();
  }

  clearChatStartersCache(): Promise<void> {
    return chatStartersService.clearAllCaches();
  }

  clearListSnapshots(): void {
    clearAllListSnapshots();
  }

  hasMetadataMemory(): boolean {
    return chatSessionCache.hasMemoryEntries()
      || chatModelCache.hasMemoryEntries()
      || chatStartersService.hasCachedSnapshots()
      || hasAnyListSnapshots();
  }

  clearSpaceBundleMemory(): void {
    clearSpaceBundleMemoryCache();
  }
}

@ObservedV2
export class XopcMobileCacheService {
  @Trace usage?: MobileCacheUsageSnapshot = undefined;
  @Trace scanning: boolean = false;
  @Trace clearingCategory: MobileCacheCategory | 'all' | '' = '';
  @Trace error: string = '';

  private controller?: MobileCacheController;
  private controllerKey: string = '';
  private startupHygieneScheduled: boolean = false;
  private startupHygieneTimer: number = -1;

  private ensureController(context: common.Context): MobileCacheController {
    const key = [context.cacheDir || '', context.filesDir || '', context.databaseDir || ''].join('|');
    if (this.controller && this.controllerKey === key) {
      return this.controller;
    }
    const fsPort = new HarmonyMobileCacheFs(context);
    const stores = new HarmonyMobileCacheStores();
    const guards = new HarmonyMobileCacheGuards();
    this.controller = new MobileCacheController(fsPort, stores, guards);
    this.controllerKey = key;
    return this.controller;
  }

  async refresh(context: common.Context): Promise<MobileCacheUsageSnapshot> {
    const controller = this.ensureController(context);
    this.scanning = true;
    this.error = '';
    try {
      const snapshot = await controller.scanUsage();
      this.usage = snapshot;
      return snapshot;
    } catch (error) {
      const message = (error as Error).message || 'CACHE_SCAN_FAILED';
      this.error = message;
      throw error as Error;
    } finally {
      this.scanning = false;
    }
  }

  async clearCategory(context: common.Context, category: MobileCacheCategory): Promise<MobileCacheClearResult> {
    const controller = this.ensureController(context);
    this.clearingCategory = category;
    this.error = '';
    try {
      const result = await controller.clearCategory(category);
      this.usage = result.snapshot;
      if (result.warnings.length > 0) {
        hilog.warn(0x0000, 'XopcCache', 'Clear %{public}s finished with %{public}d warnings',
          category, result.warnings.length);
      }
      return result;
    } catch (error) {
      const message = (error as Error).message || 'CACHE_CLEAR_FAILED';
      this.error = message;
      try {
        this.usage = await controller.scanUsage();
      } catch (_rescanError) {}
      throw error as Error;
    } finally {
      this.clearingCategory = '';
    }
  }

  async clearAll(context: common.Context): Promise<MobileCacheClearResult> {
    const controller = this.ensureController(context);
    this.clearingCategory = 'all';
    this.error = '';
    try {
      const result = await controller.clearAll();
      this.usage = result.snapshot;
      if (result.warnings.length > 0) {
        hilog.warn(0x0000, 'XopcCache', 'Clear all finished with %{public}d warnings', result.warnings.length);
      }
      return result;
    } catch (error) {
      const message = (error as Error).message || 'CACHE_CLEAR_FAILED';
      this.error = message;
      try {
        this.usage = await controller.scanUsage();
      } catch (_rescanError) {}
      throw error as Error;
    } finally {
      this.clearingCategory = '';
    }
  }

  async performStartupHygiene(context: common.Context): Promise<MobileCacheHygieneResult> {
    const controller = this.ensureController(context);
    const result = await controller.performStartupHygiene();
    if (result.evictedMediaFiles > 0 || result.evictedOpenFiles > 0 || result.removedOrphanFiles > 0) {
      hilog.info(
        0x0000,
        'XopcCache',
        'Startup hygiene evicted media=%{public}d open=%{public}d orphans=%{public}d freed=%{public}d',
        result.evictedMediaFiles,
        result.evictedOpenFiles,
        result.removedOrphanFiles,
        result.freedBytes,
      );
    }
    return result;
  }

  scheduleStartupHygiene(context: common.Context, delayMs: number = STARTUP_HYGIENE_DELAY_MS): void {
    if (this.startupHygieneScheduled) return;
    this.startupHygieneScheduled = true;
    let appContext: common.Context = context;
    try {
      appContext = context.getApplicationContext();
    } catch (_) {}
    this.startupHygieneTimer = setTimeout((): void => {
      this.startupHygieneTimer = -1;
      void this.performStartupHygiene(appContext).catch((error: Error): void => {
        hilog.warn(0x0000, 'XopcCache', 'Startup cache hygiene failed: %{public}s', error.message);
      });
    }, Math.max(0, delayMs));
  }

  cancelStartupHygiene(): void {
    if (this.startupHygieneTimer !== -1) {
      clearTimeout(this.startupHygieneTimer);
      this.startupHygieneTimer = -1;
    }
  }
}

export const mobileCacheService: XopcMobileCacheService = new XopcMobileCacheService();
