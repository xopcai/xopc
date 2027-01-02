import SwiftUI
import UIKit

struct MessagePopoverQuickAction: Identifiable {
    let id: String
    let title: String
    let systemImage: String
    var isActive = false
    var isDisabled = false
    var accessibilityIdentifier: String?
    let action: () -> Void
}

struct MessagePopoverListAction: Identifiable {
    let id: String
    let title: String
    let systemImage: String
    var isDestructive = false
    var isDisabled = false
    var accessibilityIdentifier: String?
    let action: () -> Void
}

private struct ChatMessageViewportBoundsKey: EnvironmentKey {
    static let defaultValue: CGRect = .zero
}

extension EnvironmentValues {
    var chatMessageViewportBounds: CGRect {
        get { self[ChatMessageViewportBoundsKey.self] }
        set { self[ChatMessageViewportBoundsKey.self] = newValue }
    }
}

enum MessageActionPopoverLayout {
    static let menuWidth: CGFloat = 256
    static let horizontalMargin: CGFloat = 14
    static let verticalGap: CGFloat = 8
    static let topMargin: CGFloat = 8
    static let bottomMargin: CGFloat = 12
    static let wideBubbleCenterSlack: CGFloat = 24

    struct Placement: Equatable {
        let origin: CGPoint
        let anchor: UnitPoint
        let maxHeight: CGFloat
    }

    static func computePlacement(
        anchor: CGRect,
        menuSize: CGSize,
        viewport: CGSize,
        safeInsets: EdgeInsets,
        alignTrailing: Bool,
        tapPoint: CGPoint? = nil,
        visibleBounds: CGRect? = nil
    ) -> Placement {
        let hasVisibleBounds = visibleBounds.map { $0.height > 0 } ?? false
        let screenTopSafe = safeInsets.top + topMargin
        let screenBottomLimit = viewport.height - safeInsets.bottom - bottomMargin
        let rawTopSafe = hasVisibleBounds ? ((visibleBounds?.minY ?? 0) + topMargin) : screenTopSafe
        let rawBottomLimit = hasVisibleBounds ? ((visibleBounds?.maxY ?? viewport.height) - bottomMargin) : screenBottomLimit
        let topSafe = max(screenTopSafe, rawTopSafe)
        let bottomLimit = max(topSafe + 120, min(screenBottomLimit, rawBottomLimit))
        let fullVerticalBudget = max(120, bottomLimit - topSafe)
        let width = min(menuSize.width, max(180, viewport.width - horizontalMargin * 2))
        let hasAnchor = anchor.width > 0 && anchor.height > 0

        let naturalHeight = max(60, menuSize.height)
        let effectiveHeight = min(naturalHeight, fullVerticalBudget)
        let maxY = max(topSafe, bottomLimit - effectiveHeight)

        let spaceBelow = hasAnchor ? max(0, bottomLimit - (anchor.maxY + verticalGap)) : fullVerticalBudget
        let spaceAbove = hasAnchor ? max(0, anchor.minY - verticalGap - topSafe) : 0

        let resolvedY: CGFloat
        let anchorY: CGFloat
        if !hasAnchor {
            resolvedY = topSafe + (fullVerticalBudget - effectiveHeight) / 2
            anchorY = 0.5
        } else if spaceBelow >= effectiveHeight {
            resolvedY = min(max(anchor.maxY + verticalGap, topSafe), maxY)
            anchorY = 0.0
        } else if spaceAbove >= effectiveHeight {
            resolvedY = min(max(anchor.minY - verticalGap - effectiveHeight, topSafe), maxY)
            anchorY = 1.0
        } else if let tapPoint {
            let clampedTapY = min(max(tapPoint.y, topSafe), bottomLimit)
            let belowTapSpace = bottomLimit - (clampedTapY + verticalGap)
            let aboveTapSpace = (clampedTapY - verticalGap) - topSafe
            if belowTapSpace >= effectiveHeight {
                resolvedY = min(max(clampedTapY + verticalGap, topSafe), maxY)
                anchorY = 0.0
            } else if aboveTapSpace >= effectiveHeight {
                resolvedY = min(max(clampedTapY - verticalGap - effectiveHeight, topSafe), maxY)
                anchorY = 1.0
            } else {
                let rawY = clampedTapY - effectiveHeight * 0.35
                resolvedY = min(max(rawY, topSafe), maxY)
                anchorY = min(max((clampedTapY - resolvedY) / max(1, effectiveHeight), 0.12), 0.88)
            }
        } else {
            let visibleTop = min(max(anchor.minY, topSafe), bottomLimit)
            let visibleBottom = min(max(anchor.maxY, topSafe), bottomLimit)
            let centerY = visibleBottom > visibleTop
                ? (visibleTop + visibleBottom) / 2
                : (topSafe + bottomLimit) / 2
            resolvedY = min(max(centerY - effectiveHeight / 2, topSafe), maxY)
            anchorY = 0.5
        }

        let isWideBubble = hasAnchor && anchor.width > width + wideBubbleCenterSlack
        let rawX: CGFloat = if !hasAnchor {
            (viewport.width - width) / 2
        } else if isWideBubble {
            anchor.midX - width / 2
        } else if alignTrailing {
            anchor.maxX - width
        } else {
            anchor.minX
        }
        let maxX = max(horizontalMargin, viewport.width - width - horizontalMargin)
        let resolvedX = min(max(rawX, horizontalMargin), maxX)

        let anchorX: CGFloat = if !hasAnchor {
            0.5
        } else if isWideBubble {
            if let tapPoint {
                min(max((tapPoint.x - resolvedX) / max(1, width), 0.15), 0.85)
            } else {
                0.5
            }
        } else {
            alignTrailing ? 0.85 : 0.15
        }
        let anchorUnit = UnitPoint(x: anchorX, y: anchorY)
        return Placement(origin: CGPoint(x: resolvedX, y: resolvedY), anchor: anchorUnit, maxHeight: fullVerticalBudget)
    }
}

struct MessageSpeakingPill: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let isPlaying: Bool
    let isLoading: Bool
    let isZh: Bool
    let messageID: String
    let onToggle: () -> Void

    var body: some View {
        Button(action: onToggle) {
            HStack(spacing: 6) {
                Image(systemName: isPlaying ? "waveform" : isLoading ? "speaker.wave.1" : "pause.fill")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .accessibilityHidden(true)

                Text(
                    isLoading
                        ? (isZh ? "准备朗读…" : "Loading audio…")
                        : isPlaying
                        ? (isZh ? "正在朗读" : "Reading aloud")
                        : (isZh ? "已暂停" : "Paused")
                )
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.action)

                if !isLoading {
                    Text(isPlaying ? (isZh ? "暂停" : "Pause") : (isZh ? "继续" : "Resume"))
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(mobileTheme.onAction)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(mobileTheme.action, in: Capsule())
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(mobileTheme.accentSoft, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(isLoading)
        .padding(.leading, 4)
        .padding(.top, 4)
        .accessibilityLabel(isPlaying ? (isZh ? "暂停朗读" : "Pause") : (isZh ? "继续朗读" : "Resume"))
        .accessibilityIdentifier("chat-speaking-pill-\(messageID)")
    }
}

private struct MessageActionPopoverContent: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let anchorRect: CGRect
    let tapPoint: CGPoint?
    let visibleBounds: CGRect?
    let alignTrailing: Bool
    let quickActions: [MessagePopoverQuickAction]
    let listActions: [MessagePopoverListAction]
    let onDismiss: () -> Void

    @State private var appeared = false
    @State private var isDismissing = false
    @State private var measuredHeight: CGFloat?

    private var visibleQuickActions: [MessagePopoverQuickAction] {
        quickActions.filter { !$0.isDisabled }
    }

    private var regularListActions: [MessagePopoverListAction] {
        listActions.filter { !$0.isDisabled && !$0.isDestructive }
    }

    private var destructiveListActions: [MessagePopoverListAction] {
        listActions.filter { !$0.isDisabled && $0.isDestructive }
    }

    private var estimatedHeight: CGFloat {
        let quickHeight: CGFloat = visibleQuickActions.isEmpty ? 0 : 62
        let visibleListCount = regularListActions.count + destructiveListActions.count
        let listHeight = CGFloat(visibleListCount) * 42
        let separatorHeight: CGFloat = (!visibleQuickActions.isEmpty && visibleListCount > 0) ? 8 : 0
        return max(60, quickHeight + separatorHeight + listHeight + 12)
    }

    private var effectiveMeasuredHeight: CGFloat {
        measuredHeight ?? estimatedHeight
    }

    var body: some View {
        GeometryReader { geometry in
            let safeInsets = geometry.safeAreaInsets
            let globalFrame = geometry.frame(in: .global)
            let fullOrigin = CGPoint(
                x: globalFrame.minX - safeInsets.leading,
                y: globalFrame.minY - safeInsets.top
            )
            let viewport = CGSize(
                width: geometry.size.width + safeInsets.leading + safeInsets.trailing,
                height: geometry.size.height + safeInsets.top + safeInsets.bottom
            )
            let localAnchor = anchorRect.width > 0 && anchorRect.height > 0
                ? anchorRect.offsetBy(dx: -fullOrigin.x, dy: -fullOrigin.y)
                : anchorRect
            let localTap = tapPoint.map { CGPoint(x: $0.x - fullOrigin.x, y: $0.y - fullOrigin.y) }
            let localVisibleBounds = visibleBounds.map { $0.offsetBy(dx: -fullOrigin.x, dy: -fullOrigin.y) }
            let menuWidth = min(MessageActionPopoverLayout.menuWidth, max(180, viewport.width - MessageActionPopoverLayout.horizontalMargin * 2))
            let placement = MessageActionPopoverLayout.computePlacement(
                anchor: localAnchor,
                menuSize: CGSize(width: menuWidth, height: effectiveMeasuredHeight),
                viewport: viewport,
                safeInsets: safeInsets,
                alignTrailing: alignTrailing,
                tapPoint: localTap,
                visibleBounds: localVisibleBounds
            )

            ZStack(alignment: .topLeading) {
                MobileFloatingMenuScrim(edges: .all) {
                    dismissAnimated()
                }
                .opacity(appeared ? 1 : 0)

                popoverCard(width: menuWidth, maxHeight: placement.maxHeight)
                    .offset(x: placement.origin.x, y: placement.origin.y)
                    .opacity(appeared ? 1 : 0)
                    .scaleEffect(appeared || reduceMotion ? 1.0 : 0.93, anchor: placement.anchor)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("chat-message-action-popover")
                    .accessibilityAddTraits(.isModal)
                    .accessibilityAction(.escape) { dismissAnimated() }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .ignoresSafeArea()
            .onAppear {
                MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                    appeared = true
                }
            }
        }
    }

    private func dismissAnimated(then action: (() -> Void)? = nil) {
        guard !isDismissing else { return }
        isDismissing = true
        if reduceMotion {
            appeared = false
            onDismiss()
            action?()
            return
        }
        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
            appeared = false
        }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(130))
            onDismiss()
            action?()
        }
    }

    @ViewBuilder
    // swiftlint:disable:next function_body_length
    private func popoverCard(width: CGFloat, maxHeight: CGFloat) -> some View {
        let cardInner = VStack(spacing: 0) {
            if !visibleQuickActions.isEmpty {
                HStack(spacing: 2) {
                    ForEach(visibleQuickActions) { item in
                        Button {
                            dismissAnimated(then: item.action)
                        } label: {
                            VStack(spacing: 4) {
                                Image(systemName: item.systemImage)
                                    .font(.system(size: 16, weight: .medium))
                                Text(verbatim: item.title)
                                    .font(.caption2.weight(.medium))
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.85)
                            }
                            .foregroundStyle(item.isActive ? mobileTheme.action : mobileTheme.foreground)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                            .background(
                                item.isActive ? mobileTheme.accentSoft : Color.clear,
                                in: RoundedRectangle(cornerRadius: mobileTheme.corner(10), style: .continuous)
                            )
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier(item.accessibilityIdentifier ?? "chat-popover-quick-\(item.id)")
                    }
                }
                .padding(.horizontal, 6)
                .padding(.vertical, 6)
            }

            if !visibleQuickActions.isEmpty, !regularListActions.isEmpty || !destructiveListActions.isEmpty {
                Divider()
                    .overlay(mobileTheme.border)
                    .padding(.horizontal, 10)
            }

            if !regularListActions.isEmpty {
                VStack(spacing: 0) {
                    ForEach(Array(regularListActions.enumerated()), id: \.element.id) { index, item in
                        listRow(item)
                        if index + 1 < regularListActions.count {
                            Divider()
                                .overlay(mobileTheme.border.opacity(0.6))
                                .padding(.horizontal, 12)
                        }
                    }
                }
                .padding(.vertical, 4)
            }

            if !destructiveListActions.isEmpty {
                if !regularListActions.isEmpty || !visibleQuickActions.isEmpty {
                    MobileFloatingMenuDangerDivider()
                }
                VStack(spacing: 0) {
                    ForEach(destructiveListActions) { item in
                        listRow(item)
                    }
                }
                .padding(.vertical, 4)
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
            if height > 0 {
                measuredHeight = height
            }
        }

        ViewThatFits(in: .vertical) {
            cardInner
            ScrollView {
                cardInner
            }
            .frame(maxHeight: maxHeight)
        }
        .frame(width: width)
        .mobileFloatingMenuSurface()
    }

    private func listRow(_ item: MessagePopoverListAction) -> some View {
        Button {
            dismissAnimated(then: item.action)
        } label: {
            HStack(spacing: 12) {
                Text(verbatim: item.title)
                    .font(.subheadline)
                    .foregroundStyle(item.isDestructive ? mobileTheme.danger : mobileTheme.foreground)
                    .lineLimit(1)
                Spacer(minLength: 8)
                Image(systemName: item.systemImage)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(item.isDestructive ? mobileTheme.danger : mobileTheme.secondary)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 42)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(item.accessibilityIdentifier ?? "chat-popover-item-\(item.id)")
    }
}

struct MessageActionPopoverPresenter: UIViewControllerRepresentable {
    @Binding var isPresented: Bool
    let anchorRect: CGRect
    let tapPoint: CGPoint?
    let visibleBounds: CGRect?
    let alignTrailing: Bool
    let quickActions: [MessagePopoverQuickAction]
    let listActions: [MessagePopoverListAction]

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.locale) private var locale

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIViewController(context _: Context) -> UIViewController {
        let controller = UIViewController()
        controller.view.backgroundColor = .clear
        controller.view.isUserInteractionEnabled = false
        return controller
    }

    func updateUIViewController(_ host: UIViewController, context: Context) {
        let visibleQuick = quickActions.filter { !$0.isDisabled }
        let visibleList = listActions.filter { !$0.isDisabled }
        let shouldPresent = isPresented && (!visibleQuick.isEmpty || !visibleList.isEmpty)

        if shouldPresent {
            let rootView = MessageActionPopoverContent(
                anchorRect: anchorRect,
                tapPoint: tapPoint,
                visibleBounds: visibleBounds,
                alignTrailing: alignTrailing,
                quickActions: visibleQuick,
                listActions: visibleList,
                onDismiss: {
                    isPresented = false
                }
            )
            .environment(\.mobileTheme, mobileTheme)
            .environment(\.colorScheme, colorScheme)
            .environment(\.locale, locale)

            if let presented = context.coordinator.presentedController {
                presented.rootView = AnyView(rootView)
            } else {
                guard let presenter = Self.presentationHost(from: host),
                      presenter.presentedViewController == nil
                else { return }
                let hosting = UIHostingController(rootView: AnyView(rootView))
                hosting.view.backgroundColor = .clear
                hosting.modalPresentationStyle = .overFullScreen
                hosting.modalTransitionStyle = .crossDissolve
                context.coordinator.presentedController = hosting
                presenter.present(hosting, animated: false)
            }
        } else {
            if let presented = context.coordinator.presentedController {
                context.coordinator.presentedController = nil
                if presented.presentingViewController != nil {
                    presented.dismiss(animated: false)
                }
            }
            if isPresented {
                DispatchQueue.main.async {
                    isPresented = false
                }
            }
        }
    }

    static func dismantleUIViewController(_: UIViewController, coordinator: Coordinator) {
        if let presented = coordinator.presentedController {
            coordinator.presentedController = nil
            if presented.presentingViewController != nil {
                presented.dismiss(animated: false)
            }
        }
    }

    private static func presentationHost(from controller: UIViewController) -> UIViewController? {
        var current: UIViewController = controller
        while let parent = current.parent {
            current = parent
        }
        while let next = current.presentedViewController, !next.isBeingDismissed {
            current = next
        }
        return current
    }

    @MainActor
    final class Coordinator {
        var presentedController: UIHostingController<AnyView>?
    }
}
