import Foundation
import WebKit

/// Serves verified Space static bundles over `xopc-space://<extensionId>/<releaseId>/ui/...`
/// directly from local `SpaceBundleCache` so Spaces boot instantaneously even while offline.
final class SpaceURLSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "xopc-space"

    private let scope: String
    private let cache: SpaceBundleCache
    private var allowedExtensionID: String
    private var allowedReleaseID: String
    private var activeTasks: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(
        scope: String,
        allowedExtensionID: String,
        allowedReleaseID: String,
        cache: SpaceBundleCache = .shared
    ) {
        self.scope = scope
        self.allowedExtensionID = allowedExtensionID
        self.allowedReleaseID = allowedReleaseID
        self.cache = cache
    }

    func updateAllowedSpace(extensionID: String, releaseID: String) {
        allowedExtensionID = extensionID
        allowedReleaseID = releaseID
    }

    func isAllowedSpaceURL(_ url: URL) -> Bool {
        guard url.scheme == Self.scheme,
              let extensionID = url.host,
              !extensionID.isEmpty,
              extensionID == allowedExtensionID
        else {
            return false
        }
        let segments = url.pathComponents.filter { $0 != "/" }
        return segments.count >= 2 && segments[0] == allowedReleaseID
    }

    func webView(_: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url,
              isAllowedSpaceURL(url),
              let extensionID = url.host
        else {
            urlSchemeTask.didFailWithError(URLError(.noPermissionsToReadFile))
            return
        }

        let segments = url.pathComponents.filter { $0 != "/" }
        let releaseID = segments[0]
        let relativePath = segments.dropFirst().joined(separator: "/")
        let taskID = ObjectIdentifier(urlSchemeTask as AnyObject)
        let scope = scope
        let cache = cache

        // Store cancellation handle; WKURLSchemeTask callbacks run on the main thread.
        nonisolated(unsafe) let schemeTask = urlSchemeTask
        let task = Task { [weak self] in
            let asset = await cache.readAsset(
                scope: scope,
                extensionID: extensionID,
                releaseID: releaseID,
                relativePath: relativePath
            )
            await MainActor.run {
                guard let self, self.activeTasks.removeValue(forKey: taskID) != nil, !Task.isCancelled else { return }
                guard let asset else {
                    schemeTask.didFailWithError(URLError(.fileDoesNotExist))
                    return
                }
                schemeTask.didReceive(Self.response(for: asset, url: url))
                schemeTask.didReceive(asset.data)
                schemeTask.didFinish()
            }
        }
        activeTasks[taskID] = task
    }

    @MainActor
    func cancelAll() {
        let tasks = activeTasks.values
        activeTasks.removeAll()
        for task in tasks {
            task.cancel()
        }
    }

    private static func response(for asset: SpaceCachedAsset, url: URL) -> URLResponse {
        HTTPURLResponse(
            url: url,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": asset.mimeType,
                "Content-Length": String(asset.data.count),
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff"
            ]
        ) ?? URLResponse(
            url: url,
            mimeType: asset.mimeType,
            expectedContentLength: asset.data.count,
            textEncodingName: "utf-8"
        )
    }

    func webView(_: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {
        let taskID = ObjectIdentifier(urlSchemeTask as AnyObject)
        activeTasks.removeValue(forKey: taskID)?.cancel()
    }
}
