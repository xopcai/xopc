import SwiftUI

struct ChatSidebarView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let onClose: () -> Void
    let onNavigate: (HomeDestination) -> Void
    let onNew: () -> Void
    var spaces: [SpaceSummary] = []
    var pinnedSpaceIDs: Set<String> = []
    var activeScheduledSpaceIDs: Set<String> = []
    var relocatedCoreTabs: [ReplaceableMobileTab] = []
    var selectedTab: MobileTab = .ada
    var conversationsUnread: Int = 0
    var conversationsWorking: Bool = false
    var pendingAttention: Int = 0
    var hasPendingRecording: Bool = false
    var onOpenSpace: ((SpaceSummary) -> Void)?
    var onManageBottomTabs: (() -> Void)?
    @State private var capabilitiesExpanded = false

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                Image("LaunchLogo").resizable().scaledToFit().frame(width: 30, height: 30)
                    .accessibilityHidden(true)
                Text(verbatim: "xopc").font(.title2.bold())
                Spacer()
                circleButton("关闭导航", icon: Image(systemName: "xmark"), action: onClose)
                    .accessibilityIdentifier("chat-sidebar-close")
            }
            .padding(.leading, 10)
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    row("搜索对话", symbol: "magnifyingglass") { onNavigate(.conversationSearch) }
                        .background(mobileTheme.input, in: .rect(cornerRadius: mobileTheme.corner(20)))
                        .accessibilityIdentifier("chat-sidebar-search")

                    if !canonicalRelocatedCoreTabs.isEmpty {
                        relocatedSection
                    }

                    spacesSection

                    sidebarSection("sidebar_section_workspace") {
                        capabilitiesDisclosureGroup
                        row("自动化", symbol: "clock") { onNavigate(.automations) }
                            .accessibilityIdentifier("chat-sidebar-automations")
                    }

                    sidebarSection("我的") {
                        row("关于我", symbol: "person.crop.circle") { onNavigate(.aboutYou) }
                            .accessibilityIdentifier("chat-sidebar-about-you")
                        row("目标", symbol: "flag") { onNavigate(.userGoals) }
                            .accessibilityIdentifier("chat-sidebar-user-goals")
                        row("分享中心", symbol: "square.and.arrow.up") { onNavigate(.shareCenter) }
                            .accessibilityIdentifier("chat-sidebar-share-center")
                    }
                }
                .padding(.bottom, 8)
            }
            .scrollIndicators(.hidden)
            .accessibilityIdentifier("chat-sidebar-list")

            HStack {
                Button(action: onNew) {
                    Label("新建对话", systemImage: "square.and.pencil")
                        .font(.subheadline.weight(.semibold))
                        .frame(minHeight: 46)
                        .padding(.horizontal, 18)
                        .foregroundStyle(mobileTheme.onAction)
                        .background(mobileTheme.action, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("chat-sidebar-new")
                Spacer()
                circleButton("设置", icon: Image(systemName: "gearshape")) { onNavigate(.settings) }
                    .accessibilityIdentifier("chat-sidebar-profile")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(mobileTheme.panel.ignoresSafeArea(edges: .vertical))
        .accessibilityAction(.escape, onClose)
    }
}

private extension ChatSidebarView {
    private var capabilitiesDisclosureGroup: some View {
        VStack(alignment: .leading, spacing: 2) {
            Button {
                let animation = MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion)
                withAnimation(animation) {
                    capabilitiesExpanded.toggle()
                }
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: "square.grid.2x2")
                        .font(.body.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                        .frame(width: 24, height: 24)
                        .accessibilityHidden(true)
                    Text("capability_title")
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Image(systemName: capabilitiesExpanded ? "chevron.up" : "chevron.down")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.secondary)
                        .accessibilityHidden(true)
                }
                .frame(minHeight: 44)
                .padding(.horizontal, 10)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-sidebar-capabilities")

            if capabilitiesExpanded {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(CapabilityCategory.allCases) { category in
                        row(LocalizedStringKey(category.titleKey), symbol: category.symbol) {
                            onNavigate(.capabilities(initialCategory: category.id))
                        }
                        .padding(.leading, 12)
                        .accessibilityIdentifier("chat-sidebar-capability-\(category.id)")
                    }
                }
            }
        }
    }

    private var relocatedSection: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text("快捷入口")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                if let onManageBottomTabs {
                    Button("编辑底栏") {
                        onManageBottomTabs()
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.action)
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("chat-sidebar-manage-bottom-tabs")
                }
            }
            .padding(.horizontal, 10)
            .padding(.bottom, 4)

            VStack(alignment: .leading, spacing: 2) {
                ForEach(canonicalRelocatedCoreTabs, id: \.self) { relocated in
                    relocatedRow(for: relocated)
                }
            }
        }
    }

    @ViewBuilder
    private var spacesSection: some View {
        if sortedSpaces.isEmpty {
            row("应用工坊", symbol: "plus.square.on.square") { onNavigate(.spacesHub) }
                .accessibilityIdentifier("chat-sidebar-spaces-hub")
        } else {
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text("我的应用")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(mobileTheme.secondary)
                        .accessibilityAddTraits(.isHeader)
                    Spacer()
                    if canonicalRelocatedCoreTabs.isEmpty, let onManageBottomTabs {
                        Button("编辑底栏") {
                            onManageBottomTabs()
                        }
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.action)
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("chat-sidebar-manage-bottom-tabs")
                    }
                }
                .padding(.horizontal, 10)
                .padding(.bottom, 4)

                VStack(alignment: .leading, spacing: 2) {
                    ForEach(sortedSpaces) { space in
                        Button {
                            if let onOpenSpace {
                                onOpenSpace(space)
                            } else {
                                onNavigate(.spaceDetail(space.extensionId))
                            }
                        } label: {
                            HStack(spacing: 12) {
                                SpaceAppIconView(
                                    iconUrl: space.iconUrl,
                                    icon: space.icon,
                                    title: space.name,
                                    seed: space.extensionId,
                                    size: 24,
                                    cornerRadius: 6
                                )
                                Text(space.name)
                                    .lineLimit(1)
                                Spacer(minLength: 4)
                                if pinnedSpaceIDs.contains(space.extensionId) {
                                    Text("底栏")
                                        .font(.caption2.weight(.semibold))
                                        .foregroundStyle(mobileTheme.action)
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 2)
                                        .background(mobileTheme.accentSoft, in: Capsule())
                                } else if activeScheduledSpaceIDs.contains(space.extensionId) {
                                    Circle()
                                        .fill(mobileTheme.action)
                                        .frame(width: 7, height: 7)
                                }
                            }
                            .frame(minHeight: 44)
                            .padding(.horizontal, 10)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("chat-sidebar-space-\(space.extensionId)")
                    }
                    row("全部应用与新建", symbol: "plus.square.on.square") { onNavigate(.spacesHub) }
                        .accessibilityIdentifier("chat-sidebar-spaces-hub")
                }
            }
        }
    }

    private var canonicalRelocatedCoreTabs: [ReplaceableMobileTab] {
        let order: [ReplaceableMobileTab] = [.conversations, .workbench, .notes, .library]
        return order.filter { relocatedCoreTabs.contains($0) }
    }

    private func relocatedRow(for relocated: ReplaceableMobileTab) -> some View {
        let isSelected = selectedTab == relocated.mobileTab
        let badgeCount: Int = switch relocated {
        case .conversations: conversationsUnread
        case .workbench: pendingAttention
        default: 0
        }
        let isAttention = relocated == .workbench
        let showDot: Bool = switch relocated {
        case .conversations: conversationsWorking && badgeCount == 0
        case .notes: hasPendingRecording
        default: false
        }
        return Button {
            onNavigate(relocated.destination)
        } label: {
            HStack(spacing: 12) {
                Image(systemName: relocatedSymbol(for: relocated))
                    .font(.body.weight(.medium))
                    .foregroundStyle(isSelected ? mobileTheme.action : mobileTheme.secondary)
                    .frame(width: 24, height: 24)
                    .accessibilityHidden(true)
                Text(relocatedLabel(for: relocated))
                    .fontWeight(isSelected ? .semibold : .regular)
                    .foregroundStyle(isSelected ? mobileTheme.action : mobileTheme.foreground)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if badgeCount > 0 {
                    Text(badgeCount > 99 ? "99+" : "\(badgeCount)")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(isAttention ? mobileTheme.danger : mobileTheme.onAction)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(isAttention ? mobileTheme.dangerSoft : mobileTheme.action, in: Capsule())
                } else if showDot {
                    Circle()
                        .fill(mobileTheme.action)
                        .frame(width: 7, height: 7)
                }
            }
            .frame(minHeight: 44)
            .padding(.horizontal, 10)
            .background(isSelected ? mobileTheme.accentSoft : Color.clear, in: RoundedRectangle(cornerRadius: mobileTheme.corner(12)))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("chat-sidebar-relocated-\(relocated.rawValue)")
    }

    private var sortedSpaces: [SpaceSummary] {
        spaces.sorted { lhs, rhs in
            let lUnpinnedInstalled = lhs.enabled && lhs.installationState == "installed" && !pinnedSpaceIDs.contains(lhs.extensionId)
            let rUnpinnedInstalled = rhs.enabled && rhs.installationState == "installed" && !pinnedSpaceIDs.contains(rhs.extensionId)
            if lUnpinnedInstalled != rUnpinnedInstalled {
                return lUnpinnedInstalled
            }
            let lSched = activeScheduledSpaceIDs.contains(lhs.extensionId)
            let rSched = activeScheduledSpaceIDs.contains(rhs.extensionId)
            if lSched != rSched {
                return lSched
            }
            return lhs.updatedAt > rhs.updatedAt
        }
    }

    private func relocatedLabel(for tab: ReplaceableMobileTab) -> LocalizedStringKey {
        switch tab {
        case .conversations: "对话"
        case .workbench: "工作台"
        case .notes: "笔记"
        case .library: "资料库"
        }
    }

    private func relocatedSymbol(for tab: ReplaceableMobileTab) -> String {
        switch tab {
        case .conversations: "bubble.left.and.bubble.right"
        case .workbench: "square.grid.2x2"
        case .notes: "note.text"
        case .library: "doc.on.doc"
        }
    }

    private func sidebarSection(_ title: LocalizedStringKey, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 10)
                .padding(.bottom, 4)
                .accessibilityAddTraits(.isHeader)
            VStack(alignment: .leading, spacing: 2) {
                content()
            }
        }
    }

    private func circleButton(_ title: LocalizedStringKey, icon: Image, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            icon.font(.title3)
                .frame(width: 46, height: 46)
                .background(mobileTheme.card, in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }

    private func row(_ title: LocalizedStringKey, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: symbol)
                    .font(.body.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 24, height: 24)
                    .accessibilityHidden(true)
                Text(title)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .frame(minHeight: 46)
            .padding(.horizontal, 10)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

struct ChatSidebarPresentation<Sidebar: View>: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let isOpen: Bool
    let canOpenBySwipe: Bool
    let onSetOpen: (Bool) -> Void
    @ViewBuilder let sidebar: () -> Sidebar

    @State private var isDragging = false

    func body(content: Content) -> some View {
        content
            .accessibilityHidden(isOpen)
            .overlay {
                GeometryReader { geometry in
                    let width = min(350, geometry.size.width * 0.84)
                    ChatSidebarLayer(width: width, isOpen: isOpen, canOpenBySwipe: canOpenBySwipe,
                                     isDragging: $isDragging,
                                     animation: MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion),
                                     onSetOpen: onSetOpen, sidebar: sidebar())
                }
                .allowsHitTesting(isOpen || isDragging)
                .accessibilityHidden(!isOpen)
            }
    }
}

private struct ChatSidebarLayer<Sidebar: View>: View {
    let width: CGFloat
    let isOpen: Bool
    let canOpenBySwipe: Bool
    @Binding var isDragging: Bool
    let animation: Animation?
    let onSetOpen: (Bool) -> Void
    let sidebar: Sidebar

    @State private var mounted = false
    @State private var reveal: CGFloat = 0

    var body: some View {
        Color.clear
            .allowsHitTesting(false)
            .background {
                if canOpenBySwipe {
                    HorizontalSwipeCapture(rightOnly: true, reserveBackEdge: true, reserveTrailingEdge: true,
                                           respectsHorizontalScroll: true, onDrag: { drag($0, opening: true) },
                                           onEnd: { finish($0, velocity: $1, opening: true) })
                }
            }
            .overlay {
                Color.black.opacity(0.4 * reveal)
                    .ignoresSafeArea()
                    .onTapGesture { onSetOpen(false) }
                    .allowsHitTesting(isOpen || isDragging)
                    .accessibilityHidden(true)
            }
            .overlay(alignment: .leading) {
                if mounted {
                    sidebar
                        .frame(width: width)
                        .background {
                            if isOpen {
                                HorizontalSwipeCapture(leftOnly: true,
                                                       onDrag: { drag($0, opening: false) },
                                                       onEnd: { finish($0, velocity: $1, opening: false) })
                            }
                        }
                        .offset(x: (reveal - 1) * width)
                        .allowsHitTesting(isOpen)
                        .accessibilityHidden(!isOpen)
                }
            }
            .onChange(of: isOpen, initial: true) {
                isDragging = false
                if isOpen {
                    mounted = true
                }
                settle(open: isOpen)
            }
    }

    private func drag(_ distance: CGFloat, opening: Bool) {
        guard width > 0 else { return }
        if !isDragging {
            isDragging = true
        }
        if opening {
            mounted = true
        }
        let offset = opening ? distance : width + distance
        reveal = min(1, max(0, offset / width))
    }

    private func finish(_ distance: CGFloat, velocity: CGFloat, opening: Bool) {
        isDragging = false
        let travel = opening ? distance : -distance
        let speed = opening ? velocity : -velocity
        if travel >= min(width * 0.32, 96) || (travel >= 24 && speed >= 550) {
            onSetOpen(opening)
        } else {
            settle(open: isOpen)
        }
    }

    private func settle(open: Bool) {
        withAnimation(animation) { reveal = open ? 1 : 0 }
    }
}
