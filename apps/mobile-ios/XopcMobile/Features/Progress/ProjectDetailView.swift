// swiftlint:disable file_length
import SwiftUI

// swiftlint:disable:next type_body_length
struct ProjectDetailView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let configuration: GatewayConfiguration
    let projectID: String
    let onOpenConversation: (String, String, String) -> Void
    let onProjectUpdated: (ProjectRecord) -> Void
    var onProjectDeleted: (() -> Void)?

    @Environment(\.locale) private var locale
    @State private var project: ProjectRecord?
    @State private var sessions: [ConversationSummary] = []
    @State private var tasks: [TaskListItem] = []
    @State private var notes: [NoteSummary] = []
    @State private var automations: [AutomationRecord] = []
    @State private var agents: [AgentSummary] = []
    @AppStorage private var selection: ProjectSection
    @State private var isLoading = true
    @State private var loadRevision = 0
    @State private var error: String?
    @State private var projectLoadError: String?
    @State private var creationSheet: ProjectCreationSheet?
    @State private var managingProject = false
    @State private var setupPrompt: String?
    @State private var projectChat: ConversationSelection?
    @State private var localChats: [ConversationSelection] = []

    init(configuration: GatewayConfiguration, projectID: String,
         onOpenConversation: @escaping (String, String, String) -> Void,
         onProjectUpdated: @escaping (ProjectRecord) -> Void = { _ in },
         onProjectDeleted: (() -> Void)? = nil)
    {
        self.configuration = configuration
        self.projectID = projectID
        self.onOpenConversation = onOpenConversation
        self.onProjectUpdated = onProjectUpdated
        self.onProjectDeleted = onProjectDeleted
        _selection = AppStorage(wrappedValue: .overview, "navigation.project.\(projectID)")
    }

    private var externalAgents: [AgentSummary] {
        agents.filter(\.isExternalRuntime)
    }

    private func agentDisplayName(for id: String?) -> String? {
        guard let id, !id.isEmpty else { return nil }
        return agents.first(where: { $0.id == id })?.localizedName(locale) ?? id
    }

    var body: some View {
        Group {
            if let project {
                TabView(selection: $selection) {
                    ForEach(ProjectSection.allCases, id: \.self) { section in
                        projectPage(project, section: section).tag(section)
                    }
                }
                .tabViewStyle(.page(indexDisplayMode: .never))
                .accessibilityIdentifier("project-pager")
            } else if let projectLoadError {
                ContentUnavailableView {
                    Label("无法读取项目", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(projectLoadError)
                } actions: {
                    Button("重试") { Task { await load() } }
                }
            } else {
                ProgressView("正在读取项目…")
            }
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .mobilePageTitle(Text("项目详情")) {
            MobilePageTitleMenu(options: ProjectSection.allCases.map {
                SegmentOption(id: $0, title: $0.title, accessibilityID: "project-tab-\($0.rawValue)")
            }, selected: selection, identifier: "project-tabs") { next in
                MobileMotion.perform(MobileMotion.pagerDuration, reduceMotion: reduceMotion) { selection = next }
            }
        }
        .task(id: configuration) { await load() }
        .sheet(item: $creationSheet, onDismiss: { Task { await load() } }) { sheet in
            Group {
                switch sheet {
                case .task: TaskEditorView(configuration: configuration, initialProjectID: projectID)
                case .note: NoteEditorView(configuration: configuration, projectID: projectID)
                }
            }
            .mobileSheetPreset(.large)
        }
        .toolbar {
            if let project {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    addMenu(for: project)
                    moreMenu(for: project)
                }
                .mobileTransparentToolbarItem()
            }
        }
        .sheet(isPresented: $managingProject) {
            if let project {
                ProjectManageView(
                    configuration: configuration,
                    project: project,
                    onSaved: {
                        self.project = $0
                        onProjectUpdated($0)
                    },
                    onDeleted: { onProjectDeleted?() }
                )
            }
        }
        .modifier(AutomationSetupPresentation(configuration: configuration, scope: .project(projectID),
                                              prompt: $setupPrompt, onClosed: { Task { await load() } }))
        .navigationDestination(item: $projectChat) { chat in
            if let project {
                ProjectAssistantChat(configuration: configuration, project: project, selection: chat,
                                     onSaveDraft: saveLocalChat, onMaterialized: removeLocalChat)
            }
        }
        .onChange(of: projectChat) { _, chat in
            if chat == nil {
                Task { await load() }
            }
        }
    }

    private func addMenu(for project: ProjectRecord) -> some View {
        Menu {
            Button("新建项目对话", systemImage: "bubble.left") { startProjectChat(project) }
            if project.workspaceRoot?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false,
               !externalAgents.isEmpty
            {
                ForEach(externalAgents) { agent in
                    Button("用 \(agent.localizedName(locale)) 对话", systemImage: "terminal") {
                        startProjectChat(project, agentId: agent.id)
                    }
                }
            }
            Button("新建项目任务", systemImage: "checklist") { creationSheet = .task }
            Button("新建项目笔记", systemImage: "note.text") { creationSheet = .note }
            Button("新建项目自动化", systemImage: "clock") { setupPrompt = "" }
        } label: {
            MobileHeaderIconLabel(systemImage: "plus", tone: .accent)
        }
        .accessibilityLabel("添加到项目")
        .accessibilityIdentifier("project-add")
    }

    private func moreMenu(for project: ProjectRecord) -> some View {
        Menu {
            Button("项目设置", systemImage: "gearshape") { managingProject = true }
                .accessibilityIdentifier("project-menu-settings")
            Button(project.pinnedAt == nil ? "置顶项目" : "取消置顶",
                   systemImage: project.pinnedAt == nil ? "pin" : "pin.slash")
            {
                Task { await togglePin(project) }
            }
            Button(project.status == "archived" ? "恢复项目" : "归档项目", systemImage: "archivebox") {
                Task { await toggleArchive(project) }
            }
        } label: {
            MobileHeaderIconLabel(systemImage: "ellipsis.circle")
        }
        .accessibilityLabel("项目操作")
        .accessibilityIdentifier("project-more")
    }

    private func projectPage(_ project: ProjectRecord, section: ProjectSection) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                if let error {
                    HStack {
                        Text(error).font(.footnote).foregroundStyle(mobileTheme.secondary)
                        Spacer()
                        Button("重试") { Task { await load() } }.font(.footnote.weight(.semibold))
                    }
                    .padding(14)
                    .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
                }
                if section == .overview {
                    ProjectOverviewCard(project: project, agentName: agentDisplayName(for: project.defaultAgentId))
                }
                if section == .overview || section == .conversations {
                    projectSessionsBlock(project, section: section)
                }
                if section == .overview || section == .tasks {
                    projectTasksBlock(section: section)
                }
                if section == .overview || section == .notes {
                    projectNotesBlock(section: section)
                }
                if section == .overview || section == .automations {
                    projectAutomationsBlock(section: section)
                }
                if isLoading {
                    ProgressView("正在刷新项目…")
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                }
            }
            .padding(.horizontal, MobileDesignTokens.pagePaddingX)
            .padding(.top, 8)
            .padding(.bottom, 28)
        }
        .refreshable { await load() }
    }

    private func projectSessionsBlock(_ project: ProjectRecord, section: ProjectSection) -> some View {
        let shown = section == .overview ? Array(sessions.prefix(3)) : sessions
        let shownDrafts = section == .overview ? Array(localChats.prefix(2)) : localChats
        return VStack(alignment: .leading, spacing: 8) {
            blockHeader("对话", count: sessions.count, target: section == .overview ? .conversations : nil)
            Button { startProjectChat(project) } label: {
                HStack(spacing: 10) {
                    MobileListGlyph(systemImage: "plus.bubble")
                    Text("新建项目对话").font(.subheadline.weight(.semibold)).foregroundStyle(mobileTheme.action)
                    Spacer()
                }
                .padding(.horizontal, 14).padding(.vertical, 10)
                .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(18)))
            }
            .buttonStyle(.plain)

            ForEach(shownDrafts) { draft in
                Button { projectChat = draft } label: {
                    ProjectSessionCard(title: AppLocalization.resolve("对话草稿"), subtitle: nil, symbol: "doc.text")
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("project-draft-\(draft.id)")
                .contextMenu {
                    Button("删除", systemImage: "trash", role: .destructive) { removeLocalChat(draft) }
                }
            }

            if shown.isEmpty, shownDrafts.isEmpty {
                emptyCard("暂无项目对话")
            } else {
                ForEach(shown) { session in
                    Button { projectChat = ConversationSelection(summary: session) } label: {
                        ProjectSessionCard(title: session.displayName, subtitle: "\(session.messageCount) 条消息", symbol: "bubble.left")
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func projectTasksBlock(section: ProjectSection) -> some View {
        let shown = section == .overview ? Array(tasks.filter { !$0.isClosed }.prefix(3)) : tasks
        return VStack(alignment: .leading, spacing: 8) {
            blockHeader("任务", count: tasks.count, target: section == .overview ? .tasks : nil, create: .task)
            if shown.isEmpty {
                emptyCard("暂无任务")
            } else {
                ForEach(shown) { item in
                    NavigationLink {
                        TaskConversationView(configuration: configuration, taskID: item.task.id)
                    } label: {
                        ProgressRow(
                            title: item.task.title,
                            subtitle: item.presentation?.reason ?? item.task.contract?.objective ?? item.task.body,
                            state: taskPresentationLabel(item.displayStatus),
                            date: item.task.updatedAt.millisecondsDate,
                            symbol: "checklist",
                            workspaceStyle: true,
                            active: ["queued", "running"].contains(item.displayStatus.lowercased()),
                            priority: item.task.priority
                        )
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func projectNotesBlock(section: ProjectSection) -> some View {
        let shown = section == .overview ? Array(notes.prefix(3)) : notes
        return VStack(alignment: .leading, spacing: 8) {
            blockHeader("笔记", count: notes.count, target: section == .overview ? .notes : nil, create: .note)
            if shown.isEmpty {
                emptyCard("暂无笔记")
            } else {
                ForEach(shown) { note in
                    NavigationLink {
                        NoteDetailView(configuration: configuration, noteID: note.id, onOpenConversation: onOpenConversation)
                    } label: {
                        NoteRow(note: note)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func projectAutomationsBlock(section: ProjectSection) -> some View {
        let shown = section == .overview ? Array(automations.prefix(3)) : automations
        return VStack(alignment: .leading, spacing: 8) {
            blockHeader("自动化", count: automations.count, target: section == .overview ? .automations : nil)
            if shown.isEmpty {
                emptyCard("暂无定时任务")
                if section == .automations {
                    AutomationStarterSection(
                        scope: .project(projectID),
                        configuration: configuration,
                        compact: true,
                        onSelectPrompt: { setupPrompt = $0 },
                        onActivated: { _ in Task { await load() } }
                    )
                }
            } else {
                ForEach(shown) { automation in
                    NavigationLink {
                        AutomationConversationView(configuration: configuration, automationID: automation.id, onChanged: { Task { await load() } })
                    } label: {
                        ProgressRow(
                            title: automation.name,
                            subtitle: AutomationPreviewSanitizer.preview(for: automation),
                            state: automationStatusLabel(automation, locale: locale),
                            date: automation.updatedAtMs.millisecondsDate,
                            symbol: "clock.arrow.trianglehead.counterclockwise.rotate.90",
                            workspaceStyle: true,
                            active: automation.enabled
                        )
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func blockHeader(
        _ title: LocalizedStringKey,
        count: Int,
        target: ProjectSection?,
        create: ProjectCreationSheet? = nil
    ) -> some View {
        HStack(spacing: 6) {
            Text(title).font(.footnote.weight(.semibold)).foregroundStyle(mobileTheme.secondary)
            Text("\(count)")
                .font(.caption2.weight(.bold)).monospacedDigit()
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 7).padding(.vertical, 2)
                .background(mobileTheme.input, in: Capsule())
            Spacer()
            if let target {
                Button {
                    MobileMotion.perform(MobileMotion.pagerDuration, reduceMotion: reduceMotion) { selection = target }
                } label: {
                    HStack(spacing: 2) {
                        Text("全部").font(.footnote.weight(.medium))
                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold))
                    }
                    .foregroundStyle(mobileTheme.action)
                }
                .buttonStyle(.plain)
            } else if let create {
                Button(create.actionTitle, systemImage: "plus.circle.fill") { creationSheet = create }
                    .labelStyle(.iconOnly)
                    .foregroundStyle(mobileTheme.action)
            }
        }
        .padding(.horizontal, 4)
        .padding(.top, 6)
    }

    private func emptyCard(_ message: LocalizedStringKey) -> some View {
        Text(message)
            .font(.subheadline)
            .foregroundStyle(mobileTheme.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
            .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
    }

    private func startProjectChat(_ project: ProjectRecord, agentId: String? = nil) {
        do {
            let scope = ComposerDraftStore.accountScope(configuration)
            let prefs = NewSessionPreferencesStore.shared.read(scope: scope)
            let resolvedAgent = NewSessionPreferences.resolveAgentID(
                intentProject: .project(project.id),
                explicitAgentID: agentId,
                projectDefaultAgentID: project.defaultAgentId,
                selectedAgentID: prefs.selectedAgentId
            )
            let modelPref = prefs.modelPreference(forAgent: resolvedAgent)
            let draft = ConversationSelection.projectDraft(
                project: project,
                agentId: resolvedAgent,
                model: modelPref?.modelRef,
                thinkingLevel: modelPref?.thinkingLevel
            )
            NewSessionPreferencesStore.shared.rememberSelectedAgent(resolvedAgent, scope: scope)
            NewSessionPreferencesStore.shared.rememberLastChatScope(projectID: project.id, scope: scope)
            try saveLocalChat(draft)
            projectChat = draft
        } catch { self.error = error.localizedDescription }
    }

    private func saveLocalChat(_ draft: ConversationSelection) throws {
        guard let draftProjectID = draft.projectId else { return }
        let store = ComposerDraftStore()
        let current = draftProjectID == projectID ? localChats : try store.readProjectDrafts(configuration, projectID: draftProjectID)
        let next = [draft] + current
        try store.saveProjectDrafts(next, configuration, projectID: draftProjectID)
        if draftProjectID == projectID {
            localChats = next
        }
    }

    private func removeLocalChat(_ draft: ConversationSelection) {
        guard let draftProjectID = draft.projectId else { return }
        do {
            let store = ComposerDraftStore()
            let current = draftProjectID == projectID ? localChats : try store.readProjectDrafts(configuration, projectID: draftProjectID)
            let next = current.filter { $0.id != draft.id }
            try store.saveProjectDrafts(next, configuration, projectID: draftProjectID)
            if draftProjectID == projectID {
                localChats = next
            }
        } catch { self.error = error.localizedDescription }
    }

    @MainActor private func togglePin(_ project: ProjectRecord) async {
        do {
            let updated = try await GatewayClient(configuration: configuration).changeProjectPin(project, pinned: project.pinnedAt == nil)
            self.project = updated
            onProjectUpdated(updated)
        } catch { self.error = error.localizedDescription }
    }

    @MainActor private func toggleArchive(_ project: ProjectRecord) async {
        do {
            let updated = try await GatewayClient(configuration: configuration).changeProjectStatus(project, archived: project.status != "archived")
            self.project = updated
            onProjectUpdated(updated)
        } catch { self.error = error.localizedDescription }
    }

    @MainActor private func load() async {
        loadRevision += 1
        let revision = loadRevision
        isLoading = true
        error = nil
        projectLoadError = nil
        defer {
            if revision == loadRevision {
                isLoading = false
            }
        }
        do { localChats = try ComposerDraftStore().readProjectDrafts(configuration, projectID: projectID) }
        catch { self.error = error.localizedDescription }
        await loadProjectSections(revision: revision)
    }

    @MainActor private func loadProjectSections(revision: Int) async {
        let client = GatewayClient(configuration: configuration)
        let id = projectID
        await withTaskGroup(of: ProjectLoadResult.self) { group in
            group.addTask { do { return try await .project(client.fetchProject(id: id)) } catch { return .projectFailed(error.localizedDescription) } }
            group.addTask { do { return try await .sessions(client.fetchProjectSessions(id: id)) } catch { return .failed(error.localizedDescription) } }
            group.addTask { do { return try await .tasks(client.fetchTasks(projectID: id).items) } catch { return .failed(error.localizedDescription) } }
            group.addTask { do { return try await .notes(client.fetchNotes(projectID: id).items) } catch { return .failed(error.localizedDescription) } }
            group.addTask { do { return try await .automations(client.fetchAutomations(projectID: id).visibleUserAutomations) } catch { return .failed(error.localizedDescription) } }
            group.addTask { await .agents((try? client.fetchAgents().agents) ?? []) }
            for await result in group {
                guard !Task.isCancelled, revision == loadRevision else { group.cancelAll(); return }
                apply(result)
            }
        }
    }

    private func apply(_ result: ProjectLoadResult) {
        switch result {
        case let .project(record): project = record
        case let .projectFailed(message):
            projectLoadError = message
            if project != nil {
                error = message
            }
        case let .sessions(rows):
            sessions = rows
            reconcileLocalDrafts(with: rows)
        case let .tasks(rows): tasks = rows
        case let .notes(rows): notes = rows
        case let .automations(rows): automations = rows
        case let .agents(rows): agents = rows
        case let .failed(message): error = error ?? message
        }
    }

    private func reconcileLocalDrafts(with rows: [ConversationSummary]) {
        let materialized = Set(rows.map(\.id))
        let unsent = localChats.filter { !materialized.contains($0.id) }
        guard unsent.count != localChats.count else { return }
        do {
            try ComposerDraftStore().saveProjectDrafts(unsent, configuration, projectID: projectID)
            localChats = unsent
        } catch { self.error = error.localizedDescription }
    }
}
