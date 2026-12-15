import SwiftUI

struct ProgressRow: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let title: String
    let subtitle: String?
    let state: String
    let date: Date
    let symbol: String
    var workspaceStyle = false
    var active = false
    var priority: String?

    var body: some View {
        if workspaceStyle {
            workspaceRow
        } else {
            detailRow
        }
    }

    private var workspaceRow: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                MobileListGlyph(systemImage: symbol)
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).mobileTextStyle(.rowTitle).foregroundStyle(mobileTheme.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(LocalizedStringKey(state)).mobileTextStyle(.caption)
                        .foregroundStyle(active ? mobileTheme.action : mobileTheme.secondary)
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary).accessibilityHidden(true)
            }
            if let subtitle, !subtitle.isEmpty {
                Text(subtitle).mobileTextStyle(.secondary).foregroundStyle(mobileTheme.secondary).lineLimit(2)
            }
            if let priority, priority == "critical" || priority == "high" {
                Text(priority == "critical" ? "紧急" : "高优先级")
                    .mobileTextStyle(.caption)
                    .foregroundStyle(mobileTheme.warningForeground)
                    .padding(.horizontal, 8).padding(.vertical, 2)
                    .background(mobileTheme.warningFill, in: Capsule())
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(18)))
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    private var detailRow: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: symbol).mobileTextStyle(.sectionTitle).foregroundStyle(mobileTheme.action).frame(width: 28)
            VStack(alignment: .leading, spacing: 5) {
                Text(title)
                    .mobileTextStyle(.rowTitle)
                    .foregroundStyle(mobileTheme.foreground)
                    .fixedSize(horizontal: false, vertical: true)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .mobileTextStyle(.secondary)
                        .foregroundStyle(mobileTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack { Text(LocalizedStringKey(state)); Text(date, format: .dateTime.month().day().hour().minute()) }
                    .mobileTextStyle(.caption).foregroundStyle(mobileTheme.secondary.opacity(0.8))
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

struct ProgressListSkeleton: View {
    var body: some View {
        MobileListSkeleton(rows: 4)
    }
}
