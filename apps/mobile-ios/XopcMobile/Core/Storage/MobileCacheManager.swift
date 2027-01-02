import Foundation
import WebKit

enum MobileCacheCategory: String, CaseIterable, Identifiable, Hashable, Sendable {
    case mediaAndTemp
    case chatAndMetadata
    case spaceBundles

    var id: String {
        rawValue
    }
}

struct MobileCacheCategoryUsage: Equatable, Sendable {
    let category: MobileCacheCategory
    let bytes: Int64
    let hasMemoryEntries: Bool
}

struct MobileCacheUsageSnapshot: Equatable, Sendable {
    let categories: [MobileCacheCategoryUsage]
    let totalBytes: Int64
    let scannedAtMs: Int64

    func usage(for category: MobileCacheCategory) -> MobileCacheCategoryUsage? {
        categories.first { $0.category == category }
    }

    func bytes(for category: MobileCacheCategory) -> Int64 {
        usage(for: category)?.bytes ?? 0
    }
}

struct MobileCacheClearResult: Equatable, Sendable {
    let clearedCategories: Set<MobileCacheCategory>
    let freedBytes: Int64
    let remainingBytes: Int64
    let skippedActiveCount: Int
    let warnings: [String]
    let snapshot: MobileCacheUsageSnapshot
}

enum MobileCacheFormatter {
    private static let posixLocale = Locale(identifier: "en_US_POSIX")

    /// Formats byte counts using decimal SI units (1 KB = 1000 B) aligned across iOS, Android, and HarmonyOS.
    static func formatBytes(_ bytes: Int64) -> String {
        if bytes <= 0 {
            return "0 B"
        }
        if bytes < 1000 {
            return "< 1 KB"
        }
        if bytes < 1_000_000 {
            let kilobytes = Int((Double(bytes) / 1000.0).rounded())
            if kilobytes >= 1000 {
                return "1.0 MB"
            }
            return "\(kilobytes) KB"
        }
        if bytes < 1_000_000_000 {
            let megabytes = Double(bytes) / 1_000_000.0
            if megabytes >= 999.95 {
                return "1.0 GB"
            }
            return String(format: "%.1f MB", locale: posixLocale, megabytes)
        }
        let gigabytes = Double(bytes) / 1_000_000_000.0
        return String(format: "%.1f GB", locale: posixLocale, gigabytes)
    }
}

private final class SendableUserDefaultsBox: @unchecked Sendable {
    let defaults: UserDefaults
    init(_ defaults: UserDefaults) {
        self.defaults = defaults
    }
}

private final class SendableURLCacheBox: @unchecked Sendable {
    let cache: URLCache
    init(_ cache: URLCache) {
        self.cache = cache
    }
}

/// Serialized, allowlist-only cache scanner and cleaner for regenerate-safe local caches.
actor MobileCacheManager {
    static let shared = MobileCacheManager()

    static let tempFilePrefixes: [String] = [
        "xopc-file-",
        "xopc-generation-",
        "xopc-chat-preview-",
        "xopc-draft-preview-",
        "xopc-note-preview-"
    ]
    static let voiceFilePrefix = "xopc-voice-"
    static let voiceFileSuffix = ".wav"
    static let chartsSubdirectoryName = "charts"

    static let chatUserDefaultsPrefixes: [String] = [
        "chat.model-options-cache.v1.",
        "xopc.chatStarters.v1.response.",
        "xopc.spaces.cache.",
        "xopc.spaces.layout."
    ]
    static let spaceUserDefaultsPrefixes: [String] = [
        "xopc.space.grant."
    ]

    static let defaultActiveTempGuardSeconds: TimeInterval = 5
    static let defaultVoiceOrphanAgeSeconds: TimeInterval = 24 * 60 * 60

    private let temporaryDirectory: URL
    private let urlCacheBox: SendableURLCacheBox
    private let userDefaultsBox: SendableUserDefaultsBox
    private let conversationHistoryStore: ConversationHistoryCacheStore
    private let recentConversationsStore: RecentConversationsStore
    private let spaceBundleCache: SpaceBundleCache
    private let clearMemoryImageCaches: @Sendable () async -> Void
    private let clearWebKitCaches: @Sendable () async -> Void
    private let clearMainActorChatCaches: @Sendable () async -> Void
    private let hasMainActorChatMemoryEntries: @Sendable () async -> Bool
    private let nowProvider: @Sendable () -> Date
    private let activeTempGuardSeconds: TimeInterval
    private let orphanAgeSeconds: TimeInterval
    private var isOperating = false
    private var operationWaiters: [CheckedContinuation<Void, Never>] = []

    init(
        temporaryDirectory: URL = FileManager.default.temporaryDirectory,
        urlCache: URLCache = .shared,
        userDefaults: UserDefaults = .standard,
        conversationHistoryStore: ConversationHistoryCacheStore = .shared,
        recentConversationsStore: RecentConversationsStore = .shared,
        spaceBundleCache: SpaceBundleCache = .shared,
        clearMemoryImageCaches: @escaping @Sendable () async -> Void = {
            await MainActor.run {
                MarkdownImageView.clearThumbnailCache()
                CapabilityLogo.clearCache()
                SpaceAppIconView.clearCache()
                AssistantAvatarCache.shared.clearAll()
            }
        },
        clearWebKitCaches: @escaping @Sendable () async -> Void = {
            await MobileCacheManager.clearDefaultWebKitCaches()
        },
        clearMainActorChatCaches: @escaping @Sendable () async -> Void = {
            await MainActor.run {
                MobileListCache.shared.removeAll()
                ChatModelOptionsCache.shared.removeAll()
                AutomationConversationCache.shared.clear()
            }
        },
        hasMainActorChatMemoryEntries: @escaping @Sendable () async -> Bool = {
            await MainActor.run {
                MobileListCache.shared.hasEntries
                    || ChatModelOptionsCache.shared.hasMemoryEntries
                    || AutomationConversationCache.shared.hasEntries
            }
        },
        nowProvider: @escaping @Sendable () -> Date = { Date() },
        activeTempGuardSeconds: TimeInterval = MobileCacheManager.defaultActiveTempGuardSeconds,
        orphanAgeSeconds: TimeInterval = MobileCacheManager.defaultVoiceOrphanAgeSeconds
    ) {
        self.temporaryDirectory = temporaryDirectory
        urlCacheBox = SendableURLCacheBox(urlCache)
        userDefaultsBox = SendableUserDefaultsBox(userDefaults)
        self.conversationHistoryStore = conversationHistoryStore
        self.recentConversationsStore = recentConversationsStore
        self.spaceBundleCache = spaceBundleCache
        self.clearMemoryImageCaches = clearMemoryImageCaches
        self.clearWebKitCaches = clearWebKitCaches
        self.clearMainActorChatCaches = clearMainActorChatCaches
        self.hasMainActorChatMemoryEntries = hasMainActorChatMemoryEntries
        self.nowProvider = nowProvider
        self.activeTempGuardSeconds = activeTempGuardSeconds
        self.orphanAgeSeconds = orphanAgeSeconds
    }

    func scanUsage() async -> MobileCacheUsageSnapshot {
        await acquireSerialLock()
        defer { releaseSerialLock() }
        return await scanUsageUnlocked()
    }

    func clear(categories: Set<MobileCacheCategory>) async -> MobileCacheClearResult {
        await acquireSerialLock()
        defer { releaseSerialLock() }

        guard !categories.isEmpty else {
            let snapshot = await scanUsageUnlocked()
            return MobileCacheClearResult(
                clearedCategories: [],
                freedBytes: 0,
                remainingBytes: snapshot.totalBytes,
                skippedActiveCount: 0,
                warnings: [],
                snapshot: snapshot
            )
        }

        let beforeSnapshot = await scanUsageUnlocked()
        let beforeTargeted = targetedBytes(in: beforeSnapshot, for: categories)
        var outcome = CleanupOutcome()

        if categories.contains(.mediaAndTemp) {
            await outcome.merge(clearMediaAndTemp(now: nowProvider()))
        }
        if categories.contains(.chatAndMetadata) {
            await clearChatAndMetadata()
        }
        if categories.contains(.spaceBundles) {
            await clearSpaceBundles()
        }

        let afterSnapshot = await scanUsageUnlocked()
        let afterTargeted = targetedBytes(in: afterSnapshot, for: categories)

        return MobileCacheClearResult(
            clearedCategories: categories,
            freedBytes: max(0, beforeTargeted - afterTargeted),
            remainingBytes: afterSnapshot.totalBytes,
            skippedActiveCount: outcome.skippedActiveCount,
            warnings: outcome.warnings,
            snapshot: afterSnapshot
        )
    }

    func clearAll() async -> MobileCacheClearResult {
        await clear(categories: Set(MobileCacheCategory.allCases))
    }

    /// Background startup hygiene: removes crash-orphaned allowlisted temp files and voice recordings older than 24 hours.
    func performStartupHygiene() async {
        await acquireSerialLock()
        defer { releaseSerialLock() }
        let now = nowProvider()
        _ = clearTempDirectory(chartsDirectory, now: now, inCharts: true, minTempAge: orphanAgeSeconds, minVoiceAge: orphanAgeSeconds)
        _ = clearTempDirectory(temporaryDirectory, now: now, inCharts: false, minTempAge: orphanAgeSeconds, minVoiceAge: orphanAgeSeconds)
    }

    @MainActor
    static func clearDefaultWebKitCaches() async {
        let types: Set<String> = [
            WKWebsiteDataTypeDiskCache,
            WKWebsiteDataTypeMemoryCache,
            WKWebsiteDataTypeFetchCache
        ]
        await WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: .distantPast)
    }
}

// MARK: - Private Category Cleaners & Temp Helpers

private extension MobileCacheManager {
    struct CleanupOutcome {
        var skippedActiveCount = 0
        var warnings: [String] = []

        mutating func merge(_ other: CleanupOutcome) {
            skippedActiveCount += other.skippedActiveCount
            warnings.append(contentsOf: other.warnings)
        }
    }

    func acquireSerialLock() async {
        while isOperating {
            await withCheckedContinuation { continuation in
                operationWaiters.append(continuation)
            }
        }
        isOperating = true
    }

    func releaseSerialLock() {
        isOperating = false
        if !operationWaiters.isEmpty {
            operationWaiters.removeFirst().resume()
        }
    }

    func scanUsageUnlocked() async -> MobileCacheUsageSnapshot {
        let now = nowProvider()
        let mediaBytes = Int64(max(0, urlCacheBox.cache.currentDiskUsage))
            + scanTempDirectory(chartsDirectory, now: now, inCharts: true, minTempAge: activeTempGuardSeconds, minVoiceAge: activeTempGuardSeconds)
            + scanTempDirectory(temporaryDirectory, now: now, inCharts: false, minTempAge: activeTempGuardSeconds, minVoiceAge: orphanAgeSeconds)
        let mediaUsage = MobileCacheCategoryUsage(
            category: .mediaAndTemp,
            bytes: mediaBytes,
            hasMemoryEntries: urlCacheBox.cache.currentMemoryUsage > 0
        )

        let chatBytes = await conversationHistoryStore.diskUsageBytes() + recentConversationsStore.diskUsageBytes()
        let mainActorHasMem = await hasMainActorChatMemoryEntries()
        let historyHasMem = await conversationHistoryStore.hasMemoryEntries()
        let recentsHasMem = await recentConversationsStore.hasMemoryEntries()
        let chatUsage = MobileCacheCategoryUsage(
            category: .chatAndMetadata,
            bytes: chatBytes,
            hasMemoryEntries: mainActorHasMem || historyHasMem || recentsHasMem || hasUserDefaultsKeys(prefixes: Self.chatUserDefaultsPrefixes)
        )

        let spaceBytes = await spaceBundleCache.diskUsageBytes()
        let spaceHasMem = await spaceBundleCache.hasMemoryEntries()
        let spaceUsage = MobileCacheCategoryUsage(
            category: .spaceBundles,
            bytes: spaceBytes,
            hasMemoryEntries: spaceHasMem || hasUserDefaultsKeys(prefixes: Self.spaceUserDefaultsPrefixes)
        )

        let categories = [mediaUsage, chatUsage, spaceUsage]
        let total = categories.reduce(Int64(0)) { $0 + $1.bytes }
        return MobileCacheUsageSnapshot(categories: categories, totalBytes: total, scannedAtMs: Int64(now.timeIntervalSince1970 * 1000))
    }

    func targetedBytes(in snapshot: MobileCacheUsageSnapshot, for categories: Set<MobileCacheCategory>) -> Int64 {
        snapshot.categories
            .filter { categories.contains($0.category) }
            .reduce(Int64(0)) { $0 + $1.bytes }
    }

    var chartsDirectory: URL {
        temporaryDirectory.appendingPathComponent(Self.chartsSubdirectoryName, isDirectory: true)
    }

    func clearMediaAndTemp(now: Date) async -> CleanupOutcome {
        urlCacheBox.cache.removeAllCachedResponses()
        var outcome = clearTempDirectory(chartsDirectory, now: now, inCharts: true, minTempAge: activeTempGuardSeconds, minVoiceAge: activeTempGuardSeconds)
        outcome.merge(clearTempDirectory(
            temporaryDirectory,
            now: now,
            inCharts: false,
            minTempAge: activeTempGuardSeconds,
            minVoiceAge: orphanAgeSeconds
        ))
        await clearWebKitCaches()
        await clearMemoryImageCaches()
        return outcome
    }

    func clearChatAndMetadata() async {
        await conversationHistoryStore.removeAll()
        await recentConversationsStore.removeAll()
        await clearMainActorChatCaches()
        removeUserDefaultsKeys(prefixes: Self.chatUserDefaultsPrefixes)
    }

    func clearSpaceBundles() async {
        await spaceBundleCache.removeAll()
        removeUserDefaultsKeys(prefixes: Self.spaceUserDefaultsPrefixes)
    }

    func scanTempDirectory(
        _ directory: URL,
        now: Date,
        inCharts: Bool,
        minTempAge: TimeInterval,
        minVoiceAge: TimeInterval
    ) -> Int64 {
        guard FileManager.default.fileExists(atPath: directory.path),
              let items = try? FileManager.default.contentsOfDirectory(
                  at: directory,
                  includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey],
                  options: []
              )
        else { return 0 }

        var total: Int64 = 0
        for item in items where !isSymbolicLink(item) {
            guard let requiredAge = requiredAge(for: item.lastPathComponent, inCharts: inCharts, minTempAge: minTempAge, minVoiceAge: minVoiceAge),
                  isEligibleByAge(item, now: now, minAge: requiredAge)
            else { continue }
            total += itemDiskBytes(item)
        }
        return total
    }

    func clearTempDirectory(
        _ directory: URL,
        now: Date,
        inCharts: Bool,
        minTempAge: TimeInterval,
        minVoiceAge: TimeInterval
    ) -> CleanupOutcome {
        var outcome = CleanupOutcome()
        guard FileManager.default.fileExists(atPath: directory.path),
              let items = try? FileManager.default.contentsOfDirectory(
                  at: directory,
                  includingPropertiesForKeys: [.contentModificationDateKey, .isDirectoryKey, .isSymbolicLinkKey],
                  options: []
              )
        else { return outcome }

        for item in items where !isSymbolicLink(item) {
            guard let requiredAge = requiredAge(for: item.lastPathComponent, inCharts: inCharts, minTempAge: minTempAge, minVoiceAge: minVoiceAge) else {
                continue
            }
            if !isEligibleByAge(item, now: now, minAge: requiredAge) {
                outcome.skippedActiveCount += 1
                continue
            }
            do {
                try FileManager.default.removeItem(at: item)
            } catch {
                outcome.warnings.append("Failed to remove \(item.lastPathComponent): \(error.localizedDescription)")
            }
        }
        return outcome
    }

    func requiredAge(
        for name: String,
        inCharts: Bool,
        minTempAge: TimeInterval,
        minVoiceAge: TimeInterval
    ) -> TimeInterval? {
        if inCharts {
            return minTempAge
        }
        if name.hasPrefix(Self.voiceFilePrefix), name.hasSuffix(Self.voiceFileSuffix) {
            return minVoiceAge
        }
        if Self.tempFilePrefixes.contains(where: { name.hasPrefix($0) }) {
            return minTempAge
        }
        return nil
    }

    func isSymbolicLink(_ url: URL) -> Bool {
        (try? url.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) == true
    }

    func isEligibleByAge(_ url: URL, now: Date, minAge: TimeInterval) -> Bool {
        now.timeIntervalSince(latestModificationDate(of: url)) >= minAge
    }

    func latestModificationDate(of url: URL) -> Date {
        let keys: Set<URLResourceKey> = [.contentModificationDateKey, .isDirectoryKey, .isSymbolicLinkKey]
        guard let values = try? url.resourceValues(forKeys: keys) else { return .distantFuture }
        var latest = values.contentModificationDate ?? .distantFuture
        if values.isDirectory == true, values.isSymbolicLink != true,
           let enumerator = FileManager.default.enumerator(
               at: url,
               includingPropertiesForKeys: [.contentModificationDateKey, .isSymbolicLinkKey],
               options: []
           )
        {
            for case let child as URL in enumerator {
                guard let childValues = try? child.resourceValues(forKeys: [.contentModificationDateKey, .isSymbolicLinkKey]),
                      childValues.isSymbolicLink != true,
                      let childDate = childValues.contentModificationDate
                else { continue }
                if childDate > latest {
                    latest = childDate
                }
            }
        }
        return latest
    }

    func itemDiskBytes(_ url: URL) -> Int64 {
        let keys: Set<URLResourceKey> = [.fileSizeKey, .isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey]
        guard let values = try? url.resourceValues(forKeys: keys), values.isSymbolicLink != true else { return 0 }
        if values.isRegularFile == true {
            return Int64(values.fileSize ?? 0)
        }
        guard values.isDirectory == true,
              let enumerator = FileManager.default.enumerator(
                  at: url,
                  includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey],
                  options: []
              )
        else { return 0 }
        var total: Int64 = 0
        for case let child as URL in enumerator {
            guard let childValues = try? child.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey]),
                  childValues.isSymbolicLink != true,
                  childValues.isRegularFile == true
            else { continue }
            total += Int64(childValues.fileSize ?? 0)
        }
        return total
    }

    func hasUserDefaultsKeys(prefixes: [String]) -> Bool {
        let keys = userDefaultsBox.defaults.dictionaryRepresentation().keys
        return keys.contains { key in
            prefixes.contains { key.hasPrefix($0) }
        }
    }

    func removeUserDefaultsKeys(prefixes: [String]) {
        let defaults = userDefaultsBox.defaults
        for key in defaults.dictionaryRepresentation().keys where prefixes.contains(where: { key.hasPrefix($0) }) {
            defaults.removeObject(forKey: key)
        }
    }
}
