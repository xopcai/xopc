import SwiftUI

struct FloatingTabBar: View {
    private static let itemHeight: CGFloat = 44
    private static let pillPadding: CGFloat = 1
    private static let pillWidth: CGFloat = 60
    static let pillHeight = itemHeight + 2 * pillPadding

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let configuration: GatewayConfiguration
    var tabs: [MobileTab] = MobileTab.primaryTabs
    var spaces: [SpaceSummary] = []
    var spaceLabels: [String: String] = [:]
    let selectedTab: MobileTab
    let assistant: AssistantRecord?
    let assistantUnread: Int
    let assistantWorking: Bool
    var conversationsUnread: Int = 0
    var conversationsWorking: Bool = false
    let pendingAttention: Int
    var bottomPadding: CGFloat = 0
    let onSelect: (MobileTab) -> Void
    var onLongPressTab: ((MobileTab) -> Void)?
    var swipeClearController: UnreadSwipeClearController?
    var onClearUnread: ((MobileTab) -> Void)?

    @Namespace private var activePillNamespace
    @State private var longPressRevision = 0
    @State private var hoveredTab: MobileTab?
    @State private var pressedTab: MobileTab?
    @GestureState private var activeSwipeDragTab: MobileTab?
    @State private var handledTouchStartTab: MobileTab?

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var floatingBackdrop: some View {
        VStack(spacing: 0) {
            LinearGradient(
                stops: [
                    .init(color: mobileTheme.canvas.opacity(0), location: 0),
                    .init(color: mobileTheme.canvas.opacity(0.24), location: 0.35),
                    .init(color: mobileTheme.canvas.opacity(0.76), location: 0.72),
                    .init(color: mobileTheme.canvas, location: 1)
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: MobileDockLayout.tabTopPadding + Self.pillHeight / 2)
            mobileTheme.canvas
                .frame(height: Self.pillHeight / 2 + bottomPadding)
        }
        .ignoresSafeArea(edges: .bottom)
    }

    var body: some View {
        HStack(spacing: 2) {
            ForEach(tabs, id: \.self) { tab in
                tabButton(for: tab)
            }
        }
        .padding(.horizontal, 3)
        .padding(.vertical, Self.pillPadding)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, MobileDockLayout.horizontalPadding)
        .padding(.top, MobileDockLayout.tabTopPadding)
        .padding(.bottom, bottomPadding)
        .frame(maxWidth: .infinity)
        .background(alignment: .bottom) {
            floatingBackdrop
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        .animation(MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion), value: selectedTab)
        .animation(MobileMotion.animation(MobileMotion.emphasisDuration, reduceMotion: reduceMotion), value: assistantUnread)
        .animation(MobileMotion.animation(MobileMotion.emphasisDuration, reduceMotion: reduceMotion), value: conversationsUnread)
        .sensoryFeedback(.selection, trigger: selectedTab)
        .sensoryFeedback(.impact(weight: .medium), trigger: longPressRevision)
        .onChange(of: conversationsUnread) { _, count in
            swipeClearController?.syncLiveUnreadCount(for: .conversations, count: count)
        }
        .onChange(of: assistantUnread) { _, count in
            swipeClearController?.syncLiveUnreadCount(for: .ada, count: count)
        }
        .onChange(of: activeSwipeDragTab) { previous, current in
            guard let previous, current == nil else { return }
            Task { @MainActor in
                await Task.yield()
                guard activeSwipeDragTab == nil else { return }
                if handledTouchStartTab == previous {
                    handledTouchStartTab = nil
                }
                if swipeClearController?.isInteracting(with: previous) == true {
                    swipeClearController?.cancel()
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("mobile-floating-tab-bar")
    }

    private func tabButton(for tab: MobileTab) -> some View {
        let isSelected = selectedTab == tab
        let title = label(for: tab)
        let unreadCount = unreadCount(for: tab)
        let isHighlighted = hoveredTab == tab || pressedTab == tab || (swipeClearController?.isTabPressing(tab) ?? false)

        return tabIconWithBadge(for: tab, selected: isSelected)
            .foregroundStyle(tabForeground(isSelected: isSelected))
            .padding(.horizontal, 6)
            .padding(.vertical, 4)
            .frame(minWidth: 0, maxWidth: .infinity, minHeight: Self.itemHeight)
            .background {
                tabBackground(isSelected: isSelected, activeFill: tabActiveFill, isHighlighted: isHighlighted)
            }
            .contentShape(Capsule())
            .hoverEffectDisabled()
            .onContinuousHover { handleHover($0, for: tab) }
            .modifier(tabInteractionModifier(for: tab, unreadCount: unreadCount))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: title))
            .accessibilityValue(accessibilityValue(for: tab))
            .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
            .accessibilityAction(named: Text(isZh ? "编辑底部导航" : "Edit Bottom Bar")) {
                onLongPressTab?(tab)
            }
            .modifier(ClearUnreadAccessibilityActionModifier(
                enabled: UnreadSwipeClearController.supportsSwipeClear(tab) && unreadCount > 0,
                isZh: isZh
            ) {
                onClearUnread?(tab)
            })
            .accessibilityIdentifier(tab.accessibilityID)
    }

    private func updateTabPress(_ tab: MobileTab, pressing: Bool) {
        if pressing {
            pressedTab = tab
        } else if pressedTab == tab {
            pressedTab = nil
        }
    }

    private func tabBackground(isSelected: Bool, activeFill: Color, isHighlighted: Bool) -> some View {
        ZStack {
            if isSelected {
                let pill = Capsule().fill(activeFill)
                if reduceMotion {
                    pill
                } else {
                    pill.matchedGeometryEffect(id: "floating-tab-active-pill", in: activePillNamespace)
                }
            }
            Capsule()
                .fill(mobileTheme.foreground.opacity(isHighlighted ? 0.08 : 0))
                .animation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion), value: isHighlighted)
        }
        .frame(maxWidth: Self.pillWidth)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

private extension FloatingTabBar {
    var tabActiveFill: Color {
        colorScheme == .dark
            ? mobileTheme.active.opacity(0.92)
            : mobileTheme.action.opacity(0.13)
    }

    func tabForeground(isSelected: Bool) -> Color {
        isSelected
            ? (colorScheme == .dark ? mobileTheme.foreground : mobileTheme.action)
            : mobileTheme.secondary
    }

    func unreadCount(for tab: MobileTab) -> Int {
        switch tab {
        case .conversations: conversationsUnread
        case .ada: assistantUnread
        default: 0
        }
    }

    func tabIconWithBadge(for tab: MobileTab, selected: Bool) -> some View {
        let isBadgeDetached = swipeClearController?.isBadgeDetached(for: tab) ?? false
        let iconScale = swipeClearController?.tabIconScale(for: tab, reduceMotion: reduceMotion) ?? 1.0
        return tabIcon(for: tab, selected: selected)
            .scaleEffect(iconScale)
            .animation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion), value: iconScale)
            .frame(width: 24, height: 24)
            .overlay(alignment: .topTrailing) {
                tabBadge(for: tab)
                    .opacity(isBadgeDetached ? 0 : 1)
                    .onGeometryChange(for: CGPoint.self) { proxy in
                        let frame = proxy.frame(in: .named(UnreadSwipeClearGeometry.coordinateSpaceName))
                        return CGPoint(x: frame.midX, y: frame.midY)
                    } action: { center in
                        if UnreadSwipeClearController.supportsSwipeClear(tab) {
                            swipeClearController?.updateBadgeAnchor(center, for: tab)
                        }
                    }
                    .offset(x: 13, y: -4)
            }
    }

    func handleHover(_ phase: HoverPhase, for tab: MobileTab) {
        switch phase {
        case .active:
            hoveredTab = tab
        case .ended:
            if hoveredTab == tab {
                hoveredTab = nil
            }
        }
    }

    func tabInteractionModifier(for tab: MobileTab, unreadCount: Int) -> TabInteractionModifier {
        let isSwipeClearEnabled = swipeClearController != nil
            && UnreadSwipeClearController.supportsSwipeClear(tab)
            && (unreadCount > 0 || (swipeClearController?.isInteracting(with: tab) ?? false))
        return TabInteractionModifier(
            tab: tab,
            useSwipeClear: isSwipeClearEnabled,
            activeSwipeDragTab: $activeSwipeDragTab,
            onSwipeChanged: { startLocation, currentLocation in
                handleSwipeChanged(for: tab, startLocation: startLocation, currentLocation: currentLocation)
            },
            onSwipeEnded: { endLocation in
                handleSwipeEnded(endLocation: endLocation)
            },
            onTap: { onSelect(tab) },
            onLongPress: {
                guard let onLongPressTab else { return }
                longPressRevision += 1
                onLongPressTab(tab)
            },
            onPressingChanged: { pressing in
                updateTabPress(tab, pressing: pressing)
            }
        )
    }

    func handleSwipeChanged(for tab: MobileTab, startLocation: CGPoint, currentLocation: CGPoint) {
        guard let controller = swipeClearController else { return }
        let currentUnread = unreadCount(for: tab)
        if handledTouchStartTab != tab {
            handledTouchStartTab = tab
            controller.beginPress(tab: tab, location: startLocation, unreadCount: currentUnread)
        }
        controller.updateDrag(location: currentLocation, unreadCount: currentUnread)
    }

    func handleSwipeEnded(endLocation: CGPoint) {
        handledTouchStartTab = nil
        guard let controller = swipeClearController else { return }
        let result = controller.endDrag(location: endLocation, reduceMotion: reduceMotion)
        switch result {
        case let .tap(tappedTab):
            onSelect(tappedTab)
        case let .committed(clearedTab, _):
            onClearUnread?(clearedTab)
        case .rebounded, .none:
            break
        }
    }

    @ViewBuilder
    func tabIcon(for tab: MobileTab, selected: Bool) -> some View {
        switch tab {
        case .ada:
            AssistantAvatar(
                configuration: configuration,
                agent: assistant,
                size: 22,
                active: selected,
                working: assistantWorking
            )
            .accessibilityHidden(true)
        case .conversations:
            assetIcon("ChatDockConversations")
        case .workbench:
            assetIcon("ChatDockProgress")
        case .notes:
            Image(systemName: "note.text")
                .font(.subheadline.weight(selected ? .semibold : .medium))
                .accessibilityHidden(true)
        case .library:
            Image(systemName: selected ? "doc.on.doc.fill" : "doc.on.doc")
                .font(.subheadline.weight(selected ? .semibold : .medium))
                .accessibilityHidden(true)
        case .more:
            assetIcon("ChatDockMore")
        case let .pinnedSpace(spaceID):
            let space = space(for: spaceID)
            let name = label(for: .pinnedSpace(spaceID))
            SpaceAppIconView(
                iconUrl: space?.iconUrl,
                icon: space?.icon,
                title: name,
                seed: spaceID,
                size: 20,
                cornerRadius: 6
            )
            .accessibilityHidden(true)
        }
    }

    @ViewBuilder
    private func tabBadge(for tab: MobileTab) -> some View {
        switch tab {
        case .ada:
            unreadBadge(assistantUnread, working: assistantWorking)
        case .conversations:
            if conversationsUnread > 0 {
                countBadge(conversationsUnread, fill: mobileTheme.action, foreground: mobileTheme.onAction)
            }
        case .workbench:
            if pendingAttention > 0 {
                countBadge(pendingAttention, fill: mobileTheme.onAttention, foreground: mobileTheme.panel)
            }
        case .notes, .library, .more, .pinnedSpace:
            EmptyView()
        }
    }

    @ViewBuilder
    private func unreadBadge(_ count: Int, working: Bool) -> some View {
        if count > 0 {
            countBadge(count, fill: mobileTheme.action, foreground: mobileTheme.onAction)
        } else if working {
            dotBadge(color: mobileTheme.action)
        }
    }

    private func countBadge(_ count: Int, fill: Color, foreground: Color) -> some View {
        Text(verbatim: count > 99 ? "99+" : String(count))
            .font(.caption2.weight(.bold))
            .monospacedDigit()
            .foregroundStyle(foreground)
            .padding(.horizontal, count > 9 ? 5 : 4)
            .frame(minWidth: 16, minHeight: 16)
            .background(fill, in: Capsule())
            .accessibilityHidden(true)
    }

    func dotBadge(color: Color) -> some View {
        Circle()
            .fill(color)
            .frame(width: 7, height: 7)
            .accessibilityHidden(true)
    }

    func assetIcon(_ name: String) -> some View {
        Image(name)
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .frame(width: 22, height: 22)
            .accessibilityHidden(true)
    }

    private func space(for spaceID: String) -> SpaceSummary? {
        spaces.first { $0.extensionId == spaceID || $0.id == spaceID }
    }

    private func label(for tab: MobileTab) -> String {
        switch tab {
        case .ada:
            "Ada"
        case .conversations:
            isZh ? "对话" : "Chats"
        case .workbench:
            isZh ? "进展" : "Progress"
        case .notes:
            isZh ? "笔记" : "Notes"
        case .library:
            isZh ? "资料库" : "Library"
        case .more:
            isZh ? "更多" : "More"
        case let .pinnedSpace(spaceID):
            BottomTabLayoutEditor.tabDisplayLabel(space(for: spaceID)?.name ?? spaceLabels[spaceID], fallback: spaceID)
        }
    }

    private func accessibilityValue(for tab: MobileTab) -> Text {
        switch tab {
        case .ada:
            return unreadAccessibilityValue(assistantUnread, working: assistantWorking, workingLabel: "正在回答")
        case .conversations:
            return unreadAccessibilityValue(conversationsUnread, working: conversationsWorking, workingLabel: "有对话正在回答")
        case .workbench:
            if pendingAttention > 0 {
                return Text("有 \(pendingAttention) 项待你处理")
            }
            return Text("")
        case .notes, .library, .more, .pinnedSpace:
            return Text("")
        }
    }

    private func unreadAccessibilityValue(_ count: Int, working: Bool, workingLabel: LocalizedStringKey) -> Text {
        if count > 0 {
            return Text("\(count) 条未读消息")
        }
        return working ? Text(workingLabel) : Text("")
    }
}

private struct TabInteractionModifier: ViewModifier {
    let tab: MobileTab
    let useSwipeClear: Bool
    let activeSwipeDragTab: GestureState<MobileTab?>
    let onSwipeChanged: (CGPoint, CGPoint) -> Void
    let onSwipeEnded: (CGPoint) -> Void
    let onTap: () -> Void
    let onLongPress: () -> Void
    let onPressingChanged: (Bool) -> Void

    func body(content: Content) -> some View {
        if useSwipeClear {
            content.gesture(
                DragGesture(minimumDistance: 0, coordinateSpace: .named(UnreadSwipeClearGeometry.coordinateSpaceName))
                    .updating(activeSwipeDragTab) { _, state, _ in
                        state = tab
                    }
                    .onChanged { value in
                        onSwipeChanged(value.startLocation, value.location)
                    }
                    .onEnded { value in
                        onSwipeEnded(value.location)
                    }
            )
        } else {
            content
                .onTapGesture(perform: onTap)
                .onLongPressGesture(minimumDuration: 0.35, perform: onLongPress, onPressingChanged: onPressingChanged)
        }
    }
}

private struct ClearUnreadAccessibilityActionModifier: ViewModifier {
    let enabled: Bool
    let isZh: Bool
    let action: () -> Void

    func body(content: Content) -> some View {
        if enabled {
            content.accessibilityAction(
                named: Text(isZh ? "清除未读消息" : "Clear Unread Messages"),
                action
            )
        } else {
            content
        }
    }
}
