import SwiftUI

struct TaskExternalActionsSection: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let taskID: String
    @State private var items: [TaskExternalAction]?
    @State private var error: String?
    @State private var selection: TaskExternalAction?
    @State private var approves = false
    @State private var confirming = false
    @State private var confirmingBatch = false
    @State private var busy = false

    private var pendingItems: [TaskExternalAction] {
        (items ?? []).filter { $0.status == "pending" }
    }

    private var allHandled: Bool {
        guard let items, !items.isEmpty else { return false }
        return pendingItems.isEmpty && !items.contains(where: { $0.status == "failed" })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if error != nil || items?.isEmpty == false {
                HStack(alignment: .top, spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(allHandled ? "external_actions_done_title" : "external_actions_title")
                            .font(.headline)
                        Text("external_actions_subtitle")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                    if pendingItems.count >= 2 {
                        Button {
                            confirmingBatch = true
                        } label: {
                            HStack(spacing: 4) {
                                Text("external_action_approve_all")
                                Text("(\(pendingItems.count))")
                            }
                            .font(.caption.weight(.semibold))
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(busy || error != nil)
                        .accessibilityIdentifier("external-action-approve-all")
                    }
                }
            }
            if let error {
                Text(error).font(.caption).foregroundStyle(.red)
                Button("重试") { Task { await refresh() } }.disabled(busy)
            }
            ForEach(items ?? []) { item in
                VStack(alignment: .leading, spacing: 7) {
                    HStack(alignment: .top, spacing: 8) {
                        Text(item.targetSummary).font(.subheadline.weight(.medium))
                        Spacer(minLength: 0)
                        Text(statusLabel(item.status))
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(statusForeground(item.status))
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(statusBackground(item.status), in: Capsule())
                            .accessibilityIdentifier("external-action-status-\(item.id)")
                    }
                    if !item.draftPreview.isEmpty {
                        DisclosureGroup("review_prepared_draft") { Text(item.draftPreview).textSelection(.enabled) }
                    }
                    if let message = item.errorMessage {
                        Text(message).foregroundStyle(.red).font(.caption)
                    }
                    if item.status == "pending" || item.status == "failed" {
                        HStack(spacing: 8) {
                            if item.status == "pending" {
                                Button("external_action_approve") { select(item, approve: true) }
                                    .buttonStyle(.borderedProminent)
                                    .accessibilityIdentifier("external-action-approve-\(item.id)")
                            }
                            Button("external_action_discard", role: .destructive) { select(item, approve: false) }
                                .buttonStyle(.bordered)
                                .accessibilityIdentifier("external-action-discard-\(item.id)")
                        }.disabled(busy || error != nil)
                    }
                }
                .padding(12)
                .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
        }
        .task(id: taskID) { await refresh() }
        .alert(approves ? Text("external_action_approve") : Text("external_action_discard"),
               isPresented: $confirming, presenting: selection)
        { item in
            Button("取消", role: .cancel) {}
            let label: LocalizedStringKey = approves ? "external_action_approve" : "external_action_discard"
            Button(label, role: approves ? nil : .destructive) {
                let decision = approves
                Task { await decide(item, approve: decision) }
            }
        } message: { item in Text(item.targetSummary) }
        .alert(Text("external_action_approve_all"), isPresented: $confirmingBatch) {
            Button("取消", role: .cancel) {}
            Button("external_action_approve_all") {
                let targets = pendingItems
                Task { await decideBatch(targets) }
            }
        } message: {
            Text(pendingItems.map { "• \($0.targetSummary)" }.joined(separator: "\n"))
        }
    }

    private func statusLabel(_ status: String) -> LocalizedStringKey {
        switch status {
        case "pending": "external_action_status_pending"
        case "approved": "external_action_status_approved"
        case "executing": "external_action_status_executing"
        case "executed": "external_action_status_executed"
        case "failed": "external_action_status_failed"
        case "discarded": "external_action_status_discarded"
        default: LocalizedStringKey(status)
        }
    }

    private func statusForeground(_ status: String) -> Color {
        switch status {
        case "pending": mobileTheme.warningForeground
        case "executed": mobileTheme.success
        case "failed": mobileTheme.danger
        default: .secondary
        }
    }

    private func statusBackground(_ status: String) -> Color {
        switch status {
        case "pending": mobileTheme.warningFill
        case "executed": mobileTheme.successSoft
        case "failed": mobileTheme.dangerSoft
        default: Color.primary.opacity(0.06)
        }
    }

    private func select(_ item: TaskExternalAction, approve: Bool) {
        selection = item
        approves = approve
        confirming = true
    }

    private func refresh() async {
        do {
            items = try await GatewayClient(configuration: configuration).taskExternalActions(taskID: taskID)
            error = nil
        } catch is CancellationError {} catch { self.error = error.localizedDescription }
    }

    private func decide(_ item: TaskExternalAction, approve: Bool) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await GatewayClient(configuration: configuration).decideTaskExternalAction(taskID: taskID, actionID: item.id, approve: approve)
            await refresh()
        } catch {
            let message = error.localizedDescription
            await refresh()
            self.error = message
        }
    }

    private func decideBatch(_ targets: [TaskExternalAction]) async {
        guard !busy, !targets.isEmpty else { return }
        busy = true
        defer { busy = false }
        do {
            let client = GatewayClient(configuration: configuration)
            for item in targets {
                try await client.decideTaskExternalAction(taskID: taskID, actionID: item.id, approve: true)
            }
            await refresh()
        } catch {
            let message = error.localizedDescription
            await refresh()
            self.error = message
        }
    }
}
