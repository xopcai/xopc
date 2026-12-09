import AVKit
import SwiftUI
import UniformTypeIdentifiers

struct GeneratedVideoDrawer: View {
    @Environment(\.dismiss) private var dismiss
    let card: GeneratedMediaCard
    let conversationID: String
    let configuration: GatewayConfiguration
    @State private var streamURL: URL?
    @State private var export: FileShareItem?
    @State private var exporting = false
    @State private var exportFailed = false
    @State private var error: String?
    @State private var retry = 0

    var body: some View {
        MobilePreview(title: card.title, closeID: "video-player-close", onClose: { dismiss() }) {
            Button("分享媒体", systemImage: "square.and.arrow.up") { exportVideo() }
                .disabled(exporting)
        } content: {
            if let error {
                Text(verbatim: error).foregroundStyle(.secondary)
                Button("重试") { retry += 1 }
                Spacer()
            } else if let streamURL {
                PreviewVideo(url: streamURL, autoplay: true) {
                    error = AppLocalization.resolve("无法播放视频")
                }
                .accessibilityIdentifier("generated-video-player-\(card.id)")
            } else {
                ProgressView("正在加载媒体").frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .accessibilityIdentifier("video-player-drawer")
        .task(id: retry) { await load() }
        .onDisappear {
            GatewayClient.cleanupTemporaryPlaybackURL(streamURL)
            streamURL = nil
        }
        .sheet(item: $export) { item in
            FileShareSheet(url: item.url).onDisappear {
                try? FileManager.default.removeItem(at: item.url.deletingLastPathComponent())
            }
        }
        .alert("无法导出视频", isPresented: $exportFailed) { Button("关闭", role: .cancel) {} }
    }

    private func load() async {
        error = nil
        GatewayClient.cleanupTemporaryPlaybackURL(streamURL)
        streamURL = nil
        do {
            let url = try await GatewayClient(configuration: configuration).mediaPlaybackURL(path: card.artifactPath(conversationID))
            guard !Task.isCancelled else {
                GatewayClient.cleanupTemporaryPlaybackURL(url)
                return
            }
            streamURL = url
            try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
        } catch {
            if !Task.isCancelled {
                self.error = error.localizedDescription
            }
        }
    }

    private func exportVideo() {
        exporting = true
        Task {
            defer { exporting = false }
            do {
                let url = try await GatewayClient(configuration: configuration).downloadGeneratedMedia(card, conversationID: conversationID)
                export = FileShareItem(url: url)
            } catch {
                exportFailed = true
            }
        }
    }
}

extension GatewayClient {
    static func cleanupTemporaryPlaybackURL(_ url: URL?) {
        guard let url, url.isFileURL else { return }
        let directory = url.deletingLastPathComponent()
        let tempRoot = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().path
        let dirPath = directory.resolvingSymlinksInPath().path
        guard dirPath.hasPrefix(tempRoot),
              directory.lastPathComponent.hasPrefix("xopc-generation-")
        else { return }
        try? FileManager.default.removeItem(at: directory)
    }

    func mediaPlaybackURL(path: String) async throws -> URL {
        struct Input: Encodable { let path: String }
        struct Ticket: Decodable { let path: String }
        let ticket: Ticket = try await request(path: "/api/media/playback-ticket", method: "POST",
                                               body: encoder.encode(Input(path: path)))
        let prefix = path + (path.contains("?") ? "&" : "?") + "playbackTicket="
        guard ticket.path.hasPrefix(prefix) else { throw GatewayClientError.invalidResponse }
        let value = String(ticket.path.dropFirst(prefix.count))
        guard value.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else {
            throw GatewayClientError.invalidResponse
        }
        return try mediaURL(target: ticket.path)
    }

    func downloadGeneratedMedia(_ card: GeneratedMediaCard, conversationID: String) async throws -> URL {
        try await downloadGeneratedMedia(path: card.artifactPath(conversationID),
                                         fileName: card.kind == .music ? "music.mp3" : "video.mp4")
    }

    func downloadGeneratedMedia(path: String, fileName: String?) async throws -> URL {
        var request = try URLRequest(url: mediaURL(target: path))
        request.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        let (temporaryURL, response) = try await session.download(for: GatewayPairingService.shared.signedRequest(request))
        defer { try? FileManager.default.removeItem(at: temporaryURL) }
        guard let http = response as? HTTPURLResponse else { throw GatewayClientError.invalidResponse }
        guard (200 ..< 300).contains(http.statusCode) else {
            throw GatewayClientError.http(statusCode: http.statusCode, message: nil)
        }
        try Task.checkCancellation()
        let directory = FileManager.default.temporaryDirectory.appending(path: "xopc-generation-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let ext = http.mimeType.flatMap { UTType(mimeType: $0)?.preferredFilenameExtension }
        let name = fileName.map { URL(fileURLWithPath: $0).lastPathComponent }
        let safeName = name.flatMap { ["", ".", "..", "/"].contains($0) ? nil : $0 }
        let destination = directory.appending(path: safeName ?? ext.map { "media.\($0)" } ?? "media")
        do { try FileManager.default.moveItem(at: temporaryURL, to: destination) }
        catch { try? FileManager.default.removeItem(at: directory); throw error }
        return destination
    }

    private func mediaURL(target: String) throws -> URL {
        guard target.hasPrefix("/api/"), !target.contains("\\"), let suffix = URLComponents(string: target),
              suffix.fragment == nil, !suffix.path.split(separator: "/").contains(where: { $0 == "." || $0 == ".." }),
              var url = URLComponents(url: configuration.baseURL, resolvingAgainstBaseURL: false)
        else { throw GatewayClientError.invalidURL }
        let base = url.percentEncodedPath
        let prefix = base.hasSuffix("/") ? String(base.dropLast()) : base
        url.percentEncodedPath = prefix + suffix.percentEncodedPath
        url.percentEncodedQuery = suffix.percentEncodedQuery
        guard let result = url.url else { throw GatewayClientError.invalidURL }
        return result
    }
}
