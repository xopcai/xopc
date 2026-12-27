import SwiftUI

struct AssistantApprovalPolicyView: View {
    let configuration: GatewayConfiguration
    let conversation: ConversationSelection
    let options: AssistantOptionsState
    let isRunBusy: Bool

    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var mobileTheme

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var controlsDisabled: Bool {
        isRunBusy || options.isSavingApprovalPolicy
    }

    var body: some View {
        List {
            Section {
                ForEach(ApprovalTier.allCases, id: \.self) { (candidate: ApprovalTier) in
                    let selected = options.approvalTier == candidate
                    let isDanger = candidate == .full
                    Button {
                        guard !selected else { return }
                        Task {
                            await options.selectApprovalTier(
                                candidate,
                                for: conversation,
                                using: GatewayClient(configuration: configuration)
                            )
                        }
                    } label: {
                        HStack(alignment: .top, spacing: 12) {
                            Image(systemName: symbolName(for: candidate))
                                .font(.title3)
                                .foregroundStyle(isDanger ? mobileTheme.warningForeground : mobileTheme.secondary)
                                .frame(width: 24)
                                .padding(.top, 2)
                                .accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(options.approvalTierTitle(candidate, locale: locale))
                                    .mobileTextStyle(.body)
                                    .foregroundStyle(isDanger ? mobileTheme.warningForeground : mobileTheme.foreground)
                                Text(options.approvalTierSubtitle(candidate, locale: locale))
                                    .mobileTextStyle(.footnote)
                                    .foregroundStyle(isDanger ? mobileTheme.warningForeground.opacity(0.85) : mobileTheme.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            Spacer(minLength: 8)
                            if selected {
                                Image(systemName: "checkmark")
                                    .font(.body.weight(.semibold))
                                    .foregroundStyle(isDanger ? mobileTheme.warningForeground : Color.accentColor)
                                    .padding(.top, 2)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                    .disabled(controlsDisabled)
                    .accessibilityIdentifier("assistant-approval-tier-\(candidate.rawValue)")
                }
            } header: {
                Text(isZh ? "操作如何审批？" : "How should actions be approved?")
            } footer: {
                Text(isZh ? "此处的选择应用于当前对话。" : "This selection applies to this conversation.")
            }

            if !conversation.isDraft {
                Section {
                    Toggle(isOn: Binding(
                        get: { options.isPlanMode },
                        set: { enabled in
                            Task {
                                await options.setPlanMode(
                                    enabled,
                                    for: conversation,
                                    using: GatewayClient(configuration: configuration)
                                )
                            }
                        }
                    )) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(isZh ? "只读规划模式 (Plan)" : "Plan mode (read-only)")
                                .mobileTextStyle(.body)
                                .foregroundStyle(mobileTheme.foreground)
                            Text(isZh ? "仅分析与制定计划，不执行文件写入或变更" : "Inspect and propose a plan without editing files")
                                .mobileTextStyle(.footnote)
                                .foregroundStyle(mobileTheme.secondary)
                        }
                    }
                    .disabled(controlsDisabled)
                    .accessibilityIdentifier("assistant-approval-plan-toggle")
                }
            }

            if !conversation.isDraft, !options.approvalGrants.isEmpty {
                Section {
                    ForEach(options.approvalGrants) { grant in
                        HStack(spacing: 10) {
                            Text(ClarificationApprovalLocalizer.grantLabel(grant.label, isZh: isZh))
                                .mobileTextStyle(.footnote)
                                .foregroundStyle(mobileTheme.foreground)
                                .lineLimit(2)
                            Spacer(minLength: 8)
                            Button(role: .destructive) {
                                Task {
                                    await options.revokeApprovalGrant(
                                        grant.id,
                                        for: conversation,
                                        using: GatewayClient(configuration: configuration)
                                    )
                                }
                            } label: {
                                Text(isZh ? "撤销" : "Revoke")
                                    .mobileTextStyle(.footnote)
                            }
                            .buttonStyle(.borderless)
                            .disabled(options.isSavingApprovalPolicy)
                        }
                        .accessibilityIdentifier("assistant-approval-grant-\(grant.id)")
                    }
                    Button(role: .destructive) {
                        Task {
                            await options.revokeApprovalGrant(
                                "all",
                                for: conversation,
                                using: GatewayClient(configuration: configuration)
                            )
                        }
                    } label: {
                        Text(isZh ? "全部撤销" : "Clear all remembered approvals")
                    }
                    .disabled(options.isSavingApprovalPolicy)
                    .accessibilityIdentifier("assistant-approval-revoke-all")
                } header: {
                    Text(isZh ? "本会话已记住的授权 (\(options.approvalGrants.count))" : "Remembered this session (\(options.approvalGrants.count))")
                }
            }

            if isRunBusy {
                Section {
                    Text(isZh ? "请先停止当前运行中的任务再切换审批模式。" : "Stop the active run before changing approval mode.")
                        .mobileTextStyle(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                }
            }

            if let error = options.approvalErrorMessage {
                Section {
                    Text(error)
                        .mobileTextStyle(.footnote)
                        .foregroundStyle(mobileTheme.danger)
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(isZh ? "操作审批" : "Approval mode")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: conversation.id) {
            await options.loadInteractionPolicy(
                for: conversation,
                using: GatewayClient(configuration: configuration)
            )
        }
    }

    private func symbolName(for tier: ApprovalTier) -> String {
        switch tier {
        case .ask: "hand.raised"
        case .auto: "checkmark.shield"
        case .full: "exclamationmark.shield"
        }
    }
}
