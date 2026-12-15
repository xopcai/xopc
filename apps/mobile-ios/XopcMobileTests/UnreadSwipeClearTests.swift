import Foundation
import SwiftUI
import Testing
import UIKit
@testable import XopcMobile

struct UnreadSwipeClearGeometryTests {
    @Test func visualOffsetAppliesRubberBandVerticalAndClampedHorizontalDamping() {
        let zero = UnreadSwipeClearGeometry.visualOffset(for: .zero)
        #expect(zero == .zero)

        let downward = UnreadSwipeClearGeometry.visualOffset(for: CGSize(width: 10, height: 30))
        #expect(abs(downward.width - 3.2) < 0.001)
        #expect(downward.height == 0)

        let atBreak = UnreadSwipeClearGeometry.visualOffset(for: CGSize(width: 0, height: -64))
        #expect(abs(atBreak.height - -46.08) < 0.001)

        let midStretch = UnreadSwipeClearGeometry.visualOffset(for: CGSize(width: -50, height: -32))
        let expectedMidY = -(32.0 * 0.82 - (32.0 * 32.0) / 640.0)
        #expect(abs(midStretch.width - -16.0) < 0.001)
        #expect(abs(midStretch.height - expectedMidY) < 0.001)

        let pastBreak = UnreadSwipeClearGeometry.visualOffset(for: CGSize(width: 120, height: -84))
        let expectedPastY = -(46.08 + 20.0 * 0.85)
        #expect(pastBreak.width == 26)
        #expect(abs(pastBreak.height - expectedPastY) < 0.001)

        let extreme = UnreadSwipeClearGeometry.visualOffset(for: CGSize(width: -200, height: -300))
        #expect(extreme.width == -26)
        #expect(extreme.height == -120)
    }

    @Test func upwardSectorAndHysteresisGateMatchSpecification() {
        // 64 * tan(55°) ≈ 91.40
        #expect(UnreadSwipeClearGeometry.isWithinUpwardSector(delta: CGSize(width: 0, height: -64)))
        #expect(UnreadSwipeClearGeometry.isWithinUpwardSector(delta: CGSize(width: 90, height: -64)))
        #expect(!UnreadSwipeClearGeometry.isWithinUpwardSector(delta: CGSize(width: 95, height: -64)))
        #expect(!UnreadSwipeClearGeometry.isWithinUpwardSector(delta: CGSize(width: 0, height: 0)))
        #expect(!UnreadSwipeClearGeometry.isWithinUpwardSector(delta: CGSize(width: 0, height: 20)))

        #expect(!UnreadSwipeClearGeometry.shouldEnterThreshold(delta: CGSize(width: 0, height: -63.9)))
        #expect(UnreadSwipeClearGeometry.shouldEnterThreshold(delta: CGSize(width: 0, height: -64.0)))
        #expect(!UnreadSwipeClearGeometry.shouldEnterThreshold(delta: CGSize(width: 100, height: -64.0)))

        // 16pt hysteresis band between 48pt and 64pt.
        #expect(UnreadSwipeClearGeometry.shouldStayInThreshold(delta: CGSize(width: 0, height: -56)))
        #expect(UnreadSwipeClearGeometry.shouldStayInThreshold(delta: CGSize(width: 0, height: -48)))
        #expect(!UnreadSwipeClearGeometry.shouldStayInThreshold(delta: CGSize(width: 0, height: -47.9)))
    }

    @Test func tetherGeometryComputesAnchorShrinkageTangentsAndControlPoint() throws {
        let anchor = CGPoint(x: 100, y: 760)
        let badgeCenter = CGPoint(x: 100, y: 710)

        let tether = try #require(UnreadSwipeClearGeometry.tetherGeometry(
            anchor: anchor,
            badgeCenter: badgeCenter,
            distance: 50,
            decay: 1.0
        ))

        let expectedAnchorRadius = max(2.2, 6.0 * (1.0 - 0.65 * (50.0 / 64.0)))
        #expect(abs(tether.anchorRadius - expectedAnchorRadius) < 0.001)
        #expect(abs(tether.badgeRadius - 8.0) < 0.001)

        // Control point M = O1 + 0.45 * (O2 - O1).
        #expect(abs(tether.controlPoint.x - 100) < 0.001)
        #expect(abs(tether.controlPoint.y - (760 + 0.45 * (710 - 760))) < 0.001)

        // Tangent distances match radii.
        let distA = hypot(tether.pointA.x - anchor.x, tether.pointA.y - anchor.y)
        let distB = hypot(tether.pointB.x - anchor.x, tether.pointB.y - anchor.y)
        let distC = hypot(tether.pointC.x - badgeCenter.x, tether.pointC.y - badgeCenter.y)
        let distD = hypot(tether.pointD.x - badgeCenter.x, tether.pointD.y - badgeCenter.y)
        #expect(abs(distA - tether.anchorRadius) < 0.001)
        #expect(abs(distB - tether.anchorRadius) < 0.001)
        #expect(abs(distC - tether.badgeRadius) < 0.001)
        #expect(abs(distD - tether.badgeRadius) < 0.001)

        // At full break distance (64pt), anchor radius clamps at min 2.2pt.
        let fullBreak = try #require(UnreadSwipeClearGeometry.tetherGeometry(
            anchor: anchor,
            badgeCenter: CGPoint(x: 100, y: 680),
            distance: 64,
            decay: 1.0
        ))
        #expect(abs(fullBreak.anchorRadius - 2.2) < 0.001)

        // Zero decay or overlapping points yield nil.
        #expect(UnreadSwipeClearGeometry.tetherGeometry(anchor: anchor, badgeCenter: badgeCenter, distance: 50, decay: 0) == nil)
        #expect(UnreadSwipeClearGeometry.tetherGeometry(anchor: anchor, badgeCenter: anchor, distance: 0, decay: 1) == nil)
    }

    @Test func burstFrameProducesEightDeterministicDropletsAndSoftRing() {
        let origin = CGPoint(x: 140, y: 690)

        let start = UnreadSwipeClearGeometry.burstFrame(origin: origin, progress: 0)
        #expect(start.droplets.count == 8)
        let expectedBaseRadii: [CGFloat] = [3.0, 2.1, 2.7, 2.3, 3.2, 1.9, 2.8, 2.2]
        for (index, droplet) in start.droplets.enumerated() {
            #expect(abs(droplet.center.x - origin.x) < 0.001)
            #expect(abs(droplet.center.y - origin.y) < 0.001)
            #expect(abs(droplet.radius - expectedBaseRadii[index]) < 0.001)
            #expect(abs(droplet.opacity - 1.0) < 0.001)
        }
        #expect(abs(start.ring.radius - 10.0) < 0.001)
        #expect(abs(start.ring.lineWidth - 1.6) < 0.001)
        #expect(abs(start.ring.opacity - 0.36) < 0.001)

        let mid = UnreadSwipeClearGeometry.burstFrame(origin: origin, progress: 0.5)
        let expectedEase = 1.0 - pow(0.5, 3)
        let expectedTravelRadii: [CGFloat] = [28, 22, 33, 24, 30, 21, 34, 26]
        for (index, droplet) in mid.droplets.enumerated() {
            let distance = hypot(droplet.center.x - origin.x, droplet.center.y - origin.y)
            #expect(abs(distance - CGFloat(expectedEase) * expectedTravelRadii[index]) < 0.01)
            #expect(abs(droplet.opacity - 0.75) < 0.001)
        }
        #expect(abs(mid.ring.radius - (10.0 + 20.0 * CGFloat(expectedEase))) < 0.01)

        let end = UnreadSwipeClearGeometry.burstFrame(origin: origin, progress: 1.0)
        for droplet in end.droplets {
            #expect(abs(droplet.radius) < 0.001)
            #expect(abs(droplet.opacity) < 0.001)
        }
        #expect(abs(end.ring.radius - 30.0) < 0.001)
        #expect(abs(end.ring.lineWidth) < 0.001)
        #expect(abs(end.ring.opacity) < 0.001)
        #expect(end.badgeOpacity == 0)
    }

    @Test func reboundFactorStartsAtOneAndSettlesToZero() {
        #expect(abs(UnreadSwipeClearGeometry.reboundFactor(progress: 0) - 1.0) < 0.001)
        #expect(UnreadSwipeClearGeometry.reboundFactor(progress: 1.0) == 0)
    }
}

@MainActor
struct UnreadSwipeClearControllerTests {
    @Test func onlyConversationsAndAdaSupportSwipeClear() {
        #expect(UnreadSwipeClearController.supportsSwipeClear(.conversations))
        #expect(UnreadSwipeClearController.supportsSwipeClear(.ada))
        #expect(!UnreadSwipeClearController.supportsSwipeClear(.workbench))
        #expect(!UnreadSwipeClearController.supportsSwipeClear(.more))
        #expect(!UnreadSwipeClearController.supportsSwipeClear(.notes))
        #expect(!UnreadSwipeClearController.supportsSwipeClear(.library))
        #expect(!UnreadSwipeClearController.supportsSwipeClear(.pinnedSpace("space-1")))

        let controller = UnreadSwipeClearController(armDelaySeconds: 10)
        controller.beginPress(tab: .workbench, location: CGPoint(x: 200, y: 780), unreadCount: 5)
        #expect(controller.phase == .idle)

        controller.beginPress(tab: .conversations, location: CGPoint(x: 80, y: 780), unreadCount: 0)
        #expect(controller.phase == .idle)
    }

    @Test func quickTapSelectsTabAndFastSwipeCancelsWithoutArming() {
        let controller = UnreadSwipeClearController(armDelaySeconds: 10)
        let start = CGPoint(x: 70, y: 790)

        // Quick tap within slop returns .tap.
        controller.beginPress(tab: .conversations, location: start, unreadCount: 3)
        #expect(controller.isTabPressing(.conversations))
        let tapResult = controller.endDrag(location: CGPoint(x: 74, y: 786))
        #expect(tapResult == .tap(.conversations))
        #expect(controller.phase == .idle)
        #expect(controller.armedRevision == 0)

        // Moving > 10pt before arming cancels the press.
        controller.beginPress(tab: .conversations, location: start, unreadCount: 3)
        controller.updateDrag(location: CGPoint(x: 70, y: 775), unreadCount: 3)
        #expect(controller.phase == .idle)
        #expect(controller.endDrag(location: CGPoint(x: 70, y: 760)) == .none)
    }

    @Test func stretchConeGateAndHysteresisTransitions() {
        let controller = UnreadSwipeClearController(armDelaySeconds: 10, reboundDuration: 10, burstDuration: 10)
        let anchor = CGPoint(x: 84, y: 770)
        let start = CGPoint(x: 72, y: 784)
        controller.updateBadgeAnchor(anchor, for: .conversations)

        controller.beginPress(tab: .conversations, location: start, unreadCount: 7)
        #expect(controller.completeArmIfPressing(expectedTab: .conversations))
        #expect(controller.armedRevision == 1)
        #expect(controller.isBadgeDetached(for: .conversations))
        #expect(controller.tabIconScale(for: .conversations, reduceMotion: false) == 0.94)
        #expect(controller.tabIconScale(for: .conversations, reduceMotion: true) == 1.0)

        // Within 4pt deadzone stays armed; past deadzone enters stretching.
        controller.updateDrag(location: CGPoint(x: 72, y: 781), unreadCount: 7)
        #expect(isArmedPhase(controller.phase, tab: .conversations, count: 7))

        controller.updateDrag(location: CGPoint(x: 72, y: 750), unreadCount: 7)
        #expect(isStretchingPhase(controller.phase))

        // Far sideways at 64pt upward stays stretching (outside ±55° cone).
        controller.updateDrag(location: CGPoint(x: 180, y: 720), unreadCount: 7)
        #expect(isStretchingPhase(controller.phase))
        #expect(controller.thresholdRevision == 0)

        // Upward >= 64pt within cone enters thresholdReached, and hysteresis keeps it at 52pt.
        let snapTime = Date(timeIntervalSince1970: 1000)
        controller.updateDrag(location: CGPoint(x: 76, y: 716), unreadCount: 7, now: snapTime)
        #expect(controller.thresholdRevision == 1)
        controller.updateDrag(location: CGPoint(x: 72, y: 732), unreadCount: 8)
        #expect(isThresholdPhase(controller.phase, count: 8))

        // Pulling below 48pt exits back to stretching, while tether stays cleanly broken (no visual pop).
        controller.updateDrag(location: CGPoint(x: 72, y: 740), unreadCount: 8)
        #expect(isStretchingPhase(controller.phase))
        #expect(controller.hasSnappedTether)

        // Re-entering threshold after snap keeps snappedAt == .distantPast so tether doesn't re-animate.
        controller.updateDrag(location: CGPoint(x: 72, y: 710), unreadCount: 8, now: snapTime.addingTimeInterval(1))
        if case let .thresholdReached(_, _, _, _, reenterSnap) = controller.phase {
            #expect(reenterSnap == .distantPast)
        } else {
            Issue.record("Expected .thresholdReached after re-entering above break distance")
        }
    }

    @Test func thresholdReleaseTriggersBurstAndSurvivesOptimisticZeroSync() {
        let controller = UnreadSwipeClearController(armDelaySeconds: 10, reboundDuration: 10, burstDuration: 10)
        let start = CGPoint(x: 72, y: 784)
        controller.updateBadgeAnchor(CGPoint(x: 84, y: 770), for: .conversations)

        controller.beginPress(tab: .conversations, location: start, unreadCount: 8)
        controller.completeArmIfPressing(expectedTab: .conversations)
        let snapTime = Date(timeIntervalSince1970: 1000)
        controller.updateDrag(location: CGPoint(x: 72, y: 714), unreadCount: 8, now: snapTime)
        #expect(controller.thresholdRevision == 1)

        let burstTime = Date(timeIntervalSince1970: 1001)
        let commitResult = controller.endDrag(location: CGPoint(x: 72, y: 714), reduceMotion: false, now: burstTime)
        #expect(commitResult == .committed(tab: .conversations, count: 8))
        #expect(controller.burstRevision == 1)
        if case let .burst(tab, _, count, startedAt) = controller.phase {
            #expect(tab == .conversations)
            #expect(count == 8)
            #expect(startedAt == burstTime)
        } else {
            Issue.record("Expected .burst after release at threshold, got \(controller.phase)")
        }

        // Optimistic clear syncing unreadCount -> 0 during burst must NOT abort burst.
        controller.syncLiveUnreadCount(for: .conversations, count: 0)
        if case .burst = controller.phase {
            // Expected.
        } else {
            Issue.record("Expected .burst to continue when optimistic clear sets count to 0")
        }

        controller.finishTransientPhaseIfActive()
        #expect(controller.phase == .idle)
    }

    private func isArmedPhase(_ phase: UnreadSwipeClearPhase, tab: MobileTab, count: Int) -> Bool {
        if case let .armed(activeTab, _, activeCount) = phase {
            return activeTab == tab && activeCount == count
        }
        return false
    }

    private func isStretchingPhase(_ phase: UnreadSwipeClearPhase) -> Bool {
        if case .stretching = phase {
            return true
        }
        return false
    }

    private func isThresholdPhase(_ phase: UnreadSwipeClearPhase, count: Int) -> Bool {
        if case let .thresholdReached(_, _, _, activeCount, _) = phase {
            return activeCount == count
        }
        return false
    }

    @Test func cancelReboundReduceMotionAndSystemCancel() {
        let controller = UnreadSwipeClearController(armDelaySeconds: 10, reboundDuration: 10, burstDuration: 10)
        let start = CGPoint(x: 160, y: 790)
        controller.updateBadgeAnchor(CGPoint(x: 173, y: 776), for: .ada)

        // Release while stretching triggers rebound.
        controller.beginPress(tab: .ada, location: start, unreadCount: 2)
        controller.completeArmIfPressing()
        controller.updateDrag(location: CGPoint(x: 160, y: 755), unreadCount: 2)
        let reboundResult = controller.endDrag(location: CGPoint(x: 160, y: 755), reduceMotion: false)
        #expect(reboundResult == .rebounded)
        if case .rebounding = controller.phase {
            #expect(controller.burstRevision == 0)
        } else {
            Issue.record("Expected .rebounding, got \(controller.phase)")
        }

        // System cancel resets immediately.
        controller.showToast("已清除 Ada 未读")
        #expect(controller.toast != nil)
        controller.cancel()
        #expect(controller.phase == .idle)
        #expect(controller.toast != nil)

        controller.cancel(dismissToast: true)
        #expect(controller.toast == nil)

        // Reduce motion skips burst phase and returns directly to .idle on commit.
        controller.beginPress(tab: .ada, location: start, unreadCount: 4)
        controller.completeArmIfPressing()
        controller.updateDrag(location: CGPoint(x: 160, y: 710), unreadCount: 4)
        let commitReduced = controller.endDrag(location: CGPoint(x: 160, y: 710), reduceMotion: true)
        #expect(commitReduced == .committed(tab: .ada, count: 4))
        #expect(controller.phase == .idle)
        #expect(controller.burstRevision == 1)
    }

    @Test func floatingTabBarReportsBadgeAnchorsInRootCoordinateSpace() throws {
        let controller = UnreadSwipeClearController()
        let configuration = try GatewayConfiguration(
            baseURL: #require(URL(string: "https://gateway.example.invalid")),
            token: "test-token"
        )
        let hostView = VStack(spacing: 0) {
            Spacer()
            FloatingTabBar(
                configuration: configuration,
                selectedTab: .conversations,
                assistant: nil,
                assistantUnread: 3,
                assistantWorking: false,
                conversationsUnread: 9,
                pendingAttention: 2,
                bottomPadding: 18,
                onSelect: { _ in },
                swipeClearController: controller
            )
        }
        .frame(width: 393, height: 852)
        .coordinateSpace(name: UnreadSwipeClearGeometry.coordinateSpaceName)
        .overlay {
            UnreadSwipeClearOverlay(controller: controller)
        }

        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        let host = UIHostingController(rootView: hostView)
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.08))

        let convAnchor = try #require(controller.badgeAnchors[.conversations])
        let adaAnchor = try #require(controller.badgeAnchors[.ada])
        #expect(convAnchor.x > 0 && convAnchor.x < 393)
        #expect(convAnchor.y > 700 && convAnchor.y < 852)
        #expect(adaAnchor.x > convAnchor.x && adaAnchor.x < 393)
        #expect(controller.badgeAnchors[.workbench] == nil)

        window.isHidden = true
        window.rootViewController = nil
    }
}
