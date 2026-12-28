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

    static func light(intensity: CGFloat = 0.7) {
        lightGenerator.impactOccurred(intensity: intensity)
    }

    static func medium() {
        mediumGenerator.impactOccurred()
    }

    static func rigid(intensity: CGFloat = 0.8) {
        rigidGenerator.impactOccurred(intensity: intensity)
    }

    static func selection() {
        selectionGenerator.selectionChanged()
    }

    static func success() {
        notificationGenerator.notificationOccurred(.success)
    }

    static func warning() {
        notificationGenerator.notificationOccurred(.warning)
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

/// Animatable vertical reveal layout that keeps its child anchored to the top edge while
/// interpolating height in-place (`0 -> naturalHeight`) so disclosures unfold directly below
/// their trigger without sliding in from an ancestor container's top edge.
struct MobileVerticalRevealLayout: Layout {
    var progress: CGFloat

    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        guard let subview = subviews.first else {
            return CGSize(width: proposal.width ?? 0, height: 0)
        }
        let natural = subview.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
        let clamped = max(0, min(1, progress))
        return CGSize(width: natural.width, height: natural.height * clamped)
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        guard let subview = subviews.first else { return }
        let natural = subview.sizeThatFits(ProposedViewSize(width: bounds.width, height: nil))
        subview.place(
            at: CGPoint(x: bounds.minX, y: bounds.minY),
            anchor: .topLeading,
            proposal: ProposedViewSize(width: bounds.width, height: natural.height)
        )
    }
}

/// In-place top-anchored disclosure reveal aligned with HarmonyOS/Android motion tokens
/// (`standardDuration` 220ms expand, `exitDuration` 180ms collapse, cubic-bezier `0.32, 0.72, 0, 1`).
struct MobileDisclosureReveal<Content: View>: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let isExpanded: Bool
    private let content: () -> Content

    @State private var isMounted: Bool
    @State private var revealProgress: CGFloat

    init(isExpanded: Bool, @ViewBuilder content: @escaping () -> Content) {
        self.isExpanded = isExpanded
        self.content = content
        _isMounted = State(initialValue: isExpanded)
        _revealProgress = State(initialValue: isExpanded ? 1 : 0)
    }

    var body: some View {
        MobileVerticalRevealLayout(progress: revealProgress) {
            if isMounted {
                content()
                    .transition(.identity)
            }
        }
        .opacity(revealProgress)
        .clipped()
        .allowsHitTesting(isExpanded)
        .accessibilityHidden(!isExpanded)
        .onChange(of: isExpanded) { _, expanded in
            if expanded {
                isMounted = true
                if let animation = MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                    withAnimation(animation) {
                        revealProgress = 1
                    }
                } else {
                    revealProgress = 1
                }
            } else if let animation = MobileMotion.animation(MobileMotion.exitDuration, reduceMotion: reduceMotion) {
                withAnimation(animation, completionCriteria: .logicallyComplete) {
                    revealProgress = 0
                } completion: {
                    if !isExpanded {
                        isMounted = false
                    }
                }
            } else {
                revealProgress = 0
                isMounted = false
            }
        }
    }
}
