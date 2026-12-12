import SwiftUI

struct ChatStarterEvidenceSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.openURL) private var openURL
    @Environment(\.dismiss) private var dismiss

    let citation: MobileChatStarterCitation

    private var isChinese: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var sourceSubtitle: String {
        ChatStarterPresentation.sourceTypeLabel(citation.sourceType, isChinese: isChinese)
    }

    private var openableURL: URL? {
        guard let href = citation.href?.trimmingCharacters(in: .whitespacesAndNewlines),
              !href.isEmpty,
              let url = URL(string: href)
        else { return nil }
        if ChatMessageLink.resolve(href) != nil || ChatMessageLink.externalURL(url) {
            return url
        }
        return nil
    }

    private var formattedObservedAt: String? {
        guard let observedAt = citation.observedAt, observedAt > 0 else { return nil }
        let date = Date(timeIntervalSince1970: TimeInterval(observedAt) / 1000)
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        return formatter.string(from: date)
    }

    var body: some View {
        VStack(spacing: 0) {
            MobileSheetHeader(
                title: citation.sourceLabel,
                subtitle: sourceSubtitle,
                closeID: "starter-evidence-close",
                onClose: { dismiss() }
            )
            ScrollView {
                VStack(alignment: .leading, spacing: MobileDesignTokens.groupGap) {
                    metadataRow
                    excerptCard
                    if let targetURL = openableURL {
                        Button {
                            dismiss()
                            openURL(targetURL)
                        } label: {
                            HStack(spacing: 6) {
                                Text(isChinese ? "查看来源" : "Open source")
                                Image(systemName: "arrow.up.right")
                                    .mobileTextStyle(.caption)
                            }
                            .mobileTextStyle(.secondary)
                            .fontWeight(.semibold)
                            .foregroundStyle(mobileTheme.onAction)
                            .frame(maxWidth: .infinity)
                            .frame(minHeight: MobileDesignTokens.buttonHeightMd)
                            .background(mobileTheme.action, in: Capsule())
                            .contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .padding(.top, 4)
                        .accessibilityIdentifier("starter-evidence-open-link")
                    }
                }
                .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
                .padding(.top, MobileDesignTokens.itemGap)
                .padding(.bottom, MobileDesignTokens.sectionGap)
            }
        }
        .background(mobileTheme.panel)
        .mobileSheetPreset(.medium)
    }

    private var metadataRow: some View {
        HStack(spacing: MobileDesignTokens.itemGap) {
            Text(verbatim: citation.anchorText)
                .mobileTextStyle(.caption)
                .fontWeight(.medium)
                .foregroundStyle(mobileTheme.actionFg)
                .lineLimit(1)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(mobileTheme.accentSoft, in: Capsule())
            if let timestamp = formattedObservedAt {
                Text(verbatim: timestamp)
                    .mobileTextStyle(.caption)
                    .foregroundStyle(mobileTheme.tertiary)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
    }

    private var excerptCard: some View {
        VStack(alignment: .leading, spacing: MobileDesignTokens.itemGap) {
            Text(isChinese ? "摘录依据" : "Excerpt")
                .mobileTextStyle(.caption)
                .fontWeight(.medium)
                .foregroundStyle(mobileTheme.tertiary)
            Text(verbatim: citation.excerpt)
                .mobileTextStyle(.body)
                .foregroundStyle(mobileTheme.foreground)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(MobileDesignTokens.cardPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            mobileTheme.input,
            in: RoundedRectangle(
                cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd),
                style: .continuous
            )
        )
    }
}
