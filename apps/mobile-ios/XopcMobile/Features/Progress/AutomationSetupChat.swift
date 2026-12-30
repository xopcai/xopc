import SwiftUI

enum AutomationChatScope: Equatable {
    case workspace
    case project(String)
    case assistant

    var examples: [String] {
        switch self {
        case .workspace:
            ["每个工作日早上 9 点，汇总今天需要关注的事项。", "每周五下午 5 点，给我一份本周进展周报。",
             "每周一上午 10 点，检查最近失败的自动化并给出处理建议。"]
        case .project:
            ["每周五下午 5 点，汇总这个项目的进展和风险。", "每个工作日早上 9 点，提醒我这个项目中快到期的任务。",
             "每周一上午 10 点，整理这个项目最近新增的资料。"]
        case .assistant:
            ["每天早上 8 点，提醒我查看待处理事项。", "每个工作日晚上 6 点，帮我回顾今天的任务。",
             "每周日晚上 8 点，帮我准备下周计划。"]
        }
    }
}

struct AutomationExampleTemplate: Identifiable, Hashable, Sendable {
    let id: String
    let category: String
    let title: String
    let cadence: String
    let summary: String
    let prompt: String
    let systemImage: String

    static let catalog: [AutomationExampleTemplate] = [
        AutomationExampleTemplate(
            id: "morning",
            category: "briefing",
            title: "晨间简报",
            cadence: "每天",
            summary: "梳理当天到期、逾期的任务和项目进展，列出今天的重点。",
            prompt: "每天早上帮我梳理当天到期、逾期的任务和项目进展，列出今天的重点。请先问我几点执行。",
            systemImage: "sun.max"
        ),
        AutomationExampleTemplate(
            id: "weekly",
            category: "briefing",
            title: "每周工作回顾",
            cadence: "每周五",
            summary: "总结本周成果，整理未解决事项并规划下周重点。",
            prompt: "每周五帮我回顾本周完成的任务和项目进展，整理未解决的问题，建议下周的重点。请先问我几点执行。",
            systemImage: "doc.text"
        ),
        AutomationExampleTemplate(
            id: "project",
            category: "project",
            title: "项目进展跟进",
            cadence: "定期",
            summary: "找出延期、阻塞和需要你决策的关键事项。",
            prompt: "定期帮我检查项目进度，整理延期、阻塞和需要我决策的事项。请先问我关注哪个项目、多久检查一次，以及几点执行。",
            systemImage: "folder"
        ),
        AutomationExampleTemplate(
            id: "reminder",
            category: "reminder",
            title: "重要事项提醒",
            cadence: "单次 / 重复",
            summary: "给容易忘记的事加个一次性或重复提醒。",
            prompt: "我想安排一个重要事项提醒。请先问我需要提醒什么、什么时候提醒，以及是否重复。",
            systemImage: "bell"
        ),
        AutomationExampleTemplate(
            id: "health",
            category: "project",
            title: "自动化异常巡检",
            cadence: "每周一",
            summary: "检查最近失败或超时的自动化任务，汇总原因并给出处理建议。",
            prompt: "每周一上午 10 点，检查最近失败或超时的自动化任务，汇总原因并给出处理建议。请先问我是否需要调整时间。",
            systemImage: "checkmark.shield"
        ),
        AutomationExampleTemplate(
            id: "evening",
            category: "briefing",
            title: "晚间复盘与明日清单",
            cadence: "工作日",
            summary: "盘点今日已完成任务，顺延未完成项并整理明日待办清单。",
            prompt: "每个工作日晚上帮我回顾今天的任务完成情况，把未完成的整理到明天清单里。请先问我几点执行。",
            systemImage: "moon.stars"
        )
    ]
}

struct AutomationExamplesDrawerSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.dismiss) private var dismiss
    let onSelectPrompt: (String) -> Void
    let onCreateCustom: () -> Void

    @State private var selectedCategory = "all"

    private let categories: [(id: String, title: String)] = [
        ("all", "全部"),
        ("briefing", "效率简报"),
        ("project", "项目跟进"),
        ("reminder", "周期提醒")
    ]

    private var visibleTemplates: [AutomationExampleTemplate] {
        AutomationExampleTemplate.catalog.filter {
            selectedCategory == "all" || $0.category == selectedCategory
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(alignment: .top, spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("从示例开始")
                        .font(.headline)
                        .foregroundStyle(mobileTheme.foreground)
                    Text("点选模板，直接进入 Ada 对话配置时间与细节")
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                }
                Spacer(minLength: 8)
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(mobileTheme.secondary)
                        .frame(width: 32, height: 32)
                        .background(mobileTheme.input, in: .circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("关闭"))
                .accessibilityIdentifier("automation-examples-close")
            }
            .padding(.horizontal, 20)
            .padding(.top, 18)
            .padding(.bottom, 12)

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(categories, id: \.id) { category in
                        let active = selectedCategory == category.id
                        Button {
                            selectedCategory = category.id
                        } label: {
                            Text(LocalizedStringKey(category.title))
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(active ? mobileTheme.action : mobileTheme.secondary)
                                .padding(.horizontal, 13)
                                .padding(.vertical, 7)
                                .background(
                                    active ? mobileTheme.action.opacity(0.12) : mobileTheme.input,
                                    in: .capsule
                                )
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(active ? .isSelected : [])
                        .accessibilityIdentifier("automation-examples-cat-\(category.id)")
                    }
                }
                .padding(.horizontal, 20)
            }
            .padding(.bottom, 10)

            ScrollView {
                LazyVStack(spacing: 8) {
                    ForEach(visibleTemplates) { item in
                        Button {
                            let localizedPrompt = AppLocalization.string(item.prompt, locale: locale)
                            onSelectPrompt(localizedPrompt)
                        } label: {
                            HStack(spacing: 12) {
                                Image(systemName: item.systemImage)
                                    .font(.body.weight(.medium))
                                    .foregroundStyle(mobileTheme.action)
                                    .frame(width: 40, height: 40)
                                    .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(12)))

                                VStack(alignment: .leading, spacing: 3) {
                                    HStack(spacing: 6) {
                                        Text(LocalizedStringKey(item.title))
                                            .font(.subheadline.weight(.semibold))
                                            .foregroundStyle(mobileTheme.foreground)
                                            .lineLimit(1)
                                        Text(LocalizedStringKey(item.cadence))
                                            .font(.caption2.weight(.medium))
                                            .foregroundStyle(mobileTheme.secondary)
                                            .padding(.horizontal, 7)
                                            .padding(.vertical, 2)
                                            .background(mobileTheme.input, in: .capsule)
                                            .lineLimit(1)
                                            .fixedSize(horizontal: true, vertical: false)
                                    }
                                    Text(LocalizedStringKey(item.summary))
                                        .font(.footnote)
                                        .foregroundStyle(mobileTheme.secondary)
                                        .multilineTextAlignment(.leading)
                                        .lineLimit(2)
                                }
                                Spacer(minLength: 4)
                                Image(systemName: "arrow.right")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(mobileTheme.action)
                                    .frame(width: 28, height: 28)
                                    .background(mobileTheme.action.opacity(0.12), in: .circle)
                            }
                            .padding(.horizontal, 13)
                            .padding(.vertical, 12)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(mobileTheme.grouped, in: .rect(cornerRadius: mobileTheme.corner(16)))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("automation-idea-\(item.id)")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 4)
            }
            .accessibilityIdentifier("automation-ideas")

            Divider()
                .overlay(mobileTheme.border.opacity(0.6))

            HStack {
                Text("没找到合适的场景？")
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                Spacer()
                Button {
                    onCreateCustom()
                } label: {
                    HStack(spacing: 4) {
                        Text("直接和 Ada 描述需求")
                            .font(.footnote.weight(.semibold))
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.semibold))
                    }
                    .foregroundStyle(mobileTheme.action)
                    .padding(.vertical, 6)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("automation-examples-custom")
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 10)
        }
        .background(mobileTheme.panel.ignoresSafeArea())
        .accessibilityIdentifier("automation-examples-sheet")
    }
}

struct AutomationExamples: View {
    let scope: AutomationChatScope
    let choose: (String) -> Void
    @Environment(\.locale) private var locale

    var body: some View {
        ForEach(scope.examples, id: \.self) { prompt in
            Button {
                choose(AppLocalization.string(prompt, locale: locale))
            } label: {
                Label(LocalizedStringKey(prompt), systemImage: "clock")
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            }
            .accessibilityIdentifier("schedule-example")
        }
    }
}

struct AutomationSetupPresentation: ViewModifier {
    let configuration: GatewayConfiguration
    let scope: AutomationChatScope
    @Binding var prompt: String?
    let onClosed: () -> Void
    @Environment(\.locale) private var locale
    @State private var conversation: ConversationSelection?
    @State private var error: String?

    func body(content: Content) -> some View {
        content
            .task(id: prompt) {
                guard let prompt else { return }
                do {
                    let selection = try await GatewayClient(configuration: configuration)
                        .openAutomationSetup(scope, locale: locale.identifier)
                    try Task.checkCancellation()
                    let key = ComposerDraftStore.scope(configuration, conversationID: selection.id)
                    let store = ComposerDraftStore()
                    if !prompt.isEmpty {
                        var saved = try store.read(key)
                        if saved.text.isEmpty {
                            saved.text = prompt
                            try store.save(saved, scope: key)
                        }
                    }
                    conversation = selection
                    self.prompt = nil
                } catch is CancellationError {
                } catch {
                    if !Task.isCancelled {
                        self.prompt = nil
                        self.error = error.localizedDescription
                    }
                }
            }
            .fullScreenCover(item: $conversation, onDismiss: onClosed) { selection in
                NavigationStack {
                    ScopedAssistantChat(configuration: configuration, selection: selection,
                                        heading: "用对话创建定时任务", automationSetup: true)
                }
            }
            .alert("无法打开定时任务对话", isPresented: Binding(get: { error != nil }, set: {
                if !$0 {
                    error = nil
                }
            })) {
                Button("关闭", role: .cancel) {}
            } message: { Text(error ?? "") }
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
    func openAutomationSetup(_ scope: AutomationChatScope, locale: String) async throws -> ConversationSelection {
        struct Scope: Encodable { var projectId: String?; var assistantLocale: String? }
        struct Response: Decodable { let conversationId: String }
        let body = switch scope {
        case .workspace: Scope()
        case let .project(id): Scope(projectId: id)
        case .assistant: Scope(assistantLocale: locale.hasPrefix("zh") ? "zh" : "en")
        }
        let response: Response
        do {
            response = try await request(path: "/api/automations/configuration-conversations", method: "POST",
                                         body: encoder.encode(body))
        } catch GatewayClientError.http(statusCode: 400, message: _) where scope == .assistant {
            throw GatewayClientError.server(AppLocalization.string("请先更新 Gateway，再创建个人定时任务。", locale: Locale(identifier: locale)))
        }
        guard UUID(uuidString: response.conversationId) != nil else { throw GatewayClientError.invalidResponse }
        return .existing(id: response.conversationId, title: "", agentId: "main")
    }
}
