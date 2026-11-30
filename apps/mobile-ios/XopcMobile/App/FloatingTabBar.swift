import SwiftUI

struct FloatingTabBar: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let configuration: GatewayConfiguration
    let selectedTab: MobileTab
    let personalAgent: PersonalAgentRecord?
    let personalUnread: Int
    let personalWorking: Bool
    var conversationsUnread: Int = 0
    var conversationsWorking: Bool = false
    let pendingAttention: Int
    let hasPendingRecording: Bool
    var bottomPadding: CGFloat = 0
    let onSelect: (MobileTab) -> Void

    @Namespace private var activePillNamespace

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var adaLabel: String {
        let trimmed = personalAgent?.displayName.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? "Ada" : trimmed
    }

    var body: some View {
        HStack(spacing: 2) {
            ForEach(MobileTab.coreTabs, id: \.self) { tab in
                tabButton(for: tab)
            }
        }
        .padding(3)
        .background(mobileTheme.panel, in: Capsule())
        .frame(maxWidth: 440)
        .padding(.horizontal, 12)
        .padding(.top, 2)
        .padding(.bottom, bottomPadding)
        .frame(maxWidth: .infinity)
        .animation(MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion), value: selectedTab)
        .animation(MobileMotion.animation(MobileMotion.emphasisDuration, reduceMotion: reduceMotion), value: personalUnread)
        .animation(MobileMotion.animation(MobileMotion.emphasisDuration, reduceMotion: reduceMotion), value: conversationsUnread)
        .sensoryFeedback(.selection, trigger: selectedTab)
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

        return Button {
            onSelect(tab)
        } label: {
            VStack(spacing: 2) {
                tabIcon(for: tab, selected: isSelected)
                    .frame(width: 22, height: 20)
                    .overlay(alignment: .topTrailing) {
                        tabBadge(for: tab)
                            .offset(x: 9, y: -5)
                    }
                Text(verbatim: title)
                    .font(.system(size: 10, weight: isSelected ? .semibold : .medium))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            .foregroundStyle(foreground)
            .padding(.horizontal, 3)
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background {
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
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: title))
        .accessibilityValue(accessibilityValue(for: tab))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(tab.accessibilityID)
    }

    @ViewBuilder
    private func tabIcon(for tab: MobileTab, selected: Bool) -> some View {
        switch tab {
        case .ada:
            PersonalAgentAvatar(
                configuration: configuration,
                agent: personalAgent,
                size: 20,
                active: selected,
                working: personalWorking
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
        case .pinnedSpace:
            Image(systemName: selected ? "square.stack.fill" : "square.stack")
                .font(.subheadline.weight(selected ? .semibold : .medium))
                .accessibilityHidden(true)
        }
    }

    @ViewBuilder
    private func tabBadge(for tab: MobileTab) -> some View {
        switch tab {
        case .ada:
            if personalUnread > 0 {
                countBadge(personalUnread, fill: mobileTheme.action, foreground: mobileTheme.onAction)
            } else if personalWorking {
                dotBadge(color: mobileTheme.action)
            }
        case .conversations:
            if conversationsUnread > 0 {
                countBadge(conversationsUnread, fill: mobileTheme.action, foreground: mobileTheme.onAction)
            } else if conversationsWorking {
                dotBadge(color: mobileTheme.action)
            }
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
            spaceID
        }
    }

    private func accessibilityValue(for tab: MobileTab) -> Text {
        switch tab {
        case .ada:
            if personalUnread > 0 {
                return Text("\(personalUnread) 条未读消息")
            } else if personalWorking {
                return Text("正在回答")
            } else {
                return Text("")
            }
        case .conversations:
            if conversationsUnread > 0 {
                return Text("\(conversationsUnread) 条未读消息")
            } else if conversationsWorking {
                return Text("有对话正在回答")
            } else {
                return Text("")
            }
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
}

extension View {
    func mobileBottomEdgeFade(height: CGFloat = 24, active: Bool = true) -> some View {
        mask {
            if active {
                VStack(spacing: 0) {
                    Color.black
                    LinearGradient(
                        stops: [
                            .init(color: .black, location: 0),
                            .init(color: .black.opacity(0.72), location: 0.45),
                            .init(color: .black.opacity(0.16), location: 0.85),
                            .init(color: .clear, location: 1)
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .frame(height: height)
                }
            } else {
                Color.black
            }
        }
    }
}

struct InAppMessageBannerView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let configuration: GatewayConfiguration
    let banner: InAppMessageBannerItem
    let personalAgent: PersonalAgentRecord?
    let onTap: () -> Void
    let onDismiss: () -> Void

    @State private var dragOffsetY: CGFloat = 0

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 12) {
                if banner.domain == "ada" {
                    PersonalAgentAvatar(
                        configuration: configuration,
                        agent: personalAgent,
                        size: 32,
                        active: true,
                        working: false
                    )
                    .accessibilityHidden(true)
                } else {
                    ZStack {
                        Circle()
                            .fill(mobileTheme.action.opacity(0.14))
                            .frame(width: 32, height: 32)
                        Image(systemName: "bubble.left.and.bubble.right.fill")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.action)
                    }
                    .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: banner.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    Text(verbatim: banner.previewText)
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                if banner.unreadCount > 0 {
                    Text(verbatim: banner.unreadCount > 99 ? "99+" : String(banner.unreadCount))
                        .font(.caption2.weight(.bold))
                        .monospacedDigit()
                        .foregroundStyle(mobileTheme.onAction)
                        .padding(.horizontal, banner.unreadCount > 9 ? 6 : 5)
                        .frame(minWidth: 18, minHeight: 18)
                        .background(mobileTheme.action, in: Capsule())
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(maxWidth: 420)
            .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(20), style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: mobileTheme.corner(20), style: .continuous))
        }
        .buttonStyle(.plain)
        .offset(y: min(0, dragOffsetY))
        .gesture(
            DragGesture(minimumDistance: 8)
                .onChanged { value in
                    dragOffsetY = min(0, value.translation.height)
                }
                .onEnded { value in
                    if value.translation.height < -24 || value.predictedEndTranslation.height < -60 {
                        onDismiss()
                    } else {
                        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                            dragOffsetY = 0
                        }
                    }
                }
        )
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text("\(banner.title)：\(banner.previewText)"))
        .accessibilityHint("轻点查看对话，向上轻扫关闭")
        .accessibilityIdentifier("in-app-message-banner")
    }
}
