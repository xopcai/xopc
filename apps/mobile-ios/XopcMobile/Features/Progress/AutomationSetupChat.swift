// swiftlint:disable file_length
import SwiftUI

enum AutomationChatScope: Equatable {
    case workspace
    case project(String)

    var projectID: String? {
        switch self {
        case .workspace: return nil
        case let .project(id):
            let trimmed = id.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        }
    }
}

struct AutomationStarterItem: Identifiable, Hashable, Sendable {
    let id: String
    let titleKey: String
    let promptKey: String
    let systemImage: String

    static func items(for scope: AutomationChatScope) -> [Self] {
        switch scope {
        case .workspace:
            [
                Self(
                    id: "morning-briefing",
                    titleKey: "晨间任务与日程简报",
                    promptKey: "每天早上 8:30 梳理今天到期和逾期的任务，列出 3 件最需要推进的重点。",
                    systemImage: "sun.max"
                ),
                Self(
                    id: "weekly-project-review",
                    titleKey: "每周项目复盘周报",
                    promptKey: "每周五下午 5 点，总结本周项目进展、未解决风险和下周建议。",
                    systemImage: "doc.text"
                ),
                Self(
                    id: "weekend-reading",
                    titleKey: "寻找周末深度读物",
                    promptKey: "每周六上午 10 点，结合我最近的笔记推荐 3 篇值得深读的文章。",
                    systemImage: "book"
                )
            ]
        case .project:
            [
                Self(
                    id: "project-weekly",
                    titleKey: "每周项目进展与风险汇总",
                    promptKey: "每周五下午 5 点，汇总这个项目的进展和风险。",
                    systemImage: "doc.text"
                ),
                Self(
                    id: "project-due-tasks",
                    titleKey: "工作日临期任务提醒",
                    promptKey: "每个工作日早上 9 点，提醒我这个项目中快到期的任务。",
                    systemImage: "bell"
                ),
                Self(
                    id: "project-new-materials",
                    titleKey: "每周整理项目新增资料",
                    promptKey: "每周一上午 10 点，整理这个项目最近新增的资料。",
                    systemImage: "folder"
                )
            ]
        }
    }

    func toFallbackIdea(locale: Locale, projectID: String?) -> AutomationIdeaItem {
        let title = AppLocalization.string(titleKey, locale: locale)
        let prompt = AppLocalization.string(promptKey, locale: locale)
        let iconName = switch systemImage {
        case "sun.max": "sun"
        case "doc.text": "list"
        case "book": "book"
        case "bell": "bell"
        case "folder": "folder"
        default: "sparkles"
        }
        return AutomationIdeaItem(
            id: id,
            intentKey: id,
            source: "builtin",
            category: projectID == nil ? "daily" : "project",
            icon: iconName,
            title: title,
            summary: prompt,
            cadenceLabel: "",
            reason: nil,
            prompt: prompt,
            activationMode: "chat_setup",
            draft: nil,
            requiredCapabilities: [],
            projectId: projectID,
            projectName: nil,
            graduated: false,
            score: 50
        )
    }
}

// swiftlint:disable:next type_body_length
struct AutomationStarterSection: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let scope: AutomationChatScope
    var configuration: GatewayConfiguration?
    var refreshToken = 0
    var automationsSignature = ""
    var compact = false
    var disabled = false
    let onSelectPrompt: (String) -> Void
    var onActivated: ((AutomationRecord) -> Void)?

    @State private var response: AutomationIdeasResponse?
    @State private var batchIndex = 0
    @State private var dismissedIDs: Set<String> = []
    @State private var quickEnableIdea: AutomationIdeaItem?
    @State private var pendingQuickEnableIdea: AutomationIdeaItem?
    @State private var storeSheetOpen = false
    @State private var isRefreshing = false

    private var isZh: Bool {
        locale.identifier.lowercased().hasPrefix("zh")
    }

    private var loadKey: String {
        let scopePart = scope.projectID ?? "workspace"
        let hostPart = configuration?.baseURL.absoluteString ?? "offline"
        return "\(hostPart)|\(scopePart)|\(locale.identifier)|\(refreshToken)|\(automationsSignature)"
    }

    private var displayedIdeas: [AutomationIdeaItem] {
        guard let response else {
            return AutomationStarterItem.items(for: scope)
                .map { $0.toFallbackIdea(locale: locale, projectID: scope.projectID) }
                .filter { !dismissedIDs.contains($0.id) }
        }
        let actionable = response.catalog.filter {
            !dismissedIDs.contains($0.id) && $0.activationMode != "connect_capability"
        }
        let pool = actionable.isEmpty ? response.catalog.filter { !dismissedIDs.contains($0.id) } : actionable
        let pageSize = 3
        if batchIndex == 0 {
            let featured = response.featured.filter { !dismissedIDs.contains($0.id) }
            if !featured.isEmpty {
                let seen = Set(featured.map(\.id))
                let fill = pool.filter { !seen.contains($0.id) }
                return Array((featured + fill).prefix(pageSize))
            }
        }
        guard pool.count > pageSize else { return pool }
        let start = (batchIndex * pageSize) % pool.count
        return (0 ..< pageSize).map { offset in
            pool[(start + offset) % pool.count]
        }
    }

    private var hasMoreIdeas: Bool {
        guard let response else { return false }
        return response.catalog.count > 3
    }

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 8 : 10) {
            HStack(spacing: 8) {
                Text("从这里开始")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)

                Spacer(minLength: 4)

                if hasMoreIdeas {
                    Button {
                        batchIndex += 1
                    } label: {
                        Label(isZh ? "换一批" : "Rotate", systemImage: "arrow.clockwise")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(mobileTheme.secondary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("automation-starters-rotate")

                    Button {
                        storeSheetOpen = true
                    } label: {
                        Text(isZh ? "更多灵感" : "More")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.action)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("automation-starters-more")
                }
            }
            .padding(.horizontal, 2)

            ForEach(displayedIdeas) { item in
                starterRow(item)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("automation-starter-section")
        .task(id: loadKey) {
            await loadIdeas(forceRefresh: false)
        }
        .sheet(item: $quickEnableIdea) { idea in
            if let configuration {
                AutomationIdeaQuickEnableSheet(
                    configuration: configuration,
                    idea: idea,
                    projectID: scope.projectID,
                    onCustomizeInChat: { prompt in
                        quickEnableIdea = nil
                        onSelectPrompt(prompt)
                    },
                    onActivated: { created in
                        dismissedIDs.insert(idea.id)
                        quickEnableIdea = nil
                        onActivated?(created)
                        Task { await loadIdeas(forceRefresh: false) }
                    }
                )
            }
        }
        .sheet(isPresented: $storeSheetOpen, onDismiss: {
            if let pending = pendingQuickEnableIdea {
                pendingQuickEnableIdea = nil
                quickEnableIdea = pending
            }
        }) {
            if let response {
                AutomationIdeasStoreSheet(
                    response: response,
                    dismissedIDs: dismissedIDs,
                    isRefreshing: isRefreshing,
                    onRefresh: {
                        Task { await loadIdeas(forceRefresh: true) }
                    },
                    onSelect: { idea in
                        if configuration != nil, idea.activationMode == "quick_create", idea.draft != nil {
                            pendingQuickEnableIdea = idea
                            storeSheetOpen = false
                        } else {
                            storeSheetOpen = false
                            onSelectPrompt(idea.prompt)
                        }
                    },
                    onDismissIdea: { idea in
                        dismissIdea(idea, action: "dismiss")
                    }
                )
            }
        }
    }

    // swiftlint:disable:next function_body_length
    private func starterRow(_ item: AutomationIdeaItem) -> some View {
        Button {
            handleSelect(item)
        } label: {
            HStack(spacing: 10) {
                Image(systemName: item.systemImageName)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.action)
                    .frame(width: 22, height: 22)
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(item.title)
                            .font(compact ? .footnote.weight(.medium) : .subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)

                        if item.isPersonalized {
                            Text(isZh ? "推荐" : "For you")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(mobileTheme.action)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(mobileTheme.action.opacity(0.12), in: Capsule())
                        }
                    }

                    if let subtitle = item.reason ?? (item.cadenceLabel.isEmpty ? nil : item.cadenceLabel) {
                        Text(subtitle)
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                Image(systemName: item.activationMode == "quick_create" && item.draft != nil ? "bolt.fill" : "plus")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(item.activationMode == "quick_create" && item.draft != nil ? mobileTheme.action : mobileTheme.secondary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, compact ? 13 : 15)
            .padding(.vertical, compact ? 11 : 13)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .overlay(
                RoundedRectangle(cornerRadius: mobileTheme.corner(16), style: .continuous)
                    .stroke(
                        item.isPersonalized ? mobileTheme.action.opacity(0.45) : mobileTheme.border,
                        style: StrokeStyle(lineWidth: 1.2, dash: [5, 4])
                    )
            )
            .contentShape(.rect(cornerRadius: mobileTheme.corner(16)))
        }
        .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(16)))
        .disabled(disabled)
        .contextMenu {
            if configuration != nil {
                Button(role: .destructive) {
                    dismissIdea(item, action: "dismiss")
                } label: {
                    Label(isZh ? "不感兴趣" : "Hide idea", systemImage: "eye.slash")
                }
                Button {
                    dismissIdea(item, action: "snooze")
                } label: {
                    Label(isZh ? "稍后再看" : "Snooze 7 days", systemImage: "clock")
                }
            }
            Button {
                onSelectPrompt(item.prompt)
            } label: {
                Label(isZh ? "和 Ada 聊着改" : "Customize in chat", systemImage: "bubble.left.and.bubble.right")
            }
        }
        .accessibilityIdentifier("automation-starter-\(item.id)")
    }

    private func handleSelect(_ item: AutomationIdeaItem) {
        if configuration != nil, item.activationMode == "quick_create", item.draft != nil {
            quickEnableIdea = item
        } else {
            onSelectPrompt(item.prompt)
        }
    }

    private func dismissIdea(_ item: AutomationIdeaItem, action: String) {
        dismissedIDs.insert(item.id)
        guard let configuration else { return }
        Task {
            try? await GatewayClient(configuration: configuration).submitAutomationIdeaFeedback(
                ideaID: item.id,
                intentKey: item.intentKey,
                action: action
            )
        }
    }

    private func loadIdeas(forceRefresh: Bool) async {
        guard let configuration else { return }
        if forceRefresh {
            isRefreshing = true
        }
        defer {
            if forceRefresh {
                isRefreshing = false
            }
        }
        let client = GatewayClient(configuration: configuration)
        let fetched: AutomationIdeasResponse? = if forceRefresh {
            try? await client.refreshAutomationIdeas(
                locale: locale.identifier,
                projectID: scope.projectID,
                limit: 3
            )
        } else {
            try? await client.fetchAutomationIdeas(
                locale: locale.identifier,
                projectID: scope.projectID,
                limit: 3
            )
        }
        if let fetched {
            response = fetched
            if forceRefresh {
                dismissedIDs.removeAll()
                batchIndex = 0
            }
        }
    }
}

private struct AutomationIdeaQuickEnableSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.dismiss) private var dismiss

    let configuration: GatewayConfiguration
    let idea: AutomationIdeaItem
    let projectID: String?
    let onCustomizeInChat: (String) -> Void
    let onActivated: (AutomationRecord) -> Void

    @State private var name: String
    @State private var cron: String
    @State private var instruction: String
    @State private var isSubmitting = false
    @State private var errorMessage: String?

    init(
        configuration: GatewayConfiguration,
        idea: AutomationIdeaItem,
        projectID: String?,
        onCustomizeInChat: @escaping (String) -> Void,
        onActivated: @escaping (AutomationRecord) -> Void
    ) {
        self.configuration = configuration
        self.idea = idea
        self.projectID = projectID
        self.onCustomizeInChat = onCustomizeInChat
        self.onActivated = onActivated
        _name = State(initialValue: idea.draft?.name ?? idea.title)
        _cron = State(initialValue: idea.draft?.cron ?? "30 8 * * *")
        _instruction = State(initialValue: idea.draft?.instruction ?? idea.prompt)
    }

    private var isZh: Bool {
        locale.identifier.lowercased().hasPrefix("zh")
    }

    var body: some View {
        NavigationStack {
            Form {
                if let reason = idea.reason {
                    Section {
                        Label(reason, systemImage: "sparkles")
                            .font(.footnote)
                            .foregroundStyle(mobileTheme.action)
                    }
                }
                Section(isZh ? "任务名称" : "Name") {
                    TextField(isZh ? "名称" : "Name", text: $name)
                }
                Section {
                    TextField("30 8 * * *", text: $cron)
                        .font(.system(.body, design: .monospaced))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } header: {
                    Text(isZh ? "执行计划 (Cron)" : "Schedule (Cron)")
                } footer: {
                    if let cadence = idea.draft?.cadenceLabel, !cadence.isEmpty {
                        Text(cadence)
                    }
                }
                Section(isZh ? "执行指令" : "Instruction") {
                    TextEditor(text: $instruction)
                        .frame(minHeight: 110)
                }
                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }
                }
                Section {
                    Button {
                        onCustomizeInChat(idea.prompt)
                    } label: {
                        Label(isZh ? "和 Ada 聊着改" : "Customize with Ada in chat", systemImage: "bubble.left.and.bubble.right")
                    }
                }
            }
            .navigationTitle(isZh ? "快速开启" : "Quick Enable")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(isZh ? "取消" : "Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        Task { await submit() }
                    } label: {
                        if isSubmitting {
                            ProgressView()
                        } else {
                            Text(isZh ? "开启" : "Enable")
                                .fontWeight(.semibold)
                        }
                    }
                    .disabled(
                        isSubmitting
                            || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                            || cron.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                            || instruction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    )
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func submit() async {
        isSubmitting = true
        errorMessage = nil
        defer { isSubmitting = false }
        do {
            let created = try await GatewayClient(configuration: configuration).activateAutomationIdea(
                ideaID: idea.id,
                intentKey: idea.intentKey,
                name: name.trimmingCharacters(in: .whitespacesAndNewlines),
                description: idea.draft?.description,
                cron: cron.trimmingCharacters(in: .whitespacesAndNewlines),
                timeZone: idea.draft?.timeZone ?? TimeZone.current.identifier,
                instruction: instruction.trimmingCharacters(in: .whitespacesAndNewlines),
                projectID: idea.draft?.projectId ?? projectID
            )
            onActivated(created)
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct AutomationIdeasStoreSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.dismiss) private var dismiss

    let response: AutomationIdeasResponse
    let dismissedIDs: Set<String>
    let isRefreshing: Bool
    let onRefresh: () -> Void
    let onSelect: (AutomationIdeaItem) -> Void
    let onDismissIdea: (AutomationIdeaItem) -> Void

    @State private var selectedCategory = "all"
    @State private var searchText = ""

    private var isZh: Bool {
        locale.identifier.lowercased().hasPrefix("zh")
    }

    private var filteredItems: [AutomationIdeaItem] {
        let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return response.catalog.filter { item in
            if dismissedIDs.contains(item.id) {
                return false
            }
            if selectedCategory != "all", item.category != selectedCategory {
                return false
            }
            if query.isEmpty {
                return true
            }
            return item.title.lowercased().contains(query)
                || item.summary.lowercased().contains(query)
                || (item.reason?.lowercased().contains(query) ?? false)
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            categoryChip(id: "all", label: isZh ? "全部" : "All")
                            ForEach(response.categories) { cat in
                                categoryChip(id: cat.id, label: "\(cat.label) (\(cat.count))")
                            }
                        }
                        .padding(.vertical, 4)
                    }
                    .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
                    .listRowBackground(Color.clear)
                }

                ForEach(filteredItems) { item in
                    Button {
                        onSelect(item)
                    } label: {
                        HStack(alignment: .top, spacing: 12) {
                            Image(systemName: item.systemImageName)
                                .font(.body.weight(.medium))
                                .foregroundStyle(mobileTheme.action)
                                .frame(width: 26, height: 26)
                                .padding(.top, 2)

                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    Text(item.title)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(mobileTheme.foreground)
                                    if item.isPersonalized {
                                        Text(isZh ? "为你定制" : "Tailored")
                                            .font(.caption2.weight(.semibold))
                                            .foregroundStyle(mobileTheme.action)
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 2)
                                            .background(mobileTheme.action.opacity(0.12), in: Capsule())
                                    }
                                }
                                Text(item.summary)
                                    .font(.footnote)
                                    .foregroundStyle(mobileTheme.secondary)
                                    .lineLimit(2)

                                HStack(spacing: 8) {
                                    let missingCaps = item.requiredCapabilities.filter { !$0.connected }
                                    if !missingCaps.isEmpty {
                                        Text((isZh ? "需连接：" : "Requires: ") + missingCaps.map(\.label).joined(separator: " / "))
                                            .font(.caption2.weight(.medium))
                                            .foregroundStyle(.orange)
                                            .lineLimit(1)
                                    } else if !item.cadenceLabel.isEmpty {
                                        Text(item.cadenceLabel)
                                            .font(.caption2)
                                            .foregroundStyle(mobileTheme.secondary)
                                    }
                                    if let reason = item.reason, missingCaps.isEmpty {
                                        Text(reason)
                                            .font(.caption2)
                                            .foregroundStyle(mobileTheme.action)
                                            .lineLimit(1)
                                    }
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)

                            Image(systemName: item.activationMode == "connect_capability"
                                ? "link"
                                : (item.activationMode == "quick_create" && item.draft != nil ? "bolt.fill" : "plus"))
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(item.activationMode == "connect_capability" ? .orange : mobileTheme.action)
                                .padding(.top, 4)
                        }
                        .padding(.vertical, 4)
                    }
                    .swipeActions(edge: .trailing) {
                        Button(role: .destructive) {
                            onDismissIdea(item)
                        } label: {
                            Label(isZh ? "隐藏" : "Hide", systemImage: "eye.slash")
                        }
                    }
                }
            }
            .searchable(text: $searchText, prompt: Text(isZh ? "搜索灵感场景" : "Search ideas"))
            .navigationTitle(isZh ? "自动化灵感" : "Automation Ideas")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(isZh ? "关闭" : "Close") { dismiss() }
                }
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        onRefresh()
                    } label: {
                        if isRefreshing {
                            ProgressView()
                        } else {
                            Image(systemName: "arrow.clockwise")
                        }
                    }
                    .disabled(isRefreshing)
                }
            }
        }
        .presentationDetents([.large])
    }

    private func categoryChip(id: String, label: String) -> some View {
        let selected = selectedCategory == id
        return Button {
            selectedCategory = id
        } label: {
            Text(label)
                .font(.caption.weight(.medium))
                .foregroundStyle(selected ? Color.white : mobileTheme.secondary)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(
                    selected ? mobileTheme.action : mobileTheme.border.opacity(0.35),
                    in: Capsule()
                )
        }
        .buttonStyle(.plain)
    }
}

struct AutomationSetupPresentation: ViewModifier {
    @Environment(AppState.self) private var appState
    @Environment(\.locale) private var locale
    let configuration: GatewayConfiguration
    let scope: AutomationChatScope
    @Binding var prompt: String?
    let onClosed: () -> Void

    private func handoffPrompt(for rawPrompt: String) -> String {
        let isZh = locale.identifier.lowercased().hasPrefix("zh")
        let trimmed = rawPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let base = trimmed.isEmpty
            ? (isZh ? "帮我设一个自动化：每" : "Set up an automation for me: every ")
            : trimmed
        switch scope {
        case .workspace:
            return base
        case let .project(projectID):
            let cleanID = projectID.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !cleanID.isEmpty else { return base }
            return isZh ? "在项目「\(cleanID)」下，\(base)" : "For project \"\(cleanID)\", \(base)"
        }
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: prompt) { _, next in
                guard let next else { return }
                let seeded = handoffPrompt(for: next)
                prompt = nil
                appState.rememberLastChatTab(.ada)
                appState.handoffAssistantDraft(seeded)
            }
    }
}

struct ScopedAssistantChat: View {
    let configuration: GatewayConfiguration
    let heading: LocalizedStringKey
    var automationSetup = false
    let onMaterialized: (ConversationSelection) -> Void
    @State private var selection: ConversationSelection
    @Environment(RealtimeVoiceCall.self) private var voiceCall
    @State private var readAloudOwner = UUID()
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss

    init(configuration: GatewayConfiguration, selection: ConversationSelection, heading: LocalizedStringKey,
         automationSetup: Bool = false, onMaterialized: @escaping (ConversationSelection) -> Void = { _ in })
    {
        self.configuration = configuration
        self.heading = heading
        self.automationSetup = automationSetup
        self.onMaterialized = onMaterialized
        _selection = State(initialValue: selection)
    }

    var body: some View {
        AssistantView(configuration: configuration, isActive: true, realtimeVoiceCall: voiceCall,
                      conversation: selection, assistantRecord: nil,
                      onStartConversation: { _ in }, onStartScopedConversation: { _, _, _ in },
                      onConversationUpdated: { updated in
                          let wasDraft = selection.isDraft
                          selection = updated
                          if wasDraft, !updated.isDraft {
                              onMaterialized(updated)
                          }
                      },
                      onOpenSettings: {}, onInputFocusChanged: { _ in }, showsFloatingHeader: false,
                      automationSetup: automationSetup, externalReadAloudOwner: readAloudOwner) { $0 }
            .background(mobileTheme.canvas.ignoresSafeArea())
            .mobilePageTitle(Text(heading))
            .toolbar {
                if automationSetup {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("关闭", systemImage: "xmark", action: { dismiss() }).labelStyle(.iconOnly)
                            .accessibilityIdentifier("automation-setup-close")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    ChatContinuousReadButton(readAloud: ChatReadAloud.shared, owner: readAloudOwner)
                }
                .mobileTransparentToolbarItem()
            }
    }
}

extension GatewayClient {
    func openAutomationSetup(_ scope: AutomationChatScope) async throws -> ConversationSelection {
        switch scope {
        case .workspace:
            try await openAutomationConversation()
        case let .project(id):
            try await openAutomationConversation(projectId: id)
        }
    }
}
