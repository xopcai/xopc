import SwiftUI
import UIKit

struct SidebarWorkspaceSwitcher {
    let name: String
    let isCloud: Bool
    let action: () -> Void
}

struct SidebarWorkspaceSwitcherPill: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let workspace: SidebarWorkspaceSwitcher

    var body: some View {
        Button(action: workspace.action) {
            HStack(spacing: 10) {
                Image(systemName: workspace.isCloud ? "icloud.fill" : "laptopcomputer")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(workspace.isCloud ? mobileTheme.action : mobileTheme.foreground)
                    .frame(width: 28, height: 28)
                    .background(workspace.isCloud ? mobileTheme.accentSoft : mobileTheme.input, in: Circle())
                Text(workspace.name)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.tertiary)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, minHeight: 40)
            .background(mobileTheme.grouped, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(AppLocalization.string("sidebar_switch_connection", locale: locale))
        .accessibilityIdentifier("chat-sidebar-workspace-switcher")
    }
}

struct SidebarConversationRowLabel: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let name: String
    let projectName: String?
    let relativeTime: String
    let selected: Bool
    let menuTarget: Bool
    let showsIndicator: Bool
    var isAutomationRun = false
    var isAutomationSetup = false
    var activeScheduleMode: String?

    var body: some View {
        HStack(spacing: 8) {
            if showsIndicator {
                Circle().fill(mobileTheme.action).frame(width: 7, height: 7).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: name)
                    .font(.subheadline.weight(selected ? .semibold : .regular))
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
        .background(menuTarget ? mobileTheme.active : selected ? mobileTheme.accentSoft : .clear,
                    in: .rect(cornerRadius: mobileTheme.corner(10)))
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
        guard let menu = subviews.first else { return }
        let width = min(220, max(1, bounds.width - 24))
        let bottom = max(12, bounds.height - 60)
        let height = min(bottom - 8, menu.sizeThatFits(.init(width: width, height: nil)).height)
        let below = row.maxY + 6
        let above = row.minY - height - 6
        let menuY = below + height <= bottom || above < 8 ? below : above
        menu.place(at: CGPoint(x: bounds.minX + min(max(12, row.minX), bounds.width - width - 12),
                               y: bounds.minY + max(8, min(menuY, bottom - height))),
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
            if conversation.status == "archived" {
                actionButton(.unarchive, "取消归档", icon: "tray.and.arrow.up", conversation: conversation)
                Divider().padding(.horizontal, 12)
                actionButton(.delete, "删除", icon: "trash", conversation: conversation).disabled(!canDelete)
            } else {
                if canMarkRead {
                    actionButton(.markRead, "标为已读", icon: "checkmark.circle", conversation: conversation)
                }
                if conversation.status == "pinned" {
                    actionButton(.unpin, "取消置顶", icon: "pin.slash", conversation: conversation)
                } else {
                    actionButton(.pin, "置顶", icon: "pin", conversation: conversation)
                }
                actionButton(.rename, "重命名", icon: "pencil", conversation: conversation)
                actionButton(.share, "分享", icon: "square.and.arrow.up", conversation: conversation)
                actionButton(.archive, "归档", icon: "archivebox", conversation: conversation)
                Divider().padding(.horizontal, 12)
                actionButton(.delete, "删除", icon: "trash", conversation: conversation).disabled(!canDelete)
            }
        }
        .padding(.vertical, 6)
    }

    private func actionButton(_ action: SidebarConversationAction, _ title: LocalizedStringKey, icon: String, conversation _: ConversationSummary) -> some View {
        Button(role: action == .delete ? .destructive : nil) {
            onAction(action)
        } label: {
            Label { Text(title) } icon: { Image(systemName: icon).frame(width: 22) }
                .font(.body).foregroundStyle(action == .delete ? mobileTheme.danger : mobileTheme.foreground)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).padding(.horizontal, 14).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("chat-sidebar-action-\(action.rawValue)")
    }
}
