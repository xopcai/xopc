import CryptoKit
import Foundation
import Testing
@testable import XopcMobile

private final class IsolatedCacheFixture: @unchecked Sendable {
    let rootURL: URL
    let tmpURL: URL
    let cachesURL: URL
    let appSupportURL: URL
    let documentsURL: URL
    let suiteName: String
    let defaults: UserDefaults
    let urlCache: URLCache
    let historyStore: ConversationHistoryCacheStore
    let recentsStore: RecentConversationsStore
    let spaceBundleCache: SpaceBundleCache
    let listCache: MobileListCache
    let modelOptionsCache: ChatModelOptionsCache

    @MainActor
    init() throws {
        rootURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("xopc-cache-test-\(UUID().uuidString)", isDirectory: true)
        tmpURL = rootURL.appendingPathComponent("tmp", isDirectory: true)
        cachesURL = rootURL.appendingPathComponent("caches", isDirectory: true)
        appSupportURL = rootURL.appendingPathComponent("app-support", isDirectory: true)
        documentsURL = rootURL.appendingPathComponent("documents", isDirectory: true)
        for dir in [tmpURL, cachesURL, appSupportURL, documentsURL] {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        suiteName = "ai.xopc.cache-tests.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)!
        let urlCacheDir = cachesURL.appendingPathComponent("url-cache", isDirectory: true)
        urlCache = URLCache(memoryCapacity: 512 * 1024, diskCapacity: 2 * 1024 * 1024, directory: urlCacheDir)
        historyStore = ConversationHistoryCacheStore(baseDirectory: cachesURL)
        recentsStore = RecentConversationsStore(baseDirectory: cachesURL)
        spaceBundleCache = SpaceBundleCache(
            rootDirectory: appSupportURL.appendingPathComponent("xopc-space-bundles", isDirectory: true)
        )
        listCache = MobileListCache()
        modelOptionsCache = ChatModelOptionsCache(defaults: defaults)
    }

    deinit {
        defaults.removePersistentDomain(forName: suiteName)
        try? FileManager.default.removeItem(at: rootURL)
    }

    func makeManager(
        now: Date,
        onClearImages: @escaping @Sendable () async -> Void = {},
        onClearWebKit: @escaping @Sendable () async -> Void = {}
    ) -> MobileCacheManager {
        let listCache = listCache
        let modelOptionsCache = modelOptionsCache
        return MobileCacheManager(
            temporaryDirectory: tmpURL,
            urlCache: urlCache,
            userDefaults: defaults,
            conversationHistoryStore: historyStore,
            recentConversationsStore: recentsStore,
            spaceBundleCache: spaceBundleCache,
            clearMemoryImageCaches: onClearImages,
            clearWebKitCaches: onClearWebKit,
            clearMainActorChatCaches: {
                await MainActor.run {
                    listCache.removeAll()
                    modelOptionsCache.removeAll()
                }
            },
            hasMainActorChatMemoryEntries: {
                await MainActor.run {
                    listCache.hasEntries || modelOptionsCache.hasMemoryEntries
                }
            },
            nowProvider: { now }
        )
    }

    func writeFile(at url: URL, byteCount: Int, modifiedAt: Date? = nil) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(repeating: 0x5A, count: byteCount).write(to: url)
        if let modifiedAt {
            try FileManager.default.setAttributes([.modificationDate: modifiedAt], ofItemAtPath: url.path)
        }
    }

    func sampleSpaceBundle(content: String = "<html><body>space</body></html>") -> SpaceBundleManifest {
        let data = Data(content.utf8)
        let sha = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        return SpaceBundleManifest(
            appId: "app-1",
            extensionId: "ext-1",
            releaseId: "rel-1",
            version: 1,
            sourceHash: sha,
            entrypoint: "ui/index.html",
            permissions: [],
            etag: "etag-1",
            files: [
                SpaceBundleFile(
                    path: "ui/index.html",
                    mimeType: "text/html; charset=utf-8",
                    sha256: sha,
                    size: data.count,
                    encoding: "utf8",
                    content: content
                )
            ]
        )
    }
}

private actor Counter {
    private(set) var value = 0
    func increment() {
        value += 1
    }
}

struct MobileCacheManagerTests {
    @Test func formatterAppliesDecimalSIRules() {
        #expect(MobileCacheFormatter.formatBytes(-10) == "0 B")
        #expect(MobileCacheFormatter.formatBytes(0) == "0 B")
        #expect(MobileCacheFormatter.formatBytes(1) == "< 1 KB")
        #expect(MobileCacheFormatter.formatBytes(999) == "< 1 KB")
        #expect(MobileCacheFormatter.formatBytes(1000) == "1 KB")
        #expect(MobileCacheFormatter.formatBytes(420_000) == "420 KB")
        #expect(MobileCacheFormatter.formatBytes(999_499) == "999 KB")
        #expect(MobileCacheFormatter.formatBytes(999_500) == "1.0 MB")
        #expect(MobileCacheFormatter.formatBytes(1_000_000) == "1.0 MB")
        #expect(MobileCacheFormatter.formatBytes(42_600_000) == "42.6 MB")
        #expect(MobileCacheFormatter.formatBytes(999_950_000) == "1.0 GB")
        #expect(MobileCacheFormatter.formatBytes(1_200_000_000) == "1.2 GB")
    }

    @Test func clearAllPreservesAllProtectedUserDataAndSettings() async throws {
        let fixture = try await MainActor.run { try IsolatedCacheFixture() }
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let oldDate = now.addingTimeInterval(-3600)

        let protectedFiles = [
            fixture.appSupportURL.appendingPathComponent("composer-drafts/draft-1.json"),
            fixture.appSupportURL.appendingPathComponent("note-editor-drafts/note-1.json"),
            fixture.appSupportURL.appendingPathComponent("xopc-space-records/scope.sqlite"),
            fixture.documentsURL.appendingPathComponent("xopc-artifacts/report.pdf"),
            fixture.tmpURL.appendingPathComponent("unrelated-user-file.dat")
        ]
        for file in protectedFiles {
            try fixture.writeFile(at: file, byteCount: 512, modifiedAt: oldDate)
        }

        // Protected UserDefaults keys
        fixture.defaults.set(["idea-1"], forKey: "xopc.chatStarters.v1.dismissedReadiness.scopeA")
        fixture.defaults.set("saved-val", forKey: "xopc.space.storage.scopeA.ext1.key")
        fixture.defaults.set("english", forKey: "app.language")
        fixture.defaults.set("dark", forKey: "app.appearance")

        // Clearable UserDefaults keys
        fixture.defaults.set(Data([1, 2, 3]), forKey: "xopc.chatStarters.v1.response.scopeA")
        fixture.defaults.set(Data([4, 5, 6]), forKey: "chat.model-options-cache.v1.scopeA")
        fixture.defaults.set(Data([7, 8]), forKey: "xopc.spaces.cache.scopeA")
        fixture.defaults.set(Data([9]), forKey: "xopc.spaces.layout.scopeA")
        fixture.defaults.set("granted", forKey: "xopc.space.grant.scopeA.ext1")

        // Clearable temp file
        let clearableTemp = fixture.tmpURL.appendingPathComponent("xopc-file-preview.pdf")
        try fixture.writeFile(at: clearableTemp, byteCount: 2048, modifiedAt: oldDate)

        let manager = fixture.makeManager(now: now)
        let result = await manager.clearAll()

        #expect(result.clearedCategories == Set(MobileCacheCategory.allCases))
        #expect(result.remainingBytes == 0)
        #expect(!FileManager.default.fileExists(atPath: clearableTemp.path))

        for file in protectedFiles {
            #expect(FileManager.default.fileExists(atPath: file.path), "Protected file deleted: \(file.lastPathComponent)")
        }
        #expect(fixture.defaults.stringArray(forKey: "xopc.chatStarters.v1.dismissedReadiness.scopeA") == ["idea-1"])
        #expect(fixture.defaults.string(forKey: "xopc.space.storage.scopeA.ext1.key") == "saved-val")
        #expect(fixture.defaults.string(forKey: "app.language") == "english")
        #expect(fixture.defaults.string(forKey: "app.appearance") == "dark")

        #expect(fixture.defaults.object(forKey: "xopc.chatStarters.v1.response.scopeA") == nil)
        #expect(fixture.defaults.object(forKey: "chat.model-options-cache.v1.scopeA") == nil)
        #expect(fixture.defaults.object(forKey: "xopc.spaces.cache.scopeA") == nil)
        #expect(fixture.defaults.object(forKey: "xopc.spaces.layout.scopeA") == nil)
        #expect(fixture.defaults.object(forKey: "xopc.space.grant.scopeA.ext1") == nil)
    }

    @Test func scanAndSelectiveCategoryClearIsolatesCategories() async throws {
        let fixture = try await MainActor.run { try IsolatedCacheFixture() }
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let oldDate = now.addingTimeInterval(-3600)

        let chartFile = fixture.tmpURL.appendingPathComponent("charts/chart-1.png")
        let previewFile = fixture.tmpURL.appendingPathComponent("xopc-chat-preview-1.jpg")
        try fixture.writeFile(at: chartFile, byteCount: 4000, modifiedAt: oldDate)
        try fixture.writeFile(at: previewFile, byteCount: 6000, modifiedAt: oldDate)

        await fixture.historyStore.writeData(Data(repeating: 0x41, count: 5000), scope: "scope-1", conversationID: "conv-1")
        let summary = ConversationSummary(
            key: "conv-1", agentId: "main", name: "Hello", status: "active",
            updatedAt: "2026-12-01T00:00:00Z", messageCount: 2, projectId: nil, transcriptId: nil
        )
        await fixture.recentsStore.write([summary], scope: "scope-1", requestedAt: now)
        await MainActor.run {
            fixture.listCache.write([summary], to: .conversations, scope: "scope-1", requestedAt: now)
        }

        try await fixture.spaceBundleCache.store(bundle: fixture.sampleSpaceBundle(), scope: "scope-1")

        let imageClears = Counter()
        let webKitClears = Counter()
        let manager = fixture.makeManager(
            now: now,
            onClearImages: { await imageClears.increment() },
            onClearWebKit: { await webKitClears.increment() }
        )

        let initial = await manager.scanUsage()
        #expect(initial.bytes(for: .mediaAndTemp) == 10000)
        #expect(initial.bytes(for: .chatAndMetadata) > 5000)
        #expect(initial.bytes(for: .spaceBundles) > 0)
        #expect(initial.totalBytes == initial.categories.reduce(0) { $0 + $1.bytes })

        // Clear media only
        let mediaResult = await manager.clear(categories: [.mediaAndTemp])
        #expect(mediaResult.freedBytes == 10000)
        #expect(mediaResult.snapshot.bytes(for: .mediaAndTemp) == 0)
        #expect(mediaResult.snapshot.bytes(for: .chatAndMetadata) == initial.bytes(for: .chatAndMetadata))
        #expect(mediaResult.snapshot.bytes(for: .spaceBundles) == initial.bytes(for: .spaceBundles))
        #expect(await imageClears.value == 1)
        #expect(await webKitClears.value == 1)

        // Clear chat only
        let chatResult = await manager.clear(categories: [.chatAndMetadata])
        #expect(chatResult.freedBytes == initial.bytes(for: .chatAndMetadata))
        #expect(chatResult.snapshot.bytes(for: .chatAndMetadata) == 0)
        #expect(chatResult.snapshot.bytes(for: .spaceBundles) == initial.bytes(for: .spaceBundles))
        #expect(await fixture.historyStore.readData(scope: "scope-1", conversationID: "conv-1") == nil)
        #expect(await fixture.recentsStore.read(scope: "scope-1") == nil)
        let listEntriesRemaining = await MainActor.run { fixture.listCache.hasEntries }
        #expect(!listEntriesRemaining)

        // Clear space bundles
        let spaceResult = await manager.clear(categories: [.spaceBundles])
        #expect(spaceResult.freedBytes == initial.bytes(for: .spaceBundles))
        #expect(spaceResult.remainingBytes == 0)
        #expect(await !fixture.spaceBundleCache.hasBundle(scope: "scope-1", extensionID: "ext-1", releaseID: "rel-1"))
        #expect(await !fixture.spaceBundleCache.hasMemoryEntries())
    }

    @Test func activeVoiceAndFreshTempFilesAreProtectedWhileOrphansAreCleaned() async throws {
        let fixture = try await MainActor.run { try IsolatedCacheFixture() }
        let now = Date(timeIntervalSince1970: 1_800_000_000)

        let activeVoice = fixture.tmpURL.appendingPathComponent("xopc-voice-active.wav")
        let orphanVoice = fixture.tmpURL.appendingPathComponent("xopc-voice-orphan.wav")
        let freshTemp = fixture.tmpURL.appendingPathComponent("xopc-file-writing.tmp")
        let staleTemp = fixture.tmpURL.appendingPathComponent("xopc-file-stale.tmp")

        try fixture.writeFile(at: activeVoice, byteCount: 3000, modifiedAt: now.addingTimeInterval(-60))
        try fixture.writeFile(at: orphanVoice, byteCount: 4000, modifiedAt: now.addingTimeInterval(-48 * 3600))
        try fixture.writeFile(at: freshTemp, byteCount: 2000, modifiedAt: now.addingTimeInterval(-1))
        try fixture.writeFile(at: staleTemp, byteCount: 5000, modifiedAt: now.addingTimeInterval(-30))

        let manager = fixture.makeManager(now: now)
        let scanned = await manager.scanUsage()
        // Only orphanVoice (4_000) + staleTemp (5_000) are eligible
        #expect(scanned.bytes(for: .mediaAndTemp) == 9000)

        let result = await manager.clear(categories: [.mediaAndTemp])
        #expect(result.freedBytes == 9000)
        #expect(result.remainingBytes == 0)
        #expect(result.skippedActiveCount == 2)
        #expect(FileManager.default.fileExists(atPath: activeVoice.path))
        #expect(FileManager.default.fileExists(atPath: freshTemp.path))
        #expect(!FileManager.default.fileExists(atPath: orphanVoice.path))
        #expect(!FileManager.default.fileExists(atPath: staleTemp.path))
    }

    @Test func startupHygieneSweepsOnlyOrphansOlderThan24Hours() async throws {
        let fixture = try await MainActor.run { try IsolatedCacheFixture() }
        let now = Date(timeIntervalSince1970: 1_800_000_000)

        let oldChart = fixture.tmpURL.appendingPathComponent("charts/old.png")
        let recentChart = fixture.tmpURL.appendingPathComponent("charts/recent.png")
        let oldPreview = fixture.tmpURL.appendingPathComponent("xopc-note-preview-old.pdf")
        let recentPreview = fixture.tmpURL.appendingPathComponent("xopc-note-preview-recent.pdf")
        let oldVoice = fixture.tmpURL.appendingPathComponent("xopc-voice-old.wav")
        let recentVoice = fixture.tmpURL.appendingPathComponent("xopc-voice-recent.wav")
        let unrelatedOld = fixture.tmpURL.appendingPathComponent("other-app-old.bin")

        let over24h = now.addingTimeInterval(-25 * 3600)
        let under24h = now.addingTimeInterval(-2 * 3600)

        for url in [oldChart, oldPreview, oldVoice, unrelatedOld] {
            try fixture.writeFile(at: url, byteCount: 1024, modifiedAt: over24h)
        }
        for url in [recentChart, recentPreview, recentVoice] {
            try fixture.writeFile(at: url, byteCount: 1024, modifiedAt: under24h)
        }

        let manager = fixture.makeManager(now: now)
        await manager.performStartupHygiene()

        #expect(!FileManager.default.fileExists(atPath: oldChart.path))
        #expect(!FileManager.default.fileExists(atPath: oldPreview.path))
        #expect(!FileManager.default.fileExists(atPath: oldVoice.path))
        #expect(FileManager.default.fileExists(atPath: recentChart.path))
        #expect(FileManager.default.fileExists(atPath: recentPreview.path))
        #expect(FileManager.default.fileExists(atPath: recentVoice.path))
        #expect(FileManager.default.fileExists(atPath: unrelatedOld.path))
    }

    @Test func idempotentAndConcurrentClearsCompleteCleanly() async throws {
        let fixture = try await MainActor.run { try IsolatedCacheFixture() }
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        try fixture.writeFile(
            at: fixture.tmpURL.appendingPathComponent("xopc-generation-1.png"),
            byteCount: 8000,
            modifiedAt: now.addingTimeInterval(-120)
        )

        let manager = fixture.makeManager(now: now)
        async let first = manager.clearAll()
        async let second = manager.clearAll()
        let (result1, result2) = await (first, second)

        #expect(result1.remainingBytes == 0)
        #expect(result2.remainingBytes == 0)
        #expect(result1.freedBytes + result2.freedBytes == 8000)
        #expect(result1.warnings.isEmpty)
        #expect(result2.warnings.isEmpty)

        // Repeated empty clear is idempotent
        let third = await manager.clearAll()
        #expect(third.freedBytes == 0)
        #expect(third.remainingBytes == 0)
        #expect(third.warnings.isEmpty)
    }
}

extension MobileCacheManagerTests {
    @Test func chatStarterClearPreservesDismissedReadinessAndAppStateBumpsRevision() async throws {
        let fixture = try await MainActor.run { try IsolatedCacheFixture() }
        let starterStore = ChatStarterCacheStore(defaults: fixture.defaults)
        starterStore.dismissReadinessID("readiness-1", accountScope: "scope-1")
        let response = MobileChatStartersResponse(
            greeting: MobileChatStarterGreeting(callName: "Test", timezone: "UTC"),
            scope: MobileChatStarterScope(kind: "global", projectId: nil, projectName: nil),
            cards: [],
            clarification: nil,
            isColdStart: false,
            generatedAt: 1_800_000_000_000
        )
        starterStore.writeResponse(response, accountScope: "scope-1", projectID: nil, locale: "en")
        #expect(starterStore.readResponse(accountScope: "scope-1", projectID: nil, locale: "en") != nil)

        starterStore.clearCachedResponses()
        #expect(starterStore.readResponse(accountScope: "scope-1", projectID: nil, locale: "en") == nil)
        #expect(starterStore.readDismissedReadinessIDs(accountScope: "scope-1") == ["readiness-1"])

        let emptySnapshot = MobileCacheUsageSnapshot(categories: [], totalBytes: 0, scannedAtMs: 0)
        await MainActor.run {
            let state = AppState()
            let initialRevision = state.listCacheRevision
            state.notifyCacheCleared(MobileCacheClearResult(
                clearedCategories: [.mediaAndTemp],
                freedBytes: 100,
                remainingBytes: 0,
                skippedActiveCount: 0,
                warnings: [],
                snapshot: emptySnapshot
            ))
            #expect(state.listCacheRevision == initialRevision)
            state.notifyCacheCleared(MobileCacheClearResult(
                clearedCategories: [.chatAndMetadata],
                freedBytes: 100,
                remainingBytes: 0,
                skippedActiveCount: 0,
                warnings: [],
                snapshot: emptySnapshot
            ))
            #expect(state.listCacheRevision == initialRevision + 1)
        }
    }

    @Test func storageDeepLinkAndLocalizationResourcesResolve() {
        #expect(ChatMessageLink.resolve("xopc://settings/storage") == .route(page: "settings", itemID: "storage"))
        #expect(ChatMessageLink.resolve("/settings/storage") == .route(page: "settings", itemID: "storage"))

        let keys = [
            "settings_storage_cache",
            "storage_clearable_cache",
            "storage_safe_hint",
            "storage_clear_all",
            "storage_clear_action",
            "storage_breakdown_title",
            "storage_cat_media_title",
            "storage_cat_media_desc",
            "storage_cat_chat_title",
            "storage_cat_chat_desc",
            "storage_cat_spaces_title",
            "storage_cat_spaces_desc",
            "storage_confirm_all_title",
            "storage_confirm_all_msg",
            "storage_confirm_media_title",
            "storage_confirm_media_msg",
            "storage_confirm_chat_title",
            "storage_confirm_chat_msg",
            "storage_confirm_spaces_title",
            "storage_confirm_spaces_msg",
            "storage_cleared_toast",
            "storage_cleared_minimal_toast",
            "storage_cleared_partial_toast",
            "storage_cleared_partial_minimal_toast",
            "storage_protected_title",
            "storage_protected_credentials",
            "storage_protected_preferences",
            "storage_protected_drafts",
            "storage_protected_spaces",
            "storage_protected_transfers"
        ]
        for language in ["zh-Hans", "en"] {
            let locale = Locale(identifier: language)
            for key in keys {
                #expect(AppLocalization.string(key, locale: locale) != key, "Missing \(language) string for \(key)")
            }
        }
    }
}
