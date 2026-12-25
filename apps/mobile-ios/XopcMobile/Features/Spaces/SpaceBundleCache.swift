import CryptoKit
import Foundation

enum SpaceBundleCacheError: Error, Sendable {
    case invalidPath(String)
    case checksumMismatch(String)
    case invalidBase64(String)
}

struct SpaceCachedAsset: Sendable {
    let data: Data
    let mimeType: String
}

private struct SpaceBundleMeta: Codable, Sendable {
    let entrypoint: String
}

/// Stores and SHA-256 verifies immutable Space static bundles isolated by gateway account scope.
actor SpaceBundleCache {
    static let shared = SpaceBundleCache()

    private let rootDirectory: URL
    private var mimeIndexCache: [String: [String: String]] = [:]
    private var entrypointCache: [String: String] = [:]

    init(rootDirectory: URL? = nil) {
        if let rootDirectory {
            self.rootDirectory = rootDirectory
        } else {
            let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            self.rootDirectory = base.appendingPathComponent("xopc-space-bundles", isDirectory: true)
        }
    }

    func store(bundle: SpaceBundleManifest, scope: String) throws {
        let releaseDir = releaseDirectory(scope: scope, extensionID: bundle.extensionId, releaseID: bundle.releaseId)
        let stagingDir = releaseDir.deletingLastPathComponent()
            .appendingPathComponent(".staging-\(UUID().uuidString)", isDirectory: true)

        try FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: stagingDir) }

        var mimeIndex: [String: String] = [:]
        for file in bundle.files {
            let cleanRel = try sanitizeRelativePath(file.path)
            let rawData: Data
            if file.encoding == "base64" {
                guard let decoded = Data(base64Encoded: file.content) else {
                    throw SpaceBundleCacheError.invalidBase64(cleanRel)
                }
                rawData = decoded
            } else {
                rawData = Data(file.content.utf8)
            }
            let actualHash = SHA256.hash(data: rawData).map { String(format: "%02x", $0) }.joined()
            guard actualHash == file.sha256.lowercased() else {
                throw SpaceBundleCacheError.checksumMismatch(cleanRel)
            }
            let targetURL = stagingDir.appendingPathComponent(cleanRel)
            try FileManager.default.createDirectory(at: targetURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try rawData.write(to: targetURL, options: .atomic)
            mimeIndex[cleanRel] = file.mimeType
        }

        let cleanEntrypoint = (try? sanitizeRelativePath(bundle.entrypoint)) ?? "ui/index.html"
        let metaURL = stagingDir.appendingPathComponent("_mime.json")
        try JSONEncoder().encode(mimeIndex).write(to: metaURL, options: .atomic)
        let bundleMetaURL = stagingDir.appendingPathComponent("_meta.json")
        try JSONEncoder().encode(SpaceBundleMeta(entrypoint: cleanEntrypoint)).write(to: bundleMetaURL, options: .atomic)

        try FileManager.default.createDirectory(at: releaseDir.deletingLastPathComponent(), withIntermediateDirectories: true)
        if FileManager.default.fileExists(atPath: releaseDir.path) {
            try FileManager.default.removeItem(at: releaseDir)
        }
        try FileManager.default.moveItem(at: stagingDir, to: releaseDir)
        let key = cacheKey(scope: scope, extensionID: bundle.extensionId, releaseID: bundle.releaseId)
        mimeIndexCache[key] = mimeIndex
        entrypointCache[key] = cleanEntrypoint
    }

    func hasBundle(scope: String, extensionID: String, releaseID: String) -> Bool {
        let dir = releaseDirectory(scope: scope, extensionID: extensionID, releaseID: releaseID)
        return FileManager.default.fileExists(atPath: dir.appendingPathComponent("_mime.json").path)
    }

    func readEntrypoint(scope: String, extensionID: String, releaseID: String) -> String {
        let key = cacheKey(scope: scope, extensionID: extensionID, releaseID: releaseID)
        if let cached = entrypointCache[key] {
            return cached
        }
        let dir = releaseDirectory(scope: scope, extensionID: extensionID, releaseID: releaseID)
        let metaURL = dir.appendingPathComponent("_meta.json")
        if let data = try? Data(contentsOf: metaURL),
           let meta = try? JSONDecoder().decode(SpaceBundleMeta.self, from: data),
           let clean = try? sanitizeRelativePath(meta.entrypoint)
        {
            entrypointCache[key] = clean
            return clean
        }
        return "ui/index.html"
    }

    func readAsset(scope: String, extensionID: String, releaseID: String, relativePath: String) -> SpaceCachedAsset? {
        guard let cleanRel = try? sanitizeRelativePath(relativePath) else { return nil }
        let dir = releaseDirectory(scope: scope, extensionID: extensionID, releaseID: releaseID)
        let fileURL = dir.appendingPathComponent(cleanRel)
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        let key = cacheKey(scope: scope, extensionID: extensionID, releaseID: releaseID)
        let mimeMap: [String: String]
        if let cached = mimeIndexCache[key] {
            mimeMap = cached
        } else {
            let loaded = (try? Data(contentsOf: dir.appendingPathComponent("_mime.json")))
                .flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:]
            mimeIndexCache[key] = loaded
            mimeMap = loaded
        }
        let mimeType = mimeMap[cleanRel] ?? Self.fallbackMimeType(for: cleanRel)
        return SpaceCachedAsset(data: data, mimeType: mimeType)
    }

    func removeExtension(scope: String, extensionID: String) {
        let prefix = "\(safeSegment(scope))|\(safeSegment(extensionID))|"
        mimeIndexCache = mimeIndexCache.filter { !$0.key.hasPrefix(prefix) }
        entrypointCache = entrypointCache.filter { !$0.key.hasPrefix(prefix) }
        let extDir = rootDirectory
            .appendingPathComponent(safeSegment(scope), isDirectory: true)
            .appendingPathComponent(safeSegment(extensionID), isDirectory: true)
        try? FileManager.default.removeItem(at: extDir)
    }

    func removeAll(scope: String) {
        let prefix = "\(safeSegment(scope))|"
        mimeIndexCache = mimeIndexCache.filter { !$0.key.hasPrefix(prefix) }
        entrypointCache = entrypointCache.filter { !$0.key.hasPrefix(prefix) }
        let scopeDir = rootDirectory.appendingPathComponent(safeSegment(scope), isDirectory: true)
        try? FileManager.default.removeItem(at: scopeDir)
    }

    func removeAll() {
        mimeIndexCache.removeAll()
        entrypointCache.removeAll()
        if FileManager.default.fileExists(atPath: rootDirectory.path) {
            try? FileManager.default.removeItem(at: rootDirectory)
        }
    }

    func diskUsageBytes() -> Int64 {
        guard FileManager.default.fileExists(atPath: rootDirectory.path) else { return 0 }
        let keys: Set<URLResourceKey> = [.fileSizeKey, .isRegularFileKey]
        guard let enumerator = FileManager.default.enumerator(
            at: rootDirectory, includingPropertiesForKeys: Array(keys), options: []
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
        !mimeIndexCache.isEmpty || !entrypointCache.isEmpty
    }

    private func cacheKey(scope: String, extensionID: String, releaseID: String) -> String {
        "\(safeSegment(scope))|\(safeSegment(extensionID))|\(safeSegment(releaseID))"
    }

    private func releaseDirectory(scope: String, extensionID: String, releaseID: String) -> URL {
        rootDirectory
            .appendingPathComponent(safeSegment(scope), isDirectory: true)
            .appendingPathComponent(safeSegment(extensionID), isDirectory: true)
            .appendingPathComponent(safeSegment(releaseID), isDirectory: true)
    }

    private func safeSegment(_ raw: String) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        let cleaned = raw.unicodeScalars.map { allowed.contains($0) ? Character($0) : "_" }
        let result = String(cleaned)
        return result.isEmpty ? "default" : result
    }

    private func sanitizeRelativePath(_ raw: String) throws -> String {
        let trimmed = raw.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let segments = trimmed.split(separator: "/").map(String.init)
        guard !segments.isEmpty,
              segments.first == "ui",
              !segments.contains(".."),
              !segments.contains(where: { $0.hasPrefix(".") })
        else {
            throw SpaceBundleCacheError.invalidPath(raw)
        }
        return segments.joined(separator: "/")
    }

    private static func fallbackMimeType(for path: String) -> String {
        switch (path as NSString).pathExtension.lowercased() {
        case "html": "text/html; charset=utf-8"
        case "css": "text/css; charset=utf-8"
        case "js", "mjs": "application/javascript; charset=utf-8"
        case "json": "application/json; charset=utf-8"
        case "svg": "image/svg+xml"
        case "png": "image/png"
        case "jpg", "jpeg": "image/jpeg"
        default: "application/octet-stream"
        }
    }
}
