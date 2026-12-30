import SwiftUI

struct VoiceCallSummaryCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let summary: VoiceCallSummary

    private var isChinese: Bool {
        if let lang = summary.language?.lowercased() {
            if lang == "zh" {
                return true
            }
            if lang == "en" {
                return false
            }
        }
        return locale.language.languageCode?.identifier == "zh"
    }

    private var headerTitle: String {
        let duration = summary.formattedDuration(isChinese: isChinese)
        return isChinese ? "语音通话 · \(duration)" : "Voice call · \(duration)"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            headerRow

            if !summary.tasks.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    if sectionCount > 1 {
                        sectionHeader(isChinese ? "任务" : "Tasks")
                    }
                    ForEach(Array(summary.tasks.enumerated()), id: \.element.id) { index, task in
                        taskRow(task, index: index)
                    }
                }
            }

            if !summary.approvals.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    if sectionCount > 1 {
                        sectionHeader(isChinese ? "确认记录" : "Approvals")
                    }
                    ForEach(summary.approvals) { approval in
                        approvalRow(approval)
                    }
                }
            }

            if !summary.artifacts.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    if sectionCount > 1 {
                        sectionHeader(isChinese ? "生成内容" : "Artifacts")
                    }
                    ForEach(summary.artifacts) { artifact in
                        artifactRow(artifact)
                    }
                }
            }

            if summary.attachmentsCount > 0 {
                sharedImagesRow
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("voice-call-summary-card-\(summary.callId)")
    }

    private var sectionCount: Int {
        (summary.tasks.isEmpty ? 0 : 1)
            + (summary.approvals.isEmpty ? 0 : 1)
            + (summary.artifacts.isEmpty ? 0 : 1)
            + (summary.attachmentsCount > 0 ? 1 : 0)
    }

    private var headerRow: some View {
        HStack(spacing: 8) {
            Image(systemName: "mic.fill")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.actionFg)
                .frame(width: 26, height: 26)
                .background(mobileTheme.accentSoft, in: Circle())
                .accessibilityHidden(true)

            Text(verbatim: headerTitle)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(1)

            Spacer(minLength: 4)

            AigcBadgePill(variant: .callSummary)
        }
    }

    private func sectionHeader(_ title: String) -> some View {
        Text(verbatim: title)
            .font(.caption.weight(.semibold))
            .foregroundStyle(mobileTheme.secondary)
            .padding(.top, 2)
    }

    @ViewBuilder
    private func taskRow(_ task: VoiceCallSummaryTask, index: Int) -> some View {
        let title = summary.displayTaskTitle(at: index, isChinese: isChinese)
        let statusLabel = task.localizedStatus(isChinese: isChinese)
        let colors = taskStatusColors(for: task.status)
        let rowContent = HStack(spacing: 8) {
            Image(systemName: taskStatusSymbol(for: task.status))
                .font(.subheadline.weight(.medium))
                .foregroundStyle(colors.foreground)
                .accessibilityHidden(true)

            Text(verbatim: title)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)

            Text(verbatim: statusLabel)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(colors.foreground)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(colors.background, in: Capsule())
                .lineLimit(1)

            if task.openURL != nil {
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(mobileTheme.tertiary)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(minHeight: 42, alignment: .leading)
        .background(mobileTheme.card, in: RoundedRectangle(cornerRadius: mobileTheme.corner(12), style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: mobileTheme.corner(12), style: .continuous))

        if let url = task.openURL {
            Link(destination: url) {
                rowContent
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("\(title), \(statusLabel)")
            .accessibilityIdentifier("voice-call-summary-task-\(task.taskId)")
        } else {
            rowContent
                .accessibilityElement(children: .combine)
                .accessibilityLabel("\(title), \(statusLabel)")
                .accessibilityIdentifier("voice-call-summary-task-\(task.taskId)")
        }
    }

    private func approvalRow(_ approval: VoiceCallSummaryApproval) -> some View {
        let isHighRisk = approval.riskLevel?.lowercased() == "high"
        let decisionText = approval.localizedDecision(isChinese: isChinese)
        let badgeText = isHighRisk
            ? (isChinese ? "高风险 · \(decisionText)" : "High risk · \(decisionText)")
            : decisionText
        let colors = approvalColors(for: approval.decision, highRisk: isHighRisk)

        return HStack(spacing: 8) {
            Image(systemName: isHighRisk ? "exclamationmark.shield.fill" : "checkmark.shield")
                .font(.caption.weight(.semibold))
                .foregroundStyle(colors.foreground)
                .accessibilityHidden(true)

            Text(verbatim: approval.displayTitle(isChinese: isChinese))
                .font(.footnote.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)

            Text(verbatim: badgeText)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(colors.foreground)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(colors.background, in: Capsule())
                .lineLimit(1)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(mobileTheme.card, in: RoundedRectangle(cornerRadius: mobileTheme.corner(10), style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private func artifactRow(_ artifact: VoiceCallSummaryArtifact) -> some View {
        let kindLabel = artifact.localizedKind(isChinese: isChinese)
        return HStack(spacing: 8) {
            Image(systemName: artifactSymbol(for: artifact.kind))
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.action)
                .accessibilityHidden(true)

            Text(verbatim: artifact.displayTitle(isChinese: isChinese))
                .font(.footnote.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)

            if let kindLabel {
                Text(verbatim: kindLabel)
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(mobileTheme.panel, in: Capsule())
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(mobileTheme.card, in: RoundedRectangle(cornerRadius: mobileTheme.corner(10), style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private var sharedImagesRow: some View {
        let count = summary.attachmentsCount
        let label = isChinese
            ? "通话中共享了 \(count) 张图片"
            : (count == 1 ? "1 image shared during the call" : "\(count) images shared during the call")
        return HStack(spacing: 6) {
            Image(systemName: "photo")
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
                .accessibilityHidden(true)
            Text(verbatim: label)
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
                .lineLimit(1)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.card, in: RoundedRectangle(cornerRadius: mobileTheme.corner(10), style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

private extension VoiceCallSummaryCard {
    func taskStatusSymbol(for status: String) -> String {
        switch status.lowercased() {
        case "completed": "checkmark.circle.fill"
        case "failed": "exclamationmark.triangle.fill"
        case "suspended": "exclamationmark.circle.fill"
        case "cancelled": "xmark.circle.fill"
        default: "bolt.circle.fill"
        }
    }

    func taskStatusColors(for status: String) -> (foreground: Color, background: Color) {
        switch status.lowercased() {
        case "completed": (mobileTheme.success, mobileTheme.successSoft)
        case "failed": (mobileTheme.danger, mobileTheme.dangerSoft)
        case "suspended": (mobileTheme.onAttention, mobileTheme.attention)
        case "cancelled": (mobileTheme.secondary, mobileTheme.panel)
        default: (mobileTheme.actionFg, mobileTheme.accentSoft)
        }
    }

    func approvalColors(for decision: String, highRisk: Bool) -> (foreground: Color, background: Color) {
        switch decision.lowercased() {
        case "approved":
            (mobileTheme.success, mobileTheme.successSoft)
        case "rejected":
            (mobileTheme.danger, mobileTheme.dangerSoft)
        case "pending":
            highRisk ? (mobileTheme.danger, mobileTheme.dangerSoft) : (mobileTheme.onAttention, mobileTheme.attention)
        default:
            (mobileTheme.secondary, mobileTheme.panel)
        }
    }

    func artifactSymbol(for kind: String) -> String {
        switch kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "code": "chevron.left.forwardslash.chevron.right"
        case "table": "tablecells"
        default: "doc.text"
        }
    }
}
