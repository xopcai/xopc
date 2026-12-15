import Foundation
import Observation
import SwiftUI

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
        if progress < 0.16 { return (1.18 + CGFloat(0.14 * (progress / 0.16)), 1.0) }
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

enum UnreadSwipeClearPhase: Equatable, Sendable {
    case idle
    case pressing(tab: MobileTab, startPoint: CGPoint, count: Int)
    case armed(tab: MobileTab, anchor: CGPoint, count: Int)
    case stretching(tab: MobileTab, anchor: CGPoint, currentOffset: CGSize, count: Int)
    case thresholdReached(tab: MobileTab, anchor: CGPoint, currentOffset: CGSize, count: Int, snappedAt: Date)
    case rebounding(tab: MobileTab, anchor: CGPoint, fromOffset: CGSize, count: Int)
    case burst(tab: MobileTab, releasePoint: CGPoint, count: Int, startedAt: Date)
}

enum UnreadSwipeClearEndResult: Equatable, Sendable {
    case none
    case tap(MobileTab)
    case rebounded
    case committed(tab: MobileTab, count: Int)
}

struct UnreadSwipeClearToast: Identifiable, Equatable, Sendable {
    let id: UUID
    let message: String
    let isError: Bool

    init(id: UUID = UUID(), message: String, isError: Bool = false) {
        self.id = id
        self.message = message
        self.isError = isError
    }
}

@MainActor
@Observable
final class UnreadSwipeClearController {
    private(set) var phase: UnreadSwipeClearPhase = .idle
    private(set) var badgeAnchors: [MobileTab: CGPoint] = [:]
    private(set) var armedRevision = 0
    private(set) var thresholdRevision = 0
    private(set) var burstRevision = 0
    private(set) var burstEchoTab: MobileTab?
    private(set) var reboundStartedAt: Date?
    private(set) var hasSnappedTether = false
    private(set) var toast: UnreadSwipeClearToast?

    private let armDelaySeconds: Double
    private let reboundDuration: Double
    private let burstDuration: Double
    private var armOrigin: CGPoint = .zero
    private var lastTouchLocation: CGPoint = .zero
    private var armTask: Task<Void, Never>?
    private var finishTask: Task<Void, Never>?
    private var burstEchoTask: Task<Void, Never>?
    private var toastTask: Task<Void, Never>?

    init(
        armDelaySeconds: Double = UnreadSwipeClearGeometry.armDelaySeconds,
        reboundDuration: Double = UnreadSwipeClearGeometry.reboundDuration,
        burstDuration: Double = UnreadSwipeClearGeometry.burstDuration
    ) {
        self.armDelaySeconds = armDelaySeconds
        self.reboundDuration = reboundDuration
        self.burstDuration = burstDuration
    }

    static func supportsSwipeClear(_ tab: MobileTab) -> Bool { tab == .conversations || tab == .ada }

    func updateBadgeAnchor(_ point: CGPoint, for tab: MobileTab) {
        guard Self.supportsSwipeClear(tab), point.x.isFinite, point.y.isFinite, point != .zero else { return }
        if let existing = badgeAnchors[tab], abs(existing.x - point.x) < 0.25, abs(existing.y - point.y) < 0.25 { return }
        badgeAnchors[tab] = point
    }

    func isInteracting(with tab: MobileTab) -> Bool {
        switch phase {
        case let .pressing(activeTab, _, _), let .armed(activeTab, _, _),
             let .stretching(activeTab, _, _, _), let .thresholdReached(activeTab, _, _, _, _):
            return activeTab == tab
        case .idle, .rebounding, .burst:
            return false
        }
    }

    func isTabPressing(_ tab: MobileTab) -> Bool {
        if case let .pressing(activeTab, _, _) = phase { return activeTab == tab }
        return false
    }

    func isBadgeDetached(for tab: MobileTab) -> Bool {
        switch phase {
        case let .armed(activeTab, _, _), let .stretching(activeTab, _, _, _),
             let .thresholdReached(activeTab, _, _, _, _),
             let .rebounding(activeTab, _, _, _), let .burst(activeTab, _, _, _):
            return activeTab == tab
        case .idle, .pressing:
            return false
        }
    }

    func tabIconScale(for tab: MobileTab, reduceMotion: Bool) -> CGFloat {
        guard !reduceMotion else { return 1.0 }
        if burstEchoTab == tab { return 1.04 }
        switch phase {
        case let .armed(activeTab, _, _) where activeTab == tab:
            return 0.94
        case let .stretching(activeTab, _, currentOffset, _) where activeTab == tab:
            return 0.94 + 0.04 * min(1.0, max(0.0, -currentOffset.height / 46.08))
        case let .thresholdReached(activeTab, _, _, _, _) where activeTab == tab:
            return 0.98
        default:
            return 1.0
        }
    }
}

extension UnreadSwipeClearController {
    func beginPress(tab: MobileTab, location: CGPoint, unreadCount: Int) {
        guard Self.supportsSwipeClear(tab), unreadCount > 0 else { return }
        armTask?.cancel()
        finishTask?.cancel()
        reboundStartedAt = nil
        hasSnappedTether = false
        lastTouchLocation = location
        armOrigin = location
        phase = .pressing(tab: tab, startPoint: location, count: unreadCount)

        let delay = armDelaySeconds
        armTask = Task { @MainActor [weak self] in
            if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
            guard !Task.isCancelled else { return }
            self?.completeArmIfPressing(expectedTab: tab)
        }
    }

    @discardableResult
    func completeArmIfPressing(expectedTab: MobileTab? = nil) -> Bool {
        guard case let .pressing(tab, startPoint, count) = phase else { return false }
        if let expectedTab, expectedTab != tab { return false }
        guard count > 0 else {
            cancel()
            return false
        }
        armTask?.cancel()
        armTask = nil
        let anchor = badgeAnchors[tab] ?? CGPoint(x: startPoint.x + 13, y: startPoint.y - 14)
        armOrigin = lastTouchLocation
        phase = .armed(tab: tab, anchor: anchor, count: count)
        armedRevision += 1
        return true
    }

    func updateDrag(location: CGPoint, unreadCount: Int, now: Date = .now) {
        lastTouchLocation = location
        switch phase {
        case let .pressing(tab, startPoint, _):
            updatePressing(tab: tab, startPoint: startPoint, location: location, unreadCount: unreadCount)
        case let .armed(tab, anchor, _):
            updateStretchOrThreshold(tab: tab, anchor: anchor, fromArmed: true, unreadCount: unreadCount, now: now)
        case let .stretching(tab, anchor, _, _):
            updateStretchOrThreshold(tab: tab, anchor: anchor, fromArmed: false, unreadCount: unreadCount, now: now)
        case let .thresholdReached(tab, anchor, _, _, snappedAt):
            updateThreshold(tab: tab, anchor: anchor, snappedAt: snappedAt, unreadCount: unreadCount)
        case .idle, .rebounding, .burst:
            break
        }
    }

    @discardableResult
    func endDrag(location: CGPoint, reduceMotion: Bool = false, now: Date = .now) -> UnreadSwipeClearEndResult {
        armTask?.cancel()
        armTask = nil
        switch phase {
        case .idle, .rebounding, .burst:
            return .none
        case let .pressing(tab, startPoint, _):
            phase = .idle
            let distance = hypot(location.x - startPoint.x, location.y - startPoint.y)
            return distance <= UnreadSwipeClearGeometry.pressCancelSlop ? .tap(tab) : .none
        case let .armed(tab, anchor, count):
            startRebound(tab: tab, anchor: anchor, fromOffset: .zero, count: count, reduceMotion: reduceMotion)
            return .rebounded
        case let .stretching(tab, anchor, currentOffset, count):
            startRebound(tab: tab, anchor: anchor, fromOffset: currentOffset, count: count, reduceMotion: reduceMotion)
            return .rebounded
        case let .thresholdReached(tab, anchor, currentOffset, count, _):
            let releasePoint = UnreadSwipeClearGeometry.liftedBadgeCenter(anchor: anchor, offset: currentOffset)
            return commitBurst(tab: tab, releasePoint: releasePoint, count: count, reduceMotion: reduceMotion, now: now)
        }
    }

    func syncLiveUnreadCount(for tab: MobileTab, count: Int) {
        guard count > 0 else {
            if isInteracting(with: tab) { cancel() }
            return
        }
        switch phase {
        case let .pressing(activeTab, startPoint, _) where activeTab == tab:
            phase = .pressing(tab: tab, startPoint: startPoint, count: count)
        case let .armed(activeTab, anchor, _) where activeTab == tab:
            phase = .armed(tab: tab, anchor: anchor, count: count)
        case let .stretching(activeTab, anchor, currentOffset, _) where activeTab == tab:
            phase = .stretching(tab: tab, anchor: anchor, currentOffset: currentOffset, count: count)
        case let .thresholdReached(activeTab, anchor, currentOffset, _, snappedAt) where activeTab == tab:
            phase = .thresholdReached(tab: tab, anchor: anchor, currentOffset: currentOffset, count: count, snappedAt: snappedAt)
        default:
            break
        }
    }

    func finishTransientPhaseIfActive() {
        guard case .rebounding = phase else {
            if case .burst = phase { resetTransientPhase() }
            return
        }
        resetTransientPhase()
    }

    func cancel(dismissToast: Bool = false) {
        [armTask, finishTask, burstEchoTask].forEach { $0?.cancel() }
        armTask = nil
        finishTask = nil
        burstEchoTask = nil
        burstEchoTab = nil
        reboundStartedAt = nil
        hasSnappedTether = false
        phase = .idle
        if dismissToast { self.dismissToast() }
    }

    func showToast(_ message: String, isError: Bool = false, duration: Double = 2.4) {
        toastTask?.cancel()
        let nextToast = UnreadSwipeClearToast(message: message, isError: isError)
        toast = nextToast
        toastTask = Task { @MainActor [weak self] in
            if duration > 0 { try? await Task.sleep(for: .seconds(duration)) }
            guard !Task.isCancelled else { return }
            if self?.toast?.id == nextToast.id { self?.toast = nil }
        }
    }

    func dismissToast() {
        toastTask?.cancel()
        toastTask = nil
        toast = nil
    }
}

private extension UnreadSwipeClearController {
    func resetTransientPhase() {
        finishTask?.cancel()
        finishTask = nil
        reboundStartedAt = nil
        hasSnappedTether = false
        phase = .idle
    }

    func updatePressing(tab: MobileTab, startPoint: CGPoint, location: CGPoint, unreadCount: Int) {
        guard unreadCount > 0, hypot(location.x - startPoint.x, location.y - startPoint.y) <= UnreadSwipeClearGeometry.pressCancelSlop else {
            cancel()
            return
        }
        phase = .pressing(tab: tab, startPoint: startPoint, count: unreadCount)
    }

    func updateStretchOrThreshold(tab: MobileTab, anchor: CGPoint, fromArmed: Bool, unreadCount: Int, now: Date) {
        guard unreadCount > 0 else { cancel(); return }
        let rawDelta = CGSize(width: lastTouchLocation.x - armOrigin.x, height: lastTouchLocation.y - armOrigin.y)
        if fromArmed, max(0, -rawDelta.height) <= UnreadSwipeClearGeometry.stretchDeadzone {
            phase = .armed(tab: tab, anchor: anchor, count: unreadCount)
            return
        }
        let offset = UnreadSwipeClearGeometry.visualOffset(for: rawDelta)
        if UnreadSwipeClearGeometry.shouldEnterThreshold(delta: rawDelta) {
            let snappedAt = hasSnappedTether ? Date.distantPast : now
            hasSnappedTether = true
            phase = .thresholdReached(tab: tab, anchor: anchor, currentOffset: offset, count: unreadCount, snappedAt: snappedAt)
            thresholdRevision += 1
        } else {
            phase = .stretching(tab: tab, anchor: anchor, currentOffset: offset, count: unreadCount)
        }
    }

    func updateThreshold(tab: MobileTab, anchor: CGPoint, snappedAt: Date, unreadCount: Int) {
        guard unreadCount > 0 else { cancel(); return }
        let rawDelta = CGSize(width: lastTouchLocation.x - armOrigin.x, height: lastTouchLocation.y - armOrigin.y)
        let offset = UnreadSwipeClearGeometry.visualOffset(for: rawDelta)
        if !UnreadSwipeClearGeometry.shouldStayInThreshold(delta: rawDelta) {
            phase = .stretching(tab: tab, anchor: anchor, currentOffset: offset, count: unreadCount)
        } else {
            phase = .thresholdReached(tab: tab, anchor: anchor, currentOffset: offset, count: unreadCount, snappedAt: snappedAt)
        }
    }

    func startRebound(tab: MobileTab, anchor: CGPoint, fromOffset: CGSize, count: Int, reduceMotion: Bool) {
        guard !reduceMotion else {
            reboundStartedAt = nil
            phase = .idle
            return
        }
        reboundStartedAt = .now
        phase = .rebounding(tab: tab, anchor: anchor, fromOffset: fromOffset, count: count)
        schedulePhaseFinish(after: reboundDuration)
    }

    func commitBurst(tab: MobileTab, releasePoint: CGPoint, count: Int, reduceMotion: Bool, now: Date) -> UnreadSwipeClearEndResult {
        burstRevision += 1
        triggerBurstEcho(for: tab, reduceMotion: reduceMotion)
        if reduceMotion {
            phase = .idle
        } else {
            phase = .burst(tab: tab, releasePoint: releasePoint, count: count, startedAt: now)
            schedulePhaseFinish(after: burstDuration)
        }
        return .committed(tab: tab, count: count)
    }

    func schedulePhaseFinish(after seconds: Double) {
        finishTask?.cancel()
        finishTask = Task { @MainActor [weak self] in
            if seconds > 0 { try? await Task.sleep(for: .seconds(seconds)) }
            guard !Task.isCancelled else { return }
            self?.finishTransientPhaseIfActive()
        }
    }

    func triggerBurstEcho(for tab: MobileTab, reduceMotion: Bool) {
        burstEchoTask?.cancel()
        guard !reduceMotion else {
            burstEchoTab = nil
            return
        }
        burstEchoTab = tab
        burstEchoTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(MobileMotion.microDuration))
            guard !Task.isCancelled else { return }
            if self?.burstEchoTab == tab { self?.burstEchoTab = nil }
        }
    }
}
