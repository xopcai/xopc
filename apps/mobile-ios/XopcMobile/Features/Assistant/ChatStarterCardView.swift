import SwiftUI

struct ChatStarterIconBadge: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let iconKind: String

    private var tone: ChatStarterIconTone {
        ChatStarterPresentation.iconTone(for: iconKind)
    }

    private var fillColor: Color {
        switch tone {
        case .accent: mobileTheme.accentSoft
        case .warning: mobileTheme.warningFill
        case .neutral: mobileTheme.input
        }
    }

    private var foregroundColor: Color {
        switch tone {
        case .accent: mobileTheme.actionFg
        case .warning: mobileTheme.warningForeground
        case .neutral: mobileTheme.secondary
        }
    }

    var body: some View {
        Image(systemName: ChatStarterPresentation.symbolName(for: iconKind))
            .mobileTextStyle(.sectionTitle)
            .foregroundStyle(foregroundColor)
            .frame(width: 32, height: 32)
            .background(
                fillColor,
                in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
            )
            .accessibilityHidden(true)
    }
}

struct ChatStarterCardView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let card: MobileChatStarterCard
    var isFocused = false
    var isRunningBackgroundAction = false
    let onSelectCitation: (MobileChatStarterCitation) -> Void
    let onPrimaryAction: () -> Void
    let onFeedback: (ChatStarterFeedbackAction) -> Void
    let onBackgroundAction: () -> Void

    private var isChinese: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var cardRadius: CGFloat {
        mobileTheme.corner(MobileDesignTokens.radiusLg)
    }

    private var inlineMatchResult: (matches: [ChatStarterInlineMatch], unmatchedIndices: [Int]) {
        ChatStarterPresentation.inlineCitationMatches(in: card.summary, citations: card.citations)
    }

    var body: some View {
        let matchResult = inlineMatchResult
        VStack(alignment: .leading, spacing: MobileDesignTokens.groupGap) {
            headerRow
            summaryText(matches: matchResult.matches)
            if !matchResult.unmatchedIndices.isEmpty {
                unmatchedCitationStrip(indices: matchResult.unmatchedIndices)
            }
            if !isFocused {
                primaryActionButton
            }
        }
        .padding(MobileDesignTokens.cardPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            mobileTheme.panel,
            in: RoundedRectangle(cornerRadius: cardRadius, style: .continuous)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-starter-card-\(card.id)")
    }

    private var headerRow: some View {
        HStack(alignment: .top, spacing: MobileDesignTokens.groupGap) {
            ChatStarterIconBadge(iconKind: card.iconKind)
            Text(verbatim: card.title)
                .mobileTextStyle(.rowTitle)
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 2)
            overflowMenu
        }
    }

    private var overflowMenu: some View {
        Menu {
            Button {
                onFeedback(.alreadyDone)
            } label: {
                Label(isChinese ? "已完成" : "Already done", systemImage: "checkmark.circle")
            }
            Button {
                onFeedback(.snoozed)
            } label: {
                Label(isChinese ? "稍后提醒" : "Remind me later", systemImage: "clock")
            }
            Button {
                onFeedback(.lessLikeThis)
            } label: {
                Label(isChinese ? "少推这类内容" : "Less like this", systemImage: "hand.thumbsdown")
            }
            if let backgroundAction = card.backgroundAction {
                Divider()
                Button {
                    onBackgroundAction()
                } label: {
                    Label(backgroundAction.label, systemImage: "play.circle")
                }
                .disabled(isRunningBackgroundAction)
            }
        } label: {
            Group {
                if isRunningBackgroundAction {
                    ProgressView()
                        .controlSize(.small)
                } else {
                    Image(systemName: "ellipsis.circle")
                        .mobileTextStyle(.sectionTitle)
                        .foregroundStyle(mobileTheme.secondary)
                }
            }
            .frame(width: 32, height: 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(isChinese ? "更多操作" : "More actions")
        .accessibilityIdentifier("chat-starter-menu-\(card.id)")
    }

    private func summaryText(matches: [ChatStarterInlineMatch]) -> some View {
        Text(attributedSummary(matches: matches))
            .mobileTextStyle(.secondary)
            .foregroundStyle(mobileTheme.secondary)
            .lineSpacing(3)
            .fixedSize(horizontal: false, vertical: true)
            .environment(\.openURL, OpenURLAction { url in
                guard url.scheme == "xopc-starter-cite",
                      let host = url.host,
                      let index = Int(host),
                      card.citations.indices.contains(index)
                else {
                    return .discarded
                }
                onSelectCitation(card.citations[index])
                return .handled
            })
    }

    private func attributedSummary(matches: [ChatStarterInlineMatch]) -> AttributedString {
        var result = AttributedString(card.summary)
        for match in matches {
            guard let start = AttributedString.Index(match.range.lowerBound, within: result),
                  let end = AttributedString.Index(match.range.upperBound, within: result),
                  start < end
            else { continue }
            let attributedRange = start ..< end
            result[attributedRange].link = URL(string: "xopc-starter-cite://\(match.citationIndex)")
            result[attributedRange].foregroundColor = mobileTheme.actionFg
            result[attributedRange].underlineStyle = Text.LineStyle(pattern: .dot, color: mobileTheme.actionFg)
        }
        return result
    }

    private func unmatchedCitationStrip(indices: [Int]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: MobileDesignTokens.itemGap) {
                ForEach(indices, id: \.self) { index in
                    let citation = card.citations[index]
                    Button {
                        onSelectCitation(citation)
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "link")
                                .mobileTextStyle(.smallCaption)
                            Text(verbatim: citation.anchorText)
                                .mobileTextStyle(.caption)
                                .underline(true, pattern: .dot, color: mobileTheme.actionFg)
                                .lineLimit(1)
                        }
                        .foregroundStyle(mobileTheme.actionFg)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(mobileTheme.input, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("chat-starter-citation-\(index)")
                }
            }
        }
    }

    private var primaryActionButton: some View {
        Button(action: onPrimaryAction) {
            Text(verbatim: card.ctaLabel)
                .mobileTextStyle(.secondary)
                .fontWeight(.semibold)
                .foregroundStyle(mobileTheme.onAction)
                .lineLimit(1)
                .frame(maxWidth: .infinity)
                .frame(minHeight: MobileDesignTokens.buttonHeightMd)
                .background(mobileTheme.action, in: Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("chat-starter-cta-\(card.id)")
    }
}

struct ChatStarterContextChip: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let binding: MobileChatStarterContextBinding
    let onDismiss: () -> Void

    private var isChinese: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    var body: some View {
        let label = ChatStarterPresentation.contextChipLabel(for: binding, isChinese: isChinese)
        HStack(spacing: 6) {
            Image(systemName: binding.projectName?.isEmpty == false ? "folder" : "doc.text.magnifyingglass")
                .mobileTextStyle(.caption)
            Text(verbatim: label)
                .mobileTextStyle(.caption)
                .fontWeight(.medium)
                .lineLimit(1)
            Button(action: onDismiss) {
                Image(systemName: "xmark.circle.fill")
                    .mobileTextStyle(.caption)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isChinese ? "移除上下文" : "Remove context")
            .accessibilityIdentifier("chat-starter-context-chip-dismiss")
        }
        .foregroundStyle(mobileTheme.actionFg)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .frame(minHeight: 32)
        .background(mobileTheme.accentSoft, in: Capsule())
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-starter-context-chip")
    }
}
