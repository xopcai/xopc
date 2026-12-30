// swiftlint:disable file_length
import ImageIO
import Photos
import SwiftUI

struct ChatImageGalleryItem: Identifiable {
    let title: String
    let source: String
    var attachment: HistoryAttachment?
    var id: String {
        source
    }
}

struct ChatImageGalleryView: View {
    let items: [ChatImageGalleryItem]
    let configuration: GatewayConfiguration
    let conversationID: String?

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dismiss) private var dismiss
    @State private var scrollIndex: Int?
    @State private var zoom: CGFloat = 1
    @State private var activeImage: UIImage?
    @State private var activeRawData: Data?
    @State private var exportItem: FileShareItem?
    @State private var savedToPhotos = false
    @State private var dismissDragY: CGFloat = 0
    @State private var verticalDismissLocked = false
    @State private var horizontalSwipeRejected = false
    @GestureState private var isDismissDragging = false

    private var index: Int {
        scrollIndex ?? 0
    }

    private var activeTitle: String {
        items.indices.contains(index) ? items[index].title : AppLocalization.resolve("图片")
    }

    private var isActiveImageUserInbound: Bool {
        guard items.indices.contains(index) else { return false }
        let src = items[index].source.lowercased()
        return src.contains("media://inbound") || src.contains("media%3a%2f%2finbound")
    }

    init(items: [ChatImageGalleryItem], initialSource: String, configuration: GatewayConfiguration, conversationID: String?) {
        self.items = items
        self.configuration = configuration
        self.conversationID = conversationID
        _scrollIndex = State(initialValue: items.firstIndex(where: { $0.source == initialSource }) ?? 0)
    }

    var body: some View {
        NavigationStack {
            ZStack(alignment: .bottom) {
                galleryPager
                    .offset(y: dismissDragY)
                    .scaleEffect(dismissScale)
                    .simultaneousGesture(verticalDismissGesture)
                if items.count > 1, zoom <= 1.01, dismissDragY == 0 {
                    ChatGalleryThumbnailStrip(
                        items: items,
                        selectedIndex: index,
                        configuration: configuration,
                        conversationID: conversationID
                    ) { target in
                        zoom = 1
                        MobileMotion.perform(MobileMotion.pagerDuration, reduceMotion: reduceMotion) {
                            scrollIndex = target
                        }
                    }
                    .padding(.bottom, 10)
                    .transition(.opacity)
                }
            }
            .onChange(of: scrollIndex) { _, _ in
                zoom = 1
                savedToPhotos = false
            }
            .onChange(of: isDismissDragging) { _, dragging in
                if !dragging {
                    verticalDismissLocked = false
                    horizontalSwipeRejected = false
                    if dismissDragY > 0 {
                        MobileMotion.performSpring(MobileMotion.composerSpring(reduceMotion: reduceMotion)) {
                            dismissDragY = 0
                        }
                    }
                }
            }
            .navigationTitle("图片")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { galleryToolbar }
            .overlay(alignment: .topLeading) {
                if activeImage != nil, !isActiveImageUserInbound {
                    AigcBadgePill(variant: .media, overlayDark: true)
                        .padding(.leading, 14)
                        .padding(.top, 10)
                }
            }
            .sheet(item: $exportItem) { item in
                FileShareSheet(url: item.url).onDisappear {
                    try? FileManager.default.removeItem(at: item.url.deletingLastPathComponent())
                }
            }
            .background(mobileTheme.canvas.opacity(dismissBackdropOpacity).ignoresSafeArea())
        }
    }

    private var galleryPager: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 0) {
                ForEach(items.indices, id: \.self) { position in
                    ChatGalleryImagePage(
                        item: items[position],
                        configuration: configuration,
                        conversationID: conversationID,
                        active: position == index,
                        prefetch: abs(position - index) <= 1,
                        requestedZoom: $zoom,
                        activeImage: $activeImage,
                        activeRawData: $activeRawData
                    )
                    .containerRelativeFrame(.horizontal)
                    .id(position)
                }
            }
            .scrollTargetLayout()
        }
        .scrollIndicators(.hidden)
        .scrollTargetBehavior(.paging)
        .scrollPosition(id: $scrollIndex)
        .scrollDisabled(zoom > 1.01 || dismissDragY > 0)
        .accessibilityIdentifier("chat-image-pager")
    }

    @ToolbarContentBuilder
    private var galleryToolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            if items.count > 1 {
                Button("上一张", systemImage: "chevron.left") { move(-1) }
                    .disabled(index == 0)
            }
        }
        ToolbarItemGroup(placement: .bottomBar) {
            if items.count > 1 {
                Text("\(index + 1) / \(items.count)")
                    .monospacedDigit()
                Button("下一张", systemImage: "chevron.right") { move(1) }
                    .disabled(index == items.count - 1)
            }
            Spacer()
            if let rawData = activeRawData {
                Button {
                    shareRawImage(rawData)
                } label: {
                    Label("分享", systemImage: "square.and.arrow.up")
                }
                .accessibilityIdentifier("chat-image-share")

                Button {
                    Task { await saveRawImageToPhotos(rawData) }
                } label: {
                    Label(savedToPhotos ? "已保存" : "保存", systemImage: savedToPhotos ? "checkmark" : "square.and.arrow.down")
                }
                .accessibilityIdentifier("chat-image-save-raw")
            } else if let activeImage {
                ShareLink(
                    item: Image(uiImage: activeImage),
                    preview: SharePreview(activeTitle, image: Image(uiImage: activeImage))
                ) {
                    Label("分享", systemImage: "square.and.arrow.up")
                }
                .accessibilityIdentifier("chat-image-share")
            }
            Button("缩小", systemImage: "minus.magnifyingglass") { zoom = max(1, zoom - 0.5) }
                .disabled(zoom <= 1)
            Button("放大", systemImage: "plus.magnifyingglass") { zoom = min(3, zoom + 0.5) }
                .disabled(zoom >= 3)
        }
        ToolbarItem(placement: .topBarTrailing) {
            Button("关闭", systemImage: "xmark") { dismiss() }
        }
    }

    private var dismissScale: CGFloat {
        guard dismissDragY > 0 else { return 1 }
        return max(0.88, 1 - dismissDragY / 1200)
    }

    private var dismissBackdropOpacity: Double {
        guard dismissDragY > 0 else { return 1 }
        return max(0.35, 1 - Double(dismissDragY / 420))
    }

    private var verticalDismissGesture: some Gesture {
        DragGesture(minimumDistance: 14)
            .updating($isDismissDragging) { _, active, _ in active = true }
            .onChanged { value in
                guard zoom <= 1.01, !horizontalSwipeRejected else { return }
                if !verticalDismissLocked {
                    if value.translation.height > 0,
                       value.translation.height > abs(value.translation.width) * 1.35
                    {
                        verticalDismissLocked = true
                    } else if abs(value.translation.width) > 10 || value.translation.height < -6 {
                        horizontalSwipeRejected = true
                        return
                    } else {
                        return
                    }
                }
                dismissDragY = max(0, value.translation.height)
            }
            .onEnded { value in
                let wasLocked = verticalDismissLocked
                verticalDismissLocked = false
                horizontalSwipeRejected = false
                guard wasLocked else { return }
                if value.translation.height > 110 || value.predictedEndTranslation.height > 200 {
                    dismissDragY = 0
                    dismiss()
                } else {
                    MobileMotion.performSpring(MobileMotion.composerSpring(reduceMotion: reduceMotion)) {
                        dismissDragY = 0
                    }
                }
            }
    }
}

private extension ChatImageGalleryView {
    func move(_ offset: Int) {
        let next = index + offset
        guard items.indices.contains(next) else { return }
        zoom = 1
        savedToPhotos = false
        MobileMotion.perform(MobileMotion.pagerDuration, reduceMotion: reduceMotion) { scrollIndex = next }
    }

    func inferredImageExtension(for data: Data) -> String {
        if data.count >= 8, data.prefix(8) == Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
            return "png"
        }
        if data.count >= 12,
           data.prefix(4) == Data("RIFF".utf8),
           data.subdata(in: 8 ..< 12) == Data("WEBP".utf8)
        {
            return "webp"
        }
        return "jpg"
    }

    /// Writes original Gateway bytes to a temporary file so GB 45438 implicit metadata is never stripped by UIImage re-encoding.
    func shareRawImage(_ rawData: Data) {
        let ext = inferredImageExtension(for: rawData)
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("xopc-image-export-\(UUID().uuidString)", isDirectory: true)
        let safeBase = activeTitle
            .replacingOccurrences(of: "/", with: "-")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let baseName = safeBase.isEmpty ? "xopc-image" : safeBase
        let fileName = baseName.lowercased().hasSuffix(".\(ext)") ? baseName : "\(baseName).\(ext)"
        let target = dir.appendingPathComponent(fileName)
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try rawData.write(to: target, options: .atomic)
            exportItem = FileShareItem(url: target)
        } catch {
            try? FileManager.default.removeItem(at: dir)
        }
    }

    /// Saves original Gateway bytes directly via PHAssetCreationRequest so PNG iTXt / JPEG XMP AIGC metadata stays intact.
    @MainActor
    func saveRawImageToPhotos(_ rawData: Data) async {
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else { return }
        let ext = inferredImageExtension(for: rawData)
        let options = PHAssetResourceCreationOptions()
        options.originalFilename = "xopc-image.\(ext)"
        do {
            try await PHPhotoLibrary.shared().performChanges { @Sendable in
                PHAssetCreationRequest.forAsset().addResource(with: .photo, data: rawData, options: options)
            }
            savedToPhotos = true
        } catch {}
    }
}

private struct ChatGalleryThumbnailStrip: View {
    let items: [ChatImageGalleryItem]
    let selectedIndex: Int
    let configuration: GatewayConfiguration
    let conversationID: String?
    let onSelect: (Int) -> Void

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 8) {
                    ForEach(items.indices, id: \.self) { position in
                        ChatGalleryThumbnailCell(
                            item: items[position],
                            selected: position == selectedIndex,
                            configuration: configuration,
                            conversationID: conversationID
                        ) {
                            onSelect(position)
                        }
                        .id(position)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 6)
            }
            .background(.ultraThinMaterial, in: .capsule)
            .padding(.horizontal, 16)
            .onChange(of: selectedIndex) { _, next in
                proxy.scrollTo(next, anchor: .center)
            }
        }
        .accessibilityIdentifier("chat-image-thumbnail-strip")
    }
}

private struct ChatGalleryThumbnailCell: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let item: ChatImageGalleryItem
    let selected: Bool
    let configuration: GatewayConfiguration
    let conversationID: String?
    let action: () -> Void
    @State private var thumbnail: UIImage?
    @MainActor private static let thumbCache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 48
        cache.totalCostLimit = 8 * 1024 * 1024
        return cache
    }()

    var body: some View {
        Button(action: action) {
            ZStack {
                mobileTheme.panel
                if let thumbnail {
                    Image(uiImage: thumbnail)
                        .resizable()
                        .scaledToFill()
                }
            }
            .frame(width: 42, height: 42)
            .clipShape(.rect(cornerRadius: 8))
            .padding(selected ? 2 : 0)
            .background(selected ? mobileTheme.action : Color.clear, in: .rect(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(item.title)
        .task(id: item.source) {
            let cacheKey = "\(conversationID ?? "")|\(item.source)" as NSString
            if let cached = Self.thumbCache.object(forKey: cacheKey) {
                thumbnail = cached
                return
            }
            guard let resolved = ChatImageSource.resolve(item.source, conversationID: conversationID) else { return }
            do {
                let data = try await ChatImageLoader(configuration: configuration).load(resolved)
                try Task.checkCancellation()
                let decoded = await Task.detached(priority: .utility) {
                    Self.decodeThumb(data)
                }.value
                try Task.checkCancellation()
                if let decoded {
                    let loaded = UIImage(cgImage: decoded)
                    Self.thumbCache.setObject(loaded, forKey: cacheKey)
                    thumbnail = loaded
                }
            } catch {}
        }
    }

    private nonisolated static func decodeThumb(_ data: Data) -> CGImage? {
        ChatImageDecoder.decodeThumbnail(data, maxPixel: 160)
    }
}

private struct ChatGalleryImagePage: View {
    let item: ChatImageGalleryItem
    let configuration: GatewayConfiguration
    let conversationID: String?
    let active: Bool
    let prefetch: Bool
    @Binding var requestedZoom: CGFloat
    @Binding var activeImage: UIImage?
    @Binding var activeRawData: Data?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var image: UIImage?
    @State private var rawData: Data?
    @State private var error: String?
    @State private var zoom: CGFloat = 1
    @State private var imageOffset: CGSize = .zero
    @State private var viewportSize: CGSize = .zero
    @State private var pinchStartZoom: CGFloat?
    @State private var pinchStartOffset: CGSize = .zero
    @State private var dragStartOffset: CGSize?
    @GestureState private var isPinching = false

    var body: some View {
        GeometryReader { geometry in
            pageContent(in: geometry.size)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipped()
                .onAppear { viewportSize = geometry.size }
                .onChange(of: geometry.size) { _, newSize in
                    viewportSize = newSize
                    if let image {
                        imageOffset = bounded(imageOffset, image: image, viewport: newSize)
                    }
                }
        }
        .task(id: prefetch) {
            if prefetch {
                if image == nil {
                    await load()
                }
            } else {
                image = nil
                rawData = nil
            }
        }
        .onChange(of: active) { _, nowActive in
            zoom = 1; imageOffset = .zero; pinchStartZoom = nil; dragStartOffset = nil
            if nowActive {
                activeImage = image
                activeRawData = rawData
            }
        }
        .onChange(of: requestedZoom) { _, next in
            if active, next != zoom {
                changeZoom(next)
            }
        }
        .onChange(of: zoom) { _, next in
            if active {
                requestedZoom = next
            }
        }
    }

    @ViewBuilder
    private func pageContent(in size: CGSize) -> some View {
        if let image {
            Image(uiImage: image)
                .resizable()
                .scaledToFit()
                .frame(width: size.width, height: size.height)
                .scaleEffect(zoom)
                .offset(imageOffset)
                .contentShape(Rectangle())
                .gesture(magnifyGesture(for: image, viewport: size))
                .simultaneousGesture(panGesture(for: image, viewport: size))
                .onTapGesture(count: 2) { location in
                    handleDoubleTap(at: location, image: image, viewport: size)
                }
                .onChange(of: isPinching) { _, activePinch in
                    if !activePinch {
                        pinchStartZoom = nil; dragStartOffset = nil
                    }
                }
                .accessibilityLabel(item.title)
        } else if let error {
            ContentUnavailableView("图片无法显示", systemImage: "photo.badge.exclamationmark", description: Text(error))
        } else {
            ProgressView("正在加载图片…")
        }
    }

    private func magnifyGesture(for image: UIImage, viewport: CGSize) -> some Gesture {
        MagnifyGesture()
            .updating($isPinching) { _, activePinch, _ in activePinch = true }
            .onChanged { value in
                if pinchStartZoom == nil {
                    pinchStartZoom = zoom
                    pinchStartOffset = imageOffset
                }
                let start = pinchStartZoom ?? zoom
                let next = min(3, max(1, start * value.magnification))
                let ratio = next / start
                let focal = CGSize(
                    width: (value.startAnchor.x - 0.5) * viewport.width,
                    height: (value.startAnchor.y - 0.5) * viewport.height
                )
                zoom = next
                imageOffset = bounded(
                    CGSize(
                        width: focal.width - (focal.width - pinchStartOffset.width) * ratio,
                        height: focal.height - (focal.height - pinchStartOffset.height) * ratio
                    ),
                    image: image,
                    viewport: viewport
                )
            }
            .onEnded { _ in pinchStartZoom = nil }
    }

    private func panGesture(for image: UIImage, viewport: CGSize) -> some Gesture {
        DragGesture(minimumDistance: 10)
            .onChanged { value in
                guard !isPinching, zoom > 1 else { return }
                if dragStartOffset == nil {
                    dragStartOffset = imageOffset
                }
                let start = dragStartOffset ?? .zero
                imageOffset = bounded(
                    CGSize(width: start.width + value.translation.width, height: start.height + value.translation.height),
                    image: image,
                    viewport: viewport
                )
            }
            .onEnded { _ in dragStartOffset = nil }
    }

    private func handleDoubleTap(at location: CGPoint, image: UIImage, viewport: CGSize) {
        MobileMotion.performSpring(MobileMotion.composerSpring(reduceMotion: reduceMotion)) {
            if zoom > 1 {
                zoom = 1
                imageOffset = .zero
            } else {
                zoom = 2
                imageOffset = bounded(
                    CGSize(width: viewport.width / 2 - location.x, height: viewport.height / 2 - location.y),
                    image: image,
                    viewport: viewport
                )
            }
        }
    }

    private func changeZoom(_ next: CGFloat) {
        guard next.isFinite, next > 0 else { return }
        let ratio = zoom.isFinite && zoom > 0 ? next / zoom : 1
        imageOffset = CGSize(width: imageOffset.width * ratio, height: imageOffset.height * ratio)
        zoom = next
        if let image {
            imageOffset = bounded(imageOffset, image: image, viewport: viewportSize)
        }
        if next == 1 {
            imageOffset = .zero
        }
    }

    private func bounded(_ proposed: CGSize, image: UIImage, viewport: CGSize) -> CGSize {
        guard image.size.width > 0, image.size.height > 0,
              viewport.width > 0, viewport.height > 0,
              proposed.width.isFinite, proposed.height.isFinite,
              zoom.isFinite, zoom > 0
        else { return .zero }
        let fit = min(viewport.width / image.size.width, viewport.height / image.size.height)
        guard fit.isFinite, fit > 0 else { return .zero }
        let limitX = max(0, (image.size.width * fit * zoom - viewport.width) / 2)
        let limitY = max(0, (image.size.height * fit * zoom - viewport.height) / 2)
        return CGSize(width: min(limitX, max(-limitX, proposed.width)),
                      height: min(limitY, max(-limitY, proposed.height)))
    }

    @MainActor private func load() async {
        image = nil
        rawData = nil
        if active {
            activeImage = nil
            activeRawData = nil
        }
        error = nil
        zoom = 1
        imageOffset = .zero
        pinchStartZoom = nil
        dragStartOffset = nil
        guard let source = ChatImageSource.resolve(item.source, conversationID: conversationID) else {
            error = AppLocalization.resolve("图片地址无效")
            return
        }
        do {
            let data = try await ChatImageLoader(configuration: configuration).load(source)
            try Task.checkCancellation()
            let decoded = await Task.detached(priority: .utility) {
                Self.decodedImage(data)
            }.value
            try Task.checkCancellation()
            guard let decoded else { throw ChatImageError.invalidResponse }
            let loaded = UIImage(cgImage: decoded)
            image = loaded
            rawData = data
            if active {
                activeImage = loaded
                activeRawData = data
            }
        } catch is CancellationError {
        } catch {
            self.error = AppLocalization.resolve("请检查网络后重试")
        }
    }

    private nonisolated static func decodedImage(_ data: Data) -> CGImage? {
        ChatImageDecoder.decodeFullImage(data)
    }
}
