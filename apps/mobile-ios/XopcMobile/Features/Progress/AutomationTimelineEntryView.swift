import SwiftUI
#if canImport(UIKit)
    import UIKit
#endif

struct ExternalChatSendRequest: Identifiable, Equatable, Sendable {
    let id: UUID
    let text: String

    init(id: UUID = UUID(), text: String) {
        self.id = id
        self.text = text
    }
}

enum AutomationTimelineEntry: Identifiable {
    case message(index: Int, message: TimelineMessage, timestampMs: Int64?)
    case run(run: AutomationRunRecord, timestampMs: Int64)

    var id: String {
        switch self {
        case let .message(_, message, _):
            "msg-\(message.scrollID)"
        case let .run(run, _):
            "run-\(run.id)"
        }
    }

    private struct SortableEntry {
        let entry: AutomationTimelineEntry
        let sortTimestampMs: Int64
        let secondaryTimestampMs: Int64
        let kindRank: Int
        let originalOrder: Int
        let stableID: String

        static func isOrderedBefore(_ lhs: Self, _ rhs: Self) -> Bool {
            (lhs.sortTimestampMs, lhs.kindRank, lhs.secondaryTimestampMs, lhs.originalOrder, lhs.stableID)
                < (rhs.sortTimestampMs, rhs.kindRank, rhs.secondaryTimestampMs, rhs.originalOrder, rhs.stableID)
        }
    }

    static func merge(visibleMessages: VisibleTimeline, runs: [AutomationRunRecord]) -> [Self] {
        var combined = sortableMessages(from: visibleMessages)
        combined.append(contentsOf: sortableRuns(from: runs))
        combined.sort(by: SortableEntry.isOrderedBefore)
        return combined.map(\.entry)
    }

    private static func sortableMessages(from visibleMessages: VisibleTimeline) -> [SortableEntry] {
        let messageCount = visibleMessages.count
        let lastTimestampedIndex: Int = visibleMessages.reversed().first { row in
            (visibleMessages.message(at: row.offset).timestampMs ?? 0) > 0
        }?.offset ?? -1
        var lastKnownMessageTs: Int64 = 0
        return visibleMessages.map { row in
            let index = row.offset
            let message = visibleMessages.message(at: index)
            let timestamp = message.timestampMs
            let sortTimestamp: Int64
            if let timestamp, timestamp > 0 {
                lastKnownMessageTs = timestamp
                sortTimestamp = timestamp
            } else if index > lastTimestampedIndex {
                sortTimestamp = Int64.max - Int64(max(0, messageCount - index))
            } else {
                sortTimestamp = lastKnownMessageTs
            }
            return SortableEntry(
                entry: .message(index: index, message: message, timestampMs: timestamp),
                sortTimestampMs: sortTimestamp,
                secondaryTimestampMs: sortTimestamp,
                kindRank: 1,
                originalOrder: index,
                stableID: message.scrollID
            )
        }
    }

    private static func sortableRuns(from runs: [AutomationRunRecord]) -> [SortableEntry] {
        runs.enumerated().map { offset, run in
            let timestamp = run.startedAtMs ?? run.createdAtMs
            // Backend returns runs newest-first; reverse offset preserves ascending chronological tie-breaking.
            return SortableEntry(
                entry: .run(run: run, timestampMs: timestamp),
                sortTimestampMs: timestamp,
                secondaryTimestampMs: run.createdAtMs,
                kindRank: 0,
                originalOrder: runs.count - 1 - offset,
                stableID: run.id
            )
        }
    }
}

struct AutomationRunTimelineEntryView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    let run: AutomationRunRecord
    let automationName: String?
    let configuration: GatewayConfiguration
    let fallbackConversationID: String?
    let composerHidden: Bool
    var isHighlighted = false
    let onTapHeader: (() -> Void)?
    let onOpenDiagnostics: ((AutomationRunRecord) -> Void)?
    let onCancelRun: ((AutomationRunRecord) -> Void)?
    let onRerun: ((AutomationRunRecord) -> Void)?
    let onFixWithAda: ((AutomationRunRecord) -> Void)?

    @State private var copied = false
    @State private var copyResetTask: Task<Void, Never>?

    private var isFailed: Bool {
        let normalized = run.status.lowercased()
        if ["failed", "timeout", "timed_out"].contains(normalized) {
            return true
        }
        return normalized != "succeeded"
            && normalized != "cancelled"
            && !(run.error?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
    }

    private var displayTitle: String {
        let preferred = automationName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !preferred.isEmpty {
            return preferred
        }
        return run.automationName.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var trimmedSummary: String {
        run.summary?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    private var statusBadgeBackground: Color {
        if isFailed {
            return mobileTheme.dangerSoft
        }
        if run.isActive {
            return mobileTheme.accentSoft
        }
        return mobileTheme.input
    }

    private var statusBadgeForeground: Color {
        if isFailed {
            return mobileTheme.danger
        }
        if run.isActive {
            return mobileTheme.action
        }
        return mobileTheme.secondary
    }

    private var metricColumns: [GridItem] {
        Array(repeating: GridItem(.flexible()), count: dynamicTypeSize.isAccessibilitySize ? 1 : 2)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            headerButton
            runBody
        }
        .padding(isHighlighted ? 12 : 0)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            isHighlighted ? mobileTheme.accentSoft.opacity(0.45) : Color.clear,
            in: .rect(cornerRadius: mobileTheme.corner(18))
        )
        .onDisappear {
            copyResetTask?.cancel()
            copyResetTask = nil
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("automation-run-\(run.id)")
    }

    private var headerButton: some View {
        Button {
            onTapHeader?()
        } label: {
            HStack(spacing: 6) {
                Text(verbatim: displayTitle)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(1)
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(mobileTheme.tertiary)
                    .accessibilityHidden(true)
                Text(verbatim: automationRunStatusBadge(run.status, locale: locale))
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(statusBadgeForeground)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(statusBadgeBackground, in: Capsule())
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("automation-run-header-\(run.id)")
    }

    @ViewBuilder
    private var runBody: some View {
        if run.isActive {
            activeRunView
        } else if isFailed {
            failedRunView
        } else {
            completedRunView
        }
    }
}

private extension AutomationRunTimelineEntryView {
    var activeRunView: some View {
        HStack(spacing: 10) {
            MobilePulsingDot(color: mobileTheme.action)
            Text(verbatim: activeRunPhaseText)
                .font(.subheadline)
                .foregroundStyle(mobileTheme.foreground)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let onCancelRun {
                Button {
                    onCancelRun(run)
                } label: {
                    Text("取消运行")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.danger)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(mobileTheme.dangerSoft, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("automation-run-cancel-\(run.id)")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(mobileTheme.grouped, in: .rect(cornerRadius: mobileTheme.corner(16)))
    }

    private var activeRunPhaseText: String {
        switch run.status.lowercased() {
        case "queued":
            AppLocalization.string("排队等待执行…", locale: locale)
        case "cancelling":
            AppLocalization.string("正在取消运行…", locale: locale)
        default:
            AppLocalization.string("正在执行定时任务…", locale: locale)
        }
    }

    private var failedRunView: some View {
        let rawError = run.error?.trimmingCharacters(in: .whitespacesAndNewlines)
        let message = (rawError?.isEmpty == false ? rawError : nil)
            ?? (trimmedSummary.isEmpty ? nil : trimmedSummary)
            ?? run.status
        return VStack(alignment: .leading, spacing: 12) {
            Text(verbatim: AutomationRunErrorCopy.display(message, locale: locale))
                .font(.subheadline)
                .foregroundStyle(mobileTheme.danger)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)

            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    failedRunActionButtons
                }
                VStack(alignment: .leading, spacing: 8) {
                    failedRunActionButtons
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.dangerSoft, in: .rect(cornerRadius: mobileTheme.corner(16)))
    }

    @ViewBuilder
    private var failedRunActionButtons: some View {
        if !composerHidden, let onFixWithAda {
            Button {
                onFixWithAda(run)
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "sparkles")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.action)
                    Text("让 Ada 排查修复")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                }
                .padding(.horizontal, 12)
                .frame(minHeight: 34)
                .background(mobileTheme.panel, in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("automation-run-fix-\(run.id)")
        }
        if let onOpenDiagnostics {
            Button {
                onOpenDiagnostics(run)
            } label: {
                Text("查看诊断")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.danger)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 34)
                    .background(mobileTheme.panel, in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("automation-run-diag-\(run.id)")
        }
        if run.canRerun, let onRerun {
            Button {
                onRerun(run)
            } label: {
                Text("重新运行")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 34)
                    .background(mobileTheme.panel, in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("automation-run-rerun-\(run.id)")
        }
    }

    private var completedRunView: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !trimmedSummary.isEmpty {
                if let maintenance = MemoryMaintenanceSummary(trimmedSummary) {
                    memoryMaintenanceCard(maintenance)
                } else {
                    MarkdownBodyView(
                        parts: MarkdownBlock.parse(trimmedSummary).map(MarkdownPart.init),
                        configuration: configuration,
                        conversationID: run.conversationId ?? fallbackConversationID
                    )
                }
            } else if run.status.lowercased() == "cancelled" {
                Text("此次运行已取消")
                    .mobileTextStyle(.secondary)
                    .foregroundStyle(mobileTheme.secondary)
            } else {
                Text("执行已完成")
                    .mobileTextStyle(.secondary)
                    .foregroundStyle(mobileTheme.secondary)
            }

            HStack(spacing: 12) {
                if !trimmedSummary.isEmpty {
                    Button {
                        #if canImport(UIKit)
                            UIPasteboard.general.string = trimmedSummary
                        #endif
                        copied = true
                        copyResetTask?.cancel()
                        copyResetTask = Task {
                            do { try await Task.sleep(for: .seconds(1.6)) } catch { return }
                            guard !Task.isCancelled else { return }
                            copied = false
                            copyResetTask = nil
                        }
                    } label: {
                        Label(
                            copied ? LocalizedStringKey("已复制") : LocalizedStringKey("复制"),
                            systemImage: copied ? "checkmark" : "doc.on.doc"
                        )
                        .font(.caption)
                        .foregroundStyle(copied ? mobileTheme.action : mobileTheme.secondary)
                        .frame(minHeight: 32)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("automation-run-copy-\(run.id)")
                }
                if let onOpenDiagnostics {
                    Button {
                        onOpenDiagnostics(run)
                    } label: {
                        Label("诊断", systemImage: "info.circle")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                            .frame(minHeight: 32)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("automation-run-diag-\(run.id)")
                }
                if run.canRerun, let onRerun {
                    Button {
                        onRerun(run)
                    } label: {
                        Label("重新运行", systemImage: "arrow.clockwise")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                            .frame(minHeight: 32)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("automation-run-rerun-\(run.id)")
                }
                Spacer(minLength: 0)
            }
            .padding(.top, 2)
        }
    }

    private func memoryMaintenanceCard(_ maintenance: MemoryMaintenanceSummary) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("记忆维护已完成")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
            LazyVGrid(columns: metricColumns, alignment: .leading, spacing: 10) {
                ForEach(maintenance.metrics) { metric in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(LocalizedStringKey(metric.label))
                            .mobileTextStyle(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(metric.count, format: .number)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                            .monospacedDigit()
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .padding(14)
        .background(mobileTheme.grouped, in: .rect(cornerRadius: mobileTheme.corner(16)))
    }
}
