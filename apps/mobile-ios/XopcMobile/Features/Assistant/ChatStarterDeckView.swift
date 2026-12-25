import SwiftUI

struct ChatStarterWelcomeView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.locale) private var locale

    let greeting: MobileChatStarterGreeting?
    let projectName: String?
    let cards: [MobileChatStarterCard]
    let isSuppressed: Bool
    let referenceDate: Date
    let onExpand: () -> Void

    @State private var expandFeedbackTrigger = 0

    private var greetingTitle: String {
        ChatStarterPresentation.greetingTitle(
            callName: greeting?.callName,
            timezone: greeting?.timezone,
            now: referenceDate,
            locale: locale
        )
    }

    private var greetingSubtitle: String {
        ChatStarterPresentation.greetingSubtitle(
            timezone: greeting?.timezone,
            projectName: projectName,
            now: referenceDate,
            locale: locale
        )
    }

    var body: some View {
        VStack(spacing: MobileDesignTokens.sectionGap) {
            VStack(spacing: MobileDesignTokens.itemGap) {
                Text(verbatim: greetingTitle)
                    .mobileTextStyle(.heading2)
                    .foregroundStyle(mobileTheme.foreground)
                    .multilineTextAlignment(.center)
                    .accessibilityIdentifier("chat-starter-greeting-title")
                Text(verbatim: greetingSubtitle)
                    .mobileTextStyle(.secondary)
                    .foregroundStyle(mobileTheme.secondary)
                    .multilineTextAlignment(.center)
                    .accessibilityIdentifier("chat-starter-greeting-subtitle")
            }
            if let topCard = cards.first {
                collapsedStack(topCard: topCard)
                    .opacity(isSuppressed ? 0 : 1)
                    .allowsHitTesting(!isSuppressed)
                    .accessibilityHidden(isSuppressed)
                    .animation(
                        MobileMotion.animation(MobileMotion.exitDuration, reduceMotion: reduceMotion),
                        value: isSuppressed
                    )
            }
        }
        .padding(.vertical, 28)
        .frame(maxWidth: .infinity)
        .sensoryFeedback(.impact(flexibility: .soft), trigger: expandFeedbackTrigger)
    }

    private func collapsedStack(topCard: MobileChatStarterCard) -> some View {
        let radius = mobileTheme.corner(MobileDesignTokens.radiusLg)
        let extraBottomPadding: CGFloat = cards.count >= 3 ? 11 : (cards.count >= 2 ? 6 : 0)
        return Button {
            expandFeedbackTrigger += 1
            onExpand()
        } label: {
            collapsedCardSurface(topCard: topCard, radius: radius)
                .background { backingCard(radius: radius, visible: cards.count >= 2, scale: 0.96, offsetY: 6, opacity: 0.65) }
                .background { backingCard(radius: radius, visible: cards.count >= 3, scale: 0.92, offsetY: 11, opacity: 0.35) }
                .padding(.bottom, extraBottomPadding)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("chat-starter-collapsed-card")
    }

    private func collapsedCardSurface(topCard: MobileChatStarterCard, radius: CGFloat) -> some View {
        HStack(spacing: MobileDesignTokens.groupGap) {
            ChatStarterIconBadge(iconKind: topCard.iconKind)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: MobileDesignTokens.itemGap) {
                    Text(verbatim: topCard.title)
                        .mobileTextStyle(.rowTitle)
                        .foregroundStyle(mobileTheme.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if cards.count > 1 {
                        Text(verbatim: "\(cards.count)")
                            .mobileTextStyle(.caption)
                            .fontWeight(.semibold)
                            .monospacedDigit()
                            .foregroundStyle(mobileTheme.actionFg)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(mobileTheme.accentSoft, in: Capsule())
                            .accessibilityIdentifier("chat-starter-collapsed-count")
                    }
                }
                Text(verbatim: topCard.teaser)
                    .mobileTextStyle(.secondary)
                    .foregroundStyle(mobileTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.horizontal, MobileDesignTokens.cardPadding)
        .padding(.vertical, MobileDesignTokens.cardPaddingCompact)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            mobileTheme.panel,
            in: RoundedRectangle(cornerRadius: radius, style: .continuous)
        )
    }

    @ViewBuilder
    private func backingCard(
        radius: CGFloat,
        visible: Bool,
        scale: CGFloat,
        offsetY: CGFloat,
        opacity: Double
    ) -> some View {
        if visible {
            RoundedRectangle(cornerRadius: radius, style: .continuous)
                .fill(mobileTheme.panel)
                .scaleEffect(scale, anchor: .bottom)
                .offset(y: offsetY)
                .opacity(opacity)
        }
    }
}

struct ChatStarterDeckOverlayView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.locale) private var locale

    let mode: ChatStarterDeckMode
    let cards: [MobileChatStarterCard]
    let topInset: CGFloat
    let isRefreshing: Bool
    let runningBackgroundCardID: String?
    let onClose: () -> Void
    let onRefresh: () -> Void
    let onSelectCitation: (MobileChatStarterCitation) -> Void
    let onFocusCard: (MobileChatStarterCard) -> Void
    let onFeedback: (ChatStarterFeedbackAction, MobileChatStarterCard) -> Void
    let onBackgroundAction: (MobileChatStarterCard) -> Void

    private var isChinese: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var focusedCard: MobileChatStarterCard? {
        guard let cardID = mode.focusedCardID else { return nil }
        return cards.first(where: { $0.id == cardID })
    }

    private var stageTransition: AnyTransition {
        reduceMotion
            ? .opacity
            : .opacity.combined(with: .scale(scale: 0.98))
    }

    var body: some View {
        ZStack(alignment: .topLeading) {
            mobileTheme.canvas
                .ignoresSafeArea(.container, edges: .top)
            if let focusedCard {
                focusedLayer(card: focusedCard)
                    .transition(stageTransition)
            } else {
                expandedLayer
                    .transition(stageTransition)
            }
            floatingCloseButton
                .padding(.top, topInset + 8)
                .padding(.leading, 12)
        }
        .animation(MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion), value: mode)
    }

    private var expandedLayer: some View {
        GeometryReader { proxy in
            ScrollView {
                VStack(spacing: MobileDesignTokens.groupGap) {
                    ForEach(cards) { card in
                        ChatStarterCardView(
                            card: card,
                            isFocused: false,
                            isRunningBackgroundAction: runningBackgroundCardID == card.id,
                            onSelectCitation: onSelectCitation,
                            onPrimaryAction: { onFocusCard(card) },
                            onFeedback: { onFeedback($0, card) },
                            onBackgroundAction: { onBackgroundAction(card) }
                        )
                    }
                    hardStopFooter
                }
                .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                .frame(maxWidth: 720)
                .frame(
                    maxWidth: .infinity,
                    minHeight: max(0, proxy.size.height - topInset - 64 - 24),
                    alignment: .center
                )
            }
            .contentMargins(.top, topInset + 64, for: .scrollContent)
            .contentMargins(.bottom, 24, for: .scrollContent)
        }
        .accessibilityIdentifier("chat-starter-expanded-deck")
    }

    private func focusedLayer(card: MobileChatStarterCard) -> some View {
        GeometryReader { proxy in
            ScrollView {
                ZStack {
                    Color.clear
                        .contentShape(Rectangle())
                        .onTapGesture(perform: onClose)
                        .accessibilityAddTraits(.isButton)
                        .accessibilityLabel(isChinese ? "返回线索列表" : "Back to starter leads")
                        .accessibilityIdentifier("chat-starter-focused-scrim")

                    ChatStarterCardView(
                        card: card,
                        isFocused: true,
                        isRunningBackgroundAction: runningBackgroundCardID == card.id,
                        onSelectCitation: onSelectCitation,
                        onPrimaryAction: {},
                        onFeedback: { onFeedback($0, card) },
                        onBackgroundAction: { onBackgroundAction(card) }
                    )
                    .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                    .frame(maxWidth: 720)
                }
                .frame(
                    maxWidth: .infinity,
                    minHeight: max(0, proxy.size.height - topInset - 64 - 16),
                    alignment: .center
                )
            }
            .scrollBounceBehavior(.basedOnSize)
            .contentMargins(.top, topInset + 64, for: .scrollContent)
            .contentMargins(.bottom, 16, for: .scrollContent)
        }
        .accessibilityIdentifier("chat-starter-focused-layer")
    }

    private var hardStopFooter: some View {
        VStack(spacing: MobileDesignTokens.groupGap) {
            Text(verbatim: isChinese
                ? "以上是为你整理的 \(cards.count) 条线索"
                : "That's all \(cards.count) leads for now")
                .mobileTextStyle(.caption)
                .foregroundStyle(mobileTheme.tertiary)
                .multilineTextAlignment(.center)
                .accessibilityIdentifier("chat-starter-hard-stop-label")

            Button(action: onRefresh) {
                HStack(spacing: 6) {
                    if isRefreshing {
                        ProgressView()
                            .controlSize(.small)
                    } else {
                        Image(systemName: "arrow.clockwise")
                            .mobileTextStyle(.caption)
                    }
                    Text(isChinese ? "刷新线索" : "Refresh leads")
                        .mobileTextStyle(.caption)
                        .fontWeight(.medium)
                }
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 14)
                .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                .background(mobileTheme.panel, in: Capsule())
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .disabled(isRefreshing)
            .accessibilityIdentifier("chat-starter-refresh")
        }
        .padding(.top, MobileDesignTokens.itemGap)
        .padding(.bottom, MobileDesignTokens.cardPadding)
        .frame(maxWidth: .infinity)
    }

    private var floatingCloseButton: some View {
        Button(action: onClose) {
            Image(systemName: "xmark")
                .mobileTextStyle(.sectionTitle)
                .foregroundStyle(mobileTheme.foreground)
                .frame(width: MobileDesignTokens.buttonHeightMd, height: MobileDesignTokens.buttonHeightMd)
                .contentShape(Circle())
        }
        .buttonStyle(MobilePressStyle(
            radius: MobileDesignTokens.buttonHeightMd / 2,
            restingBackground: mobileTheme.panel
        ))
        .accessibilityLabel(isChinese ? "关闭" : "Close")
        .accessibilityIdentifier("chat-starter-overlay-close")
    }
}
