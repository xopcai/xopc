import CryptoKit
import Foundation
import UniformTypeIdentifiers

extension DeviceDataTools {
    private static let noRedirectSession: URLSession = {
        final class DisallowRedirectDelegate: NSObject, URLSessionTaskDelegate, Sendable {
            func urlSession(_: URLSession, task _: URLSessionTask, willPerformHTTPRedirection _: HTTPURLResponse, newRequest _: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
                completionHandler(nil)
            }
        }
        return URLSession(configuration: .ephemeral, delegate: DisallowRedirectDelegate(), delegateQueue: nil)
    }()

    private nonisolated static func normalizeArtifactSegments(_ raw: String?) -> [String]? {
        guard let raw else { return nil }
        let normalized = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\\", with: "/")
            .drop(while: { $0 == "/" })
        guard !normalized.isEmpty, normalized.utf8.count <= 4096 else { return nil }
        let segments = normalized.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        if segments.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." || $0.hasPrefix(".") }) {
            return nil
        }
        return segments
    }

    private nonisolated static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private nonisolated static func artifactRootURL() throws -> URL {
        guard let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            throw DeviceDataFailure(code: "PERMISSION_DENIED")
        }
        let root = docs.appendingPathComponent("xopc-artifacts", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root.resolvingSymlinksInPath()
    }

    nonisolated static func artifactHTTPURL(_ rawURL: String?) -> URL? {
        guard let rawURL, let url = URL(string: rawURL),
              let scheme = url.scheme?.lowercased(), url.host != nil,
              url.user == nil, url.password == nil
        else { return nil }
        if scheme == "https" {
            return url
        }
        // Only allow cleartext HTTP when targeting a registered XOPC Link loopback proxy.
        if scheme == "http", XopcLinkLoopback.guardToken(for: url) != nil {
            return url
        }
        return nil
    }

    private static func artifactSuccess(_ result: [String: Any]) throws -> Data {
        try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": true, "result": result]])
    }

    private static func sendArtifactRequest(_ request: URLRequest, url: URL) async throws -> (Data, URLResponse) {
        var prepared = request
        XopcLinkLoopback.apply(to: &prepared)
        let session = XopcLinkLoopback.guardToken(for: url) == nil ? noRedirectSession : XopcLinkLoopback.session
        return try await session.data(for: prepared)
    }

    private static func expectedArtifactDigest(_ arguments: DeviceDataRequest.Arguments) -> String? {
        let expectedSha256 = (arguments.expectedSha256 ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let artifactUri = (arguments.artifactUri ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let validHex = expectedSha256.count == 64 && expectedSha256.unicodeScalars.allSatisfy {
            ("0" ... "9").contains($0) || ("a" ... "f").contains($0)
        }
        return validHex && artifactUri == "artifact://sha256/\(expectedSha256)" ? expectedSha256 : nil
    }

    func exportArtifact(_ arguments: DeviceDataRequest.Arguments) async throws -> Data {
        let preview = String((arguments.relativePath ?? "").prefix(120))
        guard await confirm("确认将手机中转文件「\(preview)」导出到跨端中转站。", title: "允许导出手机中转文件？") else {
            throw DeviceDataFailure(code: "USER_DENIED")
        }
        try Task.checkCancellation()
        guard let uploadURL = Self.artifactHTTPURL(arguments.uploadUrl) else {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_INVALID_UPLOAD_URL"]])
        }
        guard let segments = Self.normalizeArtifactSegments(arguments.relativePath) else {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_PATH_DENIED"]])
        }
        let mobileMax = 50 * 1024 * 1024
        let limit = min(max(arguments.maxBytes ?? mobileMax, 1), mobileMax)
        let root = try Self.artifactRootURL()
        let target = segments.reduce(root) { $0.appendingPathComponent($1, isDirectory: false) }.resolvingSymlinksInPath()
        guard target.path.hasPrefix(root.path + "/") else {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_PATH_DENIED"]])
        }
        let values = try? target.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values?.isRegularFile == true, values?.isSymbolicLink != true else {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_NOT_FOUND"]])
        }
        let size = values?.fileSize ?? 0
        guard size <= limit else {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_TOO_LARGE"]])
        }
        let data = try Data(contentsOf: target)
        guard data.count <= limit else {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_TOO_LARGE"]])
        }
        let digest = Self.sha256Hex(data)
        let mimeType = UTType(filenameExtension: target.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        var put = URLRequest(url: uploadURL)
        put.httpMethod = "PUT"
        put.httpBody = data
        put.setValue(mimeType, forHTTPHeaderField: "Content-Type")
        put.setValue(digest, forHTTPHeaderField: "X-Artifact-Sha256")
        let (_, response) = try await Self.sendArtifactRequest(put, url: uploadURL)
        guard let httpRes = response as? HTTPURLResponse, (200 ... 299).contains(httpRes.statusCode) else {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_UPLOAD_FAILED"]])
        }
        return try Self.artifactSuccess([
            "artifactUri": "artifact://sha256/\(digest)",
            "sha256": digest,
            "size": data.count,
            "mimeType": mimeType
        ])
    }

    func importArtifact(_ arguments: DeviceDataRequest.Arguments) async throws -> Data {
        let preview = String((arguments.relativePath ?? "").prefix(120))
        guard await confirm("确认校验并保存跨端文件到「\(preview)」。", title: "允许保存跨端产物到手机？") else {
            throw DeviceDataFailure(code: "USER_DENIED")
        }
        try Task.checkCancellation()
        guard let expectedSha256 = Self.expectedArtifactDigest(arguments) else {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_INVALID_DIGEST"]])
        }
        guard let downloadURL = Self.artifactHTTPURL(arguments.downloadUrl) else {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_INVALID_DOWNLOAD_URL"]])
        }
        guard let segments = Self.normalizeArtifactSegments(arguments.relativePath), let lastSegment = segments.last else {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_PATH_DENIED"]])
        }
        let mobileMax = 50 * 1024 * 1024
        if let expectedSize = arguments.expectedSize, expectedSize > mobileMax || expectedSize < 0 {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_TOO_LARGE"]])
        }
        let root = try Self.artifactRootURL()
        let parentDir = segments.dropLast().reduce(root) { $0.appendingPathComponent($1, isDirectory: true) }
        try FileManager.default.createDirectory(at: parentDir, withIntermediateDirectories: true)
        let canonicalParent = parentDir.resolvingSymlinksInPath()
        guard canonicalParent.path == root.path || canonicalParent.path.hasPrefix(root.path + "/") else {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_PATH_DENIED"]])
        }
        var getReq = URLRequest(url: downloadURL)
        getReq.httpMethod = "GET"
        guard let (data, response) = try? await Self.sendArtifactRequest(getReq, url: downloadURL),
              let httpRes = response as? HTTPURLResponse, (200 ... 299).contains(httpRes.statusCode)
        else {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_DOWNLOAD_FAILED"]])
        }
        let limit = min(arguments.expectedSize ?? mobileMax, mobileMax)
        if data.count > limit {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_TOO_LARGE"]])
        }
        if let expectedSize = arguments.expectedSize, data.count != expectedSize {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_INTEGRITY_FAILED"]])
        }
        let actualSha256 = Self.sha256Hex(data)
        guard actualSha256 == expectedSha256 else {
            return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["ok": false, "error": "ARTIFACT_INTEGRITY_FAILED"]])
        }
        let target = canonicalParent.appendingPathComponent(lastSegment, isDirectory: false)
        try data.write(to: target, options: .atomic)
        return try Self.artifactSuccess([
            "relativePath": segments.joined(separator: "/"),
            "sha256": actualSha256,
            "size": data.count
        ])
    }
}
