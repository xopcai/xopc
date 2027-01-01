import SwiftUI
import UIKit

// swiftlint:disable file_length

enum AssistantSheetDestination: Hashable {
    case actions
    case context
    case model
    case project
}

// swiftlint:disable:next type_body_length
struct AssistantSessionActionsView: View {
    let configuration: GatewayConfiguration
    let conversation: ConversationSelection?
    let state: AssistantState
    var sharedOptions: AssistantOptionsState?
    var initialDestination: AssistantSheetDestination = .actions
    let onStartConversation: (String) -> Void
    let pendingReferences: [ContextReference]
    let onAddReference: (ContextReference) -> Void
    let onConversationUpdated: (ConversationSelection) -> Void
    let onStartScopedConversation: (ProjectRecord?, String?) -> Void
    var onStartProjectAgentConversation: ((ProjectRecord, String) -> Void)?
    var isTaskConversation = false
    var onSearch: (() -> Void)?
    var onShare: (() -> Void)?
    var onOpenChatSchedule: (() -> Void)?

    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var mobileTheme
    @State private var fallbackOptions = AssistantOptionsState()

    private var options: AssistantOptionsState {
        sharedOptions ?? fallbackOptions
    }

    private var fullConversationTitle: String? {
        guard !isTaskConversation, let conversation, !conversation.isDraft else { return nil }
        let trimmed = conversation.title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != "新对话", trimmed != "New chat" else { return nil }
        return trimmed
    }

    var body: some View {
        NavigationStack {
            Group {
                switch initialDestination {
                case .context:
                    contextDestination
                        .toolbar {
                            ToolbarItem(placement: .topBarTrailing) {
                                MobileCloseButton { dismiss() }
                            }
                        }
                case .project:
                    SessionEnvironmentSettingsView(
                        configuration: configuration,
                        conversation: conversation,
                        summary: state.contextSummary,
                        onStartScopedConversation: { project, mode in
                            dismiss()
                            onStartScopedConversation(project, mode)
                        },
                        onDirectoryChanged: reloadContext
                    )
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            MobileCloseButton { dismiss() }
                        }
                    }
                case .model:
                    if let conversation {
                        AssistantOptionPicker(
                            configuration: configuration,
                            conversation: conversation,
                            state: options,
                            pickingModel: true,
                            onSave: onConversationUpdated
                        )
                        .toolbar {
                            ToolbarItem(placement: .topBarTrailing) {
                                MobileCloseButton { dismiss() }
                            }
                        }
                    } else {
                        actionsList
                    }
                case .actions:
                    actionsList
                }
            }
            .task { await loadOptions() }
        }
        .mobileSheetPreset(.large)
    }

    private var contextDestination: some View {
        ConversationContextView(
            configuration: configuration,
            conversation: conversation,
            summary: state.contextSummary,
            isLoading: state.isLoadingContext,
            errorMessage: state.contextError,
            pendingReferences: pendingReferences,
            onAddReference: onAddReference,
            onStartScopedConversation: { project, mode in
                dismiss()
                onStartScopedConversation(project, mode)
            },
            onDirectoryChanged: reloadContext,
            onRetry: reloadContext
        )
    }

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var supportsInlineThinking: Bool {
        let mode = options.selectedModel?.thinking?.mode
        return (mode == nil || mode == "levels" || mode == "toggle") && options.thinkingOptions.count > 1
    }

    private var approvalIconTint: Color {
        if options.isPlanMode {
            return mobileTheme.action
        }
        switch options.approvalTier {
        case .full: return mobileTheme.warningForeground
        case .auto: return mobileTheme.action
        case .ask: return mobileTheme.secondary
        }
    }

    private var approvalBadgeBackground: Color {
        if options.isPlanMode {
            return mobileTheme.accentSoft
        }
        switch options.approvalTier {
        case .full: return mobileTheme.warningFill
        case .auto: return mobileTheme.accentSoft
        case .ask: return mobileTheme.input
        }
    }

    private var actionsList: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let title = fullConversationTitle {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(isZh ? "当前对话" : "Conversation")
                            .mobileTextStyle(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                        Text(verbatim: title)
                            .mobileTextStyle(.rowTitle)
                            .foregroundStyle(mobileTheme.foreground)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(
                        RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous)
                            .fill(mobileTheme.card)
                    )
                    .accessibilityIdentifier("assistant-options-title")
                }

                quickActionStrip

                if !isTaskConversation || conversation != nil {
                    optionSectionHeader(isZh ? "模型与对话" : "Model & Chat")
                    optionGroupCard {
                        if !isTaskConversation {
                            NavigationLink {
                                agentPickerList
                            } label: {
                                groupedOptionRow(
                                    "对话对象",
                                    value: state.agents.first(where: { $0.id == conversation?.agentId })?.localizedName(locale)
                                        ?? state.selectedAgent?.localizedName(locale) ?? conversation?.agentId ?? "Main",
                                    symbol: "person.crop.circle"
                                )
                            }
                            .buttonStyle(.plain)
                            if conversation != nil {
                                groupedRowDivider
                            }
                        }

                        if let conversation {
                            let modelName = options.selectedModel?.localizedName(locale)
                                ?? options.selectedModelID.split(separator: "/").last.map(String.init)
                                ?? AppLocalization.string("默认模型", locale: locale)
                            NavigationLink {
                                AssistantOptionPicker(
                                    configuration: configuration,
                                    conversation: conversation,
                                    state: options,
                                    pickingModel: true,
                                    onSave: onConversationUpdated
                                )
                            } label: {
                                groupedOptionRow("模型", value: modelName, symbol: "cpu")
                            }
                            .buttonStyle(.plain)
                            .disabled(options.isLoading)
                            .accessibilityLabel("模型")
                            .accessibilityValue(modelName)
                            .accessibilityIdentifier("assistant-option-model")

                            groupedRowDivider

                            thinkingRow(for: conversation)

                            if options.fastTier != nil {
                                groupedRowDivider
                                HStack(spacing: 12) {
                                    Image(systemName: "bolt.fill")
                                        .font(.title3)
                                        .foregroundStyle(options.isFastModeEnabled ? mobileTheme.action : mobileTheme.secondary)
                                        .frame(width: 22)
                                        .accessibilityHidden(true)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("极速模式")
                                            .mobileTextStyle(.body)
                                            .foregroundStyle(mobileTheme.foreground)
                                        Text(options.fastModeSubtitle(locale))
                                            .mobileTextStyle(.footnote)
                                            .foregroundStyle(mobileTheme.secondary)
                                    }
                                    Spacer(minLength: 8)
                                    Toggle("", isOn: Binding(
                                        get: { options.isFastModeEnabled },
                                        set: { nextValue in
                                            Task {
                                                if let updated = await options.toggleFastMode(
                                                    nextValue,
                                                    for: conversation,
                                                    using: GatewayClient(configuration: configuration),
                                                    cacheScope: ComposerDraftStore.accountScope(configuration)
                                                ) {
                                                    onConversationUpdated(updated)
                                                }
                                            }
                                        }
                                    ))
                                    .labelsHidden()
                                    .disabled(options.isLoading || options.isSaving)
                                    .accessibilityIdentifier("assistant-fast-mode-toggle")
                                }
                                .padding(.horizontal, 14)
                                .padding(.vertical, 10)
                                .frame(minHeight: 52)
                                .opacity(options.isLoading || options.isSaving ? MobileDesignTokens.disabledOpacity : 1)
                            }
                        }
                    }
                }

                optionSectionHeader(isZh ? "安全与会话" : "Safety & Session")
                optionGroupCard {
                    if let conversation {
                        NavigationLink {
                            AssistantApprovalPolicyView(
                                configuration: configuration,
                                conversation: conversation,
                                options: options,
                                isRunBusy: state.isSending || state.runID != nil
                            )
                        } label: {
                            groupedOptionRow(
                                LocalizedStringKey(isZh ? "操作审批" : "Approval mode"),
                                value: options.approvalSummary(locale: locale),
                                symbol: options.approvalSymbol,
                                iconTint: approvalIconTint,
                                valueBadgeBackground: approvalBadgeBackground,
                                valueBadgeForeground: approvalIconTint
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("assistant-option-approval")

                        groupedRowDivider
                    }

                    NavigationLink {
                        contextDestination
                    } label: {
                        groupedOptionRow(
                            "上下文",
                            value: state.contextSummary?.work.project?.title ?? "Local",
                            symbol: "square.stack.3d.up"
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("assistant-option-context")

                    if !isTaskConversation, let onOpenChatSchedule, let conversation, !conversation.isDraft {
                        groupedRowDivider
                        Button(action: onOpenChatSchedule) {
                            groupedOptionRow(
                                "chat_schedule_entrypoint_title",
                                value: chatScheduleOptionValue,
                                symbol: "clock.badge.checkmark"
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("assistant-chat-schedule")
                    }
                }

                if let error = options.errorMessage {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(error)
                            .mobileTextStyle(.footnote)
                            .foregroundStyle(mobileTheme.danger)
                        Button("重试") {
                            guard let conversation else { return }
                            Task {
                                if let updated = await options.retry(
                                    conversation,
                                    using: GatewayClient(configuration: configuration),
                                    cacheScope: ComposerDraftStore.accountScope(configuration)
                                ) {
                                    onConversationUpdated(updated)
                                }
                            }
                        }
                        .disabled(options.isLoading || options.isSaving)
                    }
                    .padding(.horizontal, 6)
                }
            }
            .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
            .padding(.top, 8)
            .padding(.bottom, 24)
        }
        .background(mobileTheme.panel)
        .navigationTitle("会话选项")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                MobileCloseButton { dismiss() }
            }
        }
    }

    @ViewBuilder
    private var quickActionStrip: some View {
        let canShare = onShare != nil && conversation != nil && conversation?.isDraft == false && !state.messages.isEmpty
        let hasQuickActions = !isTaskConversation || canShare
        if hasQuickActions {
            HStack(spacing: 8) {
                if !isTaskConversation {
                    Button {
                        dismiss()
                        onStartConversation(conversation?.agentId ?? state.selectedAgentID ?? "main")
                    } label: {
                        quickActionTileLabel("新建会话", symbol: "square.and.pencil")
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("assistant-option-new-conversation")

                    NavigationLink {
                        SessionEnvironmentSettingsView(
                            configuration: configuration,
                            conversation: conversation,
                            summary: state.contextSummary,
                            onStartScopedConversation: { project, mode in
                                dismiss()
                                onStartScopedConversation(project, mode)
                            },
                            onDirectoryChanged: reloadContext
                        )
                    } label: {
                        quickActionTileLabel(LocalizedStringKey(isZh ? "执行环境" : "Environment"), symbol: "folder.badge.gearshape")
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("执行环境与范围")
                    .accessibilityIdentifier("assistant-option-environment")

                    if let onSearch {
                        Button(action: onSearch) {
                            quickActionTileLabel("搜索消息", symbol: "magnifyingglass")
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("assistant-search")
                    }
                }

                if canShare, let onShare {
                    Button(action: onShare) {
                        quickActionTileLabel("分享会话", symbol: "square.and.arrow.up")
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("assistant-share")
                }
            }
        }
    }

    private func quickActionTileLabel(_ title: LocalizedStringKey, symbol: String) -> some View {
        VStack(spacing: 6) {
            Image(systemName: symbol)
                .font(.title3)
                .foregroundStyle(mobileTheme.secondary)
                .accessibilityHidden(true)
            Text(title)
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
        }
        .frame(maxWidth: .infinity, minHeight: 62)
        .padding(.horizontal, 6)
        .padding(.vertical, 10)
        .background(
            RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous)
                .fill(mobileTheme.card)
        )
    }

    private func optionSectionHeader(_ title: String) -> some View {
        Text(title)
            .mobileTextStyle(.caption)
            .foregroundStyle(mobileTheme.tertiary)
            .padding(.leading, 6)
            .padding(.top, 2)
    }

    private func optionGroupCard(@ViewBuilder content: () -> some View) -> some View {
        VStack(spacing: 0) {
            content()
        }
        .background(
            RoundedRectangle(cornerRadius: mobileTheme.corner(16), style: .continuous)
                .fill(mobileTheme.card)
        )
        .clipShape(RoundedRectangle(cornerRadius: mobileTheme.corner(16), style: .continuous))
    }

    private var groupedRowDivider: some View {
        Rectangle()
            .fill(mobileTheme.border.opacity(0.6))
            .frame(height: 0.5)
            .padding(.leading, 48)
    }

    private func groupedOptionRow(
        _ title: LocalizedStringKey,
        value: String? = nil,
        symbol: String,
        iconTint: Color? = nil,
        valueBadgeBackground: Color? = nil,
        valueBadgeForeground: Color? = nil
    ) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.title3)
                .foregroundStyle(iconTint ?? mobileTheme.secondary)
                .frame(width: 22)
                .accessibilityHidden(true)
            Text(title)
                .mobileTextStyle(.body)
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(1)
                .layoutPriority(1)
            Spacer(minLength: 8)
            if let value, !value.isEmpty {
                if let badgeBg = valueBadgeBackground {
                    Text(value)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(valueBadgeForeground ?? mobileTheme.secondary)
                        .lineLimit(1)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 4)
                        .background(Capsule().fill(badgeBg))
                        .frame(maxWidth: 164, alignment: .trailing)
                } else {
                    Text(value)
                        .mobileTextStyle(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                        .frame(maxWidth: 150, alignment: .trailing)
                }
            }
            Image(systemName: "chevron.right")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(mobileTheme.tertiary)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(minHeight: 50)
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private func thinkingRow(for conversation: ConversationSelection) -> some View {
        let thinkingChoices = options.thinkingOptions
        if supportsInlineThinking {
            let compactInline = isZh && thinkingChoices.count <= 4
            VStack(alignment: .leading, spacing: compactInline ? 0 : 8) {
                HStack(spacing: 10) {
                    thinkingHeaderLink(for: conversation, compactInline: compactInline)
                    if compactInline {
                        inlineThinkingPills(choices: thinkingChoices, conversation: conversation)
                    }
                }
                if !compactInline {
                    ScrollView(.horizontal, showsIndicators: false) {
                        inlineThinkingPills(choices: thinkingChoices, conversation: conversation)
                    }
                    .padding(.leading, 34)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
        } else {
            NavigationLink {
                AssistantOptionPicker(
                    configuration: configuration,
                    conversation: conversation,
                    state: options,
                    pickingModel: false,
                    onSave: onConversationUpdated
                )
            } label: {
                groupedOptionRow("思考档位", value: thinkingLabel(options.thinkingLevel), symbol: "slider.horizontal.3")
            }
            .buttonStyle(.plain)
            .disabled(options.isLoading)
            .accessibilityIdentifier("assistant-option-thinking")
        }
    }

    private func thinkingHeaderLink(for conversation: ConversationSelection, compactInline: Bool) -> some View {
        NavigationLink {
            AssistantOptionPicker(
                configuration: configuration,
                conversation: conversation,
                state: options,
                pickingModel: false,
                onSave: onConversationUpdated
            )
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "slider.horizontal.3")
                    .font(.title3)
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 22)
                    .accessibilityHidden(true)
                Text("思考档位")
                    .mobileTextStyle(.body)
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if !compactInline {
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(mobileTheme.tertiary)
                        .accessibilityHidden(true)
                }
            }
            .frame(minHeight: 34)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(options.isLoading)
        .accessibilityIdentifier("assistant-option-thinking")
    }

    private func inlineThinkingPills(choices: [String], conversation: ConversationSelection) -> some View {
        let runBusy = state.isSending || state.runID != nil
        let pillsDisabled = options.isLoading || options.isSaving || runBusy
        return HStack(spacing: 2) {
            ForEach(choices, id: \.self) { level in
                let selected = options.thinkingLevel == level
                Button {
                    guard !selected, !pillsDisabled else { return }
                    let previousLevel = options.thinkingLevel
                    options.thinkingLevel = level
                    Task {
                        if let updated = await options.save(
                            conversation,
                            using: GatewayClient(configuration: configuration),
                            cacheScope: ComposerDraftStore.accountScope(configuration)
                        ) {
                            onConversationUpdated(updated)
                        } else if options.thinkingLevel == level {
                            options.thinkingLevel = previousLevel
                        }
                    }
                } label: {
                    Text(thinkingLabel(level))
                        .font(.caption.weight(selected ? .semibold : .medium))
                        .foregroundStyle(selected ? mobileTheme.onAction : mobileTheme.secondary)
                        .padding(.horizontal, 9)
                        .frame(minHeight: 27)
                        .background(
                            Capsule().fill(selected ? mobileTheme.action : Color.clear)
                        )
                }
                .buttonStyle(.plain)
                .disabled(pillsDisabled)
                .accessibilityIdentifier("assistant-thinking-inline-\(level)")
            }
        }
        .padding(2)
        .background(Capsule().fill(mobileTheme.input))
        .opacity(pillsDisabled ? MobileDesignTokens.disabledOpacity : 1)
    }

    private var agentPickerList: some View {
        List(state.agents) { agent in
            if agent.isExternalRuntime, let onStartProjectAgentConversation {
                NavigationLink {
                    ExternalAgentProjectPickerView(configuration: configuration, agent: agent) { project in
                        dismiss()
                        onStartProjectAgentConversation(project, agent.id)
                    }
                } label: {
                    HStack(spacing: 10) {
                        ConfiguredAgentAvatar(configuration: configuration, agent: agent, size: 36, active: false)
                        Text(agent.localizedName(locale))
                        if let badge = agent.externalRuntimeBadge {
                            AgentRuntimeBadge(label: badge)
                        }
                        Spacer()
                        if agent.id == conversation?.agentId {
                            Image(systemName: "checkmark")
                        }
                    }.frame(minHeight: 44)
                }
            } else {
                Button {
                    dismiss()
                    onStartConversation(agent.id)
                } label: {
                    HStack(spacing: 10) {
                        ConfiguredAgentAvatar(configuration: configuration, agent: agent, size: 36, active: false)
                        Text(agent.localizedName(locale))
                        if let badge = agent.externalRuntimeBadge {
                            AgentRuntimeBadge(label: badge)
                        }
                        Spacer()
                        if agent.id == conversation?.agentId {
                            Image(systemName: "checkmark")
                        }
                    }.frame(minHeight: 44)
                }
            }
        }
        .navigationTitle("选择新对话对象")
    }

    private func loadOptions() async {
        guard let conversation else { return }
        let client = GatewayClient(configuration: configuration)
        if !options.isLoading, sharedOptions == nil || options.models.isEmpty {
            await options.load(
                conversation,
                using: client,
                cacheScope: ComposerDraftStore.accountScope(configuration)
            )
            return
        }
        await options.loadInteractionPolicy(for: conversation, using: client)
    }

    private func reloadContext() {
        guard let conversation, !conversation.isDraft else { return }
        Task { await state.loadContext(for: conversation, using: GatewayClient(configuration: configuration)) }
    }

    private var chatScheduleOptionValue: String? {
        guard let schedule = state.chatScheduleState?.schedule,
              schedule.status == .active || schedule.status == .paused
        else { return nil }
        let statusKey = schedule.status == .active ? "chat_schedule_status_enabled" : "chat_schedule_status_paused"
        let statusLabel = AppLocalization.string(statusKey, locale: locale)
        return "\(statusLabel) · \(ChatScheduleFormatting.cadence(schedule.schedule, locale: locale))"
    }
}

func thinkingLabel(_ level: String) -> String {
    let label: String = switch level {
    case "off": "关闭"
    case "low": "低"
    case "medium": "中"
    case "high": "高"
    case "xhigh": "极高"
    default: level
    }
    return AppLocalization.string(label, locale: AppLocalization.selectedLocale)
}

struct AssistantOptionPicker: View {
    let configuration: GatewayConfiguration
    let conversation: ConversationSelection
    let state: AssistantOptionsState
    let pickingModel: Bool
    let onSave: (ConversationSelection) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @State private var search = ""
    @State private var dismissAfterSave = true

    private var matchingModels: [ChatModel] {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return state.models.filter { model in
            query.isEmpty || [model.localizedName(locale), model.name, model.id].contains {
                $0.localizedCaseInsensitiveContains(query)
            }
        }
    }

    private var supportsThinkingSelection: Bool {
        let mode = state.selectedModel?.thinking?.mode
        return (mode == nil || mode == "levels" || mode == "toggle") && state.thinkingOptions.count > 1
    }

    var body: some View {
        List {
            if pickingModel {
                if supportsThinkingSelection || state.fastTier != nil {
                    Section {
                        if supportsThinkingSelection {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("思考档位")
                                    .mobileTextStyle(.footnote)
                                    .foregroundStyle(.secondary)
                                ScrollView(.horizontal, showsIndicators: false) {
                                    HStack(spacing: 6) {
                                        ForEach(state.thinkingOptions, id: \.self) { level in
                                            let selected = state.thinkingLevel == level
                                            Button {
                                                guard !selected else { return }
                                                state.thinkingLevel = level
                                                save(dismissAfter: false)
                                            } label: {
                                                Text(thinkingLabel(level))
                                                    .font(.caption.weight(.medium))
                                                    .foregroundStyle(selected ? .white : .primary)
                                                    .padding(.horizontal, 12)
                                                    .frame(minHeight: 32)
                                                    .background(selected ? Color.accentColor : Color.secondary.opacity(0.14), in: Capsule())
                                            }
                                            .buttonStyle(.plain)
                                            .disabled(state.isSaving || state.isLoading)
                                        }
                                    }
                                }
                            }
                            .padding(.vertical, 4)
                        }
                        if state.fastTier != nil {
                            Toggle(isOn: Binding(
                                get: { state.isFastModeEnabled },
                                set: { nextValue in
                                    Task {
                                        if let updated = await state.toggleFastMode(
                                            nextValue,
                                            for: conversation,
                                            using: GatewayClient(configuration: configuration),
                                            cacheScope: ComposerDraftStore.accountScope(configuration)
                                        ) {
                                            onSave(updated)
                                        }
                                    }
                                }
                            )) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("极速模式").mobileTextStyle(.body)
                                    Text(state.fastModeSubtitle(locale))
                                        .mobileTextStyle(.footnote)
                                        .foregroundStyle(.secondary)
                                }
                            }
                            .disabled(state.isLoading || state.isSaving)
                        }
                    }
                }
                ForEach(matchingModels) { model in
                    Button {
                        state.selectModel(model.id)
                        save()
                    } label: {
                        HStack {
                            Text(model.localizedName(locale))
                            Spacer()
                            if state.selectedModelID == model.id {
                                Image(systemName: "checkmark")
                            }
                        }.frame(minHeight: 44)
                    }.disabled(state.isSaving)
                }
                if matchingModels.isEmpty, !state.isLoading, state.errorMessage == nil {
                    Text(state.models.isEmpty ? "暂无可用模型" : "没有匹配的模型").foregroundStyle(.secondary)
                }
            } else {
                ForEach(state.thinkingOptions, id: \.self) { level in
                    Button {
                        state.thinkingLevel = level
                        save()
                    } label: {
                        HStack {
                            Text(thinkingLabel(level))
                            Spacer()
                            if state.thinkingLevel == level {
                                Image(systemName: "checkmark")
                            }
                        }.frame(minHeight: 44)
                    }.disabled(state.isSaving)
                }
            }
            if let error = state.errorMessage {
                Text(error).foregroundStyle(.red)
                Button("重试", action: retry).disabled(state.isLoading || state.isSaving)
            }
        }
        .disabled(state.isLoading)
        .searchable(text: $search, prompt: "搜索")
        .navigationTitle(pickingModel ? "模型" : "思考档位")
        .navigationBarTitleDisplayMode(.inline)
        .interactiveDismissDisabled(state.isSaving)
    }

    private func save(dismissAfter: Bool = true) {
        dismissAfterSave = dismissAfter
        Task {
            if let updated = await state.save(
                conversation,
                using: GatewayClient(configuration: configuration),
                cacheScope: ComposerDraftStore.accountScope(configuration)
            ) {
                onSave(updated)
                if dismissAfter {
                    dismiss()
                }
            }
        }
    }

    private func retry() {
        let dismissOnSuccess = if case .save = state.failedOperation {
            dismissAfterSave
        } else {
            false
        }
        Task {
            if let updated = await state.retry(
                conversation,
                using: GatewayClient(configuration: configuration),
                cacheScope: ComposerDraftStore.accountScope(configuration)
            ) {
                onSave(updated)
                if dismissOnSuccess {
                    dismiss()
                }
            }
        }
    }
}

private struct SessionShareEnvelope<Value: Decodable>: Decodable {
    let payload: Value
}

private struct SessionSharePreview: Decodable {
    struct Message: Decodable, Identifiable {
        let id: String
        let role: String
        let markdown: String
    }

    struct Attachment: Decodable, Identifiable {
        let id: String
        let fileName: String
    }

    let title: String
    let transcriptId: String
    let cutoffSeq: Int
    let metadataUpdatedAt: String
    let messageCount: Int
    let messages: [Message]
    let attachmentCandidates: [Attachment]
}

private struct SessionShareResult: Decodable {
    let id: String
    let fileName: String
    let shareUrl: URL
    let expiresAt: String
    let reachability: String
    let messageCount: Int
    let attachmentCount: Int
    let expired: Bool?
    let revoked: Bool?

    var usable: Bool {
        ["https", "http"].contains(shareUrl.scheme?.lowercased() ?? "") &&
            shareUrl.host != nil && shareUrl.user == nil
    }
}

private struct SessionShareList: Decodable {
    let shares: [SessionShareResult]
}

private struct SessionShareRequest: Encodable {
    let expectedTranscriptId: String
    let expectedCutoffSeq: Int
    let expectedMetadataUpdatedAt: String
    let ttlMs: Int
    let attachmentIds: [String]
    let includeToolActivities = false
}

struct ConversationShareView: View {
    let configuration: GatewayConfiguration
    let conversationID: String

    @Environment(\.dismiss) private var dismiss
    @Environment(\.mobileTheme) private var theme
    @State private var preview: SessionSharePreview?
    @State private var result: SessionShareResult?
    @State private var selected: Set<String> = []
    @State private var ttl = 86_400_000
    @State private var previewShown = false
    @State private var busy = true
    @State private var failed = false
    @State private var copied = false
    @State private var revoked = false
    @State private var confirmingRevoke = false

    private var client: GatewayClient {
        GatewayClient(configuration: configuration)
    }

    private var endpoint: String {
        "/api/sessions/\(conversationID)"
    }

    private var attachments: [SessionSharePreview.Attachment] {
        preview?.attachmentCandidates.filter { selected.contains($0.id) } ?? []
    }

    private var title: LocalizedStringKey {
        if previewShown {
            return "分享预览"
        }
        if result != nil {
            return "分享链接"
        }
        if revoked {
            return "分享已撤销"
        }
        return "分享会话"
    }

    var body: some View {
        NavigationStack {
            List {
                if failed {
                    Section {
                        Text("暂时无法完成分享操作。").foregroundStyle(.secondary)
                        if result == nil {
                            Button("重试") { Task { await load() } }
                        }
                    }
                }
                if busy {
                    ProgressView()
                }
                if let result {
                    resultRows(result)
                } else if revoked {
                    Button("重新分享") {
                        selected.removeAll()
                        ttl = 86_400_000
                        Task { await load() }
                    }
                } else if let preview {
                    if previewShown {
                        previewRows(preview)
                    } else {
                        setupRows(preview)
                    }
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if previewShown {
                        Button("返回") { previewShown = false }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("关闭") { dismiss() }.disabled(busy)
                }
            }
        }
        .task { await load() }
        .confirmationDialog("撤销链接", isPresented: $confirmingRevoke, titleVisibility: .visible) {
            Button("撤销链接", role: .destructive) { Task { await revoke() } }
        } message: {
            Text("撤销后，持有此链接的人将无法打开分享。")
        }
    }

    private func snapshotCard(_ name: String, messages: Int, attachments: Int) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(name).font(.headline)
            Text("\(messages) 条消息 · \(attachments) 个附件").font(.subheadline).foregroundStyle(.secondary)
        }
    }

    // swiftlint:disable:next function_body_length
    @ViewBuilder private func setupRows(_ preview: SessionSharePreview) -> some View {
        Section {
            HStack {
                snapshotCard(preview.title, messages: preview.messageCount, attachments: attachments.count)
                Spacer()
                Button("预览") { previewShown = true }.disabled(busy)
            }
        }
        Section {
            if !preview.attachmentCandidates.isEmpty {
                DisclosureGroup {
                    ForEach(preview.attachmentCandidates) { file in
                        Toggle(file.fileName, isOn: Binding(
                            get: { selected.contains(file.id) },
                            set: {
                                if $0 {
                                    selected.insert(file.id)
                                } else {
                                    selected.remove(file.id)
                                }
                            }
                        ))
                    }
                } label: {
                    LabeledContent {
                        if attachments.isEmpty {
                            Text("不包含")
                        } else {
                            Text("\(attachments.count) 个")
                        }
                    } label: { Text("附件") }
                }.disabled(busy)
            }
            Picker("有效期", selection: $ttl) {
                Text("1 小时").tag(3_600_000)
                Text("24 小时").tag(86_400_000)
                Text("7 天").tag(604_800_000)
                Text("30 天").tag(2_592_000_000)
            }.disabled(busy)
        } footer: {
            Text("持链接者可查看当前快照。后续消息不会同步。")
        }
        Section {
            Button {
                Task { await create(preview) }
            } label: {
                Text("创建分享链接").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
            .disabled(busy || failed || preview.messageCount == 0)
            .accessibilityIdentifier("conversation-share-create")
        }
    }

    @ViewBuilder private func previewRows(_ preview: SessionSharePreview) -> some View {
        Section {
            snapshotCard(preview.title, messages: preview.messageCount, attachments: attachments.count)
        }
        Section {
            ForEach(preview.messages) { message in
                Text(message.markdown)
                    .padding(10)
                    .background(message.role == "user" ? theme.input : theme.panel, in: .rect(cornerRadius: 12))
                    .frame(maxWidth: .infinity, alignment: message.role == "user" ? .trailing : .leading)
                    .listRowBackground(Color.clear)
            }
            ForEach(attachments) { file in Label(file.fileName, systemImage: "paperclip") }
        }
    }

    @ViewBuilder private func resultRows(_ result: SessionShareResult) -> some View {
        Section {
            snapshotCard(result.fileName, messages: result.messageCount, attachments: result.attachmentCount)
            Text(result.shareUrl.absoluteString).textSelection(.enabled)
            if let expiresAt = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(result.expiresAt) {
                LabeledContent("到期时间") { Text(expiresAt, format: .dateTime) }
            } else {
                LabeledContent("到期时间", value: result.expiresAt)
            }
            if result.reachability == "tailnet" {
                Text("仅 Tailscale 私有网络可访问").foregroundStyle(.secondary)
            } else if result.reachability == "lan" {
                Text("同一局域网内可访问").foregroundStyle(.secondary)
            } else if result.reachability == "local-only" {
                Text("仅网关所在电脑可访问").foregroundStyle(.secondary)
            }
        }
        Section {
            Button {
                UIPasteboard.general.url = result.shareUrl
                copied = true
            } label: { Label(copied ? "已复制" : "复制链接", systemImage: "doc.on.doc") }
            Link(destination: result.shareUrl) { Label("查看分享页", systemImage: "arrow.up.right") }
            ShareLink(item: result.shareUrl)
            Button("撤销链接", role: .destructive) { confirmingRevoke = true }
        }.disabled(busy)
    }

    private func load() async {
        busy = true
        failed = false
        defer { busy = false }
        do {
            let existing: SessionShareEnvelope<SessionShareList> = try await client.request(path: endpoint + "/hosted-shares")
            result = existing.payload.shares.first { $0.expired == false && $0.revoked == false && $0.usable }
            if result == nil {
                let response: SessionShareEnvelope<SessionSharePreview> = try await client.request(path: endpoint + "/share-preview")
                preview = response.payload
            }
            revoked = false
        } catch { failed = true }
    }

    private func create(_ preview: SessionSharePreview) async {
        guard !busy else { return }
        busy = true
        failed = false
        defer { busy = false }
        do {
            let request = SessionShareRequest(expectedTranscriptId: preview.transcriptId, expectedCutoffSeq: preview.cutoffSeq,
                                              expectedMetadataUpdatedAt: preview.metadataUpdatedAt, ttlMs: ttl,
                                              attachmentIds: attachments.map(\.id))
            let response: SessionShareEnvelope<SessionShareResult> = try await client.request(
                path: endpoint + "/hosted-shares", method: "POST", body: client.encoder.encode(request)
            )
            guard response.payload.usable else { throw GatewayClientError.invalidURL }
            result = response.payload
            copied = false
        } catch { failed = true }
    }

    private func revoke() async {
        guard !busy, let result else { return }
        busy = true
        failed = false
        defer { busy = false }
        do {
            try await client.revokeShare(id: result.id)
            self.result = nil
            preview = nil
            revoked = true
        } catch { failed = true }
    }
}
