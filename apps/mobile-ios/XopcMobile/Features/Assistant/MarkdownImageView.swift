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

    @MainActor private static let aspectRatios: NSCache<AspectRatioCacheKey, NSNumber> = {
        let cache = NSCache<AspectRatioCacheKey, NSNumber>()
        cache.countLimit = 512
        return cache
    }()

    @MainActor
    static func clearThumbnailCache() {
        thumbnails.removeAllObjects()
        aspectRatios.removeAllObjects()
    }

    @MainActor
    static func cachedThumbnail(
        source: String,
        configuration: GatewayConfiguration,
        conversationID: String?,
        maxPixel: Int
    ) -> UIImage? {
        let identity = RequestIdentity(source: source, configuration: configuration, conversationID: conversationID, maxPixel: maxPixel)
        return thumbnails.object(forKey: ThumbnailCacheKey(identity))
    }

    @MainActor
    static func cachedAspectRatio(
        source: String,
        configuration: GatewayConfiguration,
        conversationID: String?
    ) -> CGFloat? {
        let identity = AspectRatioIdentity(source: source, configuration: configuration, conversationID: conversationID)
        guard let value = aspectRatios.object(forKey: AspectRatioCacheKey(identity))?.doubleValue,
              value.isFinite, value > 0
        else { return nil }
        return CGFloat(value)
    }

    @MainActor
    private static func recordAspectRatio(
        _ image: UIImage,
        source: String,
        configuration: GatewayConfiguration,
        conversationID: String?
    ) {
        guard image.size.width > 0, image.size.height > 0 else { return }
        let ratio = image.size.width / image.size.height
        guard ratio.isFinite, ratio > 0 else { return }
        let identity = AspectRatioIdentity(source: source, configuration: configuration, conversationID: conversationID)
        aspectRatios.setObject(NSNumber(value: Double(ratio)), forKey: AspectRatioCacheKey(identity))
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

    private var cachedImage: UIImage? {
        Self.cachedThumbnail(
            source: source,
            configuration: configuration,
            conversationID: conversationID,
            maxPixel: requestIdentity.maxPixel
        )
    }

    private var placeholderHeight: CGFloat {
        if let safeTileSize {
            return safeTileSize
        }
        if compact {
            return 108
        }
        if let ratio = Self.cachedAspectRatio(source: source, configuration: configuration, conversationID: conversationID) {
            return min(280, max(120, 320 / ratio))
        }
        return 180
    }

    var body: some View {
        let displayedImage = image ?? cachedImage
        Group {
            if let displayedImage {
                Button {
                    showsPreview = true
                } label: {
                    Image(uiImage: displayedImage)
                        .resizable()
                        .aspectRatio(contentMode: safeTileSize == nil ? .fit : .fill)
                        .frame(width: safeTileSize ?? (compact ? 108 : nil), height: safeTileSize ?? (compact ? 108 : nil))
                        .frame(maxWidth: safeTileSize ?? (compact ? 108 : min(320, displayedImage.size.width)), maxHeight: safeTileSize ?? (compact ? 108 : min(280, displayedImage.size.height)))
                        .clipShape(.rect(cornerRadius: 10))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(previewAccessibilityLabel)
                .accessibilityIdentifier("markdown-image-preview")
            } else if isLoading {
                RoundedRectangle(cornerRadius: 10)
                    .fill(.quaternary)
                    .frame(maxWidth: safeTileSize ?? (compact ? 108 : 320))
                    .frame(height: placeholderHeight)
                    .accessibilityLabel("正在加载图片…")
            } else if failed {
                HStack {
                    Label("图片无法显示", systemImage: "photo.badge.exclamationmark")
                    Button("重试") { Task { await load() } }
                }
                .font(.caption)
                .foregroundStyle(.secondary)
                .frame(width: safeTileSize ?? (compact ? 108 : nil), height: placeholderHeight)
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
    static func loadThumbnail(
        source: String,
        configuration: GatewayConfiguration,
        conversationID: String?,
        maxPixel: Int
    ) async -> UIImage? {
        guard let reference = ChatImageSource.resolve(source, conversationID: conversationID) else {
            return nil
        }
        let identity = RequestIdentity(source: source, configuration: configuration, conversationID: conversationID, maxPixel: maxPixel)
        let cacheKey = ThumbnailCacheKey(identity)
        if let cached = thumbnails.object(forKey: cacheKey) {
            recordAspectRatio(cached, source: source, configuration: configuration, conversationID: conversationID)
            return cached
        }
        do {
            let data = try await ChatImageLoader(configuration: configuration).load(reference)
            try Task.checkCancellation()
            guard let thumbnail = await makeThumbnail(data, maxPixel: maxPixel) else {
                return nil
            }
            try Task.checkCancellation()
            let rendered = UIImage(cgImage: thumbnail)
            thumbnails.setObject(rendered, forKey: cacheKey, cost: thumbnail.bytesPerRow * thumbnail.height)
            recordAspectRatio(rendered, source: source, configuration: configuration, conversationID: conversationID)
            return rendered
        } catch {
            return nil
        }
    }

    @MainActor
    private func load() async {
        if let cached = cachedImage {
            image = cached
            failed = false
            isLoading = false
            return
        }
        image = nil
        failed = false
        isLoading = true
        defer { isLoading = false }
        let loaded = await Self.loadThumbnail(
            source: source,
            configuration: configuration,
            conversationID: conversationID,
            maxPixel: requestIdentity.maxPixel
        )
        guard !Task.isCancelled else { return }
        if let loaded {
            image = loaded
        } else {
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

struct ChatPhotoGalleryView: View {
    let images: [HistoryAttachment]
    let availableWidth: CGFloat
    let fillWidth: Bool
    let topCornerRadius: CGFloat
    let bottomCornerRadius: CGFloat
    var compact: Bool = false
    let configuration: GatewayConfiguration
    let conversationID: String?

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    private var clipShape: UnevenRoundedRectangle {
        UnevenRoundedRectangle(
            topLeadingRadius: topCornerRadius,
            bottomLeadingRadius: bottomCornerRadius,
            bottomTrailingRadius: bottomCornerRadius,
            topTrailingRadius: topCornerRadius,
            style: .continuous
        )
    }

    var body: some View {
        if images.count == 1, let first = images.first {
            if let source = first.imageSource {
                ChatPhotoSingleTile(
                    alt: first.name ?? AppLocalization.string("图片", locale: locale),
                    source: source,
                    availableWidth: availableWidth,
                    fillWidth: fillWidth,
                    gallery: images,
                    configuration: configuration,
                    conversationID: conversationID
                )
                .clipShape(clipShape)
            } else {
                ChatAttachmentPreview(attachment: first, configuration: configuration, conversationID: conversationID)
            }
        } else if images.count > 1 {
            let fallbackTitle = AppLocalization.string("图片", locale: locale)
            let galleryItems = images.compactMap { file in
                file.imageSource.map { ChatImageGalleryItem(title: file.name ?? fallbackTitle, source: $0, attachment: file) }
            }
            if galleryItems.count > 1 {
                ChatImageStackView(
                    items: galleryItems,
                    availableWidth: availableWidth,
                    compact: compact,
                    configuration: configuration,
                    conversationID: conversationID
                )
            } else if let only = galleryItems.first {
                ChatPhotoSingleTile(
                    alt: only.title,
                    source: only.source,
                    availableWidth: availableWidth,
                    fillWidth: fillWidth,
                    gallery: images,
                    configuration: configuration,
                    conversationID: conversationID
                )
                .clipShape(clipShape)
            }
        }
    }
}

private struct ChatPhotoSingleTile: View {
    let alt: String
    let source: String
    let availableWidth: CGFloat
    let fillWidth: Bool
    let gallery: [HistoryAttachment]
    let configuration: GatewayConfiguration
    let conversationID: String?

    @Environment(\.displayScale) private var displayScale
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @State private var image: UIImage?
    @State private var isLoading = true
    @State private var failed = false
    @State private var showsPreview = false
    @State private var retryCount = 0

    private var cachedImage: UIImage? {
        MarkdownImageView.cachedThumbnail(
            source: source,
            configuration: configuration,
            conversationID: conversationID,
            maxPixel: maxPixel
        )
    }

    private func naturalAspectRatio(for displayedImage: UIImage?) -> CGFloat? {
        if let img = displayedImage, img.size.height > 0 {
            return img.size.width / img.size.height
        }
        return MarkdownImageView.cachedAspectRatio(
            source: source,
            configuration: configuration,
            conversationID: conversationID
        )
    }

    private var maxPixel: Int {
        let scale = displayScale.isFinite && displayScale > 0 ? displayScale : 2
        return min(1600, max(960, Int((480 * scale).rounded())))
    }

    var body: some View {
        let displayedImage = image ?? cachedImage
        let ratio = naturalAspectRatio(for: displayedImage)
        let size = ChatImageLayout.singleImageSize(availableWidth: availableWidth, naturalRatio: ratio, fillWidth: fillWidth)
        let cropAlignment: Alignment = ChatImageLayout.prefersTopCrop(naturalRatio: ratio) ? .top : .center
        Group {
            if let displayedImage {
                Button { showsPreview = true } label: {
                    Image(uiImage: displayedImage)
                        .resizable()
                        .scaledToFill()
                        .frame(width: size.width, height: size.height, alignment: cropAlignment)
                        .clipped()
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(previewAccessibilityLabel)
                .accessibilityIdentifier("markdown-image-preview")
            } else if isLoading {
                Rectangle()
                    .fill(mobileTheme.grouped)
                    .frame(width: size.width, height: size.height)
                    .overlay { ProgressView() }
                    .accessibilityLabel("正在加载图片…")
            } else {
                VStack(spacing: 6) {
                    Image(systemName: "photo.badge.exclamationmark")
                        .foregroundStyle(mobileTheme.secondary)
                    Text(alt)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(2)
                    Button("重试") { retryCount += 1 }
                        .font(.caption.weight(.medium))
                }
                .padding(12)
                .frame(width: size.width, height: size.height)
                .background(mobileTheme.grouped)
            }
        }
        .task(id: "\(source)|\(conversationID ?? "")|\(maxPixel)|\(retryCount)") {
            if let cached = cachedImage {
                image = cached
                failed = false
                isLoading = false
                return
            }
            image = nil
            isLoading = true
            failed = false
            let loaded = await MarkdownImageView.loadThumbnail(
                source: source,
                configuration: configuration,
                conversationID: conversationID,
                maxPixel: maxPixel
            )
            guard !Task.isCancelled else { return }
            image = loaded
            failed = loaded == nil
            isLoading = false
        }
        .fullScreenCover(isPresented: $showsPreview) {
            ChatImageGalleryView(
                items: gallery.compactMap { file in
                    file.imageSource.map { ChatImageGalleryItem(title: file.name ?? "图片", source: $0, attachment: file) }
                },
                initialSource: source,
                configuration: configuration,
                conversationID: conversationID
            )
        }
    }

    private var previewAccessibilityLabel: String {
        guard !alt.isEmpty else { return AppLocalization.string("预览图片", locale: locale) }
        return String(format: AppLocalization.string("预览图片：%@", locale: locale), locale: locale, alt)
    }
}

private struct RequestIdentity: Hashable {
    let source: String
    let configuration: GatewayConfiguration
    let conversationID: String?
    let maxPixel: Int
}

private struct AspectRatioIdentity: Hashable {
    let source: String
    let configuration: GatewayConfiguration
    let conversationID: String?
}

private final class AspectRatioCacheKey: NSObject {
    let identity: AspectRatioIdentity
    init(_ identity: AspectRatioIdentity) {
        self.identity = identity
    }

    override var hash: Int {
        identity.hashValue
    }

    override func isEqual(_ object: Any?) -> Bool {
        (object as? AspectRatioCacheKey)?.identity == identity
    }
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
