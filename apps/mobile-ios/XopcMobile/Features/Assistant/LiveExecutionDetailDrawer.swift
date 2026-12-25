import SwiftUI

struct LiveExecutionDetailDrawer: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let rows: [LiveStepRow]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(rows) { step in
                stepRow(step)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(12), style: .continuous))
        .padding(.leading, 36)
        .accessibilityIdentifier("assistant-live-details")
    }

    private func stepRow(_ step: LiveStepRow) -> some View {
        let title = if let target = step.target, !target.isEmpty {
            "\(step.title) · \(target)"
        } else {
            step.title
        }
        let isMilestone = step.kind == "milestone"
        let isRunning = step.status == "running"
        let isFailed = step.status == "error"
        let iconName: String = if isFailed {
            "exclamationmark.circle.fill"
        } else if isMilestone {
            isRunning ? "sparkles" : "sparkle"
        } else {
            isRunning ? "circle.dotted" : "checkmark.circle.fill"
        }
        let iconColor: Color = if isFailed {
            mobileTheme.danger
        } else if isRunning {
            mobileTheme.action
        } else if isMilestone {
            mobileTheme.tertiary
        } else {
            mobileTheme.success
        }
        return HStack(spacing: 7) {
            Image(systemName: iconName)
                .font(.caption2)
                .foregroundStyle(iconColor)
                .frame(width: 14)
            Text(verbatim: title)
                .font(.caption)
                .foregroundStyle(isRunning ? mobileTheme.foreground : mobileTheme.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading)
            if step.count > 1 {
                Text(verbatim: "×\(step.count)")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .background(mobileTheme.input, in: Capsule())
            }
            if let meta = step.meta, !meta.isEmpty {
                Text(verbatim: meta)
                    .font(.caption2)
                    .foregroundStyle(isFailed ? mobileTheme.danger : mobileTheme.tertiary)
                    .lineLimit(1)
            }
        }
    }
}
