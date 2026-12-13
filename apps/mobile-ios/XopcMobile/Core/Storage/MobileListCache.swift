import Foundation

actor RecentConversationsStore {
    static let shared = RecentConversationsStore()

    private struct Record: Codable {
        let requestedAt: Date
        let rows: [ConversationSummary]
    }

    private let maximumAge: TimeInterval = 72 * 60 * 60
    private let baseDirectory: URL?
    private var records: [String: Record] = [:]
    private var removedAt: [String: Date] = [:]
    private var clearedAt: Date = .distantPast

    init(baseDirectory: URL? = nil) {
        self.baseDirectory = baseDirectory
    }

    func read(scope: String) -> [ConversationSummary]? {
        record(scope)?.rows
    }

    func write(_ rows: [ConversationSummary], scope: String, requestedAt: Date) {
        let floorDate = max(removedAt[scope] ?? .distantPast, clearedAt)
        guard !Task.isCancelled, floorDate < requestedAt,
              (record(scope)?.requestedAt ?? .distantPast) <= requestedAt else { return }
        let record = Record(requestedAt: requestedAt, rows: Array(rows.prefix(20)))
        records[scope] = record
        pruneMemory()
        guard let url = try? url(scope), let data = try? JSONEncoder().encode(record),
              data.count <= 64 * 1024 else { return }
        try? data.write(to: url, options: [.atomic, .completeFileProtection])
        pruneDisk(in: url.deletingLastPathComponent(), retaining: url)
    }

    func removeConversation(_ id: String, scope: String) {
        guard let rows = read(scope: scope), rows.contains(where: { $0.id == id }) else { return }
        write(rows.filter { $0.id != id }, scope: scope, requestedAt: .now)
    }

    func remove(scope: String) {
        removedAt[scope] = .now
        records.removeValue(forKey: scope)
        if let url = try? url(scope) {
            try? FileManager.default.removeItem(at: url)
        }
    }

    func removeAll() {
        clearedAt = .now
        removedAt.removeAll()
        records.removeAll()
        if let directory = existingDirectoryURL() {
            try? FileManager.default.removeItem(at: directory)
        }
    }

    func diskUsageBytes() -> Int64 {
        guard let directory = existingDirectoryURL(),
              FileManager.default.fileExists(atPath: directory.path) else { return 0 }
        let keys: Set<URLResourceKey> = [.fileSizeKey, .isRegularFileKey]
        guard let enumerator = FileManager.default.enumerator(
            at: directory, includingPropertiesForKeys: Array(keys), options: [.skipsHiddenFiles]
        ) else { return 0 }
        var total: Int64 = 0
        for case let fileURL as URL in enumerator {
            guard let values = try? fileURL.resourceValues(forKeys: keys),
                  values.isRegularFile == true else { continue }
            total += Int64(values.fileSize ?? 0)
        }
        return total
    }

    func hasMemoryEntries() -> Bool {
        !records.isEmpty
    }

    private func record(_ scope: String) -> Record? {
        if let record = records[scope], fresh(record.requestedAt) {
            return record
        }
        let floorDate = max(removedAt[scope] ?? .distantPast, clearedAt)
        guard let url = try? url(scope), let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              size <= 64 * 1024, let data = try? Data(contentsOf: url),
              let record = try? JSONDecoder().decode(Record.self, from: data), fresh(record.requestedAt),
              floorDate < record.requestedAt else { return nil }
        records[scope] = record
        pruneMemory()
        return record
    }

    private func fresh(_ date: Date) -> Bool {
        (0 ... maximumAge).contains(Date.now.timeIntervalSince(date))
    }

    private func existingDirectoryURL() -> URL? {
        guard let parent = baseDirectory ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            return nil
        }
        return parent.appendingPathComponent("recent-conversations-v1", isDirectory: true)
    }

    private func url(_ scope: String) throws -> URL {
        let parent = try (baseDirectory ?? FileManager.default.url(
            for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        ))
        let directory = parent.appendingPathComponent("recent-conversations-v1", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory.appendingPathComponent(scope + ".json")
    }

    private func pruneMemory() {
        if records.count > 4, let oldest = records.min(by: { $0.value.requestedAt < $1.value.requestedAt }) {
            records.removeValue(forKey: oldest.key)
        }
    }

    private func pruneDisk(in directory: URL, retaining current: URL) {
        let keys: Set<URLResourceKey> = [.contentModificationDateKey]
        guard let files = try? FileManager.default.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: Array(keys), options: .skipsHiddenFiles
        ) else { return }
        let otherFiles = files.filter { $0 != current }.sorted {
            let left = (try? $0.resourceValues(forKeys: keys).contentModificationDate) ?? .distantPast
            let right = (try? $1.resourceValues(forKeys: keys).contentModificationDate) ?? .distantPast
            return left > right
        }
        for file in otherFiles.dropFirst(3) {
            try? FileManager.default.removeItem(at: file)
        }
    }
}

@MainActor
final class MobileListCache {
    static let shared = MobileListCache()

    enum ListKind: Hashable {
        case conversations, projects, automations, notes, recentFiles, generatedMedia, spaceLibrary
    }

    private struct Key: Hashable {
        let scope: String
        let kind: ListKind
    }

    private var entries: [Key: (date: Date, value: any Sendable)] = [:]

    func read<T: Sendable>(_ kind: ListKind, scope: String) -> T? {
        let key = Key(scope: scope, kind: kind)
        guard let entry = entries[key], Date.now.timeIntervalSince(entry.date) < 30 * 60 else {
            entries.removeValue(forKey: key)
            return nil
        }
        return entry.value as? T
    }

    func write(_ value: some Sendable, to kind: ListKind, scope: String, requestedAt: Date) {
        let key = Key(scope: scope, kind: kind)
        guard (entries[key]?.date ?? .distantPast) <= requestedAt else { return }
        entries[key] = (requestedAt, value)
        if entries.count > 20, let oldest = entries.min(by: { $0.value.date < $1.value.date }) {
            entries.removeValue(forKey: oldest.key)
        }
    }

    func remove(_ kind: ListKind, scope: String) {
        entries.removeValue(forKey: Key(scope: scope, kind: kind))
    }

    func remove(scope: String) {
        entries = entries.filter { $0.key.scope != scope }
    }

    func removeAll() {
        entries.removeAll()
    }

    var hasEntries: Bool {
        !entries.isEmpty
    }
}

actor ConversationHistoryCacheStore {
    static let shared = ConversationHistoryCacheStore()

    private struct CacheKey: Hashable {
        let scope: String
        let conversationID: String
    }

    private struct MemoryEntry {
        var accessedAt: Date
        var data: Data
    }

    private let maxSingleBytes = 2 * 1024 * 1024
    private let maxTotalBytes = 32 * 1024 * 1024
    private let maxConversationCount = 50
    private let maxMemoryEntries = 8
    private let baseDirectory: URL?
    private var memory: [CacheKey: MemoryEntry] = [:]

    init(baseDirectory: URL? = nil) {
        self.baseDirectory = baseDirectory
    }

    func readData(scope: String, conversationID: String) -> Data? {
        guard !scope.isEmpty, Self.isSafeID(conversationID) else { return nil }
        let key = CacheKey(scope: scope, conversationID: conversationID)
        if var cached = memory[key] {
            cached.accessedAt = .now
            memory[key] = cached
            return cached.data
        }
        guard let url = try? fileURL(scope: scope, conversationID: conversationID),
              let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              size > 0, size <= maxSingleBytes,
              let data = try? Data(contentsOf: url)
        else { return nil }
        storeInMemory(key: key, data: data)
        return data
    }

    func writeData(_ data: Data, scope: String, conversationID: String) {
        guard !scope.isEmpty, Self.isSafeID(conversationID) else { return }
        let key = CacheKey(scope: scope, conversationID: conversationID)
        if data.count > maxSingleBytes {
            removeConversation(conversationID, scope: scope)
            return
        }
        if memory[key]?.data == data {
            memory[key]?.accessedAt = .now
            return
        }
        storeInMemory(key: key, data: data)
        guard let url = try? fileURL(scope: scope, conversationID: conversationID) else { return }
        try? data.write(to: url, options: [.atomic, .completeFileProtection])
        pruneDisk()
    }

    func removeConversation(_ conversationID: String, scope: String) {
        guard !scope.isEmpty, Self.isSafeID(conversationID) else { return }
        memory.removeValue(forKey: CacheKey(scope: scope, conversationID: conversationID))
        if let url = try? fileURL(scope: scope, conversationID: conversationID) {
            try? FileManager.default.removeItem(at: url)
        }
    }

    func remove(scope: String) {
        guard !scope.isEmpty else { return }
        memory = memory.filter { $0.key.scope != scope }
        if let dir = try? scopeDirectory(scope: scope) {
            try? FileManager.default.removeItem(at: dir)
        }
    }

    func removeAll() {
        memory.removeAll()
        if let root = existingRootDirectoryURL() {
            try? FileManager.default.removeItem(at: root)
        }
    }

    func diskUsageBytes() -> Int64 {
        guard let root = existingRootDirectoryURL(),
              FileManager.default.fileExists(atPath: root.path) else { return 0 }
        let keys: Set<URLResourceKey> = [.fileSizeKey, .isRegularFileKey]
        guard let enumerator = FileManager.default.enumerator(
            at: root, includingPropertiesForKeys: Array(keys), options: [.skipsHiddenFiles]
        ) else { return 0 }
        var total: Int64 = 0
        for case let fileURL as URL in enumerator {
            guard let values = try? fileURL.resourceValues(forKeys: keys),
                  values.isRegularFile == true else { continue }
            total += Int64(values.fileSize ?? 0)
        }
        return total
    }

    func hasMemoryEntries() -> Bool {
        !memory.isEmpty
    }

    static func extractSyncToken(from data: Data) -> String? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let session = root["session"] as? [String: Any],
              let messages = session["messages"] as? [Any],
              !messages.isEmpty,
              let pagination = root["pagination"] as? [String: Any],
              let token = pagination["syncToken"] as? String,
              !token.isEmpty
        else { return nil }
        return token
    }

    static func mergeIncrementalWire(cached: Data, incoming: Data) -> Data {
        guard let incomingRoot = try? JSONSerialization.jsonObject(with: incoming) as? [String: Any],
              var incomingPagination = incomingRoot["pagination"] as? [String: Any],
              let syncMode = incomingPagination["syncMode"] as? String,
              syncMode == "unchanged" || syncMode == "delta",
              var incomingSession = incomingRoot["session"] as? [String: Any],
              let incomingTranscript = incomingSession["transcriptId"] as? String,
              !incomingTranscript.isEmpty,
              let cachedRoot = try? JSONSerialization.jsonObject(with: cached) as? [String: Any],
              let cachedSession = cachedRoot["session"] as? [String: Any],
              let cachedTranscript = cachedSession["transcriptId"] as? String,
              cachedTranscript == incomingTranscript,
              let cachedMessages = cachedSession["messages"] as? [[String: Any]]
        else { return incoming }

        var mergedMessages: [[String: Any]] = []
        mergedMessages.reserveCapacity(cachedMessages.count)
        var indexByID: [String: Int] = [:]
        for item in cachedMessages {
            if let id = messageIdentity(item) {
                indexByID[id] = mergedMessages.count
            }
            mergedMessages.append(item)
        }

        if syncMode == "delta", let deltaMessages = incomingSession["messages"] as? [[String: Any]] {
            for item in deltaMessages {
                if let id = messageIdentity(item), let existingIndex = indexByID[id] {
                    mergedMessages[existingIndex] = item
                } else {
                    if let id = messageIdentity(item) {
                        indexByID[id] = mergedMessages.count
                    }
                    mergedMessages.append(item)
                }
            }
        }

        incomingSession["messages"] = mergedMessages
        if let cachedPagination = cachedRoot["pagination"] as? [String: Any] {
            incomingPagination["hasMore"] = cachedPagination["hasMore"] ?? false
            if let prevCursor = cachedPagination["nextBeforeCursor"] as? String, !prevCursor.isEmpty {
                incomingPagination["nextBeforeCursor"] = prevCursor
            } else {
                incomingPagination.removeValue(forKey: "nextBeforeCursor")
            }
        }
        incomingPagination["syncMode"] = "snapshot"

        let merged: [String: Any] = [
            "session": incomingSession,
            "pagination": incomingPagination
        ]
        return (try? JSONSerialization.data(withJSONObject: merged)) ?? incoming
    }

    private static func messageIdentity(_ item: [String: Any]) -> String? {
        if let id = item["id"] as? String, !id.isEmpty {
            return id
        }
        if let id = item["messageId"] as? String, !id.isEmpty {
            return id
        }
        return nil
    }

    private static func isSafeID(_ value: String) -> Bool {
        !value.isEmpty && value.count <= 128 && !value.contains("/") && !value.contains("\\") && value != "." && value != ".."
    }

    private func storeInMemory(key: CacheKey, data: Data) {
        memory[key] = MemoryEntry(accessedAt: .now, data: data)
        if memory.count > maxMemoryEntries,
           let oldest = memory.min(by: { $0.value.accessedAt < $1.value.accessedAt })
        {
            memory.removeValue(forKey: oldest.key)
        }
    }

    private func existingRootDirectoryURL() -> URL? {
        guard let parent = baseDirectory ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            return nil
        }
        return parent.appendingPathComponent("chat-history-v1", isDirectory: true)
    }

    private func rootDirectory() throws -> URL {
        let parent = try (baseDirectory ?? FileManager.default.url(
            for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        ))
        let directory = parent.appendingPathComponent("chat-history-v1", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }

    private func scopeDirectory(scope: String) throws -> URL {
        let directory = try rootDirectory().appendingPathComponent(scope, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }

    private func fileURL(scope: String, conversationID: String) throws -> URL {
        try scopeDirectory(scope: scope).appendingPathComponent(conversationID + ".json")
    }

    private struct CacheFile {
        let url: URL
        let modified: Date
        let size: Int
    }

    private func pruneDisk() {
        guard let root = try? rootDirectory() else { return }
        let keys: Set<URLResourceKey> = [.contentModificationDateKey, .fileSizeKey, .isRegularFileKey]
        guard let enumerator = FileManager.default.enumerator(
            at: root, includingPropertiesForKeys: Array(keys), options: [.skipsHiddenFiles]
        ) else { return }
        var files: [CacheFile] = []
        for case let url as URL in enumerator {
            guard let values = try? url.resourceValues(forKeys: keys), values.isRegularFile == true else { continue }
            files.append(CacheFile(url: url, modified: values.contentModificationDate ?? .distantPast, size: values.fileSize ?? 0))
        }
        files.sort { $0.modified > $1.modified }
        var keptCount = 0
        var keptBytes = 0
        for file in files {
            if keptCount < maxConversationCount, keptBytes + file.size <= maxTotalBytes {
                keptCount += 1
                keptBytes += file.size
            } else {
                try? FileManager.default.removeItem(at: file.url)
            }
        }
    }
}
