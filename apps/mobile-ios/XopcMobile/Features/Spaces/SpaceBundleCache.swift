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

/// Stores and SHA-256 verifies immutable Space static bundles isolated by gateway account scope.
actor SpaceBundleCache {
    static let shared = SpaceBundleCache()

    private let rootDirectory: URL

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

        let metaURL = stagingDir.appendingPathComponent("_mime.json")
        try JSONEncoder().encode(mimeIndex).write(to: metaURL, options: .atomic)

        try FileManager.default.createDirectory(at: releaseDir.deletingLastPathComponent(), withIntermediateDirectories: true)
        if FileManager.default.fileExists(atPath: releaseDir.path) {
            try FileManager.default.removeItem(at: releaseDir)
        }
        try FileManager.default.moveItem(at: stagingDir, to: releaseDir)
    }

    func hasBundle(scope: String, extensionID: String, releaseID: String) -> Bool {
        let dir = releaseDirectory(scope: scope, extensionID: extensionID, releaseID: releaseID)
        return FileManager.default.fileExists(atPath: dir.appendingPathComponent("_mime.json").path)
    }

    func readAsset(scope: String, extensionID: String, releaseID: String, relativePath: String) -> SpaceCachedAsset? {
        guard let cleanRel = try? sanitizeRelativePath(relativePath) else { return nil }
        let dir = releaseDirectory(scope: scope, extensionID: extensionID, releaseID: releaseID)
        let fileURL = dir.appendingPathComponent(cleanRel)
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        let mimeMap = (try? Data(contentsOf: dir.appendingPathComponent("_mime.json")))
            .flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:]
        let mimeType = mimeMap[cleanRel] ?? Self.fallbackMimeType(for: cleanRel)
        return SpaceCachedAsset(data: data, mimeType: mimeType)
    }

    func removeExtension(scope: String, extensionID: String) {
        let extDir = rootDirectory
            .appendingPathComponent(safeSegment(scope), isDirectory: true)
            .appendingPathComponent(safeSegment(extensionID), isDirectory: true)
        try? FileManager.default.removeItem(at: extDir)
    }

    func removeAll(scope: String) {
        let scopeDir = rootDirectory.appendingPathComponent(safeSegment(scope), isDirectory: true)
        try? FileManager.default.removeItem(at: scopeDir)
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
