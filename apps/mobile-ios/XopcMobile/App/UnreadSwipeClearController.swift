import Foundation
import Observation
import SwiftUI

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

    static func supportsSwipeClear(_ tab: MobileTab) -> Bool {
        tab == .conversations || tab == .ada
    }

    func updateBadgeAnchor(_ point: CGPoint, for tab: MobileTab) {
        guard Self.supportsSwipeClear(tab), point.x.isFinite, point.y.isFinite, point != .zero else { return }
        if let existing = badgeAnchors[tab], abs(existing.x - point.x) < 0.25, abs(existing.y - point.y) < 0.25 {
            return
        }
        badgeAnchors[tab] = point
    }

    func isInteracting(with tab: MobileTab) -> Bool {
        switch phase {
        case let .pressing(activeTab, _, _), let .armed(activeTab, _, _),
             let .stretching(activeTab, _, _, _), let .thresholdReached(activeTab, _, _, _, _):
            activeTab == tab
        case .idle, .rebounding, .burst:
            false
        }
    }

    func isTabPressing(_ tab: MobileTab) -> Bool {
        if case let .pressing(activeTab, _, _) = phase {
            return activeTab == tab
        }
        return false
    }

    func isBadgeDetached(for tab: MobileTab) -> Bool {
        switch phase {
        case let .armed(activeTab, _, _), let .stretching(activeTab, _, _, _),
             let .thresholdReached(activeTab, _, _, _, _),
             let .rebounding(activeTab, _, _, _), let .burst(activeTab, _, _, _):
            activeTab == tab
        case .idle, .pressing:
            false
        }
    }

    func tabIconScale(for tab: MobileTab, reduceMotion: Bool) -> CGFloat {
        guard !reduceMotion else { return 1.0 }
        if burstEchoTab == tab {
            return 1.04
        }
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
            if delay > 0 {
                try? await Task.sleep(for: .seconds(delay))
            }
            guard !Task.isCancelled else { return }
            self?.completeArmIfPressing(expectedTab: tab)
        }
    }

    @discardableResult
    func completeArmIfPressing(expectedTab: MobileTab? = nil) -> Bool {
        guard case let .pressing(tab, startPoint, count) = phase else { return false }
        if let expectedTab, expectedTab != tab {
            return false
        }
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
            if isInteracting(with: tab) {
                cancel()
            }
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
            if case .burst = phase {
                resetTransientPhase()
            }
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
        if dismissToast {
            self.dismissToast()
        }
    }

    func showToast(_ message: String, isError: Bool = false, duration: Double = 2.4) {
        toastTask?.cancel()
        let nextToast = UnreadSwipeClearToast(message: message, isError: isError)
        toast = nextToast
        toastTask = Task { @MainActor [weak self] in
            if duration > 0 {
                try? await Task.sleep(for: .seconds(duration))
            }
            guard !Task.isCancelled else { return }
            if self?.toast?.id == nextToast.id {
                self?.toast = nil
            }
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
            if seconds > 0 {
                try? await Task.sleep(for: .seconds(seconds))
            }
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
            if self?.burstEchoTab == tab {
                self?.burstEchoTab = nil
            }
        }
    }
}
