import SwiftUI

struct ChatSidebarView: View {
    @Environment(\.mobileTheme) private var mobileTheme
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
                    if !pinned.isEmpty {
                        heading("置顶")
                        ForEach(pinned) { conversation in
                            historyRow(conversation)
                        }
                    }
                    heading("最近对话")
                    ForEach(recentConversations.filter { $0.status != "pinned" }) { conversation in
                        historyRow(conversation)
                    }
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
        .accessibilityAction(.escape, onClose)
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
        return Button {
            onOpenRecent(conversation)
        } label: {
            Text(verbatim: conversation.displayName)
                .font(.subheadline.weight(selected ? .semibold : .regular))
                .lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .padding(.horizontal, 12)
                .contentShape(.rect)
                .background(selected ? mobileTheme.accentSoft : .clear, in: .rect(cornerRadius: mobileTheme.corner(12)))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("chat-sidebar-conversation-\(conversation.key)")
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
