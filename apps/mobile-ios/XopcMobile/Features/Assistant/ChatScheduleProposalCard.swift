import SwiftUI

struct ChatScheduleProposalCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let proposal: ChatScheduleProposalPresentation
    let configuration: GatewayConfiguration
    let assistantState: AssistantState?
    let onEdit: () -> Void

    @State private var submittingAction: String?
    @State private var localResolved: ResolvedState?
    @State private var localError: String?
    @State private var skillNames: [String: String] = [:]

    private enum ResolvedState: Equatable {
        case pending
        case activated
        case stopped
        case cancelled
    }

    private var scheduleState: ChatScheduleStatePayload? {
        guard let state = assistantState?.chatScheduleState,
              state.conversationId == proposal.conversationId
        else { return nil }
        return state
    }

    private var effectiveState: ResolvedState {
        let isCurrentActive = scheduleState?.schedule?.id == proposal.scheduleId
            && scheduleState?.schedule?.status == .active
        let isCurrentStopped = scheduleState?.schedule?.id == proposal.scheduleId
            && scheduleState?.schedule?.status != .active
            && scheduleState?.schedule?.status != .draft
        let isCurrentDraft = scheduleState?.draft?.id == proposal.scheduleId
            && scheduleState?.draft?.status == .draft
        let isSuperseded = scheduleState != nil && !isCurrentDraft && !isCurrentActive && !isCurrentStopped

        if localResolved == .activated || isCurrentActive {
            return .activated
        }
        if isCurrentStopped {
            return .stopped
        }
        if localResolved == .cancelled || isSuperseded {
            return .cancelled
        }
        return .pending
    }

    private var missingDetails: [String] {
        proposal.missingDetails?.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } ?? []
    }

    private var needsReview: Bool {
        !missingDetails.isEmpty
    }

    private var hasSkillTokens: Bool {
        proposal.prompt.contains("/skill:") || (proposal.watchPrompt?.contains("/skill:") == true)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            headerRow
            contentRows
            if needsReview, effectiveState == .pending {
                missingDetailsBanner
            }
            guardrailsFootnote
            if let localError {
                Text(verbatim: localError)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.danger)
            }
            if effectiveState == .pending {
                actionBar
            }
        }
        .padding(MobileDesignTokens.cardPaddingCompact)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            mobileTheme.panel,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-schedule-proposal-\(proposal.scheduleId)")
        .task(id: hasSkillTokens ? locale.identifier : "") {
            guard hasSkillTokens else { return }
            await loadSkillLabels()
        }
    }

    private var headerRow: some View {
        HStack(alignment: .center, spacing: 8) {
            Image(systemName: proposal.mode == .watch ? "eye" : "clock")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.action)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(proposal.mode == .watch ? "chat_schedule_proposal_watch_title" : "chat_schedule_proposal_direct_title")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                HStack(spacing: 6) {
                    Text(verbatim: ChatScheduleFormatting.cadence(proposal.schedule, locale: locale))
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(mobileTheme.input, in: Capsule())
                    if proposal.hasBaseline == true {
                        Text("chat_schedule_baseline_synced")
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(mobileTheme.success)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(mobileTheme.successSoft, in: Capsule())
                    }
                }
            }
            Spacer(minLength: 6)
            statusBadge
        }
    }

    private struct BadgeStyle {
        let title: LocalizedStringKey
        let foreground: Color
        let background: Color
    }

    private var statusBadge: some View {
        let style = switch effectiveState {
        case .activated:
            BadgeStyle(title: "chat_schedule_status_enabled", foreground: mobileTheme.success, background: mobileTheme.successSoft)
        case .stopped:
            BadgeStyle(title: "chat_schedule_status_ended", foreground: mobileTheme.secondary, background: mobileTheme.input)
        case .cancelled:
            BadgeStyle(title: "chat_schedule_status_cancelled", foreground: mobileTheme.tertiary, background: mobileTheme.input)
        case .pending:
            BadgeStyle(title: "chat_schedule_status_pending", foreground: mobileTheme.actionFg, background: mobileTheme.accentSoft)
        }
        return Text(style.title)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(style.foreground)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(style.background, in: Capsule())
    }

    private var contentRows: some View {
        VStack(alignment: .leading, spacing: 8) {
            if proposal.mode == .watch,
               let watchPrompt = proposal.watchPrompt?.trimmingCharacters(in: .whitespacesAndNewlines),
               !watchPrompt.isEmpty
            {
                promptSection(
                    label: "chat_schedule_field_watch_prompt",
                    rawText: watchPrompt
                )
            }
            promptSection(
                label: proposal.mode == .watch
                    ? "chat_schedule_field_dispatch_prompt"
                    : "chat_schedule_field_direct_prompt",
                rawText: proposal.prompt
            )
            if let stopCondition = proposal.stopCondition?.trimmingCharacters(in: .whitespacesAndNewlines),
               !stopCondition.isEmpty
            {
                VStack(alignment: .leading, spacing: 3) {
                    Text("chat_schedule_field_stop_condition")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.secondary)
                    Text(verbatim: stopCondition)
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            mobileTheme.input,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
        )
    }

    private func promptSection(label: LocalizedStringKey, rawText: String) -> some View {
        let parsed = ChatScheduleFormatting.extractSkills(from: rawText)
        return VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
            if !parsed.skills.isEmpty {
                ChatScheduleSkillPillsView(skills: parsed.skills, displayNames: skillNames)
            }
            if !parsed.body.isEmpty {
                Text(verbatim: parsed.body)
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.foreground)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

@MainActor
private extension ChatScheduleProposalCard {
    var missingDetailsBanner: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.circle.fill")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.onAttention)
                    .accessibilityHidden(true)
                Text("chat_schedule_missing_details_title")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.onAttention)
            }
            ForEach(missingDetails, id: \.self) { detail in
                HStack(alignment: .top, spacing: 6) {
                    Text(verbatim: "•")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.onAttention)
                    Text(verbatim: detail)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.onAttention)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            mobileTheme.attention,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
        )
    }

    var guardrailsFootnote: some View {
        var parts = [AppLocalization.string("chat_schedule_busy_skip_hint", locale: locale)]
        if let maxRuns = proposal.maxRuns {
            parts.append(String(
                format: AppLocalization.string("chat_schedule_max_runs_hint", locale: locale),
                locale: locale,
                maxRuns
            ))
        }
        if let expires = proposal.expiresInHours {
            let formatted = expires.truncatingRemainder(dividingBy: 1) == 0
                ? String(Int(expires))
                : String(format: "%.1f", expires)
            parts.append(String(
                format: AppLocalization.string("chat_schedule_expires_hint", locale: locale),
                locale: locale,
                formatted
            ))
        }
        return Text(verbatim: parts.joined(separator: " · "))
            .font(.caption2)
            .foregroundStyle(mobileTheme.tertiary)
    }

    var actionBar: some View {
        HStack(spacing: 8) {
            Button {
                Task { await cancelDraft() }
            } label: {
                Text(submittingAction == "cancel" ? "chat_schedule_cancelling" : "取消")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .padding(.horizontal, 10)
                    .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                    .background(mobileTheme.input, in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(submittingAction != nil)
            .accessibilityIdentifier("chat-schedule-proposal-cancel-\(proposal.scheduleId)")

            Spacer(minLength: 4)

            Button(action: onEdit) {
                Text(needsReview ? "chat_schedule_complete_setup" : "chat_schedule_edit_setup")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(needsReview ? mobileTheme.onAction : mobileTheme.action)
                    .padding(.horizontal, 12)
                    .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                    .background(needsReview ? mobileTheme.action : mobileTheme.accentSoft, in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(submittingAction != nil)
            .accessibilityIdentifier("chat-schedule-proposal-edit-\(proposal.scheduleId)")

            Button {
                Task { await activateDraft() }
            } label: {
                Text(submittingAction == "activate" ? "chat_schedule_enabling" : "chat_schedule_enable")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(needsReview ? mobileTheme.action : mobileTheme.onAction)
                    .padding(.horizontal, 12)
                    .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                    .background(needsReview ? mobileTheme.accentSoft : mobileTheme.action, in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(submittingAction != nil)
            .accessibilityIdentifier("chat-schedule-proposal-enable-\(proposal.scheduleId)")
        }
    }

    func activateDraft() async {
        guard submittingAction == nil, effectiveState == .pending else { return }
        submittingAction = "activate"
        localError = nil
        defer { submittingAction = nil }
        let client = GatewayClient(configuration: configuration)
        if let assistantState {
            let succeeded = await assistantState.activateChatScheduleDraft(
                scheduleID: proposal.scheduleId,
                in: proposal.conversationId,
                using: client,
                locale: locale
            )
            if succeeded {
                localResolved = .activated
            } else {
                localError = assistantState.chatScheduleError
            }
            return
        }
        do {
            _ = try await client.activateChatScheduleDraft(
                conversationID: proposal.conversationId,
                scheduleID: proposal.scheduleId
            )
            localResolved = .activated
        } catch {
            localError = error.localizedDescription
        }
    }

    func cancelDraft() async {
        guard submittingAction == nil, effectiveState == .pending else { return }
        submittingAction = "cancel"
        localError = nil
        defer { submittingAction = nil }
        let client = GatewayClient(configuration: configuration)
        if let assistantState {
            let succeeded = await assistantState.cancelChatScheduleDraft(
                scheduleID: proposal.scheduleId,
                in: proposal.conversationId,
                using: client
            )
            if succeeded {
                localResolved = .cancelled
            } else {
                localError = assistantState.chatScheduleError
            }
            return
        }
        do {
            _ = try await client.cancelChatScheduleDraft(
                conversationID: proposal.conversationId,
                scheduleID: proposal.scheduleId
            )
            localResolved = .cancelled
        } catch {
            localError = error.localizedDescription
        }
    }

    func loadSkillLabels() async {
        guard let items = try? await GatewayClient(configuration: configuration)
            .fetchComposerPalette(language: locale.identifier),
            !Task.isCancelled
        else { return }
        var resolved: [String: String] = [:]
        for item in items where item.id.hasPrefix("skill:") {
            let canonical = String(item.id.dropFirst(6))
            resolved[canonical] = item.title
        }
        skillNames = resolved
    }
}

struct ChatScheduleSkillPillsView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let skills: [String]
    var displayNames: [String: String] = [:]
    var onRemove: ((String) -> Void)?

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(skills, id: \.self) { skill in
                    HStack(spacing: 4) {
                        Image(systemName: "sparkles")
                            .font(.caption2)
                            .accessibilityHidden(true)
                        Text(verbatim: displayNames[skill] ?? skill)
                            .font(.caption2.weight(.semibold))
                            .lineLimit(1)
                        if let onRemove {
                            Button {
                                onRemove(skill)
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(.caption2)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("移除 \(displayNames[skill] ?? skill)")
                        }
                    }
                    .foregroundStyle(mobileTheme.actionFg)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(mobileTheme.accentSoft, in: Capsule())
                }
            }
        }
    }
}
