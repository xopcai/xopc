import SwiftUI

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

    private var count: Int {
        items.count
    }

    private var safeActiveIndex: Int {
        ChatImageStackLayout.wrappedIndex(activeIndex, count: count)
    }

    private struct Entry {
        let offset: Int
        let itemIndex: Int
        let item: ChatImageGalleryItem
    }

    private var visibleEntries: [Entry] {
        let indices = ChatImageStackLayout.visibleIndices(activeIndex: safeActiveIndex, count: count)
        return indices.enumerated().map { offset, itemIndex in
            Entry(offset: offset, itemIndex: itemIndex, item: items[itemIndex])
        }
    }

    private func step(_ direction: Int) {
        guard count > 1 else { return }
        MobileHaptics.selection()
        MobileMotion.performSpring(MobileMotion.spring(reduceMotion: reduceMotion)) {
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
                                            MobileMotion.performSpring(MobileMotion.spring(reduceMotion: reduceMotion)) {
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

    private var cachedImage: UIImage? {
        MarkdownImageView.cachedThumbnail(
            source: item.source,
            configuration: configuration,
            conversationID: conversationID,
            maxPixel: maxPixel
        )
    }

    var body: some View {
        let displayedImage = image ?? cachedImage
        let outerShape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let frameShape = RoundedRectangle(cornerRadius: max(0, cornerRadius - 1), style: .continuous)
        let innerShape = RoundedRectangle(cornerRadius: max(0, cornerRadius - 3), style: .continuous)
        Button(action: onTap) {
            ZStack {
                mobileTheme.grouped
                if let displayedImage {
                    Image(uiImage: displayedImage)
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
            if let cached = cachedImage {
                image = cached
                isLoading = false
                return
            }
            image = nil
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
