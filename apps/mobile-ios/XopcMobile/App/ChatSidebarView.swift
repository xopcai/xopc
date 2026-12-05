import SwiftUI
import UIKit

enum SidebarConversationAction: String {
    case markRead = "mark-read", pin, unpin, rename, share, archive, delete
}

private struct SidebarConversationMenuAnchor: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }

    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}

struct ChatSidebarView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Binding var menuConversationID: String?
    @State private var menuClosing = false
    let onClose: () -> Void
    let onNavigate: (HomeDestination) -> Void
    let onNew: () -> Void
    var recentConversations: [ConversationSummary] = []
    var selectedConversationID: String?
    var nextOffset: Int?
    var isLoading = false
    var hasError = false
    var onOpenRecent: (ConversationSummary) -> Void = { _ in }
    var onLoadMore: () -> Void = {}
    var onRetry: () -> Void = {}
    var canMarkRead: (ConversationSummary) -> Bool = { _ in false }
    var canDelete: (ConversationSummary) -> Bool = { _ in true }
    var onConversationAction: (SidebarConversationAction, ConversationSummary) -> Void = { _, _ in }

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 0) {
                Text("对话").font(.title2.weight(.semibold)).lineLimit(1)
                Spacer(minLength: 8)
                sidebarIcon("全部对话", icon: "SidebarHistory", identifier: "chat-sidebar-history") { onNavigate(.conversations) }
                sidebarIcon("更多", icon: "ChatDockMore", identifier: "chat-sidebar-more") { onNavigate(.moreBrowse) }
                circleButton("关闭导航", symbol: "xmark", action: onClose)
                    .accessibilityIdentifier("chat-sidebar-close")
            }
            .padding(.leading, 10)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    let pinned = recentConversations.filter { $0.status == "pinned" }
                    let recent = recentConversations.filter { $0.status != "pinned" }
                    ForEach(pinned + recent) { conversation in
                        if conversation.id == pinned.first?.id {
                            heading("置顶")
                        } else if conversation.id == recent.first?.id {
                            heading("最近对话")
                        }
                        historyRow(conversation)
                    }
                    if recent.isEmpty { heading("最近对话") }
                    paginationFooter
                }
                .padding(.bottom, 8)
            }
            .scrollIndicators(.hidden)
            .accessibilityIdentifier("chat-sidebar-list")

            HStack(spacing: 12) {
                Button(action: onNew) {
                    HStack(spacing: 8) {
                        sidebarGlyph("SidebarCompose", size: 20)
                        Text("新建").font(.subheadline.weight(.semibold)).lineLimit(1)
                    }
                    .foregroundStyle(mobileTheme.action)
                    .padding(.horizontal, 14)
                    .frame(minWidth: 44, minHeight: 44)
                    .background(mobileTheme.accentSoft, in: Capsule())
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("新建对话")
                .accessibilityIdentifier("chat-sidebar-new")
                Spacer(minLength: 0)
                HStack(spacing: 0) {
                    sidebarIcon("搜索对话", icon: "SidebarSearch", identifier: "chat-sidebar-search") { onNavigate(.conversationSearch) }
                    sidebarIcon("设置", icon: "SidebarSettings", identifier: "chat-sidebar-settings") { onNavigate(.settings) }
                }
                .padding(.horizontal, 4)
                .background(mobileTheme.grouped, in: Capsule())
            }
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("chat-sidebar-toolbar")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(mobileTheme.panel.ignoresSafeArea(edges: .vertical))
        .accessibilityHidden(menuConversationID != nil)
        .overlayPreferenceValue(SidebarConversationMenuAnchor.self) { anchor in
            GeometryReader { geometry in
                if let anchor, let menu = recentConversations.first(where: { $0.key == menuConversationID }) {
                    let row = geometry[anchor]
                    Color.clear.contentShape(Rectangle())
                        .onTapGesture { dismissConversationMenu() }
                        .accessibilityHidden(true)
                    SidebarConversationMenuLayout(row: row) {
                        ViewThatFits(in: .vertical) {
                            conversationMenu(menu)
                            ScrollView { conversationMenu(menu) }
                        }
                        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(18)))
                        .shadow(color: .black.opacity(0.14), radius: 12, y: 5)
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("chat-sidebar-conversation-menu")
                        .accessibilityAddTraits(.isModal)
                        .accessibilityAction(.escape) { dismissConversationMenu() }
                    }
                    .transition(reduceMotion ? .identity : .opacity.combined(with: .scale(scale: 0.97, anchor: UnitPoint(
                        x: row.minX / max(1, geometry.size.width), y: row.midY / max(1, geometry.size.height)
                    ))))
                }
            }
            .allowsHitTesting(menuConversationID != nil || menuClosing)
        }
        .accessibilityAction(.escape) {
            if menuConversationID != nil { dismissConversationMenu() }
            else { onClose() }
        }
        .onChange(of: recentConversations.map(\.id)) { _, ids in
            if let menuConversationID, !ids.contains(menuConversationID) { self.menuConversationID = nil }
        }
    }

    @ViewBuilder
    private var paginationFooter: some View {
        if isLoading {
            ProgressView()
                .controlSize(.small)
                .frame(maxWidth: .infinity, minHeight: 44)
                .accessibilityIdentifier("chat-sidebar-loading")
        } else if hasError {
            row("重试", symbol: "arrow.clockwise", action: onRetry)
                .accessibilityIdentifier("chat-sidebar-retry")
        } else if let nextOffset {
            row("加载更多", symbol: "chevron.down", action: onLoadMore)
                .accessibilityIdentifier("chat-sidebar-load-more")
                .onAppear(perform: onLoadMore)
                .id(nextOffset)
        } else if recentConversations.isEmpty {
            Text("暂无对话")
                .font(.subheadline)
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 10)
                .padding(.vertical, 12)
        }
    }

    private func historyRow(_ conversation: ConversationSummary) -> some View {
        let selected = selectedConversationID == conversation.key
        let menuTarget = menuConversationID == conversation.key
        return Button {
            onOpenRecent(conversation)
        } label: {
            Text(verbatim: conversation.displayName)
                .font(.subheadline.weight(selected ? .semibold : .regular))
                .lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .padding(.horizontal, 12)
                .contentShape(.rect)
                .background(menuTarget ? mobileTheme.active : selected ? mobileTheme.accentSoft : .clear,
                            in: .rect(cornerRadius: mobileTheme.corner(12)))
        }
        .buttonStyle(SidebarConversationButtonStyle {
            openConversationMenu(conversation, haptic: true)
        })
        .background {
            SidebarSecondaryClick(enabled: menuConversationID == nil && !menuClosing) {
                openConversationMenu(conversation, haptic: false)
            }
        }
        .anchorPreference(key: SidebarConversationMenuAnchor.self, value: .bounds) { menuTarget ? $0 : nil }
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityAction(named: Text("会话操作")) { openConversationMenu(conversation, haptic: false) }
        .accessibilityIdentifier("chat-sidebar-conversation-\(conversation.key)")
    }

    private func openConversationMenu(_ conversation: ConversationSummary, haptic: Bool) {
        guard menuConversationID == nil, !menuClosing else { return }
        if haptic { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
        MobileMotion.perform(MobileMotion.exitDuration, reduceMotion: reduceMotion) {
            menuConversationID = conversation.key
        }
    }

    private func dismissConversationMenu(then action: (() -> Void)? = nil) {
        guard menuConversationID != nil, !menuClosing else { return }
        menuClosing = true
        withAnimation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion)) {
            menuConversationID = nil
        } completion: {
            menuClosing = false
            action?()
        }
    }

    private func conversationMenu(_ conversation: ConversationSummary) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if canMarkRead(conversation) {
                menuAction(.markRead, "标为已读", icon: "checkmark.circle", conversation: conversation)
            }
            if conversation.status == "pinned" {
                menuAction(.unpin, "取消置顶", icon: "pin.slash", conversation: conversation)
            } else {
                menuAction(.pin, "置顶", icon: "pin", conversation: conversation)
            }
            menuAction(.rename, "重命名", icon: "pencil", conversation: conversation)
            menuAction(.share, "分享", icon: "square.and.arrow.up", conversation: conversation)
            menuAction(.archive, "归档", icon: "archivebox", conversation: conversation)
            Divider().padding(.horizontal, 12)
            menuAction(.delete, "删除", icon: "trash", conversation: conversation)
                .disabled(!canDelete(conversation))
        }
        .padding(.vertical, 6)
    }

    private func menuAction(
        _ action: SidebarConversationAction, _ title: LocalizedStringKey, icon: String, conversation: ConversationSummary
    ) -> some View {
        Button(role: action == .delete ? .destructive : nil) {
            dismissConversationMenu { onConversationAction(action, conversation) }
        } label: {
            Label {
                Text(title)
            } icon: {
                Image(systemName: icon).frame(width: 22)
            }
            .font(.body)
            .foregroundStyle(action == .delete ? mobileTheme.danger : mobileTheme.foreground)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .padding(.horizontal, 14)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("chat-sidebar-action-\(action.rawValue)")
    }

    private func heading(_ title: LocalizedStringKey) -> some View {
        Text(title)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(mobileTheme.secondary)
            .padding(.horizontal, 10)
            .padding(.top, 10)
            .padding(.bottom, 4)
            .accessibilityAddTraits(.isHeader)
    }

    private func circleButton(_ title: LocalizedStringKey, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.title3)
                .frame(width: 46, height: 46)
                .background(mobileTheme.card, in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }

    private func sidebarIcon(
        _ title: LocalizedStringKey, icon: String, identifier: String, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            sidebarGlyph(icon, size: 22)
                .foregroundStyle(mobileTheme.foreground)
                .frame(width: 44, height: 44)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityIdentifier(identifier)
    }

    private func sidebarGlyph(_ icon: String, size: CGFloat) -> some View {
        Image(icon)
            .renderingMode(.template)
            .resizable()
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }

    private func row(_ title: LocalizedStringKey, symbol: String, action: @escaping () -> Void) -> some View {
        row(Text(title), symbol: symbol, action: action)
    }

    private func row(_ title: Text, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: symbol)
                    .font(.body.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 24, height: 24)
                    .accessibilityHidden(true)
                title.lineLimit(1)
                Spacer(minLength: 0)
            }
            .frame(minHeight: 44)
            .padding(.horizontal, 10)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

private struct SidebarConversationButtonStyle: PrimitiveButtonStyle {
    let onLongPress: () -> Void

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .gesture(LongPressGesture(minimumDuration: 0.3, maximumDistance: 8)
                .exclusively(before: TapGesture()).onEnded { result in
                    switch result {
                    case .first: onLongPress()
                    case .second: configuration.trigger()
                    }
                })
    }
}

private struct SidebarConversationMenuLayout: Layout {
    let row: CGRect

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        proposal.replacingUnspecifiedDimensions()
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let menu = subviews.first else { return }
        let width = min(220, max(1, bounds.width - 24))
        let bottom = max(12, bounds.height - 60)
        let height = min(bottom - 8, menu.sizeThatFits(.init(width: width, height: nil)).height)
        let below = row.maxY + 6
        let above = row.minY - height - 6
        let y = below + height <= bottom || above < 8 ? below : above
        menu.place(at: CGPoint(x: bounds.minX + min(max(12, row.minX), bounds.width - width - 12),
                               y: bounds.minY + max(8, min(y, bottom - height))),
                   anchor: .topLeading, proposal: .init(width: width, height: height))
    }
}

private struct SidebarSecondaryClick: UIViewRepresentable {
    var enabled: Bool
    let action: () -> Void

    func makeUIView(context: Context) -> Region {
        let region = Region()
        region.isUserInteractionEnabled = false
        return region
    }

    func updateUIView(_ region: Region, context: Context) {
        region.onClick = enabled ? action : nil
    }

    final class Region: UIView, UIGestureRecognizerDelegate {
        var onClick: (() -> Void)?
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
            secondaryTap.view?.removeGestureRecognizer(secondaryTap)
            window?.addGestureRecognizer(secondaryTap)
        }

        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard onClick != nil, bounds.contains(touch.location(in: self)) else { return false }
            var ancestor = superview
            while let view = ancestor {
                if view.clipsToBounds && !view.bounds.contains(touch.location(in: view)) { return false }
                ancestor = view.superview
            }
            return true
        }

        @objc private func activate() { onClick?() }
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
