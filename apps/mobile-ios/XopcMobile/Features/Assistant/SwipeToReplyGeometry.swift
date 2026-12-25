import Foundation

struct SwipeToReplyStep: Equatable, Sendable {
    let visualOffset: CGFloat
    let progress: CGFloat
    let isArmed: Bool
    let didCrossIntoArmed: Bool
}

/// Pure geometry, damping, and hysteresis math for swipe-left-to-quote.
enum SwipeToReplyGeometry {
    static let startSlop: CGFloat = 10
    static let directionLockRatio: CGFloat = 1.25
    static let threshold: CGFloat = 56
    static let reenterThreshold: CGFloat = threshold - 12
    static let maxVisualOffset: CGFloat = 74
    static let preThresholdFactor: CGFloat = 0.85
    static let postThresholdFactor: CGFloat = 0.22
    static let reduceMotionTravelScale: CGFloat = 0.35
    static let edgeExclusionInset: CGFloat = 24
    static let thresholdVisualOffset: CGFloat = threshold * preThresholdFactor

    static func shouldBegin(translation: CGPoint) -> Bool {
        translation.x < 0 && abs(translation.x) > abs(translation.y) * directionLockRatio
    }

    static func exceedsStartSlop(translationX: CGFloat) -> Bool {
        translationX <= -startSlop
    }

    static func shouldActivate(translation: CGPoint) -> Bool {
        exceedsStartSlop(translationX: translation.x) && shouldBegin(translation: translation)
    }

    static func visualOffset(forTranslationX translationX: CGFloat, reduceMotion: Bool = false) -> CGFloat {
        guard translationX < 0 else { return 0 }
        let distance = abs(translationX)
        let unscaled: CGFloat = if distance <= threshold {
            -(distance * preThresholdFactor)
        } else {
            -min(maxVisualOffset, thresholdVisualOffset + (distance - threshold) * postThresholdFactor)
        }
        return reduceMotion ? unscaled * reduceMotionTravelScale : unscaled
    }

    static func progress(forTranslationX translationX: CGFloat) -> CGFloat {
        let unscaled = visualOffset(forTranslationX: translationX, reduceMotion: false)
        return progress(forVisualOffset: unscaled, reduceMotion: false)
    }

    static func progress(forVisualOffset offset: CGFloat, reduceMotion: Bool = false) -> CGFloat {
        let reference = reduceMotion ? thresholdVisualOffset * reduceMotionTravelScale : thresholdVisualOffset
        guard reference > 0 else { return 0 }
        return min(1, max(0, abs(offset) / reference))
    }

    static func nextArmedState(translationX: CGFloat, currentlyArmed: Bool) -> Bool {
        let distance = max(0, -translationX)
        return currentlyArmed ? distance >= reenterThreshold : distance >= threshold
    }

    static func step(
        translationX: CGFloat,
        currentlyArmed: Bool,
        reduceMotion: Bool = false
    ) -> SwipeToReplyStep {
        let offset = visualOffset(forTranslationX: translationX, reduceMotion: reduceMotion)
        let nextProgress = progress(forTranslationX: translationX)
        let nextArmed = nextArmedState(translationX: translationX, currentlyArmed: currentlyArmed)
        return SwipeToReplyStep(
            visualOffset: offset,
            progress: nextProgress,
            isArmed: nextArmed,
            didCrossIntoArmed: !currentlyArmed && nextArmed
        )
    }

    static func badgeScale(progress: CGFloat, popScale: CGFloat = 1.0) -> CGFloat {
        let clamped = min(1, max(0, progress))
        return (0.55 + 0.45 * clamped) * popScale
    }

    static func badgeOpacity(progress: CGFloat) -> Double {
        let clamped = min(1, max(0, progress))
        return Double(min(1, clamped * 1.15))
    }

    static let tallRowThreshold: CGFloat = 120
    static let badgeEdgePadding: CGFloat = 28

    static func badgeVerticalOffset(
        rowHeight: CGFloat,
        touchY: CGFloat?,
        tallRowThreshold: CGFloat = tallRowThreshold,
        edgePadding: CGFloat = badgeEdgePadding
    ) -> CGFloat {
        guard let touchY, rowHeight > tallRowThreshold, rowHeight > 0 else { return 0 }
        let minY = min(edgePadding, rowHeight / 2)
        let maxY = max(minY, rowHeight - minY)
        let clampedY = min(maxY, max(minY, touchY))
        return clampedY - rowHeight / 2
    }
}
