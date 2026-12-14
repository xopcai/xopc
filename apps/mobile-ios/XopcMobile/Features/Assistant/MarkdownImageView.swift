import ImageIO
import SwiftUI

struct MarkdownImageView: View {
    let alt: String
    let source: String
    let configuration: GatewayConfiguration
    let conversationID: String?
    var compact = false
    var tileSize: CGFloat?
    var gallery: [HistoryAttachment] = []

    @Environment(\.displayScale) private var displayScale
    @Environment(\.locale) private var locale
    @State private var image: UIImage?
    @State private var isLoading = true
    @State private var failed = false
    @State private var showsPreview = false
    @MainActor private static let thumbnails: NSCache<ThumbnailCacheKey, UIImage> = {
        let cache = NSCache<ThumbnailCacheKey, UIImage>()
        cache.totalCostLimit = 16 * 1024 * 1024
        cache.countLimit = 64
        return cache
    }()

    @MainActor
    static func clearThumbnailCache() {
        thumbnails.removeAllObjects()
    }

    private var safeTileSize: CGFloat? {
        guard let tileSize, tileSize.isFinite, tileSize > 0 else { return nil }
        return tileSize
    }

    private var requestIdentity: RequestIdentity {
        let baseSize = safeTileSize ?? (compact ? 108 : 320)
        let scale = displayScale.isFinite && displayScale > 0 ? displayScale : 1
        let rawPixels = baseSize * scale
        let maxPixel = rawPixels.isFinite ? max(1, min(4096, Int(rawPixels.rounded()))) : 320
        return RequestIdentity(source: source, configuration: configuration, conversationID: conversationID, maxPixel: maxPixel)
    }

    var body: some View {
        Group {
            if let image {
                Button {
                    showsPreview = true
                } label: {
                    Image(uiImage: image)
                        .resizable()
                        .aspectRatio(contentMode: safeTileSize == nil ? .fit : .fill)
                        .frame(width: safeTileSize ?? (compact ? 108 : nil), height: safeTileSize ?? (compact ? 108 : nil))
                        .frame(maxWidth: safeTileSize ?? (compact ? 108 : min(320, image.size.width)), maxHeight: safeTileSize ?? (compact ? 108 : min(280, image.size.height)))
                        .clipShape(.rect(cornerRadius: 10))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(previewAccessibilityLabel)
                .accessibilityIdentifier("markdown-image-preview")
            } else if isLoading {
                RoundedRectangle(cornerRadius: 10)
                    .fill(.quaternary)
                    .frame(maxWidth: safeTileSize ?? (compact ? 108 : 320))
                    .frame(height: safeTileSize ?? (compact ? 108 : 180))
                    .accessibilityLabel("正在加载图片…")
            } else if failed {
                HStack {
                    Label("图片无法显示", systemImage: "photo.badge.exclamationmark")
                    Button("重试") { Task { await load() } }
                }
                .font(.caption)
                .foregroundStyle(.secondary)
                .frame(width: safeTileSize ?? (compact ? 108 : nil), height: safeTileSize ?? (compact ? 108 : 180))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: requestIdentity) { await load() }
        .fullScreenCover(isPresented: $showsPreview) {
            ChatImageGalleryView(
                items: gallery.isEmpty
                    ? [ChatImageGalleryItem(title: alt, source: source)]
                    : gallery.compactMap { file in
                        file.imageSource.map {
                            ChatImageGalleryItem(title: file.name ?? "图片", source: $0, attachment: file)
                        }
                    },
                initialSource: source,
                configuration: configuration,
                conversationID: conversationID
            )
        }
    }

    private var previewAccessibilityLabel: String {
        guard !alt.isEmpty else { return AppLocalization.string("预览图片", locale: locale) }
        return String(
            format: AppLocalization.string("预览图片：%@", locale: locale),
            locale: locale,
            alt
        )
    }

    @MainActor
    private func load() async {
        image = nil
        failed = false
        isLoading = true
        defer { isLoading = false }
        guard let reference = ChatImageSource.resolve(source, conversationID: conversationID) else {
            failed = true
            return
        }
        let cacheKey = ThumbnailCacheKey(requestIdentity)
        if let cached = Self.thumbnails.object(forKey: cacheKey) {
            image = cached; return
        }
        do {
            let data = try await ChatImageLoader(configuration: configuration).load(reference)
            try Task.checkCancellation()
            let maxPixel = requestIdentity.maxPixel
            guard let thumbnail = await Self.makeThumbnail(data, maxPixel: maxPixel) else {
                failed = true
                return
            }
            try Task.checkCancellation()
            image = UIImage(cgImage: thumbnail)
            if let image {
                Self.thumbnails.setObject(image, forKey: cacheKey, cost: thumbnail.bytesPerRow * thumbnail.height)
            }
        } catch is CancellationError {
        } catch {
            failed = true
        }
    }

    private static func makeThumbnail(_ data: Data, maxPixel: Int) async -> CGImage? {
        await Task.detached(priority: .utility) {
            guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else {
                return nil
            }
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: maxPixel
            ]
            return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        }.value
    }
}

private struct RequestIdentity: Hashable {
    let source: String
    let configuration: GatewayConfiguration
    let conversationID: String?
    let maxPixel: Int
}

private final class ThumbnailCacheKey: NSObject {
    let identity: RequestIdentity
    init(_ identity: RequestIdentity) {
        self.identity = identity
    }

    override var hash: Int {
        identity.hashValue
    }

    override func isEqual(_ object: Any?) -> Bool {
        (object as? ThumbnailCacheKey)?.identity == identity
    }
}
