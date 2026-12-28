// swiftlint:disable file_length
import AVKit
import Combine
import QuickLook
import SwiftUI
import UniformTypeIdentifiers
import WebKit

struct MobilePreview<Actions: View, Content: View>: View {
    @Environment(\.mobileTheme) private var theme
    let title: String
    var closeID = "preview-close"
    var heightFraction: CGFloat = 0.88
    let onClose: () -> Void
    @ViewBuilder var actions: () -> Actions
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(spacing: 0) {
            MobileSheetHeader(title: title, closeID: closeID, onClose: onClose) {
                Menu(content: actions) {
                    Image(systemName: "ellipsis.circle")
                        .frame(width: MobileDesignTokens.buttonHeightMd, height: MobileDesignTokens.buttonHeightMd)
                        .accessibilityLabel("更多操作")
                }
                .accessibilityIdentifier("preview-actions")
            }
            content()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .foregroundStyle(theme.foreground).background(theme.canvas)
        .mobileSheetPreset(heightFraction >= 0.9 ? .immersive : .large, background: theme.canvas)
    }
}

struct PreviewText: View {
    let text: String
    let html: Bool
    let markdown: Bool
    let configuration: GatewayConfiguration
    let conversationID: String?

    var body: some View {
        if html {
            SafeHTMLAttachmentView(html: text).frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ScrollView {
                if markdown {
                    MarkdownBodyView(parts: MarkdownBlock.parse(text).map(MarkdownPart.init),
                                     configuration: configuration, conversationID: conversationID)
                } else {
                    Text(verbatim: text).textSelection(.enabled)
                }
            }
            .contentMargins(20, for: .scrollContent)
        }
    }
}

struct PreviewVideo: View {
    @Environment(\.mobileTheme) private var theme
    let url: URL
    var autoplay = false
    var onError: (() -> Void)?
    @State private var player: AVPlayer?
    @State private var playbackItem: GatewayPlaybackItem?

    var body: some View {
        Group {
            if let player, let item = player.currentItem {
                VideoPlayer(player: player)
                    .clipShape(.rect(cornerRadius: theme.corner(16)))
                    .onReceive(item.publisher(for: \.status, options: [.initial, .new]).receive(on: DispatchQueue.main)) { status in
                        if status == .failed {
                            onError?()
                        }
                    }
                    .onReceive(NotificationCenter.default.publisher(for: AVPlayerItem.failedToPlayToEndTimeNotification,
                                                                    object: item)) { _ in onError?() }
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity).padding(16)
        .task(id: url) {
            let source = GatewayPlaybackItem(url: url)
            let media = AVPlayer(playerItem: source.item)
            playbackItem = source
            player = media
            if autoplay {
                media.play()
            }
        }
        .onDisappear { player?.pause(); player = nil; playbackItem = nil }
    }
}

struct ChatAttachmentPreview: View {
    let attachment: HistoryAttachment
    let configuration: GatewayConfiguration
    let conversationID: String?
    var capsule = false
    var showLibraryActions = true

    @State private var previewURL: URL?
    @State private var temporaryDirectory: URL?
    @State private var exportedMedia: FileShareItem?
    @State private var exportTask: Task<Void, Never>?
    @State private var isExporting = false
    @State private var videoFailed = false
    @State private var videoRetry = 0
    @State private var isLoading = false
    @State private var error: String?
    @State private var showsPreview = false
    @State private var previewText: String?
    @State private var managedFile: FileResource?
    @State private var share: ChatManagedShare?

    private var isManaged: Bool {
        attachment.uri?.hasPrefix("xopc-file-version:") != true &&
            (attachment.managedFileID != nil || attachment.workspaceRelativePath != nil)
    }

    private var isMarkdown: Bool {
        let name = attachment.name?.lowercased() ?? ""
        return attachment.mimeType?.lowercased() == "text/markdown" ||
            name.hasSuffix(".md") || name.hasSuffix(".markdown")
    }

    private var isHTML: Bool {
        let name = attachment.name?.lowercased() ?? ""
        return attachment.mimeType?.lowercased().hasPrefix("text/html") == true ||
            name.hasSuffix(".html") || name.hasSuffix(".htm")
    }

    private var isTextPreview: Bool {
        if isHTML {
            return true
        }
        let mime = attachment.mimeType?.lowercased() ?? ""
        let name = attachment.name?.lowercased() ?? ""
        return mime.hasPrefix("text/") || mime == "application/json" || mime == "application/xml" ||
            [".txt", ".md", ".markdown", ".html", ".htm", ".json", ".jsonc", ".csv", ".xml", ".yaml", ".yml",
             ".toml", ".log", ".sql", ".swift", ".ts", ".js", ".py"].contains(where: name.hasSuffix)
    }

    var body: some View {
        Button {
            Task { await open() }
        } label: {
            if capsule {
                ChatResultCapsuleLabel(title: attachment.name ?? String(localized: "附件"),
                                       systemImage: isHTML ? "globe" : "doc",
                                       status: attachment.size.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) },
                                       loading: isLoading)
            } else {
                Label(attachment.name ?? "附件", systemImage: isHTML ? "globe" : "doc")
                    .font(.caption)
                    .lineLimit(1)
                    .padding(.horizontal, 9)
                    .frame(minHeight: 44)
                    .background(Color.secondary.opacity(0.1), in: .capsule)
            }
        }
        .buttonStyle(.plain)
        .disabled(isLoading)
        .accessibilityIdentifier("chat-attachment-preview-\(attachment.id)")
        .contextMenu {
            if isManaged {
                if showLibraryActions {
                    Button("打开文件详情", systemImage: "pencil") { Task { await openManagedFile() } }
                }
                Button("创建分享链接", systemImage: "square.and.arrow.up") { Task { await createShare() } }
            }
        }
        .sheet(item: $managedFile) { file in
            NavigationStack {
                FilePreviewView(configuration: configuration, file: file)
                    .toolbar { Button("关闭") { managedFile = nil } }
            }
            .mobileSheetPreset(.large)
        }
        .sheet(item: $share) { item in
            ManagedFileShareSheet(item: item) { share = nil }
                .mobileSheetPreset(.medium)
        }
        .onDisappear {
            exportTask?.cancel()
            exportTask = nil
            GatewayClient.cleanupTemporaryPlaybackURL(exportedMedia?.url)
            exportedMedia = nil
        }
        .sheet(isPresented: $showsPreview, onDismiss: {
            exportTask?.cancel()
            exportTask = nil
            GatewayClient.cleanupTemporaryPlaybackURL(exportedMedia?.url)
            exportedMedia = nil
            removeTemporaryFile()
            previewURL = nil
            previewText = nil
            videoFailed = false
        }) {
            MobilePreview(title: attachment.name ?? String(localized: "附件"), heightFraction: 0.95,
                          onClose: { showsPreview = false })
            {
                if let previewURL, previewURL.isFileURL || !Self.isTicketURL(previewURL) {
                    ShareLink(item: previewURL) { Label("分享媒体", systemImage: "square.and.arrow.up") }
                } else if let externalAudioURL {
                    ShareLink(item: externalAudioURL) { Label("分享媒体", systemImage: "square.and.arrow.up") }
                } else if previewURL != nil || attachment.isAudio {
                    Button("分享媒体", systemImage: "square.and.arrow.up", action: exportMedia).disabled(isExporting)
                } else if let previewText {
                    ShareLink(item: previewText) { Label("分享文本", systemImage: "square.and.arrow.up") }
                }
            } content: {
                if attachment.isAudio {
                    ChatAudioAttachmentView(attachment: attachment, configuration: configuration, conversationID: conversationID)
                        .padding(16).frame(maxHeight: .infinity, alignment: .top)
                } else if videoFailed {
                    Button("无法播放，重试") {
                        previewURL = nil
                        videoFailed = false
                        videoRetry += 1
                        Task { await open() }
                    }.frame(maxHeight: .infinity)
                } else if let previewURL {
                    if attachment.isVideo {
                        PreviewVideo(url: previewURL) { videoFailed = true }.id(videoRetry)
                    } else {
                        SpaceQuickLook(url: previewURL)
                    }
                } else if isLoading {
                    ProgressView().frame(maxHeight: .infinity)
                } else {
                    PreviewText(text: previewText ?? "", html: isHTML, markdown: isMarkdown,
                                configuration: configuration, conversationID: conversationID)
                }
            }
            .sheet(item: $exportedMedia) { item in
                FileShareSheet(url: item.url).onDisappear { GatewayClient.cleanupTemporaryPlaybackURL(item.url) }
            }
            .alert("无法预览附件", isPresented: Binding(
                get: { showsPreview && error != nil },
                set: {
                    if !$0 {
                        error = nil
                    }
                }
            )) {
                Button("好", role: .cancel) {}
            } message: {
                Text(error ?? "未知错误")
            }
        }
        .alert("无法预览附件", isPresented: Binding(
            get: { !showsPreview && error != nil },
            set: {
                if !$0 {
                    error = nil
                }
            }
        )) {
            Button("好", role: .cancel) {}
        } message: {
            Text(error ?? "未知错误")
        }
    }
}

private extension ChatAttachmentPreview {
    @MainActor private func open() async {
        guard !isLoading else { return }
        if attachment.isAudio {
            showsPreview = true
            return
        }
        if (attachment.uri ?? "").isEmpty, !isManaged, let extracted = attachment.extractedText, !extracted.isEmpty {
            previewText = extracted
            showsPreview = true
            return
        }
        isLoading = true
        defer { isLoading = false }
        do {
            let loader = ChatAttachmentLoader(configuration: configuration)
            if attachment.isVideo,
               let url = try await loader.playbackURL(attachment, conversationID: conversationID)
            {
                try Task.checkCancellation()
                previewURL = url
                showsPreview = true
                return
            }
            let resource = showLibraryActions && isManaged && isTextPreview
                ? try await loader.resolveManagedFile(attachment, conversationID: conversationID)
                : nil
            let bytes = try await loader.load(attachment, conversationID: conversationID, matching: resource)
            try Task.checkCancellation()
            if isTextPreview {
                guard let text = String(data: bytes, encoding: .utf8) else {
                    throw ChatAttachmentPreviewError.unavailable
                }
                if isHTML, bytes.count > 4 * 1024 * 1024 {
                    throw ChatAttachmentPreviewError.htmlTooLarge
                }
                previewText = isHTML ? text : String(text.prefix(100_000))
                showsPreview = true
                return
            }
            previewURL = try writeTemporaryPreview(bytes)
            showsPreview = true
        } catch is CancellationError {
        } catch {
            if let extracted = attachment.extractedText, !extracted.isEmpty {
                previewText = extracted
                showsPreview = true
            } else {
                self.error = error.localizedDescription
            }
        }
    }

    private func writeTemporaryPreview(_ bytes: Data) throws -> URL {
        removeTemporaryFile()
        let directory = FileManager.default.temporaryDirectory
            .appending(path: "xopc-chat-preview-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        let rawName = URL(fileURLWithPath: attachment.name ?? "attachment").lastPathComponent
        let name = rawName.isEmpty || rawName == "." || rawName == ".." ? "attachment" : rawName
        let fileURL = directory.appending(path: name)
        do {
            try bytes.write(to: fileURL, options: .atomic)
        } catch {
            try? FileManager.default.removeItem(at: directory)
            throw error
        }
        temporaryDirectory = directory
        return fileURL
    }

    private var externalAudioURL: URL? {
        guard attachment.isAudio, let uri = attachment.uri,
              case let .external(url) = ChatImageSource.resolve(uri, conversationID: conversationID)
        else {
            return nil
        }
        return url
    }

    private func exportMedia() {
        exportTask?.cancel()
        isExporting = true
        exportTask = Task {
            defer {
                isExporting = false
                exportTask = nil
            }
            do {
                let url = try await ChatAttachmentLoader(configuration: configuration)
                    .downloadMedia(attachment, conversationID: conversationID)
                guard showsPreview, !Task.isCancelled else {
                    GatewayClient.cleanupTemporaryPlaybackURL(url)
                    return
                }
                exportedMedia = FileShareItem(url: url)
            } catch is CancellationError {
            } catch {
                guard showsPreview else { return }
                self.error = error.localizedDescription
            }
        }
    }

    private static func isTicketURL(_ url: URL) -> Bool {
        URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.contains { $0.name == "playbackTicket" } == true
    }

    private func removeTemporaryFile() {
        if let temporaryDirectory {
            try? FileManager.default.removeItem(at: temporaryDirectory)
        }
        temporaryDirectory = nil
    }

    @MainActor private func openManagedFile() async {
        do {
            managedFile = try await ChatAttachmentLoader(configuration: configuration)
                .resolveManagedFile(attachment, conversationID: conversationID)
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor private func createShare() async {
        do {
            let request = try ChatManagedShareRequest(attachment: attachment, conversationID: conversationID)
            let gateway = GatewayClient(configuration: configuration)
            let response: ChatManagedShareEnvelope = try await gateway.request(
                path: "/api/shares/auto", method: "POST", body: JSONEncoder().encode(request)
            )
            guard response.ok, let payload = response.payload,
                  !payload.share.id.isEmpty,
                  ["public", "tailnet", "lan", "local-only"].contains(payload.share.reachability),
                  let url = URL(string: payload.share.shareUrl),
                  url.scheme == "https" || url.scheme == "http"
            else { throw ChatAttachmentPreviewError.unavailable }
            share = ChatManagedShare(
                id: payload.share.id,
                url: url,
                reachabilityText: payload.share.reachabilityText
            )
        } catch {
            self.error = error.localizedDescription
        }
    }
}

struct ChatAttachmentLoader: Sendable {
    static let byteLimit = ChatImageSource.byteLimit
    let configuration: GatewayConfiguration
    var session: URLSession = .shared

    func playbackURL(_ attachment: HistoryAttachment, conversationID: String?) async throws -> URL? {
        let uri = try await resolvedURI(attachment, conversationID: conversationID)
        guard !uri.hasPrefix("data:") else { return nil }
        let gateway = GatewayClient(configuration: configuration, session: session)
        switch ChatImageSource.resolve(uri, conversationID: conversationID) {
        case let .external(url): return url
        case let .gateway(path, query):
            do {
                return try await gateway.mediaPlaybackURL(path: mediaTarget(path, query: query))
            } catch let GatewayClientError.http(statusCode, _) where [403, 404].contains(statusCode) && (attachment.size ?? 0) <= Self.byteLimit {
                return nil
            }
        default: return nil
        }
    }

    func downloadMedia(_ attachment: HistoryAttachment, conversationID: String?) async throws -> URL {
        let uri = try await resolvedURI(attachment, conversationID: conversationID)
        if uri.hasPrefix("data:") {
            return try await localAudioPlaybackURL(attachment, conversationID: conversationID)
        }
        guard case let .gateway(path, query) = ChatImageSource.resolve(uri, conversationID: conversationID) else {
            throw ChatAttachmentPreviewError.unavailable
        }
        return try await GatewayClient(configuration: configuration, session: session)
            .downloadGeneratedMedia(path: mediaTarget(path, query: query), fileName: attachment.name)
    }

    func localAudioPlaybackURL(_ attachment: HistoryAttachment, conversationID: String?) async throws -> URL {
        let data = try await load(attachment, conversationID: conversationID)
        try Task.checkCancellation()
        let directory = FileManager.default.temporaryDirectory.appending(path: "xopc-generation-\(UUID().uuidString)")
        let ext = attachment.mimeType.flatMap { UTType(mimeType: $0)?.preferredFilenameExtension }
        let url = directory.appending(path: ext.map { "audio.\($0)" } ?? "audio")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        do { try data.write(to: url) }
        catch { try? FileManager.default.removeItem(at: directory); throw error }
        return url
    }

    private func mediaTarget(_ path: String, query: [URLQueryItem]) -> String {
        var target = URLComponents()
        target.percentEncodedPath = path
        target.queryItems = query.isEmpty ? nil : query
        return target.string ?? path
    }

    func load(_ attachment: HistoryAttachment, conversationID: String?, matching resource: FileResource? = nil) async throws -> Data {
        let uri: String = if let resource {
            "xopc-file:\(resource.id)"
        } else {
            try await resolvedURI(attachment, conversationID: conversationID)
        }
        if uri.hasPrefix("data:"), let marker = uri.range(of: ";base64,") {
            let payload = String(uri[marker.upperBound...])
            guard payload.count <= Self.byteLimit * 4 / 3 + 4,
                  let data = Data(base64Encoded: payload), !data.isEmpty,
                  data.count <= Self.byteLimit
            else { throw ChatAttachmentPreviewError.tooLarge }
            return data
        }
        guard let source = ChatImageSource.resolve(uri, conversationID: conversationID),
              let request = source.request(configuration: configuration)
        else { throw ChatAttachmentPreviewError.unavailable }
        let (bytes, response) = try await session.bytes(for: GatewayPairingService.shared.signedRequest(request),
                                                        delegate: ChatAttachmentRedirectBlocker())
        guard let response = response as? HTTPURLResponse, response.statusCode == 200 else {
            throw ChatAttachmentPreviewError.unavailable
        }
        if let resource, response.value(forHTTPHeaderField: "ETag") != resource.revision {
            throw GatewayClientError.http(statusCode: 409, message: nil)
        }
        guard response.expectedContentLength <= Self.byteLimit else {
            throw ChatAttachmentPreviewError.tooLarge
        }
        var data = Data()
        for try await byte in bytes {
            guard data.count < Self.byteLimit else { throw ChatAttachmentPreviewError.tooLarge }
            data.append(byte)
        }
        guard !data.isEmpty else { throw ChatAttachmentPreviewError.unavailable }
        return data
    }

    func resolveManagedFile(_ attachment: HistoryAttachment, conversationID: String?) async throws -> FileResource {
        let gateway = GatewayClient(configuration: configuration, session: session)
        if let id = attachment.managedFileID {
            return try await gateway.fetchFile(id: id)
        }
        guard let path = attachment.workspaceRelativePath, !path.isEmpty,
              let conversationID, !conversationID.isEmpty else { throw ChatAttachmentPreviewError.unavailable }
        let context: ChatAttachmentSpace = try await gateway.request(
            path: "/api/files/contexts/session/\(conversationID)"
        )
        let body = try JSONEncoder().encode(ChatAttachmentResolution(spaceId: context.space.id, path: path))
        let result: FileResourceEnvelope = try await gateway.request(path: "/api/files/resolve", method: "POST", body: body)
        return result.resource
    }

    private func resolvedURI(_ attachment: HistoryAttachment, conversationID: String?) async throws -> String {
        if let id = attachment.managedFileID {
            return "xopc-file:\(id)"
        }
        if let uri = attachment.uri, !uri.isEmpty {
            return uri
        }
        let file = try await resolveManagedFile(attachment, conversationID: conversationID)
        return "xopc-file:\(file.id)"
    }
}

private struct ChatManagedShareRequest: Encodable {
    let fileId: String?
    let path: String?
    let conversationId: String?
    let audience = "friend"

    init(attachment: HistoryAttachment, conversationID: String?) throws {
        conversationId = conversationID
        if let id = attachment.managedFileID {
            fileId = id
            path = nil
        } else if let relativePath = attachment.workspaceRelativePath, !relativePath.isEmpty,
                  conversationID != nil
        {
            fileId = nil
            path = relativePath
        } else {
            throw ChatAttachmentPreviewError.unavailable
        }
    }
}

struct ChatManagedShareEnvelope: Decodable {
    let ok: Bool
    let payload: Payload?

    struct Payload: Decodable { let share: Share }
    struct Share: Decodable {
        let id: String
        let shareUrl: String
        let reachability: String
        let reachabilityHint: String?

        var reachabilityText: String {
            let label: String = switch reachability {
            case "public": AppLocalization.resolve("公网可访问")
            case "lan": AppLocalization.resolve("仅同一局域网可访问")
            default: AppLocalization.resolve("目前仅本机可访问")
            }
            return reachabilityHint.map { "\(label)\n\($0)" } ?? label
        }
    }
}

struct ChatManagedShare: Identifiable {
    let id: String
    let url: URL
    let reachabilityText: String
}

struct ManagedFileShareSheet: View {
    let item: ChatManagedShare
    let onClose: () -> Void

    var body: some View {
        NavigationStack {
            Form {
                Section("分享链接") {
                    Text(item.url.absoluteString).textSelection(.enabled)
                    ShareLink(item: item.url) { Label("系统分享", systemImage: "square.and.arrow.up") }
                    Button("复制链接", systemImage: "doc.on.doc") { UIPasteboard.general.url = item.url }
                }
                Section("可访问范围") { Text(item.reachabilityText) }
            }
            .navigationTitle("文件分享")
            .toolbar { Button("关闭", action: onClose) }
        }
    }
}

private struct ChatAttachmentSpace: Decodable {
    let space: FileSpace
}

private struct ChatAttachmentResolution: Encodable {
    let spaceId: String
    let path: String
}

private enum ChatAttachmentPreviewError: LocalizedError {
    case unavailable, tooLarge, htmlTooLarge

    var errorDescription: String? {
        switch self {
        case .unavailable: AppLocalization.resolve("附件无法读取或已失效")
        case .tooLarge: AppLocalization.resolve("附件超过 16 MiB，无法在聊天中预览")
        case .htmlTooLarge: AppLocalization.resolve("HTML 文件超过 4 MiB，无法预览")
        }
    }
}

private final class ChatAttachmentRedirectBlocker: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(
        _: URLSession,
        task _: URLSessionTask,
        willPerformHTTPRedirection _: HTTPURLResponse,
        newRequest _: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

struct SafeHTMLAttachmentView: UIViewRepresentable {
    let html: String

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.isOpaque = false
        view.backgroundColor = .clear
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        guard context.coordinator.lastLoadedHTML != html else { return }
        context.coordinator.lastLoadedHTML = html
        let policy = "default-src 'none'; script-src 'none'; connect-src 'none'; img-src data:; " +
            "media-src data:; font-src data:; style-src 'unsafe-inline'; frame-src 'none'; " +
            "object-src 'none'; form-action 'none'; base-uri 'none'"
        let securityHead = "<meta charset='utf-8'>" +
            "<meta name='viewport' content='width=device-width,initial-scale=1'>" +
            "<meta http-equiv='Content-Security-Policy' content=\"\(policy)\">"
        let bodyWithoutDoctype = html.replacingOccurrences(
            of: #"^\s*<!doctype[^>]*>"#,
            with: "",
            options: [.regularExpression, .caseInsensitive]
        )
        let document: String
        if let headRange = bodyWithoutDoctype.range(of: #"<head(?:\s[^>]*)?>"#, options: [.regularExpression, .caseInsensitive]) {
            let beforeHead = String(bodyWithoutDoctype[..<headRange.lowerBound])
            let strippedPrefix = beforeHead.replacingOccurrences(
                of: #"<html(?:\s[^>]*)?>"#,
                with: "",
                options: [.regularExpression, .caseInsensitive]
            ).trimmingCharacters(in: .whitespacesAndNewlines)
            if strippedPrefix.isEmpty {
                var injected = bodyWithoutDoctype
                injected.insert(contentsOf: securityHead, at: headRange.upperBound)
                document = "<!doctype html>" + injected
            } else {
                document = "<!doctype html><html><head>\(securityHead)" +
                    "<style>body{margin:16px;overflow-wrap:anywhere}img,svg,video{max-width:100%;height:auto}</style>" +
                    "</head><body>\(bodyWithoutDoctype)</body></html>"
            }
        } else {
            document = "<!doctype html><html><head>\(securityHead)" +
                "<style>body{margin:16px;overflow-wrap:anywhere}img,svg,video{max-width:100%;height:auto}</style>" +
                "</head><body>\(bodyWithoutDoctype)</body></html>"
        }
        view.loadHTMLString(document, baseURL: nil)
    }

    static func dismantleUIView(_ view: WKWebView, coordinator _: Coordinator) {
        view.navigationDelegate = nil
        view.stopLoading()
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var lastLoadedHTML: String?

        func webView(
            _: WKWebView,
            decidePolicyFor action: WKNavigationAction,
            decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
        ) {
            decisionHandler(action.request.url?.scheme == "about" ? .allow : .cancel)
        }
    }
}
