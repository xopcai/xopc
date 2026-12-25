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

struct ChatImageStackView: View {
    let items: [ChatImageGalleryItem]
    let availableWidth: CGFloat
    var compact: Bool = false
    let configuration: GatewayConfiguration
    let conversationID: String?

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.locale) private var locale
    @State private var activeIndex = 0
    @State private var dragOffsetX: CGFloat = 0
    @State private var showsPreview = false

    private var count: Int { items.count }

    private var safeActiveIndex: Int {
        ChatImageStackLayout.wrappedIndex(activeIndex, count: count)
    }

    private var visibleEntries: [(offset: Int, itemIndex: Int, item: ChatImageGalleryItem)] {
        let indices = ChatImageStackLayout.visibleIndices(activeIndex: safeActiveIndex, count: count)
        return indices.enumerated().map { offset, itemIndex in
            (offset: offset, itemIndex: itemIndex, item: items[itemIndex])
        }
    }

    private func step(_ direction: Int) {
        guard count > 1 else { return }
        MobileHaptics.selection()
        MobileMotion.performSpring(reduceMotion: reduceMotion) {
            activeIndex = ChatImageStackLayout.wrappedIndex(safeActiveIndex + direction, count: count)
            dragOffsetX = 0
        }
    }

    var body: some View {
        if count > 0 {
            let size = ChatImageStackLayout.cardSize(availableWidth: availableWidth, compact: compact)
            let cornerRadius = mobileTheme.corner(16)
            let leadingPad: CGFloat = compact ? 10 : 12
            let trailingPad: CGFloat = compact ? 34 : 40
            let countLabel = String(format: AppLocalization.string("%lld 张图片", locale: locale), locale: locale, Int64(count))

            VStack(alignment: .leading, spacing: 6) {
                ZStack {
                    ZStack {
                        ForEach(visibleEntries.reversed(), id: \.itemIndex) { entry in
                            let layer = ChatImageStackLayout.layer(at: entry.offset, compact: compact)
                            let isActive = entry.offset == 0
                            let liveDragX: CGFloat = isActive ? dragOffsetX : 0
                            let liveRotation: Double = isActive ? Double(dragOffsetX / 26) : 0

                            ChatImageStackCardTile(
                                item: entry.item,
                                size: size,
                                cornerRadius: cornerRadius,
                                isActive: isActive,
                                configuration: configuration,
                                conversationID: conversationID,
                                onTap: {
                                    if isActive {
                                        showsPreview = true
                                    } else {
                                        step(1)
                                    }
                                }
                            )
                            .scaleEffect(layer.scale)
                            .rotationEffect(
                                .degrees(layer.rotationDegrees + liveRotation),
                                anchor: UnitPoint(x: 0.5, y: 0.8)
                            )
                            .offset(x: layer.offsetX + liveDragX, y: layer.offsetY)
                            .opacity(layer.opacity)
                            .zIndex(layer.zIndex)
                            .simultaneousGesture(
                                DragGesture(minimumDistance: 16)
                                    .onChanged { value in
                                        guard isActive, count > 1 else { return }
                                        if abs(value.translation.width) > abs(value.translation.height) {
                                            dragOffsetX = value.translation.width
                                        }
                                    }
                                    .onEnded { value in
                                        guard isActive, count > 1 else { return }
                                        let width = value.translation.width
                                        let predicted = value.predictedEndTranslation.width
                                        if width < -48 || predicted < -110 {
                                            step(1)
                                        } else if width > 48 || predicted > 110 {
                                            step(-1)
                                        } else {
                                            MobileMotion.performSpring(reduceMotion: reduceMotion) {
                                                dragOffsetX = 0
                                            }
                                        }
                                    }
                            )
                        }
                    }
                    .frame(width: size.width, height: size.height)
                    .padding(.leading, leadingPad)
                    .padding(.trailing, trailingPad)
                    .padding(.top, 4)
                    .padding(.bottom, 14)

                    if count > 1 {
                        HStack {
                            Button {
                                step(-1)
                            } label: {
                                Image(systemName: "chevron.left")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(mobileTheme.foreground)
                                    .frame(width: 30, height: 30)
                                    .background(mobileTheme.panel, in: Circle())
                            }
                            .buttonStyle(.plain)
                            .opacity(safeActiveIndex > 0 ? 1 : 0.72)
                            .accessibilityLabel(AppLocalization.string("上一张", locale: locale))

                            Spacer(minLength: 0)

                            Button {
                                step(1)
                            } label: {
                                Image(systemName: "chevron.right")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(mobileTheme.foreground)
                                    .frame(width: 30, height: 30)
                                    .background(mobileTheme.panel, in: Circle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(AppLocalization.string("下一张", locale: locale))
                        }
                        .frame(width: size.width + leadingPad + trailingPad)
                    }
                }

                HStack(spacing: 5) {
                    Image(systemName: "photo.on.rectangle.angled")
                        .font(.caption2)
                    Text(countLabel)
                        .font(.caption)
                    if count > 1 {
                        Text("· \(safeActiveIndex + 1)/\(count)")
                            .font(.caption.monospacedDigit())
                            .opacity(0.75)
                    }
                }
                .foregroundStyle(mobileTheme.secondary)
                .padding(.leading, leadingPad)
            }
            .accessibilityIdentifier("chat-image-grid")
            .fullScreenCover(isPresented: $showsPreview) {
                ChatImageGalleryView(
                    items: items,
                    initialSource: items[safeActiveIndex].source,
                    configuration: configuration,
                    conversationID: conversationID
                )
            }
        }
    }
}

private struct ChatImageStackCardTile: View {
    let item: ChatImageGalleryItem
    let size: CGSize
    let cornerRadius: CGFloat
    let isActive: Bool
    let configuration: GatewayConfiguration
    let conversationID: String?
    let onTap: () -> Void

    @Environment(\.displayScale) private var displayScale
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @State private var image: UIImage?
    @State private var isLoading = true

    private var maxPixel: Int {
        let scale = displayScale.isFinite && displayScale > 0 ? displayScale : 2
        return min(1024, max(320, Int((max(size.width, size.height) * scale).rounded())))
    }

    private var previewAccessibilityLabel: String {
        guard !item.title.isEmpty else { return AppLocalization.string("预览图片", locale: locale) }
        return String(format: AppLocalization.string("预览图片：%@", locale: locale), locale: locale, item.title)
    }

    var body: some View {
        let outerShape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let frameShape = RoundedRectangle(cornerRadius: max(0, cornerRadius - 1), style: .continuous)
        let innerShape = RoundedRectangle(cornerRadius: max(0, cornerRadius - 3), style: .continuous)
        Button(action: onTap) {
            ZStack {
                mobileTheme.grouped
                if let image {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                        .frame(width: max(1, size.width - 6), height: max(1, size.height - 6), alignment: .top)
                        .clipped()
                } else if isLoading {
                    mobileTheme.grouped
                        .mobileShimmer(active: true)
                } else {
                    Image(systemName: "photo")
                        .foregroundStyle(mobileTheme.secondary)
                }
            }
            .frame(width: max(1, size.width - 6), height: max(1, size.height - 6))
            .clipShape(innerShape)
            .padding(2)
            .background(mobileTheme.panel, in: frameShape)
            .padding(1)
            .background(mobileTheme.border.opacity(0.6), in: outerShape)
        }
        .buttonStyle(.plain)
        .accessibilityHidden(!isActive)
        .accessibilityLabel(previewAccessibilityLabel)
        .accessibilityIdentifier(isActive ? "markdown-image-preview" : "chat-image-stack-back")
        .task(id: "\(item.source)|\(conversationID ?? "")|\(maxPixel)") {
            isLoading = true
            let loaded = await MarkdownImageView.loadThumbnail(
                source: item.source,
                configuration: configuration,
                conversationID: conversationID,
                maxPixel: maxPixel
            )
            guard !Task.isCancelled else { return }
            image = loaded
            isLoading = false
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
