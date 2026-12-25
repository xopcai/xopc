import Foundation

/// Pure geometry and physics helpers for the long-press + swipe-up unread clear interaction.
/// Formulas are aligned across iOS, Android, and HarmonyOS.
enum UnreadSwipeClearGeometry {
    static let coordinateSpaceName = "mobile-root-shell"
    static let armDelaySeconds: Double = 0.22
    static let pressCancelSlop: CGFloat = 10
    static let stretchDeadzone: CGFloat = 4
    static let breakDistance: CGFloat = 64
    static let reenterDistance: CGFloat = 48
    static let maxUpwardAngleDegrees: Double = 55
    static let horizontalDamping: CGFloat = 0.32
    static let maxHorizontalOffset: CGFloat = 26
    static let minVerticalOffset: CGFloat = -120
    static let armedLiftOffset: CGFloat = -6
    static let tetherSnapDuration: Double = 0.09
    static let reboundDuration: Double = 0.26
    static let burstDuration: Double = MobileMotion.emphasisDuration
    static let anchorMaxRadius: CGFloat = 6.0
    static let anchorMinRadius: CGFloat = 2.2
    static let badgeEquivalentRadius: CGFloat = 8.0
    static let tetherControlBias: CGFloat = 0.45

    private static let breakVerticalAtThreshold: CGFloat = 46.08
    private static let postBreakVerticalRate: CGFloat = 0.85

    struct TetherGeometry: Sendable, Equatable {
        let anchorCenter, badgeCenter, pointA, pointB, pointC, pointD, controlPoint: CGPoint
        let anchorRadius, badgeRadius: CGFloat
    }

    struct BurstDropletSeed: Sendable, Equatable {
        let angle: Double
        let travelRadius, baseRadius: CGFloat
    }

    struct BurstDropletFrame: Sendable, Equatable {
        let center: CGPoint
        let radius: CGFloat
        let opacity: Double
    }

    struct BurstRingFrame: Sendable, Equatable {
        let center: CGPoint
        let radius, lineWidth: CGFloat
        let opacity: Double
    }

    struct BurstFrame: Sendable, Equatable {
        let droplets: [BurstDropletFrame]
        let ring: BurstRingFrame
        let badgeScale: CGFloat
        let badgeOpacity: Double
    }

    static let burstSeeds: [BurstDropletSeed] = {
        let jitters: [Double] = [0.06, -0.14, 0.12, -0.08, 0.15, -0.11, 0.04, -0.16]
        let travelRadii: [CGFloat] = [28, 22, 33, 24, 30, 21, 34, 26]
        let baseRadii: [CGFloat] = [3.0, 2.1, 2.7, 2.3, 3.2, 1.9, 2.8, 2.2]
        return (0 ..< 8).map { index in
            BurstDropletSeed(
                angle: (2.0 * Double.pi * Double(index) / 8.0) + jitters[index],
                travelRadius: travelRadii[index],
                baseRadius: baseRadii[index]
            )
        }
    }()

    static func visualOffset(for rawDelta: CGSize) -> CGSize {
        let upward = max(0, -rawDelta.height)
        let dampedX = min(maxHorizontalOffset, max(-maxHorizontalOffset, rawDelta.width * horizontalDamping))
        let dampedY: CGFloat = if upward <= breakDistance {
            -(upward * 0.82 - (upward * upward) / 640.0)
        } else {
            max(minVerticalOffset, -(breakVerticalAtThreshold + (upward - breakDistance) * postBreakVerticalRate))
        }
        return CGSize(width: dampedX, height: dampedY)
    }

    static func isWithinUpwardSector(delta: CGSize) -> Bool {
        let upward = max(0, -delta.height)
        guard upward > 0 else { return false }
        let tanLimit = CGFloat(tan(maxUpwardAngleDegrees * Double.pi / 180.0))
        return abs(delta.width) <= upward * tanLimit
    }

    static func shouldEnterThreshold(delta: CGSize) -> Bool {
        max(0, -delta.height) >= breakDistance && isWithinUpwardSector(delta: delta)
    }

    static func shouldStayInThreshold(delta: CGSize) -> Bool {
        max(0, -delta.height) >= reenterDistance && isWithinUpwardSector(delta: delta)
    }

    static func tetherGeometry(anchor: CGPoint, badgeCenter: CGPoint, distance: CGFloat, decay: CGFloat = 1.0) -> TetherGeometry? {
        let clampedDecay = min(1, max(0, decay))
        guard clampedDecay > 0.001 else { return nil }
        let deltaX = badgeCenter.x - anchor.x
        let deltaY = badgeCenter.y - anchor.y
        guard hypot(deltaX, deltaY) > 0.5 else { return nil }

        let progress = min(1, max(0, distance / breakDistance))
        let anchorRadius = max(anchorMinRadius, anchorMaxRadius * (1.0 - 0.65 * progress)) * clampedDecay
        let badgeRadius = badgeEquivalentRadius * clampedDecay
        let angle = atan2(deltaY, deltaX)
        let sinAngle = sin(angle)
        let cosAngle = cos(angle)

        return TetherGeometry(
            anchorCenter: anchor, badgeCenter: badgeCenter,
            pointA: CGPoint(x: anchor.x + anchorRadius * sinAngle, y: anchor.y - anchorRadius * cosAngle),
            pointB: CGPoint(x: anchor.x - anchorRadius * sinAngle, y: anchor.y + anchorRadius * cosAngle),
            pointC: CGPoint(x: badgeCenter.x - badgeRadius * sinAngle, y: badgeCenter.y + badgeRadius * cosAngle),
            pointD: CGPoint(x: badgeCenter.x + badgeRadius * sinAngle, y: badgeCenter.y - badgeRadius * cosAngle),
            controlPoint: CGPoint(x: anchor.x + tetherControlBias * deltaX, y: anchor.y + tetherControlBias * deltaY),
            anchorRadius: anchorRadius, badgeRadius: badgeRadius
        )
    }

    static func burstFrame(origin: CGPoint, progress rawProgress: Double) -> BurstFrame {
        let progress = min(1.0, max(0.0, rawProgress))
        let inverse = 1.0 - progress
        let eased = 1.0 - inverse * inverse * inverse
        let dropletScale = max(0.0, 1.0 - pow(progress, 1.4))
        let dropletOpacity = max(0.0, 1.0 - progress * progress)
        let droplets = burstSeeds.map { seed in
            let travel = CGFloat(eased) * seed.travelRadius
            let center = CGPoint(x: origin.x + travel * CGFloat(cos(seed.angle)), y: origin.y + travel * CGFloat(sin(seed.angle)))
            return BurstDropletFrame(center: center, radius: seed.baseRadius * CGFloat(dropletScale), opacity: dropletOpacity)
        }
        let ring = BurstRingFrame(
            center: origin, radius: 10.0 + 20.0 * CGFloat(eased),
            lineWidth: max(0, 1.6 * CGFloat(1.0 - progress)), opacity: max(0, 0.36 * (1.0 - progress))
        )
        let badge = burstBadgeState(progress: progress)
        return BurstFrame(droplets: droplets, ring: ring, badgeScale: badge.scale, badgeOpacity: badge.opacity)
    }

    private static func burstBadgeState(progress: Double) -> (scale: CGFloat, opacity: Double) {
        if progress < 0.16 {
            return (1.18 + CGFloat(0.14 * (progress / 0.16)), 1.0)
        }
        if progress < 0.40 {
            let phaseProgress = (progress - 0.16) / 0.24
            return (CGFloat(1.32 * (1.0 - phaseProgress)), max(0.0, 1.0 - phaseProgress))
        }
        return (0, 0)
    }

    static func reboundFactor(progress rawProgress: Double) -> CGFloat {
        let progress = min(1.0, max(0.0, rawProgress))
        guard progress < 1.0 else { return 0 }
        return CGFloat((1.0 - progress) * exp(-4.5 * progress) * cos(1.5 * Double.pi * progress))
    }

    static func liftedBadgeCenter(anchor: CGPoint, offset: CGSize) -> CGPoint {
        CGPoint(x: anchor.x + offset.width, y: anchor.y + armedLiftOffset + offset.height)
    }
}
