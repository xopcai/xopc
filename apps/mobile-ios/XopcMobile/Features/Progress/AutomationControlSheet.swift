import SwiftUI

struct AutomationControlSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.dismiss) private var dismiss

    let configuration: GatewayConfiguration
    let automation: AutomationRecord
    let runs: [AutomationRunRecord]
    let agentDisplayName: String?
    let initialDiagnosticRunID: String?
    let isWorking: Bool
    @Binding var actionError: String?
    let onRunNow: () -> Void
    let onToggleEnabled: () -> Void
    let onDelete: () -> Void
    let onCancelRun: (AutomationRunRecord) -> Void
    let onRerunRun: (AutomationRunRecord) -> Void
    let onAutomationEdited: (AutomationRecord?) -> Void

    @State private var expandedRunID: String?
    @State private var eventsByRunID: [String: [AutomationRunEvent]] = [:]
    @State private var loadingRunIDs: Set<String> = []
    @State private var eventErrorsByRunID: [String: String] = [:]
    @State private var definitionExpanded = false
    @State private var editingAutomation = false
    @State private var confirmingDelete = false
    @State private var confirmingCancelRun: AutomationRunRecord?

    private let previewLimit = 200

    private var subtitle: String {
        let freq = automationFrequencyCategory(automation, locale: locale)
        let cadence = automationScheduleString(automation, locale: locale)
        let status = automationStatusLabel(automation, locale: locale)
        return "\(freq) · \(cadence) · \(status)"
    }

    private var resolvedExecutorName: String {
        let name = agentDisplayName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !name.isEmpty {
            return name
        }
        let rawID = automation.action.agentId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !rawID.isEmpty, rawID != "main" {
            return rawID
        }
        return AppLocalization.string("Ada（默认）", locale: locale)
    }

    private var cleanedDefinition: String {
        let raw = automation.action.instruction ?? automation.action.goal ?? automation.description ?? ""
        return AutomationPreviewSanitizer.sanitize(raw)
    }

    private var displayedDefinition: String {
        guard !definitionExpanded, cleanedDefinition.count > previewLimit else { return cleanedDefinition }
        return String(cleanedDefinition.prefix(previewLimit)).trimmingCharacters(in: .whitespacesAndNewlines) + "…"
    }

    private var displayedRuns: [AutomationRunRecord] {
        var list = Array(runs.prefix(8))
        if let targetID = initialDiagnosticRunID,
           !list.contains(where: { $0.id == targetID }),
           let matched = runs.first(where: { $0.id == targetID })
        {
            list.append(matched)
        }
        return list
    }

    private var expandedRunStatusKey: String {
        guard let expandedRunID,
              let run = runs.first(where: { $0.id == expandedRunID }) else { return "" }
        return "\(run.id)|\(run.status)"
    }

    var body: some View {
        VStack(spacing: 0) {
            MobileSheetHeader(
                title: automation.name,
                subtitle: subtitle,
                closeID: "automation-control-close",
                onClose: { dismiss() }
            )
            Rectangle()
                .fill(mobileTheme.border.opacity(0.6))
                .frame(height: 0.5)
                .accessibilityHidden(true)

            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if automation.canRunFromMobile || automation.canToggleFromMobile {
                        ctaRow
                    }
                    settingsGroup
                    if !cleanedDefinition.isEmpty {
                        definitionGroup
                    }
                    diagnosticsGroup
                    if automation.canDeleteFromMobile {
                        deleteButton
                    }
                }
                .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
                .padding(.top, 14)
                .padding(.bottom, 28)
            }
        }
        .background(mobileTheme.panel.ignoresSafeArea())
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("automation-control-sheet")
        .task(id: initialDiagnosticRunID) {
            if let targetID = initialDiagnosticRunID, expandedRunID == nil {
                expandedRunID = targetID
                await loadEventsIfNeeded(for: targetID)
            }
        }
        .task(id: expandedRunStatusKey) {
            guard !expandedRunStatusKey.isEmpty,
                  let runID = expandedRunID,
                  eventsByRunID[runID] != nil else { return }
            await loadEvents(for: runID)
        }
        .sheet(isPresented: $editingAutomation) {
            AutomationEditorView(configuration: configuration, existing: automation) { updated in
                onAutomationEdited(updated)
            }
        }
        .alert("操作未完成", isPresented: Binding(get: { actionError != nil }, set: {
            if !$0 {
                actionError = nil
            }
        })) {
            Button("好", role: .cancel) { actionError = nil }
        } message: { Text(actionError ?? "未知错误") }
        .confirmationDialog("删除定时任务？", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("删除", role: .destructive, action: onDelete)
            Button("取消", role: .cancel) {}
        } message: { Text("删除后将停止后续计划执行，已有历史记录不受影响。") }
        .confirmationDialog(
            "取消此次运行？",
            isPresented: Binding(get: { confirmingCancelRun != nil }, set: {
                if !$0 {
                    confirmingCancelRun = nil
                }
            }),
            titleVisibility: .visible
        ) {
            if let run = confirmingCancelRun {
                Button("确认取消运行", role: .destructive) { confirmingCancelRun = nil; onCancelRun(run) }
            }
            Button("保留运行", role: .cancel) { confirmingCancelRun = nil }
        } message: { Text("正在运行的操作会被停止。") }
    }

    private var ctaRow: some View {
        HStack(spacing: 10) {
            if automation.canRunFromMobile {
                Button {
                    dismiss()
                    onRunNow()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "play.fill")
                            .font(.caption.weight(.semibold))
                        Text("立即运行")
                            .font(.subheadline.weight(.semibold))
                    }
                    .foregroundStyle(mobileTheme.onAction)
                    .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightMd)
                }
                .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(12), restingBackground: mobileTheme.action))
                .disabled(isWorking)
                .opacity(isWorking ? MobileDesignTokens.disabledOpacity : 1)
                .accessibilityIdentifier("automation-control-run")
            }

            if automation.canToggleFromMobile {
                Button {
                    onToggleEnabled()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: automation.enabled ? "pause.fill" : "play.fill")
                            .font(.caption.weight(.semibold))
                        Text(automation.enabled ? LocalizedStringKey("暂停任务") : LocalizedStringKey("恢复任务"))
                            .font(.subheadline.weight(.medium))
                    }
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightMd)
                }
                .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(12), restingBackground: mobileTheme.input))
                .disabled(isWorking)
                .opacity(isWorking ? MobileDesignTokens.disabledOpacity : 1)
                .accessibilityIdentifier("automation-control-toggle")
            }
        }
    }
}

private extension AutomationControlSheet {
    var settingsGroup: some View {
        VStack(alignment: .leading, spacing: 11) {
            settingRow("执行频率", value: automationScheduleString(automation, locale: locale))
            settingRow("下次运行", value: nextRunLabel)
            if let lastRun = automation.state?.lastRunAtMs, lastRun > 0 {
                settingRow("上次运行", value: formatRunTimestamp(lastRun))
            }
            settingRow("执行者", value: resolvedExecutorName)
            settingRow("通知策略", value: automationNotificationPolicyLabel(automation.delivery?.notificationPolicy, locale: locale))

            if automation.canEditFromMobile {
                Rectangle()
                    .fill(mobileTheme.border.opacity(0.6))
                    .frame(height: 0.5)
                    .padding(.vertical, 2)
                Button {
                    editingAutomation = true
                } label: {
                    HStack {
                        Label("编辑规则", systemImage: "pencil")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.action)
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.tertiary)
                    }
                    .frame(minHeight: 32)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("automation-control-edit")
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.grouped, in: .rect(cornerRadius: mobileTheme.corner(16)))
    }

    private var nextRunLabel: String {
        guard automation.enabled else {
            return AppLocalization.string(automation.isCompletedOneTimeTask ? "已完成" : "已暂停", locale: locale)
        }
        if let next = automation.state?.nextRunAtMs, next > 0 {
            return formatRunTimestamp(next)
        }
        return AppLocalization.string("无", locale: locale)
    }

    private func settingRow(_ label: LocalizedStringKey, value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label)
                .font(.footnote)
                .foregroundStyle(mobileTheme.foreground)
            Spacer(minLength: 12)
            Text(verbatim: value)
                .font(.footnote)
                .foregroundStyle(mobileTheme.secondary)
                .multilineTextAlignment(.trailing)
        }
    }

    private var definitionGroup: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("任务说明")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
            Text(verbatim: displayedDefinition)
                .font(.footnote)
                .foregroundStyle(mobileTheme.foreground)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                .accessibilityIdentifier("automation-definition-body")
            if cleanedDefinition.count > previewLimit {
                Button {
                    definitionExpanded.toggle()
                } label: {
                    Text(definitionExpanded ? LocalizedStringKey("收起完整内容") : LocalizedStringKey("展开完整内容"))
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(mobileTheme.action)
                        .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("automation-definition-toggle")
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.grouped, in: .rect(cornerRadius: mobileTheme.corner(16)))
    }

    private var diagnosticsGroup: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("最近运行与诊断")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)

            if runs.isEmpty {
                Text("暂无运行记录")
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
            } else {
                ForEach(displayedRuns) { run in
                    diagnosticRunRow(run)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.grouped, in: .rect(cornerRadius: mobileTheme.corner(16)))
    }

    private func diagnosticRunRow(_ run: AutomationRunRecord) -> some View {
        let isExpanded = expandedRunID == run.id
        return VStack(alignment: .leading, spacing: 8) {
            Button {
                if isExpanded {
                    expandedRunID = nil
                } else {
                    expandedRunID = run.id
                    Task { await loadEventsIfNeeded(for: run.id) }
                }
            } label: {
                HStack(spacing: 8) {
                    Circle()
                        .fill(dotColor(for: run))
                        .frame(width: 7, height: 7)
                    Text(verbatim: diagnosticSummaryLine(for: run))
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(mobileTheme.tertiary)
                }
                .padding(.vertical, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("automation-diag-run-\(run.id)")

            if isExpanded {
                expandedRunDiagnostics(run)
            }
        }
    }

    func expandedRunDiagnostics(_ run: AutomationRunRecord) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let error = run.error?.trimmingCharacters(in: .whitespacesAndNewlines), !error.isEmpty {
                Text(verbatim: AutomationRunErrorCopy.display(error, locale: locale))
                    .font(.caption)
                    .foregroundStyle(mobileTheme.danger)
                    .textSelection(.enabled)
            }
            diagnosticEventsSection(for: run)
            if run.isActive || run.canRerun {
                diagnosticRunActionRow(for: run)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(12)))
    }

    @ViewBuilder
    func diagnosticEventsSection(for run: AutomationRunRecord) -> some View {
        if loadingRunIDs.contains(run.id) {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("正在读取诊断时间线…")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
            }
        } else if let err = eventErrorsByRunID[run.id] {
            HStack(spacing: 8) {
                Text(verbatim: err)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.danger)
                Spacer()
                Button("重试") {
                    Task { await loadEvents(for: run.id) }
                }
                .font(.caption.weight(.medium))
            }
        } else if let events = eventsByRunID[run.id], !events.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(events) { event in
                    HStack(alignment: .top, spacing: 8) {
                        Text(verbatim: AutomationRunEventCopy.display(event.message, locale: locale))
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text(event.createdAtMs.millisecondsDate, format: .dateTime.hour().minute().second())
                            .font(.caption2)
                            .monospacedDigit()
                            .foregroundStyle(mobileTheme.tertiary)
                    }
                }
            }
        } else {
            Text("暂无诊断事件")
                .font(.caption)
                .foregroundStyle(mobileTheme.tertiary)
        }
    }

    func diagnosticRunActionRow(for run: AutomationRunRecord) -> some View {
        HStack(spacing: 8) {
            if run.isActive {
                Button("取消运行", role: .destructive) { confirmingCancelRun = run }
                    .font(.caption.weight(.medium)).foregroundStyle(mobileTheme.danger)
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background(mobileTheme.dangerSoft, in: Capsule())
                    .buttonStyle(.plain).disabled(isWorking)
                    .accessibilityIdentifier("automation-diag-cancel-\(run.id)")
            } else if run.canRerun {
                Button("重新运行") { dismiss(); onRerunRun(run) }
                    .font(.caption.weight(.medium)).foregroundStyle(mobileTheme.action)
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background(mobileTheme.accentSoft, in: Capsule())
                    .buttonStyle(.plain).disabled(isWorking)
                    .accessibilityIdentifier("automation-diag-rerun-\(run.id)")
            }
            Spacer()
        }
        .padding(.top, 2)
    }

    private var deleteButton: some View {
        Button {
            confirmingDelete = true
        } label: {
            Text("删除定时任务")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(mobileTheme.danger)
                .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightMd)
        }
        .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(12), restingBackground: mobileTheme.dangerSoft))
        .disabled(isWorking)
        .opacity(isWorking ? MobileDesignTokens.disabledOpacity : 1)
        .accessibilityIdentifier("automation-control-delete")
    }

    private func dotColor(for run: AutomationRunRecord) -> Color {
        switch run.status.lowercased() {
        case "succeeded":
            mobileTheme.success
        case "failed", "timeout", "timed_out":
            mobileTheme.danger
        case "queued", "running", "cancelling":
            mobileTheme.action
        default:
            mobileTheme.tertiary
        }
    }

    func diagnosticSummaryLine(for run: AutomationRunRecord) -> String {
        let timestamp = ChatTimestamp.formatSeparator(run.startedAtMs ?? run.createdAtMs, locale: locale)
        let status = automationRunStatusBadge(run.status, locale: locale)
        if let durationMs = run.durationMs, durationMs > 0 {
            let seconds = max(1, Int((Double(durationMs) / 1000.0).rounded()))
            let isZh = locale.language.languageCode?.identifier == "zh"
            let duration = isZh ? "耗时 \(seconds)s" : "\(seconds)s"
            return "\(timestamp) · \(status) · \(duration)"
        }
        return "\(timestamp) · \(status)"
    }

    func formatRunTimestamp(_ milliseconds: Int64) -> String {
        ChatTimestamp.formatSeparator(milliseconds, locale: locale)
    }

    @MainActor
    private func loadEventsIfNeeded(for runID: String) async {
        guard eventsByRunID[runID] == nil, !loadingRunIDs.contains(runID) else { return }
        await loadEvents(for: runID)
    }

    @MainActor
    private func loadEvents(for runID: String) async {
        loadingRunIDs.insert(runID)
        eventErrorsByRunID[runID] = nil
        defer { loadingRunIDs.remove(runID) }
        do {
            let loaded = try await GatewayClient(configuration: configuration).fetchAutomationRunEvents(id: runID)
            guard !Task.isCancelled else { return }
            eventsByRunID[runID] = loaded
        } catch is CancellationError {
        } catch {
            eventErrorsByRunID[runID] = error.localizedDescription
        }
    }
}
