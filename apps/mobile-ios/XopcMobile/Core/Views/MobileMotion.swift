import SwiftUI
import UIKit

/// Unified Calm-Intelligence motion timing tokens aligned across iOS, Android, and HarmonyOS.
enum MobileMotion {
    static let microDuration: Double = 0.14
    static let exitDuration: Double = 0.18
    static let standardDuration: Double = 0.22
    static let pagerDuration: Double = 0.23
    static let emphasisDuration: Double = 0.28
    static let skeletonDuration: Double = 1.2

    static func duration(_ seconds: Double, reduceMotion: Bool) -> Double {
        if reduceMotion || seconds <= 0 {
            return 0
        }
        return seconds
    }

    static func standardCurve(duration: Double = standardDuration) -> Animation {
        .timingCurve(0.32, 0.72, 0, 1, duration: duration)
    }

    static func animation(_ seconds: Double = standardDuration, reduceMotion: Bool) -> Animation? {
        let resolved = duration(seconds, reduceMotion: reduceMotion)
        return resolved > 0 ? standardCurve(duration: resolved) : nil
    }

    /// Critically-damped spring for smooth, overshoot-free chrome transitions.
    static func spring(reduceMotion: Bool) -> Animation? {
        reduceMotion ? nil : .spring(response: 0.36, dampingFraction: 1.0)
    }

    /// Snappy spring used for composer expansion/collapse and send button morphs.
    static func composerSpring(reduceMotion: Bool) -> Animation? {
        reduceMotion ? nil : .spring(response: 0.30, dampingFraction: 0.82)
    }

    /// Velocity-friendly spring for floating PiP / card corner snapping.
    static func pipSnapSpring(reduceMotion: Bool) -> Animation? {
        reduceMotion ? nil : .spring(response: 0.34, dampingFraction: 0.86)
    }

    static func pagerAnimated(reduceMotion: Bool, distance: Int = 1) -> Bool {
        !reduceMotion && abs(distance) == 1
    }

    static func pagerAnimation(reduceMotion: Bool, distance: Int = 1) -> Animation? {
        pagerAnimated(reduceMotion: reduceMotion, distance: distance)
            ? standardCurve(duration: pagerDuration)
            : nil
    }

    static func perform(_ seconds: Double = standardDuration, reduceMotion: Bool, _ body: () -> Void) {
        withAnimation(animation(seconds, reduceMotion: reduceMotion), body)
    }

    static func performSpring(_ spring: Animation?, _ body: () -> Void) {
        withAnimation(spring, body)
    }
}

/// Centralized pre-warmed haptic feedback dispatcher for tactile micro-interactions.
@MainActor
enum MobileHaptics {
    private static let lightGenerator = UIImpactFeedbackGenerator(style: .light)
    private static let mediumGenerator = UIImpactFeedbackGenerator(style: .medium)
    private static let rigidGenerator = UIImpactFeedbackGenerator(style: .rigid)
    private static let selectionGenerator = UISelectionFeedbackGenerator()
    private static let notificationGenerator = UINotificationFeedbackGenerator()

    static func light() {
        lightGenerator.impactOccurred()
        lightGenerator.prepare()
    }

    static func medium() {
        mediumGenerator.impactOccurred()
        mediumGenerator.prepare()
    }

    static func rigid(intensity: CGFloat = 0.8) {
        rigidGenerator.impactOccurred(intensity: intensity)
        rigidGenerator.prepare()
    }

    static func selection() {
        selectionGenerator.selectionChanged()
        selectionGenerator.prepare()
    }

    static func success() {
        notificationGenerator.notificationOccurred(.success)
        notificationGenerator.prepare()
    }

    static func warning() {
        notificationGenerator.notificationOccurred(.warning)
        notificationGenerator.prepare()
    }
}

/// Lifecycle-safe directional shimmer sweep honoring Reduce Motion without duplicating content views.
private struct MobileShimmerModifier: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    let active: Bool

    func body(content: Content) -> some View {
        let running = active && !reduceMotion
        content
            .overlay {
                if running {
                    TimelineView(.animation(paused: !running)) { timeline in
                        GeometryReader { proxy in
                            let period = MobileMotion.skeletonDuration * 1.15
                            let progress = (timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: period)) / period
                            let normalized = progress < 0 ? progress + 1.0 : progress
                            let bandWidth = max(proxy.size.width * 0.55, 64)
                            let travel = proxy.size.width + bandWidth * 2
                            let highlight = colorScheme == .dark ? Color.white.opacity(0.14) : Color.white.opacity(0.42)
                            LinearGradient(
                                stops: [
                                    .init(color: .clear, location: 0.0),
                                    .init(color: highlight, location: 0.45),
                                    .init(color: .clear, location: 1.0)
                                ],
                                startPoint: .leading,
                                endPoint: .trailing
                            )
                            .frame(width: bandWidth)
                            .offset(x: normalized * travel - bandWidth)
                        }
                    }
                    .allowsHitTesting(false)
                    .blendMode(.sourceAtop)
                }
            }
            .compositingGroup()
            .opacity(active && reduceMotion ? 0.72 : 1)
    }
}

extension View {
    func mobileShimmer(active: Bool = true) -> some View {
        modifier(MobileShimmerModifier(active: active))
    }
}
