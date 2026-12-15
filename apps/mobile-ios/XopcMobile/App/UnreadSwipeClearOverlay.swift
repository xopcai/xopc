import SwiftUI

/// Full-screen non-interactive overlay rendered above the root shell tabs to draw the
/// quadratic Bezier liquid tether, lifted unread badge, guidance capsule, burst droplets, and toast.
struct UnreadSwipeClearOverlay: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let controller: UnreadSwipeClearController
    var assistantName: String?
    var bottomInset: CGFloat = 72

    @State private var containerWidth: CGFloat = 393
    @State private var activeSnapDate: Date?

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    var body: some View {
        ZStack(alignment: .topLeading) {
            gestureLayer
            toastLayer
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
            if width > 0 {
                containerWidth = width
            }
        }
        .task(id: thresholdSnappedAt) {
            guard let snappedAt = thresholdSnappedAt, !reduceMotion else {
                activeSnapDate = nil
                return
            }
            activeSnapDate = snappedAt
            try? await Task.sleep(for: .seconds(UnreadSwipeClearGeometry.tetherSnapDuration + 0.02))
            guard !Task.isCancelled else { return }
            if activeSnapDate == snappedAt {
                activeSnapDate = nil
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .sensoryFeedback(.impact(weight: .light, intensity: 0.7), trigger: controller.armedRevision)
        .sensoryFeedback(.impact(weight: .medium), trigger: controller.thresholdRevision)
        .sensoryFeedback(.success, trigger: controller.burstRevision)
    }

    private var thresholdSnappedAt: Date? {
        if case let .thresholdReached(_, _, _, _, snappedAt) = controller.phase {
            return snappedAt
        }
        return nil
    }

    @ViewBuilder
    private var gestureLayer: some View {
        switch controller.phase {
        case .idle, .pressing:
            EmptyView()

        case let .armed(tab, anchor, count):
            let badgeCenter = UnreadSwipeClearGeometry.liftedBadgeCenter(anchor: anchor, offset: .zero)
            activeFloatingElements(
                tab: tab,
                badgeCenter: badgeCenter,
                count: count,
                thresholdReached: false
            )

        case let .stretching(tab, anchor, currentOffset, count):
            let badgeCenter = UnreadSwipeClearGeometry.liftedBadgeCenter(anchor: anchor, offset: currentOffset)
            if !reduceMotion, !controller.hasSnappedTether {
                tetherCanvas(anchor: anchor, badgeCenter: badgeCenter, decay: 1.0)
            }
            activeFloatingElements(
                tab: tab,
                badgeCenter: badgeCenter,
                count: count,
                thresholdReached: false
            )

        case let .thresholdReached(tab, anchor, currentOffset, count, snappedAt):
            let badgeCenter = UnreadSwipeClearGeometry.liftedBadgeCenter(anchor: anchor, offset: currentOffset)
            if !reduceMotion, snappedAt != .distantPast, activeSnapDate == snappedAt {
                TimelineView(.animation) { context in
                    let elapsed = max(0, context.date.timeIntervalSince(snappedAt))
                    let decay = max(0, 1.0 - elapsed / UnreadSwipeClearGeometry.tetherSnapDuration)
                    tetherCanvas(anchor: anchor, badgeCenter: badgeCenter, decay: CGFloat(decay))
                }
            }
            activeFloatingElements(
                tab: tab,
                badgeCenter: badgeCenter,
                count: count,
                thresholdReached: true
            )

        case let .rebounding(_, anchor, fromOffset, count):
            if !reduceMotion {
                let startedAt = controller.reboundStartedAt ?? .now
                TimelineView(.animation) { context in
                    let elapsed = max(0, context.date.timeIntervalSince(startedAt))
                    let progress = min(1.0, elapsed / UnreadSwipeClearGeometry.reboundDuration)
                    let factor = UnreadSwipeClearGeometry.reboundFactor(progress: progress)
                    let currentCenter = CGPoint(
                        x: anchor.x + fromOffset.width * factor,
                        y: anchor.y + (UnreadSwipeClearGeometry.armedLiftOffset + fromOffset.height) * factor
                    )
                    let badgeScale = 1.0 + 0.14 * max(0, factor)
                    ZStack(alignment: .topLeading) {
                        if !controller.hasSnappedTether {
                            tetherCanvas(anchor: anchor, badgeCenter: currentCenter, decay: max(0, factor))
                        }
                        floatingCountBadge(count)
                            .scaleEffect(badgeScale)
                            .position(currentCenter)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                }
            }

        case let .burst(_, releasePoint, count, startedAt):
            if !reduceMotion {
                TimelineView(.animation) { context in
                    let elapsed = max(0, context.date.timeIntervalSince(startedAt))
                    let progress = min(1.0, elapsed / UnreadSwipeClearGeometry.burstDuration)
                    let frame = UnreadSwipeClearGeometry.burstFrame(origin: releasePoint, progress: progress)
                    ZStack(alignment: .topLeading) {
                        burstCanvas(frame: frame)
                        if frame.badgeOpacity > 0.01 {
                            floatingCountBadge(count)
                                .scaleEffect(frame.badgeScale)
                                .opacity(frame.badgeOpacity)
                                .position(releasePoint)
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                }
            }
        }
    }
}

private extension UnreadSwipeClearOverlay {
    @ViewBuilder
    func activeFloatingElements(
        tab: MobileTab,
        badgeCenter: CGPoint,
        count: Int,
        thresholdReached: Bool
    ) -> some View {
        let badgeScale: CGFloat = reduceMotion ? 1.0 : (thresholdReached ? 1.18 : 1.14)
        let hintVerticalOffset: CGFloat = thresholdReached ? 38 : 34
        let clampedHintX = min(max(92, badgeCenter.x), max(92, containerWidth - 92))
        let clampedHintY = max(44, badgeCenter.y - hintVerticalOffset)

        ZStack {
            if !reduceMotion {
                Capsule()
                    .fill(mobileTheme.action.opacity(thresholdReached ? 0.22 : 0.15))
                    .frame(width: count > 9 ? 34 : 26, height: 24)
                    .scaleEffect(badgeScale)
            }
            floatingCountBadge(count)
                .scaleEffect(badgeScale)
        }
        .animation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion), value: thresholdReached)
        .position(badgeCenter)

        hintCapsule(for: tab, count: count, thresholdReached: thresholdReached)
            .position(x: clampedHintX, y: clampedHintY)
            .animation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion), value: thresholdReached)
    }

    private func tetherCanvas(anchor: CGPoint, badgeCenter: CGPoint, decay: CGFloat) -> some View {
        Canvas { context, _ in
            let distance = hypot(badgeCenter.x - anchor.x, badgeCenter.y - anchor.y)
            guard let tether = UnreadSwipeClearGeometry.tetherGeometry(
                anchor: anchor,
                badgeCenter: badgeCenter,
                distance: distance,
                decay: decay
            ) else {
                return
            }

            let fillStyle = GraphicsContext.Shading.color(mobileTheme.action)

            let anchorRect = CGRect(
                x: tether.anchorCenter.x - tether.anchorRadius,
                y: tether.anchorCenter.y - tether.anchorRadius,
                width: tether.anchorRadius * 2,
                height: tether.anchorRadius * 2
            )
            context.fill(Path(ellipseIn: anchorRect), with: fillStyle)

            var neckPath = Path()
            neckPath.move(to: tether.pointA)
            neckPath.addQuadCurve(to: tether.pointD, control: tether.controlPoint)
            neckPath.addLine(to: tether.pointC)
            neckPath.addQuadCurve(to: tether.pointB, control: tether.controlPoint)
            neckPath.closeSubpath()
            context.fill(neckPath, with: fillStyle)

            let badgeBaseRect = CGRect(
                x: tether.badgeCenter.x - tether.badgeRadius,
                y: tether.badgeCenter.y - tether.badgeRadius,
                width: tether.badgeRadius * 2,
                height: tether.badgeRadius * 2
            )
            context.fill(Path(ellipseIn: badgeBaseRect), with: fillStyle)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func burstCanvas(frame: UnreadSwipeClearGeometry.BurstFrame) -> some View {
        Canvas { context, _ in
            if frame.ring.opacity > 0.005, frame.ring.lineWidth > 0.05 {
                let ringRect = CGRect(
                    x: frame.ring.center.x - frame.ring.radius,
                    y: frame.ring.center.y - frame.ring.radius,
                    width: frame.ring.radius * 2,
                    height: frame.ring.radius * 2
                )
                context.stroke(
                    Path(ellipseIn: ringRect),
                    with: .color(mobileTheme.action.opacity(frame.ring.opacity)),
                    lineWidth: frame.ring.lineWidth
                )
            }

            for droplet in frame.droplets where droplet.radius > 0.1 && droplet.opacity > 0.005 {
                let dropletRect = CGRect(
                    x: droplet.center.x - droplet.radius,
                    y: droplet.center.y - droplet.radius,
                    width: droplet.radius * 2,
                    height: droplet.radius * 2
                )
                context.fill(
                    Path(ellipseIn: dropletRect),
                    with: .color(mobileTheme.action.opacity(droplet.opacity))
                )
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func floatingCountBadge(_ count: Int) -> some View {
        Text(verbatim: count > 99 ? "99+" : String(count))
            .font(.caption2.weight(.bold))
            .monospacedDigit()
            .foregroundStyle(mobileTheme.onAction)
            .padding(.horizontal, count > 9 ? 5 : 4)
            .frame(minWidth: 16, minHeight: 16)
            .background(mobileTheme.action, in: Capsule())
    }

    private func hintCapsule(for tab: MobileTab, count: Int, thresholdReached: Bool) -> some View {
        let label = hintText(for: tab, count: count, thresholdReached: thresholdReached)
        return Text(verbatim: label)
            .font(.caption.weight(thresholdReached ? .semibold : .medium))
            .foregroundStyle(thresholdReached ? mobileTheme.action : mobileTheme.secondary)
            .lineLimit(1)
            .fixedSize()
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(thresholdReached ? mobileTheme.accentSoft : mobileTheme.panel, in: Capsule())
    }

    private func hintText(for tab: MobileTab, count: Int, thresholdReached: Bool) -> String {
        guard thresholdReached else {
            return isZh ? "上滑清除未读" : "Swipe up to clear"
        }
        switch tab {
        case .ada:
            let trimmedName = (assistantName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let name = trimmedName.isEmpty ? "Ada" : trimmedName
            return isZh ? "松手清除 \(name) 未读" : "Release to clear \(name) unread"
        default:
            return isZh ? "松手清除 \(count) 条未读" : "Release to clear \(count) unread"
        }
    }

    private var toastLayer: some View {
        VStack {
            Spacer(minLength: 0)
            if let toast = controller.toast {
                HStack(spacing: 8) {
                    Image(systemName: toast.isError ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(toast.isError ? mobileTheme.danger : mobileTheme.action)
                    Text(verbatim: toast.message)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(toast.isError ? mobileTheme.danger : mobileTheme.foreground)
                        .lineLimit(2)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(toast.isError ? mobileTheme.dangerSoft : mobileTheme.panel, in: Capsule())
                .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                .padding(.bottom, bottomInset)
                .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .animation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion), value: controller.toast?.id)
    }
}
