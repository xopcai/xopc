import SwiftUI

struct SpaceDragSlotFrameKey: PreferenceKey {
    static let defaultValue: [MobileTab: CGRect] = [:]

    static func reduce(value: inout [MobileTab: CGRect], nextValue: () -> [MobileTab: CGRect]) {
        value.merge(nextValue(), uniquingKeysWith: { _, latest in latest })
    }
}

struct SpaceUnpinZoneFrameKey: PreferenceKey {
    static let defaultValue: CGRect = .zero

    static func reduce(value: inout CGRect, nextValue: () -> CGRect) {
        let next = nextValue()
        if next != .zero {
            value = next
        }
    }
}

struct SpaceDragDropDock: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.locale) private var locale

    let draggedSpace: SpaceSummary
    let visibleTabs: [MobileTab]
    let spaceLabels: [String: String]
    let layout: SpacesLayout
    let installedExtensionIDs: Set<String>
    let hoveredTab: MobileTab?
    let hoveringUnpinZone: Bool
    let isDraggedPinned: Bool

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private struct DropCalloutStyle {
        let text: String
        let tone: Color
        let foreground: Color
    }

    private var calloutPresentation: DropCalloutStyle {
        if hoveringUnpinZone, isDraggedPinned {
            return DropCalloutStyle(
                text: isZh ? "松手取消「\(draggedSpace.name)」的底栏固定" : "Release to unpin \(draggedSpace.name)",
                tone: mobileTheme.dangerSoft,
                foreground: mobileTheme.danger
            )
        }
        guard let hoveredTab else {
            return DropCalloutStyle(
                text: isDraggedPinned
                    ? (isZh ? "拖到另一应用可互换位置，或拖到上方取消固定" : "Drop on another pinned app to swap, or above to unpin")
                    : (isZh ? "拖到下方底栏槽位即可固定" : "Drop onto a bottom bar slot to pin"),
                tone: mobileTheme.panel,
                foreground: mobileTheme.secondary
            )
        }
        switch BottomTabLayoutEditor.evaluateDrop(
            layout: layout,
            draggedExtensionID: draggedSpace.extensionId,
            hoveredTab: hoveredTab,
            installedExtensionIDs: installedExtensionIDs
        ) {
        case .lockedAda:
            return DropCalloutStyle(
                text: isZh ? "Ada 永久锁定在第 1 位" : "Ada stays locked in slot 1",
                tone: mobileTheme.grouped,
                foreground: mobileTheme.secondary
            )
        case .sameSlot:
            return DropCalloutStyle(
                text: isZh ? "「\(draggedSpace.name)」已在底栏，可拖到上方取消固定" : "\(draggedSpace.name) is already pinned",
                tone: mobileTheme.grouped,
                foreground: mobileTheme.secondary
            )
        case let .pinReplacingNative(nativeTab):
            let name = nativeLabel(nativeTab)
            return DropCalloutStyle(
                text: isZh ? "松手固定 ·「\(name)」将移至侧栏顶部" : "Drop to pin · \(name) moves to sidebar",
                tone: mobileTheme.accentSoft,
                foreground: mobileTheme.action
            )
        case let .replacePinned(_, existingID):
            let name = spaceLabels[existingID] ?? existingID
            return DropCalloutStyle(
                text: isZh ? "松手替换「\(name)」" : "Drop to replace \(name)",
                tone: mobileTheme.accentSoft,
                foreground: mobileTheme.action
            )
        case .swapPinned:
            return DropCalloutStyle(
                text: isZh ? "松手互换两个应用的位置" : "Drop to swap positions",
                tone: mobileTheme.accentSoft,
                foreground: mobileTheme.action
            )
        case .slotsFull:
            return DropCalloutStyle(
                text: isZh ? "已满 2 个应用，请拖到已有应用槽位替换" : "2/2 slots full — drop onto a pinned app to replace",
                tone: mobileTheme.warningFill,
                foreground: mobileTheme.warningForeground
            )
        case .unpin:
            return DropCalloutStyle(
                text: isZh ? "松手取消底栏固定" : "Release to unpin",
                tone: mobileTheme.dangerSoft,
                foreground: mobileTheme.danger
            )
        }
    }

    var body: some View {
        let callout = calloutPresentation
        VStack(spacing: 10) {
            if isDraggedPinned {
                HStack(spacing: 6) {
                    Image(systemName: "pin.slash")
                        .font(.caption.weight(.semibold))
                    Text(isZh ? "拖到此处取消底栏固定" : "Drop here to unpin")
                        .font(.caption.weight(.semibold))
                }
                .foregroundStyle(hoveringUnpinZone ? mobileTheme.onAction : mobileTheme.danger)
                .padding(.horizontal, 16)
                .padding(.vertical, 9)
                .background(
                    Capsule().fill(hoveringUnpinZone ? mobileTheme.danger : mobileTheme.dangerSoft)
                )
                .overlay(
                    Capsule().stroke(mobileTheme.danger.opacity(0.4), lineWidth: 1)
                )
                .scaleEffect(hoveringUnpinZone ? 1.05 : 1.0)
                .background(
                    GeometryReader { geo in
                        Color.clear.preference(
                            key: SpaceUnpinZoneFrameKey.self,
                            value: geo.frame(in: .named("spaces-hub-root"))
                        )
                    }
                )
            }

            Text(callout.text)
                .font(.caption.weight(.semibold))
                .foregroundStyle(callout.foreground)
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .background(callout.tone, in: Capsule())
                .overlay(Capsule().stroke(mobileTheme.border.opacity(0.6), lineWidth: 0.5))
                .shadow(color: .black.opacity(colorScheme == .dark ? 0.35 : 0.1), radius: 8, y: 3)

            HStack(spacing: 4) {
                ForEach(visibleTabs, id: \.self) { tab in
                    dockSlot(for: tab)
                }
            }
            .padding(6)
            .background(mobileTheme.panel, in: Capsule())
            .overlay(Capsule().stroke(mobileTheme.action.opacity(0.45), lineWidth: 1.25))
            .shadow(color: .black.opacity(colorScheme == .dark ? 0.45 : 0.16), radius: 16, y: 6)
            .frame(maxWidth: 440)
        }
        .padding(.horizontal, 14)
        .padding(.bottom, 22)
        .frame(maxWidth: .infinity)
        .animation(.spring(response: 0.24, dampingFraction: 0.82), value: hoveredTab)
        .animation(.spring(response: 0.24, dampingFraction: 0.82), value: hoveringUnpinZone)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("spaces-drag-drop-dock")
    }

    private func dockSlot(for tab: MobileTab) -> some View {
        let isHovered = hoveredTab == tab
        let acceptsDrop = slotAcceptsDrop(tab)
        let title = tabLabel(for: tab)
        let highlight = isHovered && acceptsDrop

        return VStack(spacing: 2) {
            ZStack(alignment: .topTrailing) {
                dockIcon(for: tab).frame(width: 22, height: 20)
                if tab == .ada {
                    Image(systemName: "lock.fill")
                        .font(.system(size: 7, weight: .bold))
                        .foregroundStyle(mobileTheme.tertiary)
                        .offset(x: 5, y: -4)
                }
            }
            Text(verbatim: title)
                .font(.system(size: 10, weight: isHovered ? .bold : .medium))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .foregroundStyle(tab == .ada ? mobileTheme.tertiary : (highlight ? mobileTheme.action : mobileTheme.foreground))
        .frame(maxWidth: .infinity, minHeight: 48)
        .padding(.horizontal, 3)
        .background(Capsule().fill(highlight ? mobileTheme.accentSoft : (isHovered ? mobileTheme.grouped : Color.clear)))
        .overlay(Capsule().stroke(highlight ? mobileTheme.action : Color.clear, lineWidth: 1.5))
        .scaleEffect(highlight ? 1.08 : 1.0)
        .opacity(tab == .ada ? 0.55 : (acceptsDrop ? 1.0 : 0.72))
        .background(
            GeometryReader { geo in
                Color.clear.preference(key: SpaceDragSlotFrameKey.self, value: [tab: geo.frame(in: .named("spaces-hub-root"))])
            }
        )
    }

    private func slotAcceptsDrop(_ tab: MobileTab) -> Bool {
        switch BottomTabLayoutEditor.evaluateDrop(
            layout: layout,
            draggedExtensionID: draggedSpace.extensionId,
            hoveredTab: tab,
            installedExtensionIDs: installedExtensionIDs
        ) {
        case .pinReplacingNative, .replacePinned, .swapPinned: true
        default: false
        }
    }

    @ViewBuilder
    private func dockIcon(for tab: MobileTab) -> some View {
        switch tab {
        case .ada:
            Image(systemName: "sparkles")
                .font(.caption.weight(.semibold))
        case .conversations:
            Image(systemName: "bubble.left.and.bubble.right")
                .font(.caption.weight(.semibold))
        case .workbench:
            Image(systemName: "square.grid.2x2")
                .font(.caption.weight(.semibold))
        case .notes:
            Image(systemName: "note.text")
                .font(.caption.weight(.semibold))
        case .library:
            Image(systemName: "doc.on.doc")
                .font(.caption.weight(.semibold))
        case let .pinnedSpace(spaceID):
            let badge = BottomTabLayoutEditor.badgeColors(for: spaceID, theme: mobileTheme)
            let name = spaceLabels[spaceID] ?? spaceID
            RoundedRectangle(cornerRadius: 6)
                .fill(badge.fill)
                .frame(width: 20, height: 20)
                .overlay(
                    Text(String((name.isEmpty ? "A" : name).prefix(1)))
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(badge.foreground)
                )
        }
    }

    private func tabLabel(for tab: MobileTab) -> String {
        switch tab {
        case .ada: "Ada"
        case .conversations: nativeLabel(.conversations)
        case .workbench: nativeLabel(.workbench)
        case .notes: nativeLabel(.notes)
        case .library: nativeLabel(.library)
        case let .pinnedSpace(spaceID): spaceLabels[spaceID] ?? spaceID
        }
    }

    private func nativeLabel(_ tab: ReplaceableMobileTab) -> String {
        switch tab {
        case .conversations: isZh ? "对话" : "Chats"
        case .workbench: isZh ? "工作台" : "Work"
        case .notes: isZh ? "笔记" : "Notes"
        case .library: isZh ? "资料库" : "Library"
        }
    }
}

struct SpaceDragPreviewPill: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let space: SpaceSummary

    var body: some View {
        let badge = BottomTabLayoutEditor.badgeColors(for: space.extensionId, theme: mobileTheme)
        HStack(spacing: 8) {
            RoundedRectangle(cornerRadius: 8)
                .fill(badge.fill)
                .frame(width: 28, height: 28)
                .overlay(
                    Text(String((space.name.isEmpty ? "A" : space.name).prefix(1)))
                        .font(.caption.weight(.bold))
                        .foregroundStyle(badge.foreground)
                )
            Text(space.name)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(1)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(mobileTheme.panel, in: Capsule())
        .overlay(Capsule().stroke(mobileTheme.action, lineWidth: 1.5))
        .shadow(color: .black.opacity(0.22), radius: 14, y: 6)
    }
}
