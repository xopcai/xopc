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
            return rendered
        } catch {
            return nil
        }
    }

    @MainActor
    private func load() async {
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
            let visible = Array(images.prefix(ChatImageLayout.maxVisible))
            let overflow = ChatImageLayout.overflowCount(for: images.count)
            let gap = ChatImageLayout.collageGap
            Group {
                switch ChatImageLayout.collagePlan(imageCount: images.count, availableWidth: availableWidth, gap: gap) {
                case let .asymmetricThree(totalHeight, leftWidth, rightWidth, rightTileHeight):
                    HStack(spacing: gap) {
                        collageCell(visible[0], width: leftWidth, height: totalHeight, overflow: 0)
                        VStack(spacing: gap) {
                            collageCell(visible[1], width: rightWidth, height: rightTileHeight, overflow: 0)
                            collageCell(visible[2], width: rightWidth, height: rightTileHeight, overflow: 0)
                        }
                    }
                case let .rows(rows):
                    VStack(spacing: gap) {
                        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                            HStack(spacing: gap) {
                                ForEach(0 ..< row.count, id: \.self) { offset in
                                    let index = row.startIndex + offset
                                    let badge = (index == visible.count - 1 && overflow > 0) ? overflow : 0
                                    collageCell(visible[index], width: row.tileWidth, height: row.tileHeight, overflow: badge)
                                }
                            }
                        }
                    }
                }
            }
            .clipShape(clipShape)
            .accessibilityIdentifier("chat-image-grid")
        }
    }

    @ViewBuilder
    private func collageCell(_ attachment: HistoryAttachment, width: CGFloat, height: CGFloat, overflow: Int) -> some View {
        if let source = attachment.imageSource {
            ChatPhotoCollageTile(
                alt: attachment.name ?? AppLocalization.string("图片", locale: locale),
                source: source,
                width: width,
                height: height,
                overflowCount: overflow,
                gallery: images,
                configuration: configuration,
                conversationID: conversationID
            )
        } else {
            ChatAttachmentPreview(attachment: attachment, configuration: configuration, conversationID: conversationID)
                .frame(width: width, height: height)
                .background(mobileTheme.grouped)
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

    private var renderedSize: CGSize {
        let ratio = image.flatMap { img -> CGFloat? in
            guard img.size.height > 0 else { return nil }
            return img.size.width / img.size.height
        }
        return ChatImageLayout.singleImageSize(availableWidth: availableWidth, naturalRatio: ratio, fillWidth: fillWidth)
    }

    private var maxPixel: Int {
        let scale = displayScale.isFinite && displayScale > 0 ? displayScale : 2
        return min(1600, max(960, Int((480 * scale).rounded())))
    }

    var body: some View {
        let size = renderedSize
        Group {
            if let image {
                Button { showsPreview = true } label: {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                        .frame(width: size.width, height: size.height)
                        .clipped()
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

private struct ChatPhotoCollageTile: View {
    let alt: String
    let source: String
    let width: CGFloat
    let height: CGFloat
    let overflowCount: Int
    let gallery: [HistoryAttachment]
    let configuration: GatewayConfiguration
    let conversationID: String?

    @Environment(\.displayScale) private var displayScale
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @State private var image: UIImage?
    @State private var isLoading = true
    @State private var showsPreview = false

    private var maxPixel: Int {
        let scale = displayScale.isFinite && displayScale > 0 ? displayScale : 2
        let extent = max(width, height)
        return min(1024, max(256, Int((extent * scale).rounded())))
    }

    var body: some View {
        Button { showsPreview = true } label: {
            ZStack {
                mobileTheme.grouped
                if let image {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                        .frame(width: width, height: height)
                        .clipped()
                } else if isLoading {
                    ProgressView()
                } else {
                    Image(systemName: "photo")
                        .foregroundStyle(mobileTheme.secondary)
                }
                if overflowCount > 0 {
                    mobileTheme.scrim
                    Text("+\(overflowCount)")
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(.white)
                }
            }
            .frame(width: width, height: height)
            .clipped()
        }
        .buttonStyle(.plain)
        .accessibilityLabel(previewAccessibilityLabel)
        .accessibilityIdentifier("markdown-image-preview")
        .task(id: "\(source)|\(conversationID ?? "")|\(maxPixel)") {
            isLoading = true
            let loaded = await MarkdownImageView.loadThumbnail(
                source: source,
                configuration: configuration,
                conversationID: conversationID,
                maxPixel: maxPixel
            )
            guard !Task.isCancelled else { return }
            image = loaded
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
