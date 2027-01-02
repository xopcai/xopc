import SwiftUI
import UIKit

struct SidebarStatusDot: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    let indicator: SidebarConversationIndicator
    var animate = true

    private var shouldAnimate: Bool {
        indicator == .running && animate && !reduceMotion && scenePhase == .active
    }

    var body: some View {
        switch indicator {
        case .none:
            EmptyView()
        case .running:
            TimelineView(.animation(paused: !shouldAnimate)) { timeline in
                let active = shouldAnimate
                let elapsed = active ? timeline.date.timeIntervalSinceReferenceDate : 0
                let rawProgress = active ? elapsed.truncatingRemainder(dividingBy: 1.4) / 1.4 : 0
                let progress = rawProgress < 0 ? rawProgress + 1 : rawProgress
                let eased = 1 - (1 - progress) * (1 - progress)
                ZStack {
                    if active {
                        Circle()
                            .fill(mobileTheme.action.opacity((1 - eased) * 0.7))
                            .frame(width: 6.5, height: 6.5)
                            .scaleEffect(1 + 0.9 * eased)
                    } else {
                        Circle()
                            .fill(mobileTheme.action.opacity(0.26))
                            .frame(width: 11, height: 11)
                    }
                    Circle()
                        .fill(mobileTheme.action)
                        .frame(width: 6.5, height: 6.5)
                }
                .frame(width: 10, height: 10)
            }
            .accessibilityHidden(true)
        case .completed:
            Circle()
                .fill(mobileTheme.success)
                .frame(width: 7, height: 7)
                .frame(width: 10, height: 10)
                .accessibilityHidden(true)
        }
    }
}

struct SidebarConversationRowLabel: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let name: String
    let projectName: String?
    let relativeTime: String
    let selected: Bool
    let menuTarget: Bool
    let indicator: SidebarConversationIndicator
    var animateIndicator = true
    var isAutomationRun = false
    var isAutomationSetup = false
    var activeScheduleMode: String?
    var channelIconPath: String?
    var gatewayOrigin: URL?
    var spotlight = false

    var body: some View {
        let cornerRadius = mobileTheme.corner(spotlight ? 12 : 10)
        HStack(spacing: 8) {
            if indicator != .none {
                SidebarStatusDot(indicator: indicator, animate: animateIndicator)
            }
            if let channelIconPath, let gatewayOrigin {
                CapabilityLogo(reference: channelIconPath, origin: gatewayOrigin, label: "", symbol: "bubble.left",
                               extent: 18, cornerRadius: 9, symbolSize: 11)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: name)
                    .font(.subheadline.weight(selected || spotlight ? .semibold : .regular))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                if let projectName, !projectName.isEmpty {
                    Text(verbatim: projectName)
                        .font(.caption2)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let mode = activeScheduleMode {
                Image(systemName: mode == "direct" ? "clock" : "eye")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(.green)
                    .accessibilityHidden(true)
            }
            if isAutomationSetup {
                Image(systemName: "bolt")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .accessibilityHidden(true)
            } else if isAutomationRun {
                Image(systemName: "clock")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .accessibilityHidden(true)
            }
            if !relativeTime.isEmpty {
                Text(verbatim: relativeTime)
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(mobileTheme.secondary.opacity(0.85))
            }
        }
        .frame(minHeight: projectName == nil ? 42 : 48)
        .padding(.horizontal, 10)
        .contentShape(.rect)
        .background(
            spotlight ? mobileTheme.panel : menuTarget ? mobileTheme.active : selected ? mobileTheme.accentSoft : .clear,
            in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        )
        .overlay {
            if spotlight {
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .stroke(mobileTheme.border, lineWidth: 0.5)
            }
        }
    }
}

struct SidebarConversationMenuAnchor: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? {
        nil
    }

    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}

struct SidebarDisplayOptionsAnchor: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? {
        nil
    }

    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}

struct SidebarConversationButtonStyle: PrimitiveButtonStyle {
    let onLongPress: () -> Void
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.gesture(LongPressGesture(minimumDuration: 0.3, maximumDistance: 12).exclusively(before: TapGesture()).onEnded {
            if case .first = $0 {
                onLongPress()
            } else {
                configuration.trigger()
            }
        })
    }
}

struct SidebarConversationMenuLayout: Layout {
    let row: CGRect
    func sizeThatFits(proposal: ProposedViewSize, subviews _: Subviews, cache _: inout ()) -> CGSize {
        proposal.replacingUnspecifiedDimensions()
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        guard let first = subviews.first else { return }
        let spotlight: LayoutSubview? = subviews.count >= 2 ? first : nil
        let menu = subviews.count >= 2 ? subviews[1] : first
        let topSafe: CGFloat = 8
        let bottom = max(topSafe + 120, bounds.height - 60)

        let anchorMinY: CGFloat
        let anchorMaxY: CGFloat
        if let spotlight {
            let spotlightHeight = max(row.height, spotlight.sizeThatFits(.init(width: row.width, height: nil)).height)
            let clampedRowY = max(topSafe, min(row.minY, bottom - spotlightHeight))
            spotlight.place(
                at: CGPoint(x: bounds.minX + row.minX, y: bounds.minY + clampedRowY),
                anchor: .topLeading,
                proposal: .init(width: row.width, height: spotlightHeight)
            )
            anchorMinY = clampedRowY
            anchorMaxY = clampedRowY + spotlightHeight
        } else {
            anchorMinY = row.minY
            anchorMaxY = row.maxY
        }

        let width = min(240, max(1, bounds.width - 24))
        let gap: CGFloat = 8
        let naturalHeight = menu.sizeThatFits(.init(width: width, height: nil)).height
        let spaceBelow = max(0, bottom - (anchorMaxY + gap))
        let spaceAbove = max(0, (anchorMinY - gap) - topSafe)
        let placeBelow = spaceBelow >= naturalHeight || spaceBelow >= spaceAbove
        let sideSpace = placeBelow ? spaceBelow : spaceAbove
        let maxHeight = sideSpace >= 120 ? sideSpace : max(120, bottom - topSafe)
        let height = min(maxHeight, naturalHeight)
        let rawMenuY = placeBelow ? anchorMaxY + gap : anchorMinY - gap - height
        let menuY = max(topSafe, min(rawMenuY, bottom - height))
        menu.place(at: CGPoint(x: bounds.minX + min(max(12, row.minX), bounds.width - width - 12),
                               y: bounds.minY + menuY),
                   anchor: .topLeading, proposal: .init(width: width, height: height))
    }
}

struct SidebarSecondaryClick: UIViewRepresentable {
    var enabled: Bool
    let action: () -> Void
    func makeUIView(context _: Context) -> Region {
        let region = Region(); region.isUserInteractionEnabled = false; return region
    }

    func updateUIView(_ region: Region, context _: Context) {
        region.onClick = enabled ? action : nil
    }

    final class Region: UIView, UIGestureRecognizerDelegate {
        var onClick: (() -> Void)? {
            didSet { syncGestureRegistration() }
        }

        private lazy var secondaryTap: UITapGestureRecognizer = {
            let tap = UITapGestureRecognizer(target: self, action: #selector(activate))
            tap.buttonMaskRequired = .secondary
            tap.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)]
            tap.cancelsTouchesInView = false
            tap.delegate = self
            return tap
        }()

        override func didMoveToWindow() {
            super.didMoveToWindow()
            syncGestureRegistration()
        }

        private func syncGestureRegistration() {
            let targetWindow = onClick != nil ? window : nil
            guard secondaryTap.view !== targetWindow else { return }
            secondaryTap.view?.removeGestureRecognizer(secondaryTap)
            targetWindow?.addGestureRecognizer(secondaryTap)
        }

        func gestureRecognizer(_: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard touch.type == .indirectPointer, onClick != nil, bounds.contains(touch.location(in: self)) else { return false }
            var ancestor = superview
            while let view = ancestor {
                if view.clipsToBounds, !view.bounds.contains(touch.location(in: view)) {
                    return false
                }
                ancestor = view.superview
            }
            return true
        }

        @objc private func activate() {
            onClick?()
        }
    }
}

struct SidebarProjectGroupBlock<RowContent: View>: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let group: SidebarProjectGroup
    let isCollapsed: Bool
    let isExpanded: Bool
    let isLoadingMore: Bool
    let unpinned: [ConversationSummary]
    let selectedConversationID: String?
    let hasRunning: Bool
    let hasUnread: Bool
    var animateIndicator = true
    let onToggleCollapsed: () -> Void
    let onToggleExpanded: () -> Void
    @ViewBuilder let rowContent: (ConversationSummary) -> RowContent

    var body: some View {
        let activeIdx = selectedConversationID.flatMap { id in unpinned.firstIndex(where: { $0.key == id }) }
        let hasActive = activeIdx != nil
        let baseLimit = hasActive ? SidebarPreferencesStore.activeProjectPreviewLimit : SidebarPreferencesStore.defaultProjectPreviewLimit
        let previewLimit = activeIdx.map { max(baseLimit, $0 + 1) } ?? baseLimit
        let visible = isExpanded ? unpinned : Array(unpinned.prefix(previewLimit))
        let pinnedInGroup = group.sessions.count - unpinned.count
        let totalUnpinned = max(unpinned.count, group.sessionTotal - pinnedInGroup)
        let remaining = max(0, totalUnpinned - visible.count)
        let canToggleMore = group.sessionHasMore || unpinned.count > visible.count || (isExpanded && unpinned.count > previewLimit)
        let showLess = isExpanded && !group.sessionHasMore && unpinned.count > previewLimit

        VStack(alignment: .leading, spacing: 2) {
            SidebarProjectHeaderView(
                project: group.project, isCollapsed: isCollapsed, hasActiveSession: hasActive,
                totalCount: totalUnpinned, hasRunning: hasRunning, hasUnread: hasUnread,
                animateIndicator: animateIndicator,
                onToggle: onToggleCollapsed
            )
            if !isCollapsed, !visible.isEmpty || canToggleMore {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(visible) { rowContent($0) }
                    if canToggleMore {
                        moreToggle(showLess: showLess, remaining: remaining)
                    }
                }
                .padding(.leading, 12)
                .overlay(alignment: .leading) {
                    Rectangle().fill(mobileTheme.border).frame(width: 1).padding(.leading, 14)
                }
                .padding(.bottom, 8)
            }
        }
    }

    private func moreToggle(showLess: Bool, remaining: Int) -> some View {
        Button(action: onToggleExpanded) {
            HStack(spacing: 6) {
                if isLoadingMore {
                    ProgressView().controlSize(.mini)
                } else {
                    Image(systemName: showLess ? "chevron.up" : "chevron.down").font(.caption2.weight(.semibold))
                }
                Text(showLess ? "收起" : (remaining > 0 ? "展开其余 \(remaining) 条" : "展开更多"))
                    .font(.caption.weight(.medium))
                Spacer(minLength: 0)
            }
            .foregroundStyle(mobileTheme.secondary)
            .padding(.horizontal, 10)
            .frame(minHeight: 32)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

struct SidebarConversationMenu: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let conversation: ConversationSummary
    let canMarkRead: Bool
    let canDelete: Bool
    let onAction: (SidebarConversationAction) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                if conversation.status == "archived" {
                    actionButton(.unarchive, "取消归档", icon: "tray.and.arrow.up")
                } else {
                    if canMarkRead {
                        actionButton(.markRead, "标为已读", icon: "checkmark.circle", emphasized: true)
                    }
                    if conversation.status == "pinned" {
                        actionButton(.unpin, "取消置顶", icon: "pin.slash")
                    } else {
                        actionButton(.pin, "置顶", icon: "pin")
                    }
                    actionButton(.rename, "重命名", icon: "pencil")
                    actionButton(.share, "分享", icon: "square.and.arrow.up")
                    actionButton(.archive, "归档", icon: "archivebox")
                }
            }
            .padding(6)

            MobileFloatingMenuDangerDivider()

            VStack(alignment: .leading, spacing: 0) {
                actionButton(
                    .delete,
                    "删除",
                    icon: "trash",
                    enabled: canDelete,
                    disabledBadge: canDelete ? nil : "运行中"
                )
            }
            .padding(6)
        }
    }

    private func actionButton(
        _ action: SidebarConversationAction,
        _ title: LocalizedStringKey,
        icon: String,
        emphasized: Bool = false,
        enabled: Bool = true,
        disabledBadge: LocalizedStringKey? = nil
    ) -> some View {
        let tint: Color = {
            if !enabled {
                return mobileTheme.foreground.opacity(MobileDesignTokens.disabledOpacity)
            }
            if action == .delete {
                return mobileTheme.danger
            }
            if emphasized {
                return mobileTheme.action
            }
            return mobileTheme.foreground
        }()
        return Button(role: action == .delete ? .destructive : nil) {
            onAction(action)
        } label: {
            HStack(spacing: 10) {
                Label { Text(title) } icon: { Image(systemName: icon).frame(width: 22) }
                    .font(.body)
                    .foregroundStyle(tint)
                Spacer(minLength: 8)
                if let disabledBadge {
                    Text(disabledBadge)
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(mobileTheme.grouped, in: Capsule())
                }
            }
            .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
            .padding(.horizontal, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .accessibilityIdentifier("chat-sidebar-action-\(action.rawValue)")
    }
}
