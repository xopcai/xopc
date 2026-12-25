import AVFoundation
import UniformTypeIdentifiers

/// Owns the resource loader for AVPlayer items that travel through the guarded xopc Link proxy.
final class GatewayPlaybackItem {
    let item: AVPlayerItem
    private let session: URLSession?

    init(url: URL) {
        guard XopcLinkLoopback.guardToken(for: url) != nil,
              let assetURL = Self.resourceURL(for: url)
        else {
            item = AVPlayerItem(url: url)
            session = nil
            return
        }
        let asset = AVURLAsset(url: assetURL)
        let loader = GatewayPlaybackResourceLoader(url: url)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.connectionProxyDictionary = [:]
        configuration.urlCache = nil
        configuration.timeoutIntervalForRequest = 30
        let callbacks = OperationQueue()
        callbacks.maxConcurrentOperationCount = 1
        callbacks.underlyingQueue = loader.queue
        let session = URLSession(configuration: configuration, delegate: loader, delegateQueue: callbacks)
        loader.session = session
        asset.resourceLoader.setDelegate(loader, queue: loader.queue)
        self.session = session
        item = AVPlayerItem(asset: asset)
    }

    private static func resourceURL(for url: URL) -> URL? {
        var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        components?.scheme = "xopc-media"
        return components?.url
    }

    deinit { session?.invalidateAndCancel() }
}

/// AVFoundation and URLSession both deliver callbacks on queue. Only the bytes requested by the
/// player cross the proxy, and URLSession feeds them to AVFoundation as they arrive.
private final class GatewayPlaybackResourceLoader: NSObject, AVAssetResourceLoaderDelegate, URLSessionDataDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "ai.xopc.media-resource-loader")
    weak var session: URLSession?
    private let url: URL
    private var transfers: [Int: Transfer] = [:]

    private struct Transfer {
        let task: URLSessionDataTask
        let request: AVAssetResourceLoadingRequest
        let start: Int64
        let end: Int64?
        var remaining: Int64 = 0
    }

    private struct ContentRange {
        let start: Int64
        let end: Int64
        let size: Int64
    }

    init(url: URL) {
        self.url = url
    }

    func resourceLoader(_: AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource loading: AVAssetResourceLoadingRequest) -> Bool {
        guard let session, let guardToken = XopcLinkLoopback.guardToken(for: url) else { return false }
        let offset: Int64
        let end: Int64?
        if let data = loading.dataRequest, data.requestedLength > 0 || data.requestsAllDataToEndOfResource {
            offset = max(data.currentOffset, data.requestedOffset)
            if data.requestsAllDataToEndOfResource {
                end = nil
            } else {
                let sum = data.requestedOffset.addingReportingOverflow(Int64(data.requestedLength) - 1)
                guard !sum.overflow, sum.partialValue >= offset else { return false }
                end = sum.partialValue
            }
        } else {
            offset = 0
            end = 0
        }
        guard offset >= 0 else { return false }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.setValue(guardToken, forHTTPHeaderField: XopcLinkTransport.localGuardHeader)
        request.setValue("bytes=\(offset)-\(end.map(String.init) ?? "")", forHTTPHeaderField: "Range")
        let task = session.dataTask(with: request)
        transfers[task.taskIdentifier] = Transfer(task: task, request: loading, start: offset, end: end)
        task.resume()
        return true
    }

    func resourceLoader(_: AVAssetResourceLoader, didCancel loading: AVAssetResourceLoadingRequest) {
        guard let transfer = transfers.values.first(where: { $0.request === loading }) else { return }
        transfers.removeValue(forKey: transfer.task.taskIdentifier)
        transfer.task.cancel()
    }

    func urlSession(_: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void)
    {
        let id = dataTask.taskIdentifier
        guard var transfer = transfers[id] else { completionHandler(.cancel); return }
        guard let http = response as? HTTPURLResponse, http.statusCode == 206,
              let range = http.value(forHTTPHeaderField: "Content-Range"),
              let bytes = parseRange(range), bytes.start == transfer.start,
              bytes.end == min(transfer.end ?? bytes.size - 1, bytes.size - 1)
        else {
            finish(id, error: URLError(.badServerResponse))
            completionHandler(.cancel)
            return
        }
        if let info = transfer.request.contentInformationRequest {
            info.contentLength = bytes.size
            info.isByteRangeAccessSupported = true
            info.contentType = http.mimeType.flatMap { UTType(mimeType: $0)?.identifier }
        }
        transfer.remaining = bytes.end - bytes.start + 1
        transfers[id] = transfer
        completionHandler(.allow)
    }

    func urlSession(_: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let id = dataTask.taskIdentifier
        guard var transfer = transfers[id] else { return }
        guard data.count <= transfer.remaining else {
            finish(id, error: URLError(.badServerResponse))
            dataTask.cancel()
            return
        }
        transfer.request.dataRequest?.respond(with: data)
        transfer.remaining -= Int64(data.count)
        transfers[id] = transfer
    }

    func urlSession(_: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        let id = task.taskIdentifier
        guard let transfer = transfers[id] else { return }
        finish(id, error: error ?? (transfer.remaining == 0 ? nil : URLError(.networkConnectionLost)))
    }

    func urlSession(_: URLSession, task _: URLSessionTask, willPerformHTTPRedirection _: HTTPURLResponse,
                    newRequest _: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void)
    {
        completionHandler(nil)
    }

    private func finish(_ id: Int, error: (any Error)?) {
        guard let transfer = transfers.removeValue(forKey: id) else { return }
        if let error {
            transfer.request.finishLoading(with: error)
        } else {
            transfer.request.finishLoading()
        }
    }

    private func parseRange(_ value: String) -> ContentRange? {
        guard value.hasPrefix("bytes ") else { return nil }
        let fields = value.dropFirst(6).split(whereSeparator: { $0 == "-" || $0 == "/" })
        guard fields.count == 3, let start = Int64(fields[0]), let end = Int64(fields[1]), let size = Int64(fields[2]),
              start >= 0, start <= end, end < size else { return nil }
        return ContentRange(start: start, end: end, size: size)
    }
}
