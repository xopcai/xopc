import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  ACTIVE_WRITE_GRACE_MS,
  CHAT_MEDIA_MAX_DISK_BYTES,
  formatCacheBytes,
  MobileCacheActiveGuardPort,
  MobileCacheController,
  MobileCacheFileStat,
  MobileCacheFsPort,
  MobileCacheHistoryStats,
  MobileCacheStoresPort,
  OPEN_FILES_MAX_AGE_MS,
  OPEN_FILES_MAX_COUNT,
  ORPHAN_TEMP_AGE_MS,
} from '../entry/src/main/ets/common/mobileCacheCore.ets';

interface FakeNode {
  isDirectory: boolean;
  size: number;
  mtimeMs: number;
}

class InMemoryFsPort implements MobileCacheFsPort {
  readonly cacheDir: string = '/app/cache';
  readonly filesDir: string = '/app/files';
  readonly databaseDir: string = '/app/db';
  private readonly nodes: Map<string, FakeNode> = new Map<string, FakeNode>();

  constructor() {
    this.ensureDir(this.cacheDir, 0);
    this.ensureDir(this.filesDir, 0);
    this.ensureDir(this.databaseDir, 0);
  }

  private normalize(path: string): string {
    return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  }

  ensureDir(path: string, mtimeMs: number = 0): void {
    const clean = this.normalize(path);
    const parts = clean.split('/').filter(Boolean);
    let current = '';
    for (const part of parts) {
      current += '/' + part;
      if (!this.nodes.has(current)) {
        this.nodes.set(current, { isDirectory: true, size: 0, mtimeMs });
      }
    }
  }

  putFile(path: string, size: number, mtimeMs: number): void {
    const clean = this.normalize(path);
    const slash = clean.lastIndexOf('/');
    if (slash > 0) this.ensureDir(clean.slice(0, slash), mtimeMs);
    this.nodes.set(clean, { isDirectory: false, size, mtimeMs });
  }

  exists(path: string): boolean {
    return this.nodes.has(this.normalize(path));
  }

  async listDir(path: string): Promise<string[]> {
    const clean = this.normalize(path);
    const node = this.nodes.get(clean);
    if (!node || !node.isDirectory) return [];
    const prefix = clean + '/';
    const children = new Set<string>();
    for (const key of this.nodes.keys()) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      if (!rest || rest.includes('/')) continue;
      children.add(rest);
    }
    return Array.from(children).sort();
  }

  async stat(path: string): Promise<MobileCacheFileStat | undefined> {
    const node = this.nodes.get(this.normalize(path));
    if (!node) return undefined;
    return { size: node.size, mtimeMs: node.mtimeMs, isDirectory: node.isDirectory };
  }

  async unlink(path: string): Promise<void> {
    const clean = this.normalize(path);
    const node = this.nodes.get(clean);
    if (!node || node.isDirectory) throw new Error('ENOENT:' + clean);
    this.nodes.delete(clean);
  }

  async rmdirRecursive(path: string): Promise<void> {
    const clean = this.normalize(path);
    const prefix = clean + '/';
    for (const key of Array.from(this.nodes.keys())) {
      if (key === clean || key.startsWith(prefix)) {
        this.nodes.delete(key);
      }
    }
  }
}

interface MockStoresHarness {
  stores: MobileCacheStoresPort;
  historyEmpty: boolean;
  estimatedHistoryBytes: number;
  mediaMemory: boolean;
  iconMemory: boolean;
  metadataMemory: boolean;
  calls: string[];
  failOn?: string;
}

function createMockStores(fsPort: InMemoryFsPort, opts?: { shrinkDbOnClear?: boolean }): MockStoresHarness {
  const harness: MockStoresHarness = {
    historyEmpty: false,
    estimatedHistoryBytes: 0,
    mediaMemory: true,
    iconMemory: true,
    metadataMemory: true,
    calls: [],
    stores: {} as MobileCacheStoresPort,
  };
  harness.stores = {
    clearChatMediaMemory(): void {
      harness.calls.push('clearChatMediaMemory');
      harness.mediaMemory = false;
    },
    hasChatMediaMemory(): boolean {
      return harness.mediaMemory;
    },
    clearCapabilityIconMemory(): void {
      harness.calls.push('clearCapabilityIconMemory');
      harness.iconMemory = false;
    },
    hasCapabilityIconMemory(): boolean {
      return harness.iconMemory;
    },
    async clearWebStorage(): Promise<void> {
      harness.calls.push('clearWebStorage');
      if (harness.failOn === 'clearWebStorage') throw new Error('WEB_STORAGE_UNAVAILABLE');
    },
    async getChatHistoryStats(): Promise<MobileCacheHistoryStats> {
      return {
        isEmpty: harness.historyEmpty,
        estimatedPayloadBytes: harness.historyEmpty ? 0 : harness.estimatedHistoryBytes,
      };
    },
    async clearChatHistory(): Promise<void> {
      harness.calls.push('clearChatHistory');
      if (harness.failOn === 'clearChatHistory') throw new Error('RDB_LOCKED');
      harness.historyEmpty = true;
      harness.estimatedHistoryBytes = 0;
      if (opts?.shrinkDbOnClear !== false) {
        // Simulate SQLite/RDB VACUUM leaving only a small empty header (32 KB) which must scan as 0 B.
        if (fsPort.exists('/app/db/rdb/xopc-chat-history.db')) {
          fsPort.putFile('/app/db/rdb/xopc-chat-history.db', 32 * 1024, 1_000_000);
        }
        if (fsPort.exists('/app/db/rdb/xopc-chat-history.db-wal')) {
          await fsPort.unlink('/app/db/rdb/xopc-chat-history.db-wal');
        }
        if (fsPort.exists('/app/db/rdb/xopc-chat-history.db-shm')) {
          await fsPort.unlink('/app/db/rdb/xopc-chat-history.db-shm');
        }
      }
    },
    async clearChatSessionCache(): Promise<void> {
      harness.calls.push('clearChatSessionCache');
    },
    async clearChatModelCache(): Promise<void> {
      harness.calls.push('clearChatModelCache');
    },
    async clearChatStartersCache(): Promise<void> {
      harness.calls.push('clearChatStartersCache');
    },
    clearListSnapshots(): void {
      harness.calls.push('clearListSnapshots');
      harness.metadataMemory = false;
    },
    hasMetadataMemory(): boolean {
      return harness.metadataMemory;
    },
    clearSpaceBundleMemory(): void {
      harness.calls.push('clearSpaceBundleMemory');
    },
  };
  return harness;
}

function createMockGuards(overrides?: Partial<MobileCacheActiveGuardPort>): MobileCacheActiveGuardPort {
  return {
    isVoiceCaptureActive: overrides?.isVoiceCaptureActive ?? (() => false),
    isChatReadAloudActive: overrides?.isChatReadAloudActive ?? (() => false),
    isAssistantAudioActive: overrides?.isAssistantAudioActive ?? (() => false),
    isNoteRecordingPlaybackActive: overrides?.isNoteRecordingPlaybackActive ?? (() => false),
    isFilePathActive: overrides?.isFilePathActive ?? (() => false),
  };
}

describe('HarmonyOS MobileCacheController', () => {
  const NOW = 1_800_000_000_000;

  it('preserves all protected files, databases, and records across clearAll()', async () => {
    const fsPort = new InMemoryFsPort();
    const oldTime = NOW - 48 * 60 * 60 * 1000;

    // Protected files & databases (MUST NEVER be touched)
    const protectedFiles = [
      '/app/files/xopc-space-records/scope-1.json',
      '/app/files/xopc-artifacts/report.pdf',
      '/app/files/share-abc/photo.png',
      '/app/files/intake-xyz/audio.m4a',
      '/app/files/xopc-music-resume.json',
      '/app/db/rdb/xopc-notes.db',
      '/app/db/rdb/xopc-notes.db-wal',
      '/app/db/rdb/xopc-chat-drafts.db',
      '/app/cache/unrelated-data.bin',
      '/app/cache/web/Cookies',
    ];
    for (const filePath of protectedFiles) {
      fsPort.putFile(filePath, 10_000, oldTime);
    }

    // Clearable cache files across all 3 categories
    fsPort.putFile('/app/cache/xopc-chat-media/abc.media', 50_000, oldTime);
    fsPort.putFile('/app/cache/xopc-open-files/hash1/doc.pdf', 30_000, oldTime);
    fsPort.putFile('/app/cache/charts/chart-1.png', 20_000, oldTime);
    fsPort.putFile('/app/cache/web/Cache/entry1', 15_000, oldTime);
    fsPort.putFile('/app/cache/web/Code Cache/js1', 5_000, oldTime);
    fsPort.putFile('/app/cache/chat-media-export-1', 12_000, oldTime);
    fsPort.putFile('/app/db/rdb/xopc-chat-history.db', 200_000, oldTime);
    fsPort.putFile('/app/db/rdb/xopc-chat-history.db-wal', 40_000, oldTime);
    fsPort.putFile('/app/files/xopc-space-bundles/s1/ext1/r1/ui/index.html', 80_000, oldTime);
    fsPort.putFile('/app/files/xopc-space-grants/s1_ext1.json', 2_000, oldTime);

    const mockStores = createMockStores(fsPort);
    const controller = new MobileCacheController(fsPort, mockStores.stores, createMockGuards(), () => NOW);

    const before = await controller.scanUsage();
    expect(before.totalBytes).toBe(132_000 + 240_000 + 82_000);

    const result = await controller.clearAll();
    expect(result.clearedCategories).toEqual(['mediaAndTemp', 'chatAndMetadata', 'spaceBundles']);
    expect(result.freedBytes).toBe(454_000);
    expect(result.remainingBytes).toBe(0);
    expect(result.skippedActiveCount).toBe(0);
    expect(result.warnings).toEqual([]);

    // Every single protected file MUST still exist untouched
    for (const filePath of protectedFiles) {
      expect(fsPort.exists(filePath), `${filePath} must never be deleted`).toBe(true);
    }
    // Empty SQLite header remains on disk (32 KB) but reports 0 B clearable
    expect(fsPort.exists('/app/db/rdb/xopc-chat-history.db')).toBe(true);
    expect((await controller.scanUsage()).totalBytes).toBe(0);
  });

  it('scans accurately and clears categories selectively without affecting other categories', async () => {
    const fsPort = new InMemoryFsPort();
    const oldTime = NOW - 60_000;

    fsPort.putFile('/app/cache/xopc-chat-media/img1.media', 100_000, oldTime);
    fsPort.putFile('/app/cache/xopc-qr-123.png', 10_000, oldTime);
    fsPort.putFile('/app/db/rdb/xopc-chat-history.db', 300_000, oldTime);
    fsPort.putFile('/app/files/xopc-space-bundles/s/ext/r/ui/app.js', 500_000, oldTime);
    fsPort.putFile('/app/files/xopc-space-grants/s_ext.json', 4_000, oldTime);

    const mockStores = createMockStores(fsPort);
    const controller = new MobileCacheController(fsPort, mockStores.stores, createMockGuards(), () => NOW);

    const initial = await controller.scanUsage();
    expect(initial.categories.map((c) => [c.category, c.bytes])).toEqual([
      ['mediaAndTemp', 110_000],
      ['chatAndMetadata', 300_000],
      ['spaceBundles', 504_000],
    ]);

    // Clear only mediaAndTemp
    const r1 = await controller.clearCategory('mediaAndTemp');
    expect(r1.freedBytes).toBe(110_000);
    expect(r1.remainingBytes).toBe(804_000);
    expect(fsPort.exists('/app/cache/xopc-chat-media/img1.media')).toBe(false);
    expect(fsPort.exists('/app/db/rdb/xopc-chat-history.db')).toBe(true);
    expect(fsPort.exists('/app/files/xopc-space-bundles/s/ext/r/ui/app.js')).toBe(true);
    expect(mockStores.calls).toContain('clearChatMediaMemory');
    expect(mockStores.calls).toContain('clearCapabilityIconMemory');
    expect(mockStores.calls).toContain('clearWebStorage');
    expect(mockStores.calls).not.toContain('clearChatHistory');
    expect(mockStores.calls).not.toContain('clearSpaceBundleMemory');

    // Clear only spaceBundles
    const r2 = await controller.clearCategory('spaceBundles');
    expect(r2.freedBytes).toBe(504_000);
    expect(r2.remainingBytes).toBe(300_000);
    expect(fsPort.exists('/app/files/xopc-space-bundles/s/ext/r/ui/app.js')).toBe(false);
    expect(fsPort.exists('/app/files/xopc-space-grants/s_ext.json')).toBe(false);
    expect(mockStores.calls).toContain('clearSpaceBundleMemory');
    expect(mockStores.calls).not.toContain('clearChatHistory');

    // Clear chatAndMetadata
    const r3 = await controller.clearCategory('chatAndMetadata');
    expect(r3.freedBytes).toBe(300_000);
    expect(r3.remainingBytes).toBe(0);
    expect(mockStores.calls).toEqual(expect.arrayContaining([
      'clearChatHistory',
      'clearChatSessionCache',
      'clearChatModelCache',
      'clearChatStartersCache',
      'clearListSnapshots',
    ]));
  });

  it('falls back to estimated payload bytes when history DB files are unavailable on disk', async () => {
    const fsPort = new InMemoryFsPort();
    const mockStores = createMockStores(fsPort);
    mockStores.historyEmpty = false;
    mockStores.estimatedHistoryBytes = 42_500;
    const controller = new MobileCacheController(fsPort, mockStores.stores, createMockGuards(), () => NOW);

    const snapshot = await controller.scanUsage();
    expect(snapshot.categories.find((c) => c.category === 'chatAndMetadata')?.bytes).toBe(42_500);
  });

  it('protects active voice/playback and recent temp files while deleting 24h+ orphans', async () => {
    const fsPort = new InMemoryFsPort();
    const recent = NOW - 1_000; // within 5s grace window
    const mediumOld = NOW - 60_000; // > 5s, < 24h
    const orphanOld = NOW - ORPHAN_TEMP_AGE_MS - 60_000; // > 24h

    // Voice capture files: double-guarded (<24h ALWAYS skipped even if idle; >=24h deleted only when idle)
    fsPort.putFile('/app/cache/xopc-voice-recent.m4a', 10_000, mediumOld);
    fsPort.putFile('/app/cache/xopc-voice-orphan.m4a', 15_000, orphanOld);

    // Export file within 5s grace window vs older export file
    fsPort.putFile('/app/cache/chat-media-export-inflight', 8_000, recent);
    fsPort.putFile('/app/cache/chat-media-export-stale', 12_000, mediumOld);

    // Active playback services
    fsPort.putFile('/app/cache/xopc-speech-active.audio', 9_000, mediumOld);
    fsPort.putFile('/app/cache/assistant-audio-active.audio', 7_000, mediumOld);
    fsPort.putFile('/app/cache/note-clip-active.wav', 6_000, mediumOld);
    fsPort.putFile('/app/cache/chat-media-playing.audio', 11_000, mediumOld);
    fsPort.putFile('/app/cache/chat-voice-idle.audio', 5_000, mediumOld);

    const mockStores = createMockStores(fsPort);
    mockStores.historyEmpty = true;
    const activePaths = new Set<string>(['/app/cache/chat-media-playing.audio']);
    const controller = new MobileCacheController(
      fsPort,
      mockStores.stores,
      createMockGuards({
        isVoiceCaptureActive: () => false,
        isChatReadAloudActive: () => true,
        isAssistantAudioActive: () => true,
        isNoteRecordingPlaybackActive: () => true,
        isFilePathActive: (path: string) => activePaths.has(path),
      }),
      () => NOW,
    );

    // Only xopc-voice-orphan (15k) + chat-media-export-stale (12k) + chat-voice-idle (5k) = 32_000 are clearable
    const before = await controller.scanUsage();
    expect(before.totalBytes).toBe(32_000);

    const res = await controller.clearCategory('mediaAndTemp');
    expect(res.freedBytes).toBe(32_000);
    expect(res.remainingBytes).toBe(0);
    // Skipped: xopc-voice-recent, chat-media-export-inflight, xopc-speech-active, assistant-audio-active, note-clip-active, chat-media-playing = 6
    expect(res.skippedActiveCount).toBe(6);

    expect(fsPort.exists('/app/cache/xopc-voice-orphan.m4a')).toBe(false);
    expect(fsPort.exists('/app/cache/chat-media-export-stale')).toBe(false);
    expect(fsPort.exists('/app/cache/chat-voice-idle.audio')).toBe(false);

    expect(fsPort.exists('/app/cache/xopc-voice-recent.m4a')).toBe(true);
    expect(fsPort.exists('/app/cache/chat-media-export-inflight')).toBe(true);
    expect(fsPort.exists('/app/cache/xopc-speech-active.audio')).toBe(true);
    expect(fsPort.exists('/app/cache/assistant-audio-active.audio')).toBe(true);
    expect(fsPort.exists('/app/cache/note-clip-active.wav')).toBe(true);
    expect(fsPort.exists('/app/cache/chat-media-playing.audio')).toBe(true);

    // When voiceCapture is active, even a >24h voice file must be skipped
    fsPort.putFile('/app/cache/xopc-voice-old-while-recording.m4a', 20_000, orphanOld);
    const activeVoiceController = new MobileCacheController(
      fsPort,
      mockStores.stores,
      createMockGuards({ isVoiceCaptureActive: () => true }),
      () => NOW,
    );
    const rActive = await activeVoiceController.clearCategory('mediaAndTemp');
    expect(fsPort.exists('/app/cache/xopc-voice-old-while-recording.m4a')).toBe(true);
    expect(rActive.skippedActiveCount).toBeGreaterThanOrEqual(2);
  });

  it('runs Phase 3 startup hygiene: 64 MB media LRU, 16-file / 7-day open-files cap, and 24h orphan sweep', async () => {
    const fsPort = new InMemoryFsPort();

    // 1. Put 20 files of 4 MB each (= 80 MB > 64 MB cap) in xopc-chat-media/
    const fourMb = 4 * 1024 * 1024;
    for (let i = 0; i < 20; i++) {
      fsPort.putFile(`/app/cache/xopc-chat-media/file-${String(i).padStart(2, '0')}.media`, fourMb, NOW - (20 - i) * 1000);
    }

    // 2. Put 2 expired (>7d) and 18 fresh open-file folders in xopc-open-files/
    fsPort.putFile('/app/cache/xopc-open-files/expired-1/old.pdf', 1000, NOW - OPEN_FILES_MAX_AGE_MS - 10_000);
    fsPort.putFile('/app/cache/xopc-open-files/expired-2/old2.pdf', 1000, NOW - OPEN_FILES_MAX_AGE_MS - 20_000);
    for (let i = 0; i < 18; i++) {
      fsPort.putFile(`/app/cache/xopc-open-files/fresh-${String(i).padStart(2, '0')}/doc.pdf`, 2000, NOW - (18 - i) * 1000);
    }

    // 3. Orphan temp files vs <24h temp files vs unrelated files
    fsPort.putFile('/app/cache/chat-media-export-old', 3000, NOW - ORPHAN_TEMP_AGE_MS - 1000);
    fsPort.putFile('/app/cache/xopc-voice-crashed.m4a', 4000, NOW - ORPHAN_TEMP_AGE_MS - 5000);
    fsPort.putFile('/app/cache/chat-media-export-2h-old', 5000, NOW - 2 * 60 * 60 * 1000);
    fsPort.putFile('/app/cache/unrelated-old.bin', 6000, NOW - 10 * ORPHAN_TEMP_AGE_MS);

    const mockStores = createMockStores(fsPort);
    mockStores.historyEmpty = true;
    const controller = new MobileCacheController(fsPort, mockStores.stores, createMockGuards(), () => NOW);

    const hygiene = await controller.performStartupHygiene();

    // 80 MB -> 64 MB evicts 4 oldest files (00, 01, 02, 03)
    expect(hygiene.evictedMediaFiles).toBe(4);
    for (let i = 0; i < 4; i++) {
      expect(fsPort.exists(`/app/cache/xopc-chat-media/file-${String(i).padStart(2, '0')}.media`)).toBe(false);
    }
    for (let i = 4; i < 20; i++) {
      expect(fsPort.exists(`/app/cache/xopc-chat-media/file-${String(i).padStart(2, '0')}.media`)).toBe(true);
    }
    const remainingMedia = await fsPort.listDir('/app/cache/xopc-chat-media');
    expect(remainingMedia.length * fourMb).toBeLessThanOrEqual(CHAT_MEDIA_MAX_DISK_BYTES);

    // 2 expired + 2 oldest fresh = 4 evicted, leaving exactly 16 newest fresh entries
    expect(hygiene.evictedOpenFiles).toBe(4);
    expect(fsPort.exists('/app/cache/xopc-open-files/expired-1/old.pdf')).toBe(false);
    expect(fsPort.exists('/app/cache/xopc-open-files/expired-2/old2.pdf')).toBe(false);
    expect(fsPort.exists('/app/cache/xopc-open-files/fresh-00/doc.pdf')).toBe(false);
    expect(fsPort.exists('/app/cache/xopc-open-files/fresh-01/doc.pdf')).toBe(false);
    expect(fsPort.exists('/app/cache/xopc-open-files/fresh-02/doc.pdf')).toBe(true);
    expect((await fsPort.listDir('/app/cache/xopc-open-files')).length).toBe(OPEN_FILES_MAX_COUNT);

    // 2 orphan files removed; <24h temp file & unrelated file preserved
    expect(hygiene.removedOrphanFiles).toBe(2);
    expect(fsPort.exists('/app/cache/chat-media-export-old')).toBe(false);
    expect(fsPort.exists('/app/cache/xopc-voice-crashed.m4a')).toBe(false);
    expect(fsPort.exists('/app/cache/chat-media-export-2h-old')).toBe(true);
    expect(fsPort.exists('/app/cache/unrelated-old.bin')).toBe(true);
    expect(hygiene.warnings).toEqual([]);
  });

  it('formats byte counts using unified SI thresholds and rollover rules', () => {
    expect(formatCacheBytes(0)).toBe('0 B');
    expect(formatCacheBytes(-50)).toBe('0 B');
    expect(formatCacheBytes(Number.NaN)).toBe('0 B');
    expect(formatCacheBytes(1)).toBe('< 1 KB');
    expect(formatCacheBytes(312)).toBe('< 1 KB');
    expect(formatCacheBytes(999)).toBe('< 1 KB');
    expect(formatCacheBytes(1000)).toBe('1 KB');
    expect(formatCacheBytes(420_000)).toBe('420 KB');
    expect(formatCacheBytes(999_499)).toBe('999 KB');
    expect(formatCacheBytes(999_500)).toBe('1.0 MB');
    expect(formatCacheBytes(42_600_000)).toBe('42.6 MB');
    expect(formatCacheBytes(999_949_999)).toBe('999.9 MB');
    expect(formatCacheBytes(999_950_000)).toBe('1.0 GB');
    expect(formatCacheBytes(1_200_000_000)).toBe('1.2 GB');
  });

  it('is idempotent on empty state, serializes concurrent clears, and isolates non-fatal store warnings', async () => {
    const fsPort = new InMemoryFsPort();
    const mockStores = createMockStores(fsPort);
    mockStores.historyEmpty = true;
    const controller = new MobileCacheController(fsPort, mockStores.stores, createMockGuards(), () => NOW);

    const emptyRes = await controller.clearAll();
    expect(emptyRes.freedBytes).toBe(0);
    expect(emptyRes.remainingBytes).toBe(0);
    expect(emptyRes.warnings).toEqual([]);

    // Concurrent serialization test: two overlapping clearAll() calls must not interleave
    fsPort.putFile('/app/cache/xopc-chat-media/a.media', 50_000, NOW - ACTIVE_WRITE_GRACE_MS - 1000);
    let activeDepth = 0;
    let maxDepth = 0;
    const origUnlink = fsPort.unlink.bind(fsPort);
    vi.spyOn(fsPort, 'unlink').mockImplementation(async (path: string) => {
      activeDepth++;
      maxDepth = Math.max(maxDepth, activeDepth);
      await new Promise((resolve) => setTimeout(resolve, 10));
      try {
        await origUnlink(path);
      } finally {
        activeDepth--;
      }
    });

    const [first, second] = await Promise.all([controller.clearAll(), controller.clearAll()]);
    expect(maxDepth).toBe(1);
    expect(first.freedBytes + second.freedBytes).toBe(50_000);
    expect(second.remainingBytes).toBe(0);

    // Non-fatal store error captured in warnings without aborting remaining stores
    mockStores.calls = [];
    mockStores.failOn = 'clearChatHistory';
    const warnRes = await controller.clearCategory('chatAndMetadata');
    expect(warnRes.warnings.some((w) => w.includes('clearChatHistory:RDB_LOCKED'))).toBe(true);
    expect(mockStores.calls).toEqual(expect.arrayContaining([
      'clearChatSessionCache',
      'clearChatModelCache',
      'clearChatStartersCache',
      'clearListSnapshots',
    ]));
  });
});

describe('HarmonyOS cache UI wiring, startup hook, and i18n parity', () => {
  const etsRoot = new URL('../entry/src/main/ets/', import.meta.url).pathname;
  const resRoot = new URL('../entry/src/main/resources/', import.meta.url).pathname;

  it('wires SettingsView storage entry unconditionally under settings_data_sharing and routes storage section', () => {
    const settingsSrc = readFileSync(etsRoot + 'view/SettingsView.ets', 'utf8');
    expect(settingsSrc).toContain("XopcSectionLabel({ heading: $r('app.string.settings_data_sharing') })");
    expect(settingsSrc).toContain("heading: $r('app.string.settings_storage_cache')");
    expect(settingsSrc).toContain(".id('settings-storage')");
    expect(settingsSrc).toContain("this.onOpenSection('storage')");
    expect(settingsSrc).toContain("case 'storage': return $r('app.string.settings_storage_cache');");
    expect(settingsSrc).toContain("else if (this.section === 'storage')");
    expect(settingsSrc).toContain('XopcStorageSettingsView()');

    // Verify settings_data_sharing label is not gated inside if (this.useNavigation)
    const sectionIdx = settingsSrc.indexOf("XopcSectionLabel({ heading: $r('app.string.settings_data_sharing') })");
    const shareGateIdx = settingsSrc.indexOf('if (this.useNavigation)', sectionIdx);
    const storageIdx = settingsSrc.indexOf(".id('settings-storage')", sectionIdx);
    expect(sectionIdx).toBeGreaterThan(-1);
    expect(shareGateIdx).toBeGreaterThan(sectionIdx);
    expect(storageIdx).toBeGreaterThan(shareGateIdx);
  });

  it('implements StorageSettingsView using unified tokens, destructive confirm dialog, toast, skeleton, and stable IDs', () => {
    const viewSrc = readFileSync(etsRoot + 'view/StorageSettingsView.ets', 'utf8');
    expect(viewSrc).toContain('appThemeColors');
    expect(viewSrc).toContain('xopcConfirmDialog(');
    expect(viewSrc).toContain('destructive: true');
    expect(viewSrc).toContain('xopcToast(');
    expect(viewSrc).toContain('XopcSkeletonBar(');
    expect(viewSrc).toContain("buttonId: 'storage-clear-all'");
    expect(viewSrc).toContain("buttonId: 'storage-clear-media'");
    expect(viewSrc).toContain("buttonId: 'storage-clear-chat'");
    expect(viewSrc).toContain("buttonId: 'storage-clear-spaces'");
    expect(viewSrc).not.toMatch(/['"]#[0-9a-fA-F]{6,8}['"]/);
    expect(viewSrc).not.toMatch(/\bshowAlertDialog\s*\(/);
    expect(viewSrc).not.toMatch(/\bshowToast\s*\(/);
  });

  it('wires delayed startup cache hygiene in EntryAbility and protects core preference keys in settings.ets', () => {
    const abilitySrc = readFileSync(etsRoot + 'entryability/EntryAbility.ets', 'utf8');
    expect(abilitySrc).toContain('mobileCacheService.scheduleStartupHygiene(this.context)');
    expect(abilitySrc).toContain('mobileCacheService.cancelStartupHygiene()');

    const settingsSvcSrc = readFileSync(etsRoot + 'service/settings.ets', 'utf8');
    expect(settingsSvcSrc).toContain('removePreferencesByPrefix');
    expect(settingsSvcSrc).toContain("key.startsWith('chat.starters.dismissed.')");
    expect(settingsSvcSrc).toContain("key.startsWith('navigation.')");
    expect(settingsSvcSrc).toContain("key.startsWith('sidechat.client.')");
  });

  it('keeps complete i18n key and placeholder parity between base and zh_CN string.json', () => {
    const baseJson = JSON.parse(readFileSync(resRoot + 'base/element/string.json', 'utf8')) as {
      string: Array<{ name: string; value: string }>;
    };
    const zhJson = JSON.parse(readFileSync(resRoot + 'zh_CN/element/string.json', 'utf8')) as {
      string: Array<{ name: string; value: string }>;
    };
    const baseMap = new Map(baseJson.string.map((entry) => [entry.name, entry.value]));
    const zhMap = new Map(zhJson.string.map((entry) => [entry.name, entry.value]));

    const requiredKeys = [
      'settings_storage_cache',
      'storage_clearable_cache',
      'storage_safe_hint',
      'storage_clear_all',
      'storage_clear_action',
      'storage_breakdown_title',
      'storage_cat_media_title',
      'storage_cat_media_desc',
      'storage_cat_chat_title',
      'storage_cat_chat_desc',
      'storage_cat_spaces_title',
      'storage_cat_spaces_desc',
      'storage_confirm_all_title',
      'storage_confirm_all_msg',
      'storage_confirm_media_title',
      'storage_confirm_media_msg',
      'storage_confirm_chat_title',
      'storage_confirm_chat_msg',
      'storage_confirm_spaces_title',
      'storage_confirm_spaces_msg',
      'storage_cleared_toast',
      'storage_cleared_minimal_toast',
      'storage_cleared_partial_toast',
      'storage_cleared_partial_minimal_toast',
      'storage_clear_failed',
      'storage_scan_failed',
      'storage_protected_title',
      'storage_protected_credentials',
      'storage_protected_preferences',
      'storage_protected_drafts',
      'storage_protected_space_data',
      'storage_protected_transfers',
    ];

    for (const key of requiredKeys) {
      const enVal = baseMap.get(key);
      const zhVal = zhMap.get(key);
      expect(enVal, `base string.json missing ${key}`).toBeTruthy();
      expect(zhVal, `zh_CN string.json missing ${key}`).toBeTruthy();
      const enPlaceholders = (enVal ?? '').match(/%[sd]/g) ?? [];
      const zhPlaceholders = (zhVal ?? '').match(/%[sd]/g) ?? [];
      expect(zhPlaceholders, `placeholder mismatch for ${key}`).toEqual(enPlaceholders);
    }
  });
});
