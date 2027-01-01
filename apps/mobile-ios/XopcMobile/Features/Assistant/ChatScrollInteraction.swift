import Observation
import SwiftUI

struct ChatScrollInteraction: ViewModifier {
    let onStart: () -> Void
    let onEnd: () -> Void
    let onDirectionChange: (Bool) -> Void
    let onBottomChange: (Bool) -> Void
    var onNearTop: () -> Void = {}
    @State private var previousDragTranslation = CGSize.zero

    func body(content: Content) -> some View {
        if #available(iOS 18, *) {
            content.onScrollGeometryChange(for: ScrollGeometry.self) { $0 } action: { old, new in
                guard old.contentSize == new.contentSize, old.containerSize == new.containerSize,
                      old.contentInsets == new.contentInsets else { return }
                let previous = max(-old.contentInsets.top, old.contentOffset.y)
                let current = max(-new.contentInsets.top, new.contentOffset.y)
                if current != previous {
                    onDirectionChange(current > previous)
                    if current < previous, current <= -new.contentInsets.top + 480 {
                        onNearTop()
                    }
                }
            }.onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.contentSize.height + geometry.contentInsets.bottom
                    - geometry.containerSize.height - geometry.contentOffset.y <= 24
            } action: { _, atBottom in
                onBottomChange(atBottom)
            }.onScrollPhaseChange { previous, phase in
                if phase == .interacting {
                    onStart()
                }
                if phase == .idle, previous != .animating {
                    onEnd()
                }
            }
        } else {
            content.simultaneousGesture(DragGesture().onChanged { value in
                onStart()
                let verticalDelta = value.translation.height - previousDragTranslation.height
                let horizontalDelta = value.translation.width - previousDragTranslation.width
                previousDragTranslation = value.translation
                if abs(verticalDelta) > 1, abs(verticalDelta) > abs(horizontalDelta) {
                    onDirectionChange(verticalDelta < 0)
                }
            }.onEnded { _ in
                previousDragTranslation = .zero
                onEnd()
            })
        }
    }
}

@MainActor
@Observable
final class ChatTimelineScrollCommands {
    struct BottomRequest: Equatable {
        let id = UUID()
        let jumpID: UUID?
        let animated: Bool
    }

    var bottomRequest: BottomRequest?

    func scrollToBottom(jumpID: UUID? = nil, animated: Bool = false) {
        bottomRequest = BottomRequest(jumpID: jumpID, animated: animated)
    }
}

struct ChatTimelineAlignment: ViewModifier {
    let commands: ChatTimelineScrollCommands
    var keepBottomAnchored = true
    var preserveBottomOnGrowth = false
    var shiftWithKeyboard = false
    let onJumpCompleted: (UUID) -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18, *) {
            content.modifier(EdgePositionedChatTimeline(
                commands: commands,
                keepBottomAnchored: keepBottomAnchored,
                preserveBottomOnGrowth: preserveBottomOnGrowth,
                shiftWithKeyboard: shiftWithKeyboard,
                onJumpCompleted: onJumpCompleted
            ))
        } else {
            content.defaultScrollAnchor(.top)
        }
    }
}

/// Pure scroll geometry helper tracking bottom-anchor shortfall across container height shrinks
/// (such as keyboard presentation or composer expansion) without mutating SwiftUI `@State`.
final class ChatTimelineScrollMetrics {
    struct UpdateResult: Equatable {
        let shrinkDelta: CGFloat
        let wasAtBottomBeforeUpdate: Bool
        let shortfall: CGFloat

        var shrank: Bool {
            shrinkDelta > 1
        }
    }

    private(set) var contentOffsetY: CGFloat = 0
    private(set) var maxOffsetY: CGFloat = 0
    private(set) var lastContainerHeight: CGFloat = 0
    private(set) var wasAtBottom = true

    func update(
        contentHeight: CGFloat,
        containerHeight: CGFloat,
        topInset: CGFloat,
        bottomInset: CGFloat,
        offsetY: CGFloat
    ) -> UpdateResult {
        let minOffsetY = -topInset
        let computedMax = max(minOffsetY, contentHeight + bottomInset - containerHeight)
        let previousContainerHeight = lastContainerHeight
        let previousAtBottom = wasAtBottom
        contentOffsetY = offsetY
        maxOffsetY = computedMax
        lastContainerHeight = containerHeight
        wasAtBottom = computedMax - offsetY <= 24
        let delta = previousContainerHeight > 0 ? max(0, previousContainerHeight - containerHeight) : 0
        return UpdateResult(
            shrinkDelta: delta,
            wasAtBottomBeforeUpdate: previousAtBottom,
            shortfall: computedMax - offsetY
        )
    }

    var bottomOffsetYIfShort: CGFloat? {
        maxOffsetY - contentOffsetY > 1 ? maxOffsetY : nil
    }

    func targetOffsetYOnShrink(
        result: UpdateResult,
        keepBottomAnchored: Bool,
        shiftWithKeyboard: Bool
    ) -> CGFloat? {
        guard result.shrank, result.shortfall > 1 else { return nil }
        if keepBottomAnchored || result.wasAtBottomBeforeUpdate {
            return maxOffsetY
        }
        if shiftWithKeyboard {
            return min(maxOffsetY, contentOffsetY + result.shrinkDelta)
        }
        return nil
    }
}

@available(iOS 18, *)
private struct EdgePositionedChatTimeline: ViewModifier {
    let commands: ChatTimelineScrollCommands
    let keepBottomAnchored: Bool
    let preserveBottomOnGrowth: Bool
    let shiftWithKeyboard: Bool
    let onJumpCompleted: (UUID) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var position = ScrollPosition()
    @State private var metrics = ChatTimelineScrollMetrics()

    func body(content: Content) -> some View {
        content
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(.top, for: .alignment)
            .defaultScrollAnchor(keepBottomAnchored || preserveBottomOnGrowth ? .bottom : .top, for: .sizeChanges)
            .scrollPosition($position)
            .onScrollGeometryChange(for: ScrollGeometry.self) { $0 } action: { _, geometry in
                let result = metrics.update(
                    contentHeight: geometry.contentSize.height,
                    containerHeight: geometry.containerSize.height,
                    topInset: geometry.contentInsets.top,
                    bottomInset: geometry.contentInsets.bottom,
                    offsetY: geometry.contentOffset.y
                )
                if let targetY = metrics.targetOffsetYOnShrink(
                    result: result,
                    keepBottomAnchored: keepBottomAnchored,
                    shiftWithKeyboard: shiftWithKeyboard
                ) {
                    scrollToOffsetY(targetY, animated: true)
                }
            }
            .onChange(of: commands.bottomRequest) { _, request in
                guard let request else { return }
                if let id = request.jumpID {
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.3)) {
                        applyBottomScroll()
                    } completion: {
                        onJumpCompleted(id)
                    }
                } else if request.animated, !reduceMotion {
                    withAnimation(MobileMotion.standardCurve(duration: MobileMotion.standardDuration)) {
                        applyBottomScroll()
                    }
                } else {
                    var transaction = Transaction()
                    transaction.disablesAnimations = true
                    withTransaction(transaction) {
                        applyBottomScroll()
                    }
                }
            }
    }

    private func applyBottomScroll() {
        // Avoid redundant scroll writes when already pinned at the bottom edge.
        if position.edge == .bottom, metrics.bottomOffsetYIfShort == nil {
            return
        }
        // `ScrollPosition.scrollTo(edge: .bottom)` can be ignored as a value-equal no-op when
        // `position.edge` is already `.bottom` after a container shrink; scroll to the concrete Y.
        if position.edge == .bottom, let targetY = metrics.bottomOffsetYIfShort {
            position.scrollTo(y: targetY)
        } else {
            position.scrollTo(edge: .bottom)
        }
    }

    private func scrollToOffsetY(_ targetY: CGFloat, animated: Bool) {
        if animated, !reduceMotion {
            withAnimation(MobileMotion.standardCurve(duration: MobileMotion.standardDuration)) {
                position.scrollTo(y: targetY)
            }
        } else {
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) {
                position.scrollTo(y: targetY)
            }
        }
    }
}
