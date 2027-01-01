import SwiftUI

enum AutomationChatScope: Equatable {
    case workspace
    case project(String)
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
}

struct AutomationStarterSection: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let scope: AutomationChatScope
    var compact = false
    var disabled = false
    let onSelectPrompt: (String) -> Void

    private var starters: [AutomationStarterItem] {
        AutomationStarterItem.items(for: scope)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 8 : 10) {
            Text("从这里开始")
                .font(.footnote.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 2)

            ForEach(starters) { item in
                Button {
                    onSelectPrompt(AppLocalization.string(item.promptKey, locale: locale))
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: item.systemImage)
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.action)
                            .frame(width: 22, height: 22)
                            .accessibilityHidden(true)

                        Text(LocalizedStringKey(item.titleKey))
                            .font(compact ? .footnote.weight(.medium) : .subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)

                        Image(systemName: "plus")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.secondary)
                            .accessibilityHidden(true)
                    }
                    .padding(.horizontal, compact ? 13 : 15)
                    .padding(.vertical, compact ? 11 : 13)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .overlay(
                        RoundedRectangle(cornerRadius: mobileTheme.corner(16), style: .continuous)
                            .stroke(mobileTheme.border, style: StrokeStyle(lineWidth: 1.2, dash: [5, 4]))
                    )
                    .contentShape(.rect(cornerRadius: mobileTheme.corner(16)))
                }
                .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(16)))
                .disabled(disabled)
                .accessibilityIdentifier("automation-starter-\(item.id)")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("automation-starter-section")
    }
}

struct AutomationSetupPresentation: ViewModifier {
    let configuration: GatewayConfiguration
    let scope: AutomationChatScope
    @Binding var prompt: String?
    let onClosed: () -> Void
    @State private var conversation: ConversationSelection?
    @State private var error: String?

    func body(content: Content) -> some View {
        content
            .task(id: prompt) {
                guard let prompt else { return }
                do {
                    let selection = try await GatewayClient(configuration: configuration)
                        .openAutomationSetup(scope)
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
                    self.prompt = nil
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
    func openAutomationSetup(_ scope: AutomationChatScope) async throws -> ConversationSelection {
        switch scope {
        case .workspace:
            try await openAutomationConversation()
        case let .project(id):
            try await openAutomationConversation(projectId: id)
        }
    }
}
