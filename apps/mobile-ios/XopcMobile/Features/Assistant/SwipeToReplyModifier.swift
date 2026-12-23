import SwiftUI
import UIKit

@MainActor
private final class SwipeToReplyHaptics {
    private let generator = UIImpactFeedbackGenerator(style: .medium)

    func prepare() {
        generator.prepare()
    }

    func triggerArmed() {
        generator.impactOccurred(intensity: 0.85)
    }
}

private struct SwipeToReplyGestureCapture: UIViewRepresentable {
    let enabled: Bool
    let onBegan: () -> Void
    let onChanged: (CGFloat) -> Void
    let onEnded: (Bool) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> TouchRegion {
        let region = TouchRegion()
        region.isUserInteractionEnabled = false
        region.hierarchyChanged = { [weak coordinator = context.coordinator, weak region] in
            coordinator?.attach(to: region)
        }
        return region
    }

    func updateUIView(_ uiView: TouchRegion, context: Context) {
        context.coordinator.capture = self
        context.coordinator.attach(to: uiView)
    }

    static func dismantleUIView(_ uiView: TouchRegion, coordinator: Coordinator) {
        uiView.hierarchyChanged = nil
        coordinator.attach(to: nil)
    }

    final class TouchRegion: UIView {
        var hierarchyChanged: (() -> Void)?

        override func didMoveToSuperview() {
            super.didMoveToSuperview()
            hierarchyChanged?()
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            hierarchyChanged?()
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        private static let panName = "xopc.swipeToReply.pan"

        var capture: SwipeToReplyGestureCapture
        private weak var region: UIView?
        private weak var hostScrollView: UIScrollView?
        private let pan = UIPanGestureRecognizer()
        private var receivedCurrentTouch = false

        init(_ capture: SwipeToReplyGestureCapture) {
            self.capture = capture
            super.init()
            pan.name = Self.panName
            pan.delegate = self
            pan.maximumNumberOfTouches = 1
            pan.cancelsTouchesInView = true
            pan.addTarget(self, action: #selector(handlePan))
        }

        func attach(to region: UIView?) {
            self.region = region
            let enclosingScroll = region.flatMap { Self.enclosingVerticalScrollView(for: $0) }
            hostScrollView = enclosingScroll
            let targetHost: UIView? = enclosingScroll ?? region?.window
            guard pan.view !== targetHost else { return }
            pan.view?.removeGestureRecognizer(pan)
            targetHost?.addGestureRecognizer(pan)
        }

        func gestureRecognizer(_: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            receivedCurrentTouch = false
            guard capture.enabled,
                  let region,
                  let window = region.window,
                  !region.isHidden,
                  region.alpha > 0.01,
                  region.bounds.width > 0,
                  region.bounds.height > 0,
                  region.bounds.contains(touch.location(in: region))
            else {
                return false
            }

            let windowX = touch.location(in: window).x
            guard windowX <= window.bounds.width - SwipeToReplyGeometry.edgeExclusionInset else {
                return false
            }

            var presented = window.rootViewController?.presentedViewController
            while let controller = presented {
                if !controller.isBeingDismissed,
                   let presentedView = controller.viewIfLoaded,
                   !region.isDescendant(of: presentedView)
                {
                    return false
                }
                presented = controller.presentedViewController
            }

            if isExcludedInteractiveControl(touch.view, stoppingAt: window) {
                return false
            }

            if nestedHorizontalScrollCanConsumeLeftSwipe(from: touch.view, stoppingAt: hostScrollView ?? window) {
                return false
            }

            receivedCurrentTouch = true
            return true
        }

        func gestureRecognizerShouldBegin(_: UIGestureRecognizer) -> Bool {
            guard capture.enabled, receivedCurrentTouch else { return false }
            return SwipeToReplyGeometry.shouldBegin(translation: pan.translation(in: nil))
        }

        func gestureRecognizer(_: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith _: UIGestureRecognizer) -> Bool {
            false
        }

        func gestureRecognizer(_: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            guard receivedCurrentTouch, let scroll = other.view as? UIScrollView else { return false }
            if other === scroll.panGestureRecognizer {
                return true
            }
            return other is UIPanGestureRecognizer
        }

        @objc private func handlePan() {
            let translationX = pan.translation(in: nil).x
            switch pan.state {
            case .began:
                capture.onBegan()
                capture.onChanged(translationX)
            case .changed:
                capture.onChanged(translationX)
            case .ended:
                receivedCurrentTouch = false
                capture.onEnded(true)
            case .cancelled, .failed:
                receivedCurrentTouch = false
                capture.onEnded(false)
            default:
                break
            }
        }

        private func isExcludedInteractiveControl(_ startView: UIView?, stoppingAt window: UIWindow) -> Bool {
            var target = startView
            while let view = target, view !== window {
                if view is UISlider || view is UISwitch {
                    return true
                }
                target = view.superview
            }
            return false
        }

        private func nestedHorizontalScrollCanConsumeLeftSwipe(from startView: UIView?, stoppingAt boundary: UIView) -> Bool {
            var target = startView
            while let view = target, view !== boundary {
                if let scroll = view as? UIScrollView, scroll.isScrollEnabled,
                   let maxOffsetX = horizontalMaxOffsetX(scroll),
                   scroll.contentOffset.x < maxOffsetX - 1
                {
                    return true
                }
                target = view.superview
            }
            return false
        }

        private func horizontalMaxOffsetX(_ scroll: UIScrollView) -> CGFloat? {
            let inset = scroll.adjustedContentInset
            let minX = -inset.left
            let maxX = scroll.contentSize.width - scroll.bounds.width + inset.right
            return maxX > minX + 1 ? maxX : nil
        }

        private static func enclosingVerticalScrollView(for region: UIView) -> UIScrollView? {
            var candidate: UIScrollView?
            var current = region.superview
            while let view = current {
                if let scroll = view as? UIScrollView, scroll.isScrollEnabled {
                    let inset = scroll.adjustedContentInset
                    let horizontalSpan = scroll.contentSize.width - scroll.bounds.width + inset.left + inset.right
                    let verticalSpan = scroll.contentSize.height - scroll.bounds.height + inset.top + inset.bottom
                    if verticalSpan > 1 || horizontalSpan <= 1 {
                        candidate = scroll
                    }
                }
                current = view.superview
            }
            return candidate
        }
    }
}

struct SwipeToReplyModifier: ViewModifier {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let enabled: Bool
    let onReply: () -> Void

    @State private var dragOffset: CGFloat = 0
    @State private var dragProgress: CGFloat = 0
    @State private var isArmed = false
    @State private var hasPassedSlop = false
    @State private var badgePopScale: CGFloat = 1.0
    @State private var popTask: Task<Void, Never>?
    @State private var haptics = SwipeToReplyHaptics()

    func body(content: Content) -> some View {
        ZStack(alignment: .trailing) {
            if dragProgress > 0.01 || abs(dragOffset) > 0.5 {
                replyBadge
                    .padding(.trailing, 6)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
            content
                .offset(x: dragOffset)
        }
        .background {
            SwipeToReplyGestureCapture(
                enabled: enabled,
                onBegan: handleBegan,
                onChanged: handleChanged,
                onEnded: handleEnded
            )
        }
        .onChange(of: enabled) { _, isEnabled in
            if !isEnabled {
                resetImmediately()
            }
        }
        .onDisappear {
            resetImmediately()
        }
    }

    private var replyBadge: some View {
        Image(systemName: "arrowshape.turn.up.left.fill")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(isArmed ? mobileTheme.onAction : mobileTheme.secondary)
            .frame(width: 34, height: 34)
            .background(isArmed ? mobileTheme.action : mobileTheme.panel, in: Circle())
            .scaleEffect(SwipeToReplyGeometry.badgeScale(progress: dragProgress, popScale: badgePopScale))
            .opacity(SwipeToReplyGeometry.badgeOpacity(progress: dragProgress))
            .animation(
                MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion),
                value: isArmed
            )
    }

    private func handleBegan() {
        hasPassedSlop = false
        isArmed = false
        badgePopScale = 1.0
        popTask?.cancel()
        popTask = nil
        haptics.prepare()
    }

    private func handleChanged(_ translationX: CGFloat) {
        if !hasPassedSlop {
            guard SwipeToReplyGeometry.exceedsStartSlop(translationX: translationX) else { return }
            hasPassedSlop = true
        }
        let step = SwipeToReplyGeometry.step(
            translationX: translationX,
            currentlyArmed: isArmed,
            reduceMotion: reduceMotion
        )
        dragOffset = step.visualOffset
        dragProgress = step.progress
        isArmed = step.isArmed
        if step.didCrossIntoArmed {
            haptics.triggerArmed()
            triggerBadgePop()
        }
    }

    private func handleEnded(_ finishedNormally: Bool) {
        let shouldTriggerReply = finishedNormally && isArmed
        popTask?.cancel()
        popTask = nil
        hasPassedSlop = false
        isArmed = false
        let snapBack: Animation? = reduceMotion ? nil : .spring(response: 0.30, dampingFraction: 0.78)
        withAnimation(snapBack) {
            dragOffset = 0
            dragProgress = 0
            badgePopScale = 1.0
        }
        if shouldTriggerReply {
            onReply()
        }
    }

    private func triggerBadgePop() {
        guard !reduceMotion else { return }
        popTask?.cancel()
        let popIn: Animation = .spring(response: 0.14, dampingFraction: 0.52)
        withAnimation(popIn) {
            badgePopScale = 1.18
        }
        popTask = Task {
            do { try await Task.sleep(for: .milliseconds(110)) } catch { return }
            guard !Task.isCancelled else { return }
            let popOut: Animation = .spring(response: 0.20, dampingFraction: 0.72)
            withAnimation(popOut) {
                badgePopScale = 1.0
            }
            popTask = nil
        }
    }

    private func resetImmediately() {
        popTask?.cancel()
        popTask = nil
        hasPassedSlop = false
        isArmed = false
        dragOffset = 0
        dragProgress = 0
        badgePopScale = 1.0
    }
}

extension View {
    func swipeToReply(enabled: Bool, onReply: @escaping () -> Void) -> some View {
        modifier(SwipeToReplyModifier(enabled: enabled, onReply: onReply))
    }
}
