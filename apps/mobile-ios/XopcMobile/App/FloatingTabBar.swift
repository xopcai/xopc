import SwiftUI

struct FloatingTabBar: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let configuration: GatewayConfiguration
    var tabs: [MobileTab] = MobileTab.coreTabs
    var spaces: [SpaceSummary] = []
    var spaceLabels: [String: String] = [:]
    let selectedTab: MobileTab
    let assistant: AssistantRecord?
    let assistantUnread: Int
    let assistantWorking: Bool
    var conversationsUnread: Int = 0
    var conversationsWorking: Bool = false
    let pendingAttention: Int
    let hasPendingRecording: Bool
    var bottomPadding: CGFloat = 0
    let onSelect: (MobileTab) -> Void
    var onLongPressTab: ((MobileTab) -> Void)?

    @Namespace private var activePillNamespace
    @State private var longPressRevision = 0

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var adaLabel: String {
        let trimmed = assistant?.displayName.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? "Ada" : trimmed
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
            .frame(height: 27)
            mobileTheme.canvas
                .frame(height: 25 + bottomPadding)
        }
        .ignoresSafeArea(edges: .bottom)
    }

    var body: some View {
        HStack(spacing: 2) {
            ForEach(tabs, id: \.self) { tab in
                tabButton(for: tab)
            }
        }
        .padding(3)
        .background(mobileTheme.panel, in: Capsule())
        .frame(maxWidth: tabs.count <= 2 ? 216 : (tabs.count == 3 ? 296 : (tabs.count == 4 ? 384 : 440)))
        .padding(.horizontal, 12)
        .padding(.top, 2)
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
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("mobile-floating-tab-bar")
    }

    private func tabButton(for tab: MobileTab) -> some View {
        let isSelected = selectedTab == tab
        let title = label(for: tab)
        let foreground = isSelected
            ? (colorScheme == .dark ? mobileTheme.foreground : mobileTheme.action)
            : mobileTheme.secondary
        let activeFill = colorScheme == .dark
            ? mobileTheme.active.opacity(0.92)
            : mobileTheme.action.opacity(0.13)

        return VStack(spacing: 2) {
            tabIcon(for: tab, selected: isSelected)
                .frame(width: 22, height: 20)
                .overlay(alignment: .topTrailing) {
                    tabBadge(for: tab)
                        .offset(x: 9, y: -5)
                }
            Text(verbatim: title)
                .font(.system(size: 10, weight: isSelected ? .semibold : .medium))
                .lineLimit(1)
                .truncationMode(.tail)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 80)
        }
        .foregroundStyle(foreground)
        .padding(.horizontal, 6)
        .padding(.vertical, 4)
        .frame(minWidth: 0, maxWidth: .infinity, minHeight: 44)
        .background { tabBackground(isSelected: isSelected, activeFill: activeFill) }
        .contentShape(Capsule())
        .onTapGesture { onSelect(tab) }
        .onLongPressGesture(minimumDuration: 0.35) {
            guard let onLongPressTab else { return }
            longPressRevision += 1
            onLongPressTab(tab)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: title))
        .accessibilityValue(accessibilityValue(for: tab))
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction(named: Text(isZh ? "编辑底部导航" : "Edit Bottom Bar")) {
            onLongPressTab?(tab)
        }
        .accessibilityIdentifier(tab.accessibilityID)
    }

    @ViewBuilder
    private func tabBackground(isSelected: Bool, activeFill: Color) -> some View {
        if isSelected {
            if reduceMotion {
                Capsule().fill(activeFill)
            } else {
                Capsule()
                    .fill(activeFill)
                    .matchedGeometryEffect(id: "floating-tab-active-pill", in: activePillNamespace)
            }
        }
    }

    @ViewBuilder
    private func tabIcon(for tab: MobileTab, selected: Bool) -> some View {
        switch tab {
        case .ada:
            AssistantAvatar(
                configuration: configuration,
                agent: assistant,
                size: 20,
                active: selected,
                working: assistantWorking
            )
            .accessibilityHidden(true)
        case .conversations:
            Image(systemName: selected ? "bubble.left.and.bubble.right.fill" : "bubble.left.and.bubble.right")
                .font(.subheadline.weight(selected ? .semibold : .medium))
                .accessibilityHidden(true)
        case .workbench:
            Image(systemName: selected ? "square.grid.2x2.fill" : "square.grid.2x2")
                .font(.subheadline.weight(selected ? .semibold : .medium))
                .accessibilityHidden(true)
        case .notes:
            Image(systemName: "note.text")
                .font(.subheadline.weight(selected ? .semibold : .medium))
                .accessibilityHidden(true)
        case .library:
            Image(systemName: selected ? "doc.on.doc.fill" : "doc.on.doc")
                .font(.subheadline.weight(selected ? .semibold : .medium))
                .accessibilityHidden(true)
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
            unreadBadge(conversationsUnread, working: conversationsWorking)
        case .workbench:
            if pendingAttention > 0 {
                countBadge(pendingAttention, fill: mobileTheme.onAttention, foreground: mobileTheme.panel)
            }
        case .notes:
            if hasPendingRecording {
                dotBadge(color: mobileTheme.onAttention)
            }
        case .library, .pinnedSpace:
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

    private func dotBadge(color: Color) -> some View {
        Circle()
            .fill(color)
            .frame(width: 7, height: 7)
            .accessibilityHidden(true)
    }

    private func space(for spaceID: String) -> SpaceSummary? {
        spaces.first { $0.extensionId == spaceID || $0.id == spaceID }
    }

    private func label(for tab: MobileTab) -> String {
        switch tab {
        case .ada:
            adaLabel
        case .conversations:
            isZh ? "对话" : "Chats"
        case .workbench:
            isZh ? "工作台" : "Work"
        case .notes:
            isZh ? "笔记" : "Notes"
        case .library:
            isZh ? "资料库" : "Library"
        case let .pinnedSpace(spaceID):
            BottomTabLayoutEditor.tabDisplayLabel(space(for: spaceID)?.name ?? spaceLabels[spaceID], fallback: spaceID)
        }
    }
}

private extension FloatingTabBar {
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
        case .notes:
            if hasPendingRecording {
                return Text("待恢复录音")
            }
            return Text("")
        case .library, .pinnedSpace:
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
