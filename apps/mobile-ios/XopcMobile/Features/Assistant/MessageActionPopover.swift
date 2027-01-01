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

enum MessageActionPopoverLayout {
    static let menuWidth: CGFloat = 256
    static let horizontalMargin: CGFloat = 14
    static let verticalGap: CGFloat = 8
    static let topMargin: CGFloat = 8
    static let bottomMargin: CGFloat = 16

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
        alignTrailing: Bool
    ) -> Placement {
        let topSafe = safeInsets.top + topMargin
        let bottomLimit = max(topSafe + 120, viewport.height - safeInsets.bottom - bottomMargin)
        let fullVerticalBudget = max(120, bottomLimit - topSafe)
        let width = min(menuSize.width, max(180, viewport.width - horizontalMargin * 2))
        let hasAnchor = anchor.width > 0 && anchor.height > 0

        let spaceBelow = hasAnchor ? max(0, bottomLimit - (anchor.maxY + verticalGap)) : fullVerticalBudget
        let spaceAbove = hasAnchor ? max(0, anchor.minY - verticalGap - topSafe) : 0
        let naturalHeight = max(60, menuSize.height)
        let placeBelow = !hasAnchor || spaceBelow >= naturalHeight || spaceBelow >= spaceAbove
        let sideSpace = placeBelow ? spaceBelow : spaceAbove
        let maxHeight = sideSpace >= 140 ? sideSpace : fullVerticalBudget
        let effectiveHeight = min(naturalHeight, maxHeight)

        let rawX: CGFloat = if !hasAnchor {
            (viewport.width - width) / 2
        } else if alignTrailing {
            anchor.maxX - width
        } else {
            anchor.minX
        }
        let maxX = max(horizontalMargin, viewport.width - width - horizontalMargin)
        let resolvedX = min(max(rawX, horizontalMargin), maxX)

        let rawY: CGFloat = if !hasAnchor {
            topSafe + (fullVerticalBudget - effectiveHeight) / 2
        } else if placeBelow {
            anchor.maxY + verticalGap
        } else {
            anchor.minY - verticalGap - effectiveHeight
        }
        let maxY = max(topSafe, bottomLimit - effectiveHeight)
        let resolvedY = min(max(rawY, topSafe), maxY)

        let anchorUnit = UnitPoint(
            x: alignTrailing ? 0.85 : 0.15,
            y: placeBelow ? 0.0 : 1.0
        )
        return Placement(origin: CGPoint(x: resolvedX, y: resolvedY), anchor: anchorUnit, maxHeight: maxHeight)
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
    let alignTrailing: Bool
    let quickActions: [MessagePopoverQuickAction]
    let listActions: [MessagePopoverListAction]
    let onDismiss: () -> Void

    @State private var appeared = false
    @State private var isDismissing = false
    @State private var measuredHeight: CGFloat = 240

    private var regularListActions: [MessagePopoverListAction] {
        listActions.filter { !$0.isDestructive }
    }

    private var destructiveListActions: [MessagePopoverListAction] {
        listActions.filter(\.isDestructive)
    }

    var body: some View {
        GeometryReader { geometry in
            let viewport = geometry.size
            let menuWidth = min(MessageActionPopoverLayout.menuWidth, max(180, viewport.width - MessageActionPopoverLayout.horizontalMargin * 2))
            let placement = MessageActionPopoverLayout.computePlacement(
                anchor: anchorRect,
                menuSize: CGSize(width: menuWidth, height: measuredHeight),
                viewport: viewport,
                safeInsets: geometry.safeAreaInsets,
                alignTrailing: alignTrailing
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
            if !quickActions.isEmpty {
                HStack(spacing: 2) {
                    ForEach(quickActions) { item in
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
                        .disabled(item.isDisabled)
                        .opacity(item.isDisabled ? 0.4 : 1)
                        .accessibilityIdentifier(item.accessibilityIdentifier ?? "chat-popover-quick-\(item.id)")
                    }
                }
                .padding(.horizontal, 6)
                .padding(.vertical, 6)
            }

            if !quickActions.isEmpty, !regularListActions.isEmpty || !destructiveListActions.isEmpty {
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
                if !regularListActions.isEmpty || !quickActions.isEmpty {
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
        .disabled(item.isDisabled)
        .opacity(item.isDisabled ? 0.4 : 1)
        .accessibilityIdentifier(item.accessibilityIdentifier ?? "chat-popover-item-\(item.id)")
    }
}

struct MessageActionPopoverPresenter: UIViewControllerRepresentable {
    @Binding var isPresented: Bool
    let anchorRect: CGRect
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
        let rootView = MessageActionPopoverContent(
            anchorRect: anchorRect,
            alignTrailing: alignTrailing,
            quickActions: quickActions,
            listActions: listActions,
            onDismiss: {
                isPresented = false
            }
        )
        .environment(\.mobileTheme, mobileTheme)
        .environment(\.colorScheme, colorScheme)
        .environment(\.locale, locale)

        if isPresented {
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
        } else if let presented = context.coordinator.presentedController {
            context.coordinator.presentedController = nil
            if presented.presentingViewController != nil {
                presented.dismiss(animated: false)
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
