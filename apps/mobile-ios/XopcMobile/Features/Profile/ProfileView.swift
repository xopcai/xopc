// swiftlint:disable file_length
import SwiftUI

struct AssistantSettingsRow: View {
    let configuration: GatewayConfiguration
    var assistant: AssistantRecord?
    let busy: Bool
    let error: String?
    let onOpenAssistant: () -> Void
    let onSaved: (AssistantRecord) -> Void
    @State private var editing = false

    var body: some View {
        Button {
            if assistant?.isReady == true {
                editing = true
            } else {
                onOpenAssistant()
            }
        } label: {
            HStack(spacing: 12) {
                AssistantAvatar(configuration: configuration, agent: assistant, size: 40, active: false)
                VStack(alignment: .leading, spacing: 3) {
                    if let assistant, assistant.isReady {
                        Text(assistant.displayName).foregroundStyle(.primary)
                    } else {
                        Text("创建我的助手").foregroundStyle(.primary)
                    }
                    if let error {
                        Text(error).mobileTextStyle(.caption).foregroundStyle(.red)
                    }
                }
                Spacer()
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
            }.frame(minHeight: 44)
        }
        .buttonStyle(.plain)
        .disabled(busy)
        .accessibilityIdentifier(assistant?.isReady == true ? "profile-assistant-configure" : "profile-assistant-open")
        .sheet(isPresented: $editing) {
            if let assistant {
                let conversation = ConversationSummary(key: assistant.conversationId, agentId: assistant.agentId,
                                                       name: assistant.displayName, status: "active", updatedAt: "",
                                                       messageCount: 1, projectId: nil, transcriptId: nil)
                AssistantProfileView(configuration: configuration, record: assistant,
                                     conversation: ConversationSelection(summary: conversation), onSaved: onSaved)
                    .mobileSheetPreset(.large)
            }
        }
    }
}

struct UserUnderstandingView: View {
    let configuration: GatewayConfiguration
    @Environment(\.mobileTheme) private var theme
    @AppStorage("navigation.memory-v2") private var savedSection = 0
    private var section: Int {
        (0 ... 2).contains(savedSection) ? savedSection : 0
    }

    @State private var tree: MemoryTreeResponse?
    @State private var profileDoc: MemoryParsedDoc?
    @State private var revisions: [MemoryRevision] = []
    @State private var settings: MobileUserSettings?
    @State private var loading = true
    @State private var loadError = false

    // Quick correction ("AI 眼中的你" 一句话修正)
    @State private var quickInput = ""
    @State private var quickBusy = false
    @State private var toastText: String?
    @State private var toastRevertId: String?

    // Global Search
    @State private var searchOpen = false
    @State private var searchQuery = ""
    @State private var searchHits: [MemorySearchHit] = []
    @State private var searching = false
    @FocusState private var searchFocused: Bool

    // Sheets
    @State private var createKind: String?
    @State private var editingEntry: MemoryParsedEntry?
    @State private var addingSection: String?
    @State private var rawEditorOpen = false
    @State private var consolidating = false
    @State private var savingSettings = false
    @State private var expandedRevisionIDs: Set<String> = []
    @State private var revertingID: String?

    var body: some View {
        TabView(selection: Binding(get: { section }, set: { selectSection($0) })) {
            ForEach(0 ... 2, id: \.self) { page in
                memoryPage(page).tag(page)
            }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        .background(theme.canvas.ignoresSafeArea())
        .accessibilityIdentifier("about-you-pager")
        .mobilePageTitle(Text("记忆")) {
            MobilePageTitleMenu(options: [
                SegmentOption(id: 0, title: "关于你", accessibilityID: "about-you-tab-overview"),
                SegmentOption(id: 1, title: "动态", accessibilityID: "about-you-tab-timeline"),
                SegmentOption(id: 2, title: "设置", accessibilityID: "about-you-tab-settings")
            ], selected: section, identifier: "about-you-menu", onSelect: selectSection)
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                PageSearchButton("搜索全部记忆", isOpen: $searchOpen, query: $searchQuery,
                                 accessibilityID: "about-you-search-toggle")
            }
            .mobileTransparentToolbarItem()
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            if searchOpen {
                PageSearchField("搜索全部记忆本", text: $searchQuery, focused: $searchFocused,
                                accessibilityID: "about-you-search")
                    .padding(.horizontal, 20).padding(.bottom, 8)
            }
        }
        .task(id: configuration) { await refreshAll() }
        .task(id: searchQuery) {
            let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else {
                searchHits = []
                return
            }
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            await performSearch(trimmed)
        }
        .sheet(isPresented: Binding(get: { createKind != nil }, set: {
            if !$0 {
                createKind = nil
            }
        })) {
            if let kind = createKind {
                MemoryCreateDocSheet(configuration: configuration, kind: kind) {
                    await refreshAll()
                }
                .mobileSheetPreset(.medium)
            }
        }
        .sheet(item: $editingEntry) { entry in
            MemoryEntryEditSheet(configuration: configuration, docId: "profile", entry: entry) {
                await refreshAll()
            }
            .mobileSheetPreset(.medium)
        }
        .sheet(isPresented: Binding(get: { addingSection != nil }, set: {
            if !$0 {
                addingSection = nil
            }
        })) {
            if let sec = addingSection {
                MemoryEntryAddSheet(configuration: configuration, docId: "profile", sectionTitle: sec, allowHardRule: true) {
                    await refreshAll()
                }
                .mobileSheetPreset(.medium)
            }
        }
        .sheet(isPresented: $rawEditorOpen) {
            if let profileDoc {
                MemoryRawMarkdownSheet(configuration: configuration, doc: profileDoc) {
                    await refreshAll()
                }
                .mobileSheetPreset(.large)
            }
        }
    }

    private func memoryPage(_ page: Int) -> some View {
        List {
            if searchOpen, !searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                searchResultsSection
            } else {
                if let toastText {
                    Section {
                        HStack(spacing: 10) {
                            Text(toastText).font(.subheadline)
                            Spacer()
                            if let revId = toastRevertId {
                                Button("撤销") { Task { await revert(revId) } }
                                    .font(.subheadline.weight(.medium))
                            }
                        }
                    }
                }
                if page == 0 {
                    aboutYouPage
                } else if page == 1 {
                    timelinePage
                } else {
                    settingsPage
                }
                if loadError {
                    Section {
                        Text("内容暂时无法读取，请下拉重试").foregroundStyle(.secondary)
                        Button("重试") { Task { await refreshAll() } }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .listSectionSpacing(12)
        .refreshable { await refreshAll() }
    }
}

private extension UserUnderstandingView {
    private func selectSection(_ value: Int) {
        savedSection = value
        if value == 1 {
            Task { await loadRevisions() }
        } else if value == 2 {
            Task { await loadSettings() }
        }
    }

    private func refreshAll() async {
        loading = true
        defer { loading = false }
        let client = GatewayClient(configuration: configuration)
        do {
            async let treeReq = client.fetchMemoryTree()
            async let profileReq = client.fetchMemoryDoc(docId: "profile")
            async let revReq = client.fetchMemoryRevisions(limit: 40)
            async let settingsReq = client.fetchMemorySettings()
            let (fetchedTree, fetchedProfile, fetchedRevs, fetchedSettings) = try await (treeReq, profileReq, revReq, settingsReq)
            tree = fetchedTree
            profileDoc = fetchedProfile
            revisions = fetchedRevs
            settings = fetchedSettings
            loadError = false
        } catch is CancellationError {
        } catch {
            loadError = true
        }
    }

    private func loadRevisions() async {
        do {
            revisions = try await GatewayClient(configuration: configuration).fetchMemoryRevisions(limit: 40)
        } catch {}
    }

    private func loadSettings() async {
        do {
            settings = try await GatewayClient(configuration: configuration).fetchMemorySettings()
        } catch {}
    }

    private func performSearch(_ query: String) async {
        searching = true
        defer { searching = false }
        do {
            searchHits = try await GatewayClient(configuration: configuration).searchMemory(query: query)
        } catch {}
    }

    private func submitQuickCorrect() async {
        let trimmed = quickInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !quickBusy else { return }
        quickBusy = true
        defer { quickBusy = false }
        do {
            let res = try await GatewayClient(configuration: configuration).quickCorrectMemory(instruction: trimmed)
            quickInput = ""
            profileDoc = res.doc
            toastText = "已更新画像（\(res.receipts.count) 项变更）"
            toastRevertId = res.receipts.first?.revisionId
            await refreshAll()
        } catch {
            toastText = "修正失败，请重试"
            toastRevertId = nil
        }
    }

    private func removeEntry(docId: String, entry: MemoryParsedEntry) async {
        do {
            let res = try await GatewayClient(configuration: configuration)
                .patchMemoryDoc(docId: docId, patch: MemoryPatchRequest(action: "remove", entryKey: entry.entryKey))
            toastText = "已遗忘该条记忆"
            toastRevertId = res.receipt.revisionId
            await refreshAll()
        } catch {}
    }

    private func togglePin(docId: String, entry: MemoryParsedEntry) async {
        do {
            _ = try await GatewayClient(configuration: configuration)
                .patchMemoryDoc(docId: docId, patch: MemoryPatchRequest(action: "toggle_pin", entryKey: entry.entryKey))
            await refreshAll()
        } catch {}
    }

    private func revert(_ revisionId: String) async {
        guard revertingID == nil else { return }
        revertingID = revisionId
        defer { revertingID = nil }
        do {
            try await GatewayClient(configuration: configuration).revertMemoryRevision(revisionId: revisionId)
            toastText = "已还原到先前版本"
            toastRevertId = nil
            await refreshAll()
        } catch {}
    }

    private func runConsolidate() async {
        guard !consolidating else { return }
        consolidating = true
        defer { consolidating = false }
        do {
            let res = try await GatewayClient(configuration: configuration).consolidateMemory()
            toastText = res.summary
            toastRevertId = nil
            await refreshAll()
        } catch {}
    }

    private func updateSettings(memoryEnabled: Bool? = nil, showMemoryReferences: Bool? = nil, sensitiveWritePolicy: String? = nil) async {
        savingSettings = true
        defer { savingSettings = false }
        do {
            try await GatewayClient(configuration: configuration).updateMemorySettings(
                memoryEnabled: memoryEnabled,
                showMemoryReferences: showMemoryReferences,
                sensitiveWritePolicy: sensitiveWritePolicy
            )
            settings = try await GatewayClient(configuration: configuration).fetchMemorySettings()
        } catch {}
    }
}

private extension UserUnderstandingView {
    private var searchResultsSection: some View {
        Section(searching ? "正在检索…" : "匹配结果（\(searchHits.count)）") {
            if searching {
                ProgressView()
            } else if searchHits.isEmpty {
                Text("未找到相关记忆").foregroundStyle(.secondary)
            } else {
                ForEach(searchHits) { hit in
                    NavigationLink {
                        MemoryDocumentDetailView(configuration: configuration, docId: hit.docId, initialTitle: hit.docTitle)
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(hit.docTitle) · \(hit.sectionTitle)")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(.secondary)
                            Text(hit.cleanText)
                                .font(.body)
                                .lineLimit(3)
                        }
                        .padding(.vertical, 2)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var aboutYouPage: some View {
        if loading, profileDoc == nil {
            MemorySkeletonRows()
        } else if let profileDoc {
            Section {
                VStack(alignment: .leading, spacing: 10) {
                    Label("AI 眼中的你", systemImage: "sparkles")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(theme.action)
                    Text(profileDoc.narrativeSummary ?? "还没有足够的了解，可以在下方直接用一句话介绍自己或修正偏好。")
                        .font(.body)
                        .lineSpacing(4)
                    Divider()
                    HStack(spacing: 8) {
                        TextField("一句话修正，如“叫我 Alex，回答先给结论”", text: $quickInput)
                            .textFieldStyle(.plain)
                            .font(.subheadline)
                            .submitLabel(.send)
                            .onSubmit { Task { await submitQuickCorrect() } }
                        Button {
                            Task { await submitQuickCorrect() }
                        } label: {
                            if quickBusy {
                                ProgressView().controlSize(.small)
                            } else {
                                Text("修正").font(.subheadline.weight(.medium))
                            }
                        }
                        .disabled(quickBusy || quickInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
                .padding(.vertical, 4)
            }

            let visibleSections = profileDoc.sections.filter { $0.title != "AI 眼中的你" }
            ForEach(visibleSections) { sec in
                Section {
                    if sec.entries.isEmpty {
                        Text("暂无条目").font(.subheadline).foregroundStyle(.secondary)
                    } else {
                        ForEach(sec.entries) { entry in
                            MemoryEntryCardRow(entry: entry) {
                                editingEntry = entry
                            }
                            .swipeActions(edge: .trailing) {
                                Button("遗忘", role: .destructive) {
                                    Task { await removeEntry(docId: "profile", entry: entry) }
                                }
                                Button(entry.pinned ? "取消置顶" : "置顶") {
                                    Task { await togglePin(docId: "profile", entry: entry) }
                                }
                                .tint(.blue)
                            }
                        }
                    }
                    Button {
                        addingSection = sec.title
                    } label: {
                        Label("添加到「\(sec.title)」", systemImage: "plus")
                            .font(.subheadline)
                    }
                } header: {
                    Text(sec.title)
                }
            }

            if let tree {
                notebooksSection(tree)
            }

            Section {
                Button {
                    rawEditorOpen = true
                } label: {
                    Label("查看 / 编辑 Markdown 原文", systemImage: "doc.plaintext")
                }
            }
        }
    }

    private struct MemoryNotebook {
        let document: MemoryDocMeta
        let icon: String
        let badge: String
    }

    @ViewBuilder
    private func notebooksSection(_ tree: MemoryTreeResponse) -> some View {
        let allDocs = tree.projects.map { MemoryNotebook(document: $0, icon: "folder", badge: "项目") }
            + tree.topics.map { MemoryNotebook(document: $0, icon: "tag", badge: "主题") }
            + tree.agents.map { MemoryNotebook(document: $0, icon: "cpu", badge: "助手") }
            + tree.journals.prefix(3).map { MemoryNotebook(document: $0, icon: "calendar", badge: "日志") }

        Section {
            if allDocs.isEmpty {
                Text("还没有项目或主题记忆本").font(.subheadline).foregroundStyle(.secondary)
            } else {
                ForEach(allDocs, id: \.document.docId) { notebook in
                    notebookRow(notebook)
                }
            }
            HStack {
                Button { createKind = "project" } label: {
                    Label("新建项目记忆", systemImage: "folder.badge.plus").font(.subheadline)
                }
                Spacer()
                Button { createKind = "topic" } label: {
                    Label("新建主题", systemImage: "plus").font(.subheadline)
                }
            }
            .buttonStyle(.borderless)
        } header: {
            Text("我的记忆本")
        }
    }

    private func notebookRow(_ notebook: MemoryNotebook) -> some View {
        let doc = notebook.document
        return NavigationLink {
            MemoryDocumentDetailView(configuration: configuration, docId: doc.docId, initialTitle: doc.title)
        } label: {
            HStack(spacing: 12) {
                Image(systemName: notebook.icon)
                    .foregroundStyle(theme.action)
                    .frame(width: 22)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(doc.title).font(.body.weight(.medium))
                        Text(notebook.badge)
                            .font(.caption2)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.secondary.opacity(0.12), in: Capsule())
                            .foregroundStyle(.secondary)
                    }
                    if !doc.summary.isEmpty {
                        Text(doc.summary).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                Spacer()
                Text("\(doc.entryCount)").font(.caption).foregroundStyle(.secondary)
            }
            .padding(.vertical, 2)
        }
    }

    @ViewBuilder
    private var timelinePage: some View {
        if let summary = tree?.lastDreamingSummary, !summary.isEmpty {
            Section("最近整理") {
                Text(summary).font(.subheadline).foregroundStyle(.secondary)
            }
        }
        if revisions.isEmpty {
            Section {
                ContentUnavailableView("暂无记忆变更动态", systemImage: "clock")
            }
        } else {
            Section("变更记录") {
                ForEach(revisions) { rev in
                    let expanded = expandedRevisionIDs.contains(rev.revisionId)
                    VStack(alignment: .leading, spacing: 8) {
                        Button {
                            if expanded {
                                expandedRevisionIDs.remove(rev.revisionId)
                            } else {
                                expandedRevisionIDs.insert(rev.revisionId)
                            }
                        } label: {
                            HStack(alignment: .top, spacing: 8) {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(rev.summary).font(.subheadline.weight(.medium)).foregroundStyle(.primary)
                                    Text("\(rev.docTitle) · \(actorDisplayName(rev.actor))")
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Image(systemName: expanded ? "chevron.up" : "chevron.down")
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .buttonStyle(.plain)

                        if expanded {
                            MemoryDiffLinesView(diff: rev.diffUnified)
                            if rev.revertedAt == nil, rev.action != "revert" {
                                Button {
                                    Task { await revert(rev.revisionId) }
                                } label: {
                                    if revertingID == rev.revisionId {
                                        ProgressView().controlSize(.small)
                                    } else {
                                        Label("还原此更改", systemImage: "arrow.uturn.backward")
                                            .font(.caption.weight(.medium))
                                    }
                                }
                                .buttonStyle(.bordered)
                            }
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
        }
    }

    @ViewBuilder
    private var settingsPage: some View {
        Section("记忆开关") {
            Toggle("启用长期记忆", isOn: Binding(
                get: { settings?.memoryEnabled ?? true },
                set: { next in Task { await updateSettings(memoryEnabled: next) } }
            ))
            .disabled(savingSettings)

            Toggle("在回答底部显示参考记忆", isOn: Binding(
                get: { settings?.showMemoryReferences ?? true },
                set: { next in Task { await updateSettings(showMemoryReferences: next) } }
            ))
            .disabled(savingSettings)

            Picker("个人敏感信息", selection: Binding(
                get: { settings?.sensitiveWritePolicy ?? "confirm" },
                set: { next in Task { await updateSettings(sensitiveWritePolicy: next) } }
            )) {
                Text("写入前询问").tag("confirm")
                Text("永不自动保存").tag("deny")
                Text("允许保存").tag("allow")
            }
            .disabled(savingSettings)
        }

        Section("维护与整理") {
            Button {
                Task { await runConsolidate() }
            } label: {
                HStack {
                    Label("立即整理记忆", systemImage: "sparkles")
                    Spacer()
                    if consolidating {
                        ProgressView().controlSize(.small)
                    }
                }
            }
            .disabled(consolidating)

            if let tree {
                LabeledContent("记忆条目", value: "\(tree.totalEntries) 条")
                LabeledContent("本地目录", value: "~/.xopc/memory")
            }
        }
    }
}

private struct MemoryDocumentDetailView: View {
    let configuration: GatewayConfiguration
    let docId: String
    let initialTitle: String

    @Environment(\.dismiss) private var dismiss
    @State private var doc: MemoryParsedDoc?
    @State private var loading = true
    @State private var editingEntry: MemoryParsedEntry?
    @State private var addingSection: String?
    @State private var rawEditorOpen = false

    var body: some View {
        List {
            if loading, doc == nil {
                MemorySkeletonRows()
            } else if let doc {
                if !doc.frontmatter.summary.isEmpty {
                    Section {
                        Text(doc.frontmatter.summary).font(.subheadline).foregroundStyle(.secondary)
                    }
                }
                ForEach(doc.sections) { sec in
                    Section {
                        if sec.entries.isEmpty {
                            Text("暂无记录").font(.subheadline).foregroundStyle(.secondary)
                        } else {
                            ForEach(sec.entries) { entry in
                                MemoryEntryCardRow(entry: entry, onToggleCheck: entry.checked == nil ? nil : {
                                    Task { await toggleCheck(entry) }
                                }) {
                                    editingEntry = entry
                                }
                                .swipeActions(edge: .trailing) {
                                    Button("遗忘", role: .destructive) { Task { await removeEntry(entry) } }
                                    Button(entry.pinned ? "取消置顶" : "置顶") { Task { await togglePin(entry) } }.tint(.blue)
                                }
                            }
                        }
                        if sec.title != "历史变更" {
                            Button { addingSection = sec.title } label: {
                                Label("添加到「\(sec.title)」", systemImage: "plus").font(.subheadline)
                            }
                        }
                    } header: {
                        Text(sec.title)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(doc?.frontmatter.title ?? initialTitle)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button { rawEditorOpen = true } label: {
                        Label("查看 / 编辑 Markdown 原文", systemImage: "doc.plaintext")
                    }
                    if doc?.frontmatter.kind != "profile" {
                        Button(role: .destructive) {
                            Task { await deleteDoc() }
                        } label: {
                            Label("删除此记忆本", systemImage: "trash")
                        }
                    }
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
            }
        }
        .task(id: docId) { await reload() }
        .refreshable { await reload() }
        .sheet(item: $editingEntry) { entry in
            MemoryEntryEditSheet(configuration: configuration, docId: docId, entry: entry) { await reload() }
                .mobileSheetPreset(.medium)
        }
        .sheet(isPresented: Binding(get: { addingSection != nil }, set: {
            if !$0 {
                addingSection = nil
            }
        })) {
            if let sec = addingSection {
                MemoryEntryAddSheet(configuration: configuration, docId: docId, sectionTitle: sec, allowHardRule: false) { await reload() }
                    .mobileSheetPreset(.medium)
            }
        }
        .sheet(isPresented: $rawEditorOpen) {
            if let doc {
                MemoryRawMarkdownSheet(configuration: configuration, doc: doc) { await reload() }
                    .mobileSheetPreset(.large)
            }
        }
    }

    private func reload() async {
        loading = true
        defer { loading = false }
        do { doc = try await GatewayClient(configuration: configuration).fetchMemoryDoc(docId: docId) } catch {}
    }

    private func toggleCheck(_ entry: MemoryParsedEntry) async {
        do {
            let res = try await GatewayClient(configuration: configuration)
                .patchMemoryDoc(docId: docId, patch: MemoryPatchRequest(action: "toggle_check", entryKey: entry.entryKey))
            doc = res.doc
        } catch {}
    }

    private func togglePin(_ entry: MemoryParsedEntry) async {
        do {
            let res = try await GatewayClient(configuration: configuration)
                .patchMemoryDoc(docId: docId, patch: MemoryPatchRequest(action: "toggle_pin", entryKey: entry.entryKey))
            doc = res.doc
        } catch {}
    }

    private func removeEntry(_ entry: MemoryParsedEntry) async {
        do {
            let res = try await GatewayClient(configuration: configuration)
                .patchMemoryDoc(docId: docId, patch: MemoryPatchRequest(action: "remove", entryKey: entry.entryKey))
            doc = res.doc
        } catch {}
    }

    private func deleteDoc() async {
        do {
            try await GatewayClient(configuration: configuration).deleteMemoryDoc(docId: docId)
            dismiss()
        } catch {}
    }
}

private struct MemoryEntryCardRow: View {
    let entry: MemoryParsedEntry
    var onToggleCheck: (() -> Void)?
    let onTap: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            if let checked = entry.checked, let onToggleCheck {
                Button(action: onToggleCheck) {
                    Image(systemName: checked ? "checkmark.square.fill" : "square")
                        .foregroundStyle(checked ? Color.accentColor : Color.secondary)
                }
                .buttonStyle(.plain)
                .padding(.top, 2)
            }
            Button(action: onTap) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        if entry.pinned {
                            Text("置顶")
                                .font(.caption2.weight(.medium))
                                .padding(.horizontal, 6).padding(.vertical, 2)
                                .background(Color.accentColor.opacity(0.14), in: Capsule())
                                .foregroundStyle(Color.accentColor)
                        }
                        if entry.isHardRule {
                            Text("硬规则")
                                .font(.caption2.weight(.medium))
                                .padding(.horizontal, 6).padding(.vertical, 2)
                                .background(Color.orange.opacity(0.16), in: Capsule())
                                .foregroundStyle(.orange)
                        }
                    }
                    Text(entry.cleanText)
                        .font(.body)
                        .strikethrough(entry.checked == true)
                        .foregroundStyle(entry.checked == true ? .secondary : .primary)
                    HStack(spacing: 6) {
                        Text(originDisplayName(entry.origin))
                        if let date = entry.entryDate {
                            Text("· \(date)")
                        }
                    }
                    .font(.caption)
                    .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.plain)
        }
        .padding(.vertical, 2)
    }
}

private struct MemoryDiffLinesView: View {
    let diff: String

    var body: some View {
        let lines = diff.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
            .filter { !$0.hasPrefix("--- ") && !$0.hasPrefix("+++ ") && !$0.hasPrefix("@@ ") }
            .filter { $0.hasPrefix("+") || $0.hasPrefix("-") }
        VStack(alignment: .leading, spacing: 4) {
            if lines.isEmpty {
                Text("无显著文本变更").font(.caption).foregroundStyle(.secondary)
            } else {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    let added = line.hasPrefix("+")
                    Text(line)
                        .font(.caption.monospaced())
                        .foregroundStyle(added ? Color.green : Color.red)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background((added ? Color.green : Color.red).opacity(0.1), in: RoundedRectangle(cornerRadius: 6))
                }
            }
        }
    }
}

private struct MemoryEntryEditSheet: View {
    let configuration: GatewayConfiguration
    let docId: String
    let entry: MemoryParsedEntry
    let onSaved: () async -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var text: String
    @State private var saving = false

    init(configuration: GatewayConfiguration, docId: String, entry: MemoryParsedEntry, onSaved: @escaping () async -> Void) {
        self.configuration = configuration
        self.docId = docId
        self.entry = entry
        self.onSaved = onSaved
        _text = State(initialValue: entry.cleanText)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("修改内容") {
                    TextEditor(text: $text).frame(minHeight: 100)
                }
            }
            .navigationTitle("编辑记忆")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        Task {
                            saving = true
                            defer { saving = false }
                            _ = try? await GatewayClient(configuration: configuration).patchMemoryDoc(
                                docId: docId,
                                patch: MemoryPatchRequest(action: "replace", content: text.trimmingCharacters(in: .whitespacesAndNewlines), entryKey: entry.entryKey, recordHistory: true)
                            )
                            await onSaved()
                            dismiss()
                        }
                    }
                    .disabled(saving || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }
}

private struct MemoryEntryAddSheet: View {
    let configuration: GatewayConfiguration
    let docId: String
    let sectionTitle: String
    let allowHardRule: Bool
    let onSaved: () async -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var pinned = false
    @State private var isHardRule = false
    @State private var saving = false

    var body: some View {
        NavigationStack {
            Form {
                Section("添加到「\(sectionTitle)」") {
                    TextEditor(text: $text).frame(minHeight: 90)
                }
                Section {
                    Toggle("置顶（永不衰减）", isOn: $pinned)
                    if allowHardRule {
                        Toggle("标记为硬规则", isOn: $isHardRule)
                    }
                }
            }
            .navigationTitle("新增记忆")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        Task {
                            saving = true
                            defer { saving = false }
                            let isTodo = sectionTitle.contains("待办") || sectionTitle.contains("承诺")
                            _ = try? await GatewayClient(configuration: configuration).patchMemoryDoc(
                                docId: docId,
                                patch: MemoryPatchRequest(
                                    action: "add",
                                    section: sectionTitle,
                                    content: text.trimmingCharacters(in: .whitespacesAndNewlines),
                                    pinned: pinned,
                                    isHardRule: isHardRule,
                                    checked: isTodo ? false : nil
                                )
                            )
                            await onSaved()
                            dismiss()
                        }
                    }
                    .disabled(saving || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }
}

private struct MemoryCreateDocSheet: View {
    let configuration: GatewayConfiguration
    let kind: String
    let onCreated: () async -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var summary = ""
    @State private var saving = false

    var body: some View {
        NavigationStack {
            Form {
                Section(kind == "project" ? "项目名称" : "主题名称") {
                    TextField(kind == "project" ? "例如：xopc" : "例如：工程习惯", text: $title)
                }
                Section("一句话摘要（帮助助手自动路由）") {
                    TextField("例如：架构决策、发布规范与踩坑", text: $summary)
                }
            }
            .navigationTitle(kind == "project" ? "新建项目记忆" : "新建主题笔记")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("创建") {
                        Task {
                            saving = true
                            defer { saving = false }
                            _ = try? await GatewayClient(configuration: configuration).createMemoryDoc(
                                kind: kind,
                                title: title.trimmingCharacters(in: .whitespacesAndNewlines),
                                summary: summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : summary
                            )
                            await onCreated()
                            dismiss()
                        }
                    }
                    .disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }
}

private struct MemoryRawMarkdownSheet: View {
    let configuration: GatewayConfiguration
    let doc: MemoryParsedDoc
    let onSaved: () async -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var raw: String
    @State private var saving = false

    init(configuration: GatewayConfiguration, doc: MemoryParsedDoc, onSaved: @escaping () async -> Void) {
        self.configuration = configuration
        self.doc = doc
        self.onSaved = onSaved
        _raw = State(initialValue: doc.rawMarkdown)
    }

    var body: some View {
        NavigationStack {
            TextEditor(text: $raw)
                .font(.caption.monospaced())
                .padding(12)
                .navigationTitle(doc.relPath)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("保存") {
                            Task {
                                saving = true
                                defer { saving = false }
                                _ = try? await GatewayClient(configuration: configuration).saveMemoryDocRaw(docId: doc.docId, rawMarkdown: raw)
                                await onSaved()
                                dismiss()
                            }
                        }
                        .disabled(saving)
                    }
                }
        }
    }
}

private struct MemorySkeletonRows: View {
    var body: some View {
        Section {
            ForEach(0 ..< 3, id: \.self) { _ in
                RoundedRectangle(cornerRadius: 8)
                    .fill(Color.secondary.opacity(0.14))
                    .frame(height: 56)
            }
        }
    }
}

private func originDisplayName(_ origin: String) -> String {
    switch origin {
    case "explicit": "明确告知"
    case "learned": "对话习得"
    case "verified": "验证通过"
    case "manual": "手动编辑"
    case "migrated": "已迁移"
    default: origin
    }
}

private func actorDisplayName(_ actor: String) -> String {
    switch actor {
    case "user": "你的修改"
    case "agent_tool": "对话中记住"
    case "background_learn": "自动学习"
    case "dreaming": "记忆整理"
    case "external_edit": "外部编辑器"
    case "migration": "迁移"
    default: actor
    }
}

struct AboutView: View {
    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var theme
    private var version: String? {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
    }

    var body: some View {
        List {
            Section {
                VStack(spacing: 8) {
                    Image("LaunchLogo").resizable().scaledToFit().frame(width: 64, height: 64).accessibilityHidden(true)
                    Text("xopc").mobileTextStyle(.detailTitle)
                    if let version {
                        Text(version).mobileTextStyle(.secondary).foregroundStyle(.secondary)
                            .accessibilityIdentifier("settings-about-version")
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 18)
                .listRowBackground(Color.clear)
            }
            Section {
                aboutLink("官网", icon: "globe", path: "", id: "website")
                aboutLink("帮助与支持", icon: "questionmark.circle", path: "/support", id: "support")
                aboutLink("隐私政策", icon: "lock", path: "/privacy", id: "privacy")
                aboutLink("用户协议", icon: "doc.text", path: "/terms", id: "terms")
            }
        }
        .scrollContentBackground(.hidden)
        .background(theme.canvas.ignoresSafeArea())
        .listSectionSpacing(16)
        .mobilePageTitle(Text("关于 xopc"))
    }

    @ViewBuilder
    private func aboutLink(_ title: LocalizedStringKey, icon: String, path: String, id: String) -> some View {
        let language = locale.language.languageCode?.identifier == "zh" ? "zh" : "en"
        if let url = URL(string: "https://xopc.ai/\(language)\(path)") {
            Link(destination: url) {
                HStack {
                    Label(title, systemImage: icon).foregroundStyle(.primary)
                    Spacer()
                    Image(systemName: "arrow.up.right").font(.footnote).foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                }.frame(minHeight: 44)
            }
            .accessibilityIdentifier("settings-about-\(id)")
        }
    }
}
