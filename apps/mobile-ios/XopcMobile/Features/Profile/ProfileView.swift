// swiftlint:disable file_length
import SwiftUI

struct AssistantSettingsRow: View {
    @Environment(\.mobileTheme) private var mobileTheme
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
                    .mobileSheetPreset(.large, background: mobileTheme.canvas)
            }
        }
    }
}

private let defaultGoalsSectionTitle = "当前重点与目标"

private func isGoalsSectionTitle(_ title: String) -> Bool {
    let lower = title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return lower.contains("目标") || lower.contains("重点") || lower.contains("goal") || lower.contains("focus")
}

private func isEmptyPortraitNarrative(_ narrative: String?) -> Bool {
    let trimmed = narrative?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return trimmed.isEmpty
        || trimmed.contains("还没有足够的了解")
        || trimmed.lowercased().hasPrefix("not enough context yet")
}

struct UserUnderstandingView: View {
    let configuration: GatewayConfiguration
    var initialDocId: String?
    var initialSection: Int?
    var focusGoals = false
    @Environment(\.mobileTheme) private var theme
    @AppStorage("navigation.memory-v2") private var savedSection = 0
    private var section: Int {
        (0 ... 2).contains(savedSection) ? savedSection : 0
    }

    @State private var tree: MemoryTreeResponse?
    @State private var profileDoc: MemoryParsedDoc?
    @State private var revisions: [MemoryRevision] = []
    @State private var revisionsLoaded = false
    @State private var revisionsError = false
    @State private var settings: MobileUserSettings?
    @State private var settingsLoading = false
    @State private var settingsError = false
    @State private var loading = true
    @State private var loadError = false

    // Quick correction ("AI 眼中的你" 一句话修正)
    @State private var quickInput = ""
    @State private var quickBusy = false
    @FocusState private var quickInputFocused: Bool
    @State private var toastText: String?
    @State private var toastRevertId: String?
    @State private var didScrollToGoals = false

    // Top-expanded global search
    @State private var searchOpen = false
    @State private var searchQuery = ""
    @State private var searchHits: [MemorySearchHit] = []
    @State private var searching = false
    @State private var searchError = false
    @FocusState private var searchFocused: Bool

    // Sheets
    @State private var createSheetOpen = false
    @State private var editingEntry: MemoryParsedEntry?
    @State private var addingSection: String?
    @State private var rawEditorOpen = false
    @State private var consolidating = false
    @State private var savingSettings = false
    @State private var expandedRevisionIDs: Set<String> = []
    @State private var revertingID: String?
    @State private var deepLinkedDocId: String?
    @State private var appliedInitialParams = false

    var body: some View {
        ZStack(alignment: .bottom) {
            TabView(selection: Binding(get: { section }, set: { selectSection($0) })) {
                ForEach(0 ... 2, id: \.self) { page in
                    memoryPage(page).tag(page)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .background(theme.canvas.ignoresSafeArea())
            .accessibilityIdentifier("about-you-pager")
            .safeAreaInset(edge: .top, spacing: 0) {
                if searchOpen {
                    topSearchBar
                }
            }

            if let toastText {
                MobileUndoBar(
                    message: toastText,
                    undoLabel: toastRevertId != nil ? "撤销" : "关闭"
                ) {
                    if let revId = toastRevertId {
                        Task { await revert(revId) }
                    } else {
                        self.toastText = nil
                        toastRevertId = nil
                    }
                }
                .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                .padding(.bottom, 14)
            }
        }
        .mobilePageTitle(Text("记忆")) {
            MobilePageTitleMenu(options: [
                SegmentOption(id: 0, title: "关于你", accessibilityID: "about-you-tab-overview"),
                SegmentOption(id: 1, title: "动态", accessibilityID: "about-you-tab-timeline"),
                SegmentOption(id: 2, title: "设置", accessibilityID: "about-you-tab-settings")
            ], selected: section, identifier: "about-you-menu", onSelect: selectSection)
        }
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if searchOpen {
                    MobileHeaderIconButton("关闭搜索", systemImage: "xmark") {
                        closeSearch()
                    }
                    .accessibilityIdentifier("about-you-search-toggle-close")
                } else {
                    MobileHeaderIconButton("搜索全部记忆本", systemImage: "magnifyingglass") {
                        searchOpen = true
                        searchFocused = true
                    }
                    .accessibilityIdentifier("about-you-search-toggle")
                }
                Menu {
                    if profileDoc != nil {
                        Button {
                            rawEditorOpen = true
                        } label: {
                            Label("查看 / 编辑原文", systemImage: "doc.plaintext")
                        }
                    }
                    Button {
                        Task { await runConsolidate() }
                    } label: {
                        Label("立即整理记忆", systemImage: "sparkles")
                    }
                    .disabled(consolidating)
                    Button {
                        selectSection(2)
                    } label: {
                        Label("记忆与隐私设置", systemImage: "slider.horizontal.3")
                    }
                } label: {
                    MobileHeaderIconLabel(systemImage: "ellipsis.circle")
                }
                .accessibilityIdentifier("about-you-more")
            }
        }
        .mobileSearchBack(searchOpen || !searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) {
            closeSearch()
        }
        .task(id: configuration) {
            if !appliedInitialParams {
                appliedInitialParams = true
                if let initialSection, (0 ... 2).contains(initialSection) {
                    savedSection = initialSection
                } else if focusGoals {
                    savedSection = 0
                }
                if let initialDocId, !initialDocId.isEmpty, initialDocId != "profile" {
                    deepLinkedDocId = initialDocId
                }
            }
            await refreshAll()
        }
        .task(id: configuration) {
            let client = GatewayClient(configuration: configuration)
            do {
                for try await event in client.gatewayUpdates() {
                    guard !Task.isCancelled else { break }
                    if event.name == "memory.changed", !rawEditorOpen {
                        await refreshAll(silent: true)
                    }
                }
            } catch {}
        }
        .navigationDestination(item: $deepLinkedDocId) { docId in
            MemoryDocumentDetailView(configuration: configuration, docId: docId, initialTitle: "记忆本")
        }
        .task(id: searchQuery) {
            let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else {
                searchHits = []
                searchError = false
                return
            }
            try? await Task.sleep(for: .milliseconds(220))
            guard !Task.isCancelled else { return }
            await performSearch(trimmed)
        }
        .task(id: toastText) {
            guard toastText != nil else { return }
            try? await Task.sleep(for: .seconds(4.5))
            guard !Task.isCancelled else { return }
            toastText = nil
            toastRevertId = nil
        }
        .sheet(isPresented: $createSheetOpen) {
            MemoryCreateDocSheet(configuration: configuration) { createdId in
                await refreshAll()
                if let createdId {
                    deepLinkedDocId = createdId
                }
            }
            .mobileSheetPreset(.compact)
        }
        .sheet(item: $editingEntry) { entry in
            MemoryEntryEditSheet(
                configuration: configuration,
                docId: "profile",
                docKind: "profile",
                entry: entry,
                onForget: {
                    await removeEntry(docId: "profile", entry: entry)
                }
            ) {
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
}

private extension UserUnderstandingView {
    private func closeSearch() {
        searchFocused = false
        searchOpen = false
        searchQuery = ""
    }

    private var topSearchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.subheadline)
                .foregroundStyle(theme.secondary)
            TextField("搜索全部记忆本…", text: $searchQuery)
                .textFieldStyle(.plain)
                .font(.subheadline)
                .focused($searchFocused)
                .submitLabel(.search)
                .accessibilityIdentifier("about-you-search")
            if !searchQuery.isEmpty {
                Button {
                    searchQuery = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.subheadline)
                        .foregroundStyle(theme.tertiary)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("about-you-search-clear")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(theme.panel, in: Capsule())
        .padding(.horizontal, MobileDesignTokens.pagePaddingX)
        .padding(.vertical, 6)
        .background(
            LinearGradient(
                colors: [theme.canvas, theme.canvas.opacity(0.92), theme.canvas.opacity(0)],
                startPoint: .top,
                endPoint: .bottom
            )
        )
    }

    private func memoryPage(_ page: Int) -> some View {
        ScrollViewReader { proxy in
            List {
                if searchOpen || !searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    searchResultsSection
                } else {
                    if page == 0 {
                        aboutYouPage
                    } else if page == 1 {
                        timelinePage
                    } else {
                        settingsPage
                    }
                    if page == 0, loadError {
                        Section {
                            MobileErrorView(message: "内容暂时无法读取，请下拉重试", retryLabel: "重试") {
                                Task { await refreshAll() }
                            }
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .listSectionSpacing(16)
            .refreshable { await refreshAll() }
            .onChange(of: profileDoc != nil) { _, ready in
                if ready, focusGoals, !didScrollToGoals, page == 0 {
                    didScrollToGoals = true
                    proxy.scrollTo("goals-section", anchor: .top)
                }
            }
        }
    }

    private func selectSection(_ value: Int) {
        savedSection = value
        if value == 1 {
            Task { await loadRevisions() }
        } else if value == 2 {
            Task { await loadSettings() }
        }
    }

    private func refreshAll(silent: Bool = false) async {
        if !silent {
            loading = true
            settingsLoading = settings == nil
        }
        defer {
            if !silent {
                loading = false
                settingsLoading = false
            }
        }
        let client = GatewayClient(configuration: configuration)
        async let revResult: Result<[MemoryRevision], Error> = {
            do { return try await .success(client.fetchMemoryRevisions(limit: 40)) }
            catch { return .failure(error) }
        }()
        async let settingsResult: Result<MobileUserSettings, Error> = {
            do { return try await .success(client.fetchMemorySettings()) }
            catch { return .failure(error) }
        }()

        do {
            async let treeReq = client.fetchMemoryTree()
            async let profileReq = client.fetchMemoryDoc(docId: "profile")
            let (fetchedTree, fetchedProfile) = try await (treeReq, profileReq)
            tree = fetchedTree
            profileDoc = fetchedProfile
            loadError = false
        } catch is CancellationError {
            return
        } catch {
            if !silent {
                loadError = true
            }
        }

        await applySecondaryRefresh(revisions: revResult, settings: settingsResult)
    }

    private func applySecondaryRefresh(
        revisions revResult: Result<[MemoryRevision], Error>,
        settings settingsResult: Result<MobileUserSettings, Error>
    ) {
        switch revResult {
        case let .success(fetchedRevs):
            revisions = fetchedRevs
            revisionsLoaded = true
            revisionsError = false
        case let .failure(error):
            if !(error is CancellationError) {
                revisionsError = true
            }
        }

        switch settingsResult {
        case let .success(fetchedSettings):
            settings = fetchedSettings
            settingsError = false
        case let .failure(error):
            if !(error is CancellationError) {
                settingsError = true
            }
        }
    }

    private func loadRevisions() async {
        do {
            revisions = try await GatewayClient(configuration: configuration).fetchMemoryRevisions(limit: 40)
            revisionsLoaded = true
            revisionsError = false
        } catch is CancellationError {
        } catch {
            revisionsError = true
        }
    }

    private func loadSettings() async {
        settingsLoading = settings == nil
        defer { settingsLoading = false }
        do {
            settings = try await GatewayClient(configuration: configuration).fetchMemorySettings()
            settingsError = false
        } catch is CancellationError {
        } catch {
            settingsError = true
        }
    }

    private func performSearch(_ query: String) async {
        searching = true
        searchError = false
        defer { searching = false }
        do {
            searchHits = try await GatewayClient(configuration: configuration).searchMemory(query: query)
        } catch is CancellationError {
        } catch {
            searchHits = []
            searchError = true
        }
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
            await refreshAll(silent: true)
        } catch is CancellationError {
        } catch {
            toastText = "修正失败，请重试"
            toastRevertId = nil
        }
    }

    private func removeEntry(docId: String, entry: MemoryParsedEntry) async {
        do {
            let res = try await GatewayClient(configuration: configuration)
                .patchMemoryDoc(docId: docId, patch: MemoryPatchRequest(action: "remove", entryKey: entry.entryKey))
            if docId == "profile" {
                profileDoc = res.doc
            }
            toastText = "已遗忘该条记忆"
            toastRevertId = res.receipt.revisionId
            await refreshAll(silent: true)
        } catch is CancellationError {
        } catch {
            toastText = "遗忘失败，请重试"
            toastRevertId = nil
        }
    }

    private func togglePin(docId: String, entry: MemoryParsedEntry) async {
        do {
            let res = try await GatewayClient(configuration: configuration)
                .patchMemoryDoc(docId: docId, patch: MemoryPatchRequest(action: "toggle_pin", entryKey: entry.entryKey))
            if docId == "profile" {
                profileDoc = res.doc
            }
            await refreshAll(silent: true)
        } catch is CancellationError {
        } catch {
            toastText = "操作失败，请重试"
            toastRevertId = nil
        }
    }

    private func toggleCheck(docId: String, entry: MemoryParsedEntry) async {
        do {
            let res = try await GatewayClient(configuration: configuration)
                .patchMemoryDoc(docId: docId, patch: MemoryPatchRequest(action: "toggle_check", entryKey: entry.entryKey))
            if docId == "profile" {
                profileDoc = res.doc
            }
        } catch is CancellationError {
        } catch {
            toastText = "操作失败，请重试"
            toastRevertId = nil
        }
    }

    private func revert(_ revisionId: String) async {
        guard revertingID == nil else { return }
        revertingID = revisionId
        defer { revertingID = nil }
        do {
            try await GatewayClient(configuration: configuration).revertMemoryRevision(revisionId: revisionId)
            toastText = "已还原到先前版本"
            toastRevertId = nil
            await refreshAll(silent: true)
        } catch is CancellationError {
        } catch {
            toastText = "还原失败，请重试"
            toastRevertId = nil
        }
    }

    private func runConsolidate() async {
        guard !consolidating else { return }
        consolidating = true
        defer { consolidating = false }
        do {
            let res = try await GatewayClient(configuration: configuration).consolidateMemory()
            toastText = res.summary
            toastRevertId = nil
            await refreshAll(silent: true)
        } catch is CancellationError {
        } catch {
            toastText = "整理记忆失败，请重试"
            toastRevertId = nil
        }
    }

    private func updateSettings(memoryEnabled: Bool? = nil, showMemoryReferences: Bool? = nil, sensitiveWritePolicy: String? = nil) async {
        let previous = settings
        if let current = settings {
            settings = MobileUserSettings(
                memoryEnabled: memoryEnabled ?? current.memoryEnabled,
                showMemoryReferences: showMemoryReferences ?? current.showMemoryReferences,
                sensitiveWritePolicy: sensitiveWritePolicy ?? current.sensitiveWritePolicy
            )
        }
        savingSettings = true
        defer { savingSettings = false }
        do {
            try await GatewayClient(configuration: configuration).updateMemorySettings(
                memoryEnabled: memoryEnabled,
                showMemoryReferences: showMemoryReferences,
                sensitiveWritePolicy: sensitiveWritePolicy
            )
            settings = try await GatewayClient(configuration: configuration).fetchMemorySettings()
        } catch is CancellationError {
            settings = previous
        } catch {
            settings = previous
            toastText = "保存设置失败，请重试"
            toastRevertId = nil
        }
    }
}

private extension UserUnderstandingView {
    private var searchResultsSection: some View {
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        return Section(trimmed.isEmpty ? "" : (searching ? "正在检索…" : "匹配结果（\(searchHits.count)）")) {
            if trimmed.isEmpty {
                Text("输入关键词，检索个人画像、目标与全部记忆本")
                    .font(.subheadline)
                    .foregroundStyle(theme.secondary)
            } else if searching {
                MemorySkeletonRows()
            } else if searchError {
                Text("搜索失败，请稍后重试").foregroundStyle(theme.secondary)
                Button("重试") {
                    Task { await performSearch(trimmed) }
                }
            } else if searchHits.isEmpty {
                Text("未找到相关记忆").foregroundStyle(theme.secondary)
            } else {
                ForEach(searchHits) { hit in
                    NavigationLink {
                        MemoryDocumentDetailView(configuration: configuration, docId: hit.docId, initialTitle: hit.docTitle)
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(hit.docTitle) · \(hit.sectionTitle)")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(theme.action)
                            Text(hit.cleanText)
                                .font(.subheadline)
                                .foregroundStyle(theme.foreground)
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
            let portraitEmpty = isEmptyPortraitNarrative(profileDoc.narrativeSummary)
            let canQuickSubmit = !quickBusy && !quickInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty

            // 1. Calm Hero Portrait Card + Recessed Borderless Quick Composer
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    HStack {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(theme.action)
                                .frame(width: 7, height: 7)
                            Text("AI 眼中的你")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(theme.action)
                        }
                        Spacer()
                        Text(portraitEmpty ? "尚未建立" : "已沉淀")
                            .font(.caption2)
                            .foregroundStyle(theme.tertiary)
                    }

                    Text(portraitEmpty
                        ? "助手会随日常对话记住你的习惯与关注点；你也可以在下方直接说一句，让它先认识你。"
                        : (profileDoc.narrativeSummary ?? ""))
                        .font(.subheadline)
                        .foregroundStyle(portraitEmpty ? theme.secondary : theme.foreground)
                        .lineSpacing(4)

                    HStack(spacing: 8) {
                        TextField("说说怎么称呼你，或偏好、当前目标…", text: $quickInput)
                            .textFieldStyle(.plain)
                            .font(.subheadline)
                            .focused($quickInputFocused)
                            .submitLabel(.send)
                            .onSubmit { Task { await submitQuickCorrect() } }
                        Button {
                            Task { await submitQuickCorrect() }
                        } label: {
                            Group {
                                if quickBusy {
                                    ProgressView().controlSize(.mini).tint(theme.onAction)
                                } else {
                                    Image(systemName: "arrow.up")
                                        .font(.caption.weight(.bold))
                                        .foregroundStyle(canQuickSubmit ? theme.onAction : theme.secondary)
                                }
                            }
                            .frame(width: 30, height: 30)
                            .background(canQuickSubmit ? theme.action : theme.active, in: Circle())
                        }
                        .buttonStyle(.plain)
                        .disabled(!canQuickSubmit)
                    }
                    .padding(.leading, 14)
                    .padding(.trailing, 5)
                    .padding(.vertical, 5)
                    .background(theme.input, in: Capsule())

                    if portraitEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                starterChip("+ 称呼与角色", prompt: "叫我 ")
                                starterChip("+ 回答风格", prompt: "回答先给结论，尽量简洁直接")
                                starterChip("+ 当前目标", prompt: "近期目标：")
                            }
                        }
                    }
                }
                .padding(.vertical, 4)
            }
            .listRowBackground(theme.panel)

            let visibleSections = profileDoc.sections.filter {
                $0.title != "AI 眼中的你" && $0.title.lowercased() != "about you" && $0.title != "历史变更"
            }
            let goalsSection = visibleSections.first { isGoalsSectionTitle($0.title) }
            let goalsTitle = goalsSection?.title ?? defaultGoalsSectionTitle
            let goalsEntries = goalsSection?.entries ?? []
            let profileSections = visibleSections.filter { $0.id != goalsSection?.id }

            // 2. Elevated Focus & Goals Section
            goalsFocusSection(title: goalsTitle, entries: goalsEntries)
                .id("goals-section")

            // 3. Unified Personal Profile Grouped Card (Collapses empty sections!)
            if !profileSections.isEmpty {
                unifiedProfileSection(profileSections)
            }

            // 4. Zero-Overflow 3-Column Memory Notebooks Section
            if let tree {
                notebooksSection(tree)
            }
        }
    }

    private func starterChip(_ label: LocalizedStringKey, prompt: String) -> some View {
        Button {
            quickInput = prompt
            quickInputFocused = true
        } label: {
            Text(label)
                .font(.caption.weight(.medium))
                .foregroundStyle(theme.secondary)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(theme.grouped, in: Capsule())
        }
        .buttonStyle(.plain)
    }

    private func goalsFocusSection(title: String, entries: [MemoryParsedEntry]) -> some View {
        let activeCount = entries.filter { $0.checked != true }.count
        return Section {
            if entries.isEmpty {
                goalsEmptyPrompt(title: title)
            } else {
                ForEach(entries) { entry in
                    MemoryEntryCardRow(
                        entry: entry,
                        showCheckbox: true,
                        onToggleCheck: {
                            Task { await toggleCheck(docId: "profile", entry: entry) }
                        }
                    ) {
                        editingEntry = entry
                    }
                    .swipeActions(edge: .trailing) {
                        Button("遗忘", role: .destructive) {
                            Task { await removeEntry(docId: "profile", entry: entry) }
                        }
                        Button(entry.pinned ? "取消置顶" : "置顶") {
                            Task { await togglePin(docId: "profile", entry: entry) }
                        }
                        .tint(theme.action)
                    }
                }
            }
        } header: {
            goalsSectionHeader(title: title, activeCount: activeCount, hasEntries: !entries.isEmpty)
        }
        .listRowBackground(theme.panel)
    }

    private func goalsEmptyPrompt(title: String) -> some View {
        Button {
            addingSection = title
        } label: {
            HStack(spacing: 10) {
                Image(systemName: "target")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(theme.warningForeground)
                    .frame(width: 30, height: 30)
                    .background(theme.warningFill, in: .rect(cornerRadius: theme.corner(9)))
                Text("写下近期最想推进的事，助手会持续留意进展")
                    .font(.subheadline)
                    .foregroundStyle(theme.secondary)
                    .lineLimit(1)
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(theme.tertiary)
            }
            .padding(.vertical, 2)
        }
        .buttonStyle(.plain)
    }

    private func goalsSectionHeader(title: String, activeCount: Int, hasEntries: Bool) -> some View {
        HStack {
            HStack(spacing: 6) {
                Text("当前目标")
                if hasEntries {
                    Text("\(activeCount) 进行中")
                        .font(.caption2)
                        .foregroundStyle(theme.tertiary)
                        .monospacedDigit()
                }
            }
            Spacer()
            Button {
                addingSection = title
            } label: {
                Image(systemName: "plus")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(theme.secondary)
                    .frame(width: 24, height: 24)
                    .background(theme.input, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("添加目标")
        }
        .textCase(nil)
    }

    private func unifiedProfileSection(_ sections: [MemoryParsedSection]) -> some View {
        Section {
            ForEach(sections) { sec in
                if sec.entries.isEmpty {
                    emptyProfileSectionRow(title: sec.title)
                } else {
                    profileSectionHeader(title: sec.title)
                    ForEach(sec.entries) { entry in
                        MemoryEntryCardRow(entry: entry, showOrigin: false) {
                            editingEntry = entry
                        }
                        .swipeActions(edge: .trailing) {
                            Button("遗忘", role: .destructive) {
                                Task { await removeEntry(docId: "profile", entry: entry) }
                            }
                            Button(entry.pinned ? "取消置顶" : "置顶") {
                                Task { await togglePin(docId: "profile", entry: entry) }
                            }
                            .tint(theme.action)
                        }
                    }
                }
            }
        } header: {
            Text("个人档案").textCase(nil)
        }
        .listRowBackground(theme.panel)
    }

    private func emptyProfileSectionRow(title: String) -> some View {
        let hint = if title.contains("身份") || title.contains("背景") {
            "如称呼、职业、常用设备"
        } else if title.contains("偏好") || title.contains("规则") {
            "如回答风格、硬性约束"
        } else {
            "点击添加"
        }
        return Button {
            addingSection = title
        } label: {
            HStack(spacing: 8) {
                Text(title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(theme.foreground)
                Spacer()
                Text(hint)
                    .font(.caption)
                    .foregroundStyle(theme.tertiary)
                    .lineLimit(1)
                Image(systemName: "plus")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(theme.tertiary)
            }
            .padding(.vertical, 2)
        }
        .buttonStyle(.plain)
    }

    private func profileSectionHeader(title: String) -> some View {
        HStack {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(theme.secondary)
            Spacer()
            Button {
                addingSection = title
            } label: {
                Image(systemName: "plus")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(theme.secondary)
                    .frame(width: 24, height: 24)
                    .background(theme.input, in: Circle())
            }
            .buttonStyle(.plain)
        }
    }

    private struct MemoryNotebook {
        let document: MemoryDocMeta
        let icon: String
        let badge: String
        let iconBg: Color
        let iconFg: Color
    }

    @ViewBuilder
    private func notebooksSection(_ tree: MemoryTreeResponse) -> some View {
        let allDocs = tree.projects.map {
            MemoryNotebook(document: $0, icon: "folder", badge: "项目", iconBg: theme.warningFill, iconFg: theme.warningForeground)
        } + tree.topics.map {
            MemoryNotebook(document: $0, icon: "tag", badge: "主题", iconBg: theme.accentSoft, iconFg: theme.action)
        } + tree.agents.map {
            MemoryNotebook(document: $0, icon: "cpu", badge: "助手", iconBg: theme.successSoft, iconFg: theme.success)
        } + tree.journals.prefix(3).map {
            MemoryNotebook(document: $0, icon: "calendar", badge: "日志", iconBg: theme.input, iconFg: theme.secondary)
        }

        Section {
            if allDocs.isEmpty {
                Text("还没有项目或主题记忆本")
                    .font(.subheadline)
                    .foregroundStyle(theme.secondary)
            } else {
                ForEach(allDocs, id: \.document.docId) { notebook in
                    notebookRow(notebook)
                }
            }
        } header: {
            HStack {
                HStack(spacing: 6) {
                    Text("记忆本")
                    if !allDocs.isEmpty {
                        Text("\(allDocs.count)")
                            .font(.caption2)
                            .foregroundStyle(theme.tertiary)
                            .monospacedDigit()
                    }
                }
                Spacer()
                Button {
                    createSheetOpen = true
                } label: {
                    HStack(spacing: 3) {
                        Image(systemName: "plus").font(.caption.weight(.semibold))
                        Text("新建").font(.caption.weight(.medium))
                    }
                    .foregroundStyle(theme.action)
                }
                .buttonStyle(.plain)
            }
            .textCase(nil)
        }
        .listRowBackground(theme.panel)
    }

    private func notebookRow(_ notebook: MemoryNotebook) -> some View {
        let doc = notebook.document
        let subtitle = doc.summary.isEmpty ? notebook.badge : "\(notebook.badge) · \(doc.summary)"
        return NavigationLink {
            MemoryDocumentDetailView(configuration: configuration, docId: doc.docId, initialTitle: doc.title)
        } label: {
            HStack(spacing: 12) {
                Image(systemName: notebook.icon)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(notebook.iconFg)
                    .frame(width: 34, height: 34)
                    .background(notebook.iconBg, in: .rect(cornerRadius: theme.corner(10)))
                VStack(alignment: .leading, spacing: 2) {
                    Text(doc.title)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(theme.foreground)
                        .lineLimit(1)
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(theme.secondary)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Text("\(doc.entryCount)")
                    .font(.caption)
                    .foregroundStyle(theme.tertiary)
                    .monospacedDigit()
            }
            .padding(.vertical, 2)
        }
    }

    @ViewBuilder
    private var timelinePage: some View {
        if let summary = tree?.lastDreamingSummary, !summary.isEmpty {
            Section {
                HStack(spacing: 10) {
                    Image(systemName: "sparkles")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(theme.action)
                        .frame(width: 28, height: 28)
                        .background(theme.accentSoft, in: .rect(cornerRadius: theme.corner(8)))
                    Text(summary)
                        .font(.caption)
                        .foregroundStyle(theme.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .listRowBackground(theme.panel)
        }
        if loading, !revisionsLoaded {
            MemorySkeletonRows()
        } else if loadError || revisionsError, revisions.isEmpty {
            Section {
                MobileErrorView(message: "暂时无法读取变更动态，请重试", retryLabel: "重试") {
                    Task { await loadRevisions() }
                }
            }
        } else if revisions.isEmpty {
            Section {
                ContentUnavailableView("暂无记忆变更动态", systemImage: "clock")
            }
        } else {
            Section {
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
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(rev.summary)
                                        .font(.subheadline.weight(.medium))
                                        .foregroundStyle(theme.foreground)
                                    HStack(spacing: 6) {
                                        Text(actorDisplayName(rev.actor))
                                            .font(.caption2.weight(.medium))
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 1)
                                            .background(theme.input, in: .rect(cornerRadius: theme.corner(5)))
                                            .foregroundStyle(theme.secondary)
                                        Text(rev.docTitle)
                                            .font(.caption)
                                            .foregroundStyle(theme.secondary)
                                            .lineLimit(1)
                                        if rev.revertedAt != nil {
                                            Text("已还原")
                                                .font(.caption2.weight(.medium))
                                                .padding(.horizontal, 6)
                                                .padding(.vertical, 1)
                                                .background(theme.warningFill, in: .rect(cornerRadius: theme.corner(5)))
                                                .foregroundStyle(theme.warningForeground)
                                        }
                                    }
                                }
                                Spacer()
                                Image(systemName: expanded ? "chevron.down" : "chevron.right")
                                    .font(.caption)
                                    .foregroundStyle(theme.tertiary)
                            }
                        }
                        .buttonStyle(.plain)

                        if expanded {
                            MemoryDiffLinesView(diff: rev.diffUnified)
                            if rev.revertedAt == nil, rev.action != "revert" {
                                HStack {
                                    Spacer()
                                    Button {
                                        Task { await revert(rev.revisionId) }
                                    } label: {
                                        if revertingID == rev.revisionId {
                                            ProgressView().controlSize(.small)
                                        } else {
                                            Text("还原此更改")
                                                .font(.caption.weight(.medium))
                                                .foregroundStyle(theme.action)
                                                .padding(.horizontal, 12)
                                                .padding(.vertical, 6)
                                                .background(theme.accentSoft, in: Capsule())
                                        }
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                    }
                    .padding(.vertical, 3)
                }
            } header: {
                Text("变更记录").textCase(nil)
            }
            .listRowBackground(theme.panel)
        }
    }

    @ViewBuilder
    private var settingsPage: some View {
        if settingsLoading, settings == nil {
            MemorySkeletonRows()
        } else if settingsError, settings == nil {
            Section {
                MobileErrorView(message: "暂时无法读取记忆设置，请重试", retryLabel: "重试") {
                    Task { await loadSettings() }
                }
            }
        } else {
            Section {
                Toggle("启用长期记忆", isOn: Binding(
                    get: { settings?.memoryEnabled ?? true },
                    set: { next in Task { await updateSettings(memoryEnabled: next) } }
                ))
                .disabled(savingSettings)

                Toggle("回答中显示参考记忆", isOn: Binding(
                    get: { settings?.showMemoryReferences ?? true },
                    set: { next in Task { await updateSettings(showMemoryReferences: next) } }
                ))
                .disabled(savingSettings)

                VStack(alignment: .leading, spacing: 10) {
                    Text("个人敏感信息写入")
                        .font(.subheadline.weight(.medium))
                    SegmentedTabs(
                        options: [
                            SegmentOption(id: "confirm", title: "写入前询问", accessibilityID: "memory-sensitive-confirm"),
                            SegmentOption(id: "deny", title: "永不自动", accessibilityID: "memory-sensitive-deny"),
                            SegmentOption(id: "allow", title: "允许保存", accessibilityID: "memory-sensitive-allow")
                        ],
                        selected: settings?.sensitiveWritePolicy ?? "confirm",
                        label: "个人敏感信息写入"
                    ) { next in
                        Task { await updateSettings(sensitiveWritePolicy: next) }
                    }
                    .disabled(savingSettings)
                }
                .padding(.vertical, 4)
            } header: {
                Text("记忆行为").textCase(nil)
            }
            .listRowBackground(theme.panel)
        }

        Section {
            Button {
                Task { await runConsolidate() }
            } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("立即整理记忆")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(theme.foreground)
                        Text(tree?.lastDreamingSummary?.isEmpty == false ? (tree?.lastDreamingSummary ?? "") : "自动去重、归并零散对话记录")
                            .font(.caption)
                            .foregroundStyle(theme.secondary)
                            .lineLimit(2)
                    }
                    Spacer()
                    if consolidating {
                        ProgressView().controlSize(.small)
                    } else {
                        Text("运行")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(theme.action)
                    }
                }
                .padding(.vertical, 2)
            }
            .disabled(consolidating)

            if profileDoc != nil {
                Button {
                    rawEditorOpen = true
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("查看 / 编辑个人画像原文")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(theme.foreground)
                            Text("直接以 Markdown 纯文本编辑 PROFILE.md")
                                .font(.caption)
                                .foregroundStyle(theme.secondary)
                        }
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(theme.tertiary)
                    }
                    .padding(.vertical, 2)
                }
            }
        } header: {
            Text("整理与原文").textCase(nil)
        } footer: {
            if let tree {
                let dir = tree.memoryDir.isEmpty ? "~/.xopc/memory" : tree.memoryDir
                Text("\(dir) · 共 \(tree.totalEntries) 条记忆 · 近期变更 \(tree.recentRevisionCount) 次")
                    .font(.caption)
                    .foregroundStyle(theme.tertiary)
            }
        }
        .listRowBackground(theme.panel)
    }
}

struct MemoryDocumentDetailView: View {
    let configuration: GatewayConfiguration
    let docId: String
    let initialTitle: String

    @Environment(\.dismiss) private var dismiss
    @Environment(\.mobileTheme) private var theme
    @State private var doc: MemoryParsedDoc?
    @State private var loading = true
    @State private var loadError = false
    @State private var actionNotice: String?
    @State private var confirmDelete = false
    @State private var editingEntry: MemoryParsedEntry?
    @State private var addingSection: String?
    @State private var rawEditorOpen = false

    var body: some View {
        ZStack(alignment: .bottom) {
            List {
                if loading, doc == nil {
                    MemorySkeletonRows()
                } else if loadError, doc == nil {
                    Section {
                        MobileErrorView(message: "暂时无法读取此记忆本", retryLabel: "重试") {
                            Task { await reload() }
                        }
                    }
                    .listRowBackground(theme.panel)
                } else if let doc {
                    if !doc.frontmatter.summary.isEmpty {
                        Section {
                            Text(doc.frontmatter.summary)
                                .font(.subheadline)
                                .foregroundStyle(theme.secondary)
                        }
                        .listRowBackground(theme.panel)
                    }
                    ForEach(doc.sections) { sec in
                        Section {
                            if sec.entries.isEmpty {
                                Text("暂无记录")
                                    .font(.subheadline)
                                    .foregroundStyle(theme.secondary)
                            } else {
                                ForEach(sec.entries) { entry in
                                    MemoryEntryCardRow(entry: entry, onToggleCheck: entry.checked == nil ? nil : {
                                        Task { await toggleCheck(entry) }
                                    }) {
                                        editingEntry = entry
                                    }
                                    .swipeActions(edge: .trailing) {
                                        Button("遗忘", role: .destructive) { Task { await removeEntry(entry) } }
                                        Button(entry.pinned ? "取消置顶" : "置顶") { Task { await togglePin(entry) } }.tint(theme.action)
                                    }
                                }
                            }
                        } header: {
                            HStack {
                                HStack(spacing: 6) {
                                    Text(sec.title)
                                    if !sec.entries.isEmpty {
                                        Text("\(sec.entries.count)")
                                            .font(.caption2)
                                            .foregroundStyle(theme.tertiary)
                                            .monospacedDigit()
                                    }
                                }
                                Spacer()
                                if sec.title != "历史变更" {
                                    Button { addingSection = sec.title } label: {
                                        Image(systemName: "plus")
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(theme.secondary)
                                            .frame(width: 24, height: 24)
                                            .background(theme.input, in: Circle())
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                            .textCase(nil)
                        }
                        .listRowBackground(theme.panel)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(theme.canvas.ignoresSafeArea())
            .listSectionSpacing(16)

            if let actionNotice {
                MobileUndoBar(message: actionNotice, undoLabel: "关闭") {
                    self.actionNotice = nil
                }
                .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                .padding(.bottom, 14)
            }
        }
        .navigationTitle(doc?.frontmatter.title ?? initialTitle)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button { rawEditorOpen = true } label: {
                        Label("查看 / 编辑原文", systemImage: "doc.plaintext")
                    }
                    if doc?.frontmatter.kind != "profile" {
                        Button(role: .destructive) {
                            confirmDelete = true
                        } label: {
                            Label("删除此记忆本", systemImage: "trash")
                        }
                    }
                } label: {
                    MobileHeaderIconLabel(systemImage: "ellipsis.circle")
                }
            }
        }
        .confirmationDialog("删除记忆本「\(doc?.frontmatter.title ?? initialTitle)」？", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("删除", role: .destructive) {
                Task { await deleteDoc() }
            }
        } message: {
            Text("删除后可在「动态」中一键还原。")
        }
        .task(id: docId) { await reload() }
        .task(id: actionNotice) {
            guard actionNotice != nil else { return }
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled else { return }
            actionNotice = nil
        }
        .refreshable { await reload() }
        .sheet(item: $editingEntry) { entry in
            MemoryEntryEditSheet(
                configuration: configuration,
                docId: docId,
                docKind: doc?.frontmatter.kind ?? "topic",
                entry: entry,
                onForget: { await removeEntry(entry) }
            ) { await reload() }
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
        do {
            doc = try await GatewayClient(configuration: configuration).fetchMemoryDoc(docId: docId)
            loadError = false
        } catch is CancellationError {
        } catch {
            loadError = true
        }
    }

    private func toggleCheck(_ entry: MemoryParsedEntry) async {
        do {
            let res = try await GatewayClient(configuration: configuration)
                .patchMemoryDoc(docId: docId, patch: MemoryPatchRequest(action: "toggle_check", entryKey: entry.entryKey))
            doc = res.doc
        } catch is CancellationError {
        } catch {
            actionNotice = "操作失败，请重试"
        }
    }

    private func togglePin(_ entry: MemoryParsedEntry) async {
        do {
            let res = try await GatewayClient(configuration: configuration)
                .patchMemoryDoc(docId: docId, patch: MemoryPatchRequest(action: "toggle_pin", entryKey: entry.entryKey))
            doc = res.doc
        } catch is CancellationError {
        } catch {
            actionNotice = "操作失败，请重试"
        }
    }

    private func removeEntry(_ entry: MemoryParsedEntry) async {
        do {
            let res = try await GatewayClient(configuration: configuration)
                .patchMemoryDoc(docId: docId, patch: MemoryPatchRequest(action: "remove", entryKey: entry.entryKey))
            doc = res.doc
            actionNotice = "已遗忘该条记忆"
        } catch is CancellationError {
        } catch {
            actionNotice = "遗忘失败，请重试"
        }
    }

    private func deleteDoc() async {
        do {
            try await GatewayClient(configuration: configuration).deleteMemoryDoc(docId: docId)
            dismiss()
        } catch is CancellationError {
        } catch {
            actionNotice = "删除失败，请重试"
        }
    }
}

private struct MemoryEntryCardRow: View {
    @Environment(\.mobileTheme) private var theme
    let entry: MemoryParsedEntry
    var showCheckbox = false
    var showOrigin = true
    var onToggleCheck: (() -> Void)?
    let onTap: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 11) {
            if showCheckbox || entry.checked != nil, let onToggleCheck {
                let checked = entry.checked == true
                Button(action: onToggleCheck) {
                    Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                        .font(.body)
                        .foregroundStyle(checked ? theme.success : theme.tertiary)
                }
                .buttonStyle(.plain)
                .padding(.top, 1)
            }
            Button(action: onTap) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(entry.cleanText)
                        .font(.subheadline)
                        .strikethrough(entry.checked == true)
                        .foregroundStyle(entry.checked == true ? theme.secondary : theme.foreground)
                    if entry.pinned || entry.isHardRule || showOrigin {
                        HStack(spacing: 6) {
                            if entry.pinned {
                                Text("置顶")
                                    .font(.caption2.weight(.medium))
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 1)
                                    .background(theme.accentSoft, in: .rect(cornerRadius: theme.corner(5)))
                                    .foregroundStyle(theme.action)
                            }
                            if entry.isHardRule {
                                Text("硬规则")
                                    .font(.caption2.weight(.medium))
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 1)
                                    .background(theme.warningFill, in: .rect(cornerRadius: theme.corner(5)))
                                    .foregroundStyle(theme.warningForeground)
                            }
                            if showOrigin {
                                let meta = [entry.entryDate, originDisplayName(entry.origin)].compactMap(\.self).joined(separator: " · ")
                                Text(meta)
                                    .font(.caption2)
                                    .foregroundStyle(theme.tertiary)
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.plain)
        }
        .padding(.vertical, 2)
    }
}

private struct MemoryDiffLinesView: View {
    @Environment(\.mobileTheme) private var theme
    let diff: String

    var body: some View {
        let lines = diff.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
            .filter { !$0.hasPrefix("--- ") && !$0.hasPrefix("+++ ") && !$0.hasPrefix("@@ ") }
            .filter { $0.hasPrefix("+") || $0.hasPrefix("-") }
        VStack(alignment: .leading, spacing: 4) {
            if lines.isEmpty {
                Text("无显著文本变更").font(.caption).foregroundStyle(theme.secondary)
            } else {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    let added = line.hasPrefix("+")
                    Text(line)
                        .font(.caption.monospaced())
                        .foregroundStyle(added ? theme.success : theme.danger)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(added ? theme.successSoft : theme.dangerSoft, in: .rect(cornerRadius: theme.corner(7)))
                }
            }
        }
    }
}

private struct MemoryEntryEditSheet: View {
    let configuration: GatewayConfiguration
    let docId: String
    let docKind: String
    let entry: MemoryParsedEntry
    var onForget: (() async -> Void)?
    let onSaved: () async -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var text: String
    @State private var pinned: Bool
    @State private var isHardRule: Bool
    @State private var saving = false
    @State private var errorMessage: String?

    init(
        configuration: GatewayConfiguration,
        docId: String,
        docKind: String,
        entry: MemoryParsedEntry,
        onForget: (() async -> Void)? = nil,
        onSaved: @escaping () async -> Void
    ) {
        self.configuration = configuration
        self.docId = docId
        self.docKind = docKind
        self.entry = entry
        self.onForget = onForget
        self.onSaved = onSaved
        _text = State(initialValue: entry.cleanText)
        _pinned = State(initialValue: entry.pinned)
        _isHardRule = State(initialValue: entry.isHardRule)
    }

    var body: some View {
        NavigationStack {
            Form {
                if let errorMessage {
                    Section {
                        Text(errorMessage).foregroundStyle(.red).font(.footnote)
                    }
                }
                Section("修改内容") {
                    TextEditor(text: $text).frame(minHeight: 100)
                }
                Section {
                    Toggle("置顶（长期记住）", isOn: $pinned)
                    if docKind == "profile" {
                        Toggle("标记为硬规则", isOn: $isHardRule)
                    }
                }
                if let onForget {
                    Section {
                        Button("遗忘该条记忆", role: .destructive) {
                            Task {
                                saving = true
                                defer { saving = false }
                                await onForget()
                                dismiss()
                            }
                        }
                        .disabled(saving)
                    }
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
                            errorMessage = nil
                            defer { saving = false }
                            do {
                                _ = try await GatewayClient(configuration: configuration).patchMemoryDoc(
                                    docId: docId,
                                    patch: MemoryPatchRequest(
                                        action: "replace",
                                        content: text.trimmingCharacters(in: .whitespacesAndNewlines),
                                        entryKey: entry.entryKey,
                                        pinned: pinned,
                                        isHardRule: docKind == "profile" ? isHardRule : nil,
                                        recordHistory: docKind == "project"
                                    )
                                )
                                await onSaved()
                                dismiss()
                            } catch is CancellationError {
                            } catch {
                                errorMessage = "保存失败，请重试"
                            }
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
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            Form {
                if let errorMessage {
                    Section {
                        Text(errorMessage).foregroundStyle(.red).font(.footnote)
                    }
                }
                Section("添加到「\(sectionTitle)」") {
                    TextEditor(text: $text).frame(minHeight: 90)
                }
                Section {
                    Toggle("置顶（长期记住）", isOn: $pinned)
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
                            errorMessage = nil
                            defer { saving = false }
                            let isCheckable = isGoalsSectionTitle(sectionTitle) || sectionTitle.contains("待办") || sectionTitle.contains("承诺")
                            do {
                                _ = try await GatewayClient(configuration: configuration).patchMemoryDoc(
                                    docId: docId,
                                    patch: MemoryPatchRequest(
                                        action: "add",
                                        section: sectionTitle,
                                        content: text.trimmingCharacters(in: .whitespacesAndNewlines),
                                        pinned: pinned,
                                        isHardRule: allowHardRule ? isHardRule : nil,
                                        checked: isCheckable ? false : nil
                                    )
                                )
                                await onSaved()
                                dismiss()
                            } catch is CancellationError {
                            } catch {
                                errorMessage = "保存失败，请重试"
                            }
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
    let onCreated: (String?) async -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.mobileTheme) private var theme
    @State private var selectedKind: String?
    @State private var title = ""
    @State private var summary = ""
    @State private var saving = false
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            if let kind = selectedKind {
                Form {
                    if let errorMessage {
                        Section {
                            Text(errorMessage).foregroundStyle(theme.danger).font(.footnote)
                        }
                    }
                    Section(kind == "project" ? "项目名称" : "主题名称") {
                        TextField(kind == "project" ? "例如：xopc" : "例如：工程习惯", text: $title)
                    }
                    Section("一句话摘要（可选）") {
                        TextField("例如：架构决策、发布规范与踩坑", text: $summary)
                    }
                }
                .navigationTitle(kind == "project" ? "新建项目记忆" : "新建主题笔记")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("返回") { selectedKind = nil } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("创建") {
                            Task {
                                saving = true
                                errorMessage = nil
                                defer { saving = false }
                                do {
                                    let created = try await GatewayClient(configuration: configuration).createMemoryDoc(
                                        kind: kind,
                                        title: title.trimmingCharacters(in: .whitespacesAndNewlines),
                                        summary: summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : summary
                                    )
                                    await onCreated(created.docId)
                                    dismiss()
                                } catch is CancellationError {
                                } catch {
                                    errorMessage = "创建失败，请重试"
                                }
                            }
                        }
                        .disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            } else {
                List {
                    Section {
                        createOptionRow(
                            CreateOption(
                                icon: "folder",
                                iconBg: theme.warningFill,
                                iconFg: theme.warningForeground,
                                title: "新建项目记忆",
                                subtitle: "沉淀具体项目的背景脉络、决策与待办"
                            )
                        ) { selectedKind = "project" }
                        createOptionRow(
                            CreateOption(
                                icon: "tag",
                                iconBg: theme.accentSoft,
                                iconFg: theme.action,
                                title: "新建主题笔记",
                                subtitle: "按领域整理长期知识、方法论或规范"
                            )
                        ) { selectedKind = "topic" }
                    }
                }
                .listStyle(.insetGrouped)
                .scrollContentBackground(.hidden)
                .background(theme.canvas)
                .navigationTitle("新建记忆本")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                }
            }
        }
    }

    private struct CreateOption {
        let icon: String
        let iconBg: Color
        let iconFg: Color
        let title: String
        let subtitle: String
    }

    private func createOptionRow(_ option: CreateOption, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: option.icon)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(option.iconFg)
                    .frame(width: 34, height: 34)
                    .background(option.iconBg, in: .rect(cornerRadius: theme.corner(10)))
                VStack(alignment: .leading, spacing: 2) {
                    Text(option.title).font(.subheadline.weight(.semibold)).foregroundStyle(theme.foreground)
                    Text(option.subtitle).font(.caption).foregroundStyle(theme.secondary)
                }
                Spacer()
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(theme.tertiary)
            }
            .padding(.vertical, 4)
        }
        .buttonStyle(.plain)
    }
}

private struct MemoryRawMarkdownSheet: View {
    let configuration: GatewayConfiguration
    let doc: MemoryParsedDoc
    let onSaved: () async -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var raw: String
    @State private var saving = false
    @State private var errorMessage: String?

    init(configuration: GatewayConfiguration, doc: MemoryParsedDoc, onSaved: @escaping () async -> Void) {
        self.configuration = configuration
        self.doc = doc
        self.onSaved = onSaved
        _raw = State(initialValue: doc.rawMarkdown)
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let errorMessage {
                    Text(errorMessage)
                        .font(.footnote)
                        .foregroundStyle(.red)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 8)
                }
                TextEditor(text: $raw)
                    .font(.caption.monospaced())
                    .padding(12)
            }
            .navigationTitle(doc.relPath)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        Task {
                            saving = true
                            errorMessage = nil
                            defer { saving = false }
                            do {
                                _ = try await GatewayClient(configuration: configuration).saveMemoryDocRaw(docId: doc.docId, rawMarkdown: raw)
                                await onSaved()
                                dismiss()
                            } catch is CancellationError {
                            } catch {
                                errorMessage = "保存失败，请重试"
                            }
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
            MobileListSkeleton(rows: 3)
        }
    }
}

private func originDisplayName(_ origin: String) -> String {
    switch origin {
    case "explicit": AppLocalization.resolve("明确告知")
    case "learned": AppLocalization.resolve("对话习得")
    case "verified": AppLocalization.resolve("验证通过")
    case "manual": AppLocalization.resolve("手动编辑")
    case "migrated": AppLocalization.resolve("已迁移")
    default: origin
    }
}

private func actorDisplayName(_ actor: String) -> String {
    switch actor {
    case "user": AppLocalization.resolve("你的修改")
    case "agent_tool": AppLocalization.resolve("对话中记住")
    case "background_learn": AppLocalization.resolve("自动学习")
    case "dreaming": AppLocalization.resolve("记忆整理")
    case "external_edit": AppLocalization.resolve("外部编辑器")
    case "migration": AppLocalization.resolve("迁移")
    default: actor
    }
}

struct MemoryDocSheetTarget: Identifiable {
    let docId: String
    let title: String
    var id: String {
        docId
    }
}

struct MemoryReceiptPillsView: View {
    let configuration: GatewayConfiguration
    let receipts: [MemoryReceipt]
    let onInspect: (MemoryReceipt) -> Void

    @Environment(\.mobileTheme) private var theme
    @State private var revertedIds: Set<String> = []
    @State private var revertingId: String?
    @State private var errorMessage: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let errorMessage {
                Text(errorMessage).font(.caption).foregroundStyle(.red)
            }
            ForEach(Array(receipts.enumerated()), id: \.offset) { _, receipt in
                receiptRow(receipt)
            }
        }
    }

    private func receiptRow(_ receipt: MemoryReceipt) -> some View {
        let revId = receipt.revisionId
        let isReverted = revId.map { revertedIds.contains($0) } ?? false
        let actionLabel: LocalizedStringKey = if isReverted {
            "已撤销"
        } else if receipt.status == "saved" {
            "已记住"
        } else if receipt.status == "removed" {
            "已遗忘"
        } else {
            "已更新记忆"
        }
        return HStack(spacing: 6) {
            Image(systemName: "sparkles").font(.caption2).foregroundStyle(theme.action)
            Text(actionLabel).font(.caption.weight(.medium))
            if !receipt.docTitle.isEmpty {
                Text(receipt.docTitle).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
            }
            Text(receipt.newContent ?? receipt.summary)
                .font(.caption).foregroundStyle(.secondary).lineLimit(1)
            Spacer(minLength: 4)
            if !receipt.docId.isEmpty {
                Button("查看") { onInspect(receipt) }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(theme.action)
            }
            if let revId, !isReverted {
                Button("撤销") { Task { await revert(revId) } }
                    .font(.caption)
                    .disabled(revertingId != nil)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(theme.panel, in: RoundedRectangle(cornerRadius: theme.corner(12)))
    }

    private func revert(_ revId: String) async {
        guard revertingId == nil else { return }
        revertingId = revId
        errorMessage = nil
        defer { revertingId = nil }
        do {
            try await GatewayClient(configuration: configuration).revertMemoryRevision(revisionId: revId)
            revertedIds.insert(revId)
        } catch is CancellationError {
        } catch {
            errorMessage = AppLocalization.resolve("还原失败，请重试")
        }
    }
}

struct MemoryReferencesSheet: View {
    let configuration: GatewayConfiguration
    let turnId: String

    @Environment(\.dismiss) private var dismiss
    @State private var loading = true
    @State private var loadError = false
    @State private var items: [TurnMemoryReference] = []
    @State private var hiddenIds: Set<String> = []
    @State private var markedIds: Set<String> = []
    @State private var busyId: String?
    @State private var actionError: String?

    var body: some View {
        let visible = items.filter { !hiddenIds.contains($0.id) }
        NavigationStack {
            List {
                if let actionError {
                    Section { Text(actionError).font(.footnote).foregroundStyle(.red) }
                }
                if loading {
                    MemorySkeletonRows()
                } else if loadError {
                    Section {
                        Text("暂时无法读取参考记忆").foregroundStyle(.secondary)
                        Button("重试") { Task { await load() } }
                    }
                } else if visible.isEmpty {
                    Section {
                        Text("这条回复没有参考长期记忆").foregroundStyle(.secondary)
                    }
                } else {
                    ForEach(visible) { item in
                        referenceRow(item)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("参考记忆")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("关闭") { dismiss() }
                }
            }
        }
        .task(id: turnId) { await load() }
    }

    private func referenceRow(_ item: TurnMemoryReference) -> some View {
        let isMarked = markedIds.contains(item.id)
        let isBusy = busyId == item.id
        return VStack(alignment: .leading, spacing: 6) {
            let header = [item.docTitle ?? item.sourceLabel, item.sectionTitle].compactMap(\.self).joined(separator: " · ")
            Text(header).font(.caption.weight(.medium)).foregroundStyle(.secondary)
            Text(item.content).font(.subheadline)
            HStack(spacing: 14) {
                if let docId = item.docId, !docId.isEmpty {
                    NavigationLink("查看记忆") {
                        MemoryDocumentDetailView(configuration: configuration, docId: docId, initialTitle: item.docTitle ?? "记忆本")
                    }
                    .font(.caption.weight(.medium))
                }
                if let docId = item.docId, let entryKey = item.entryKey, !docId.isEmpty, !entryKey.isEmpty {
                    Button(isMarked ? "已标记" : "不相关") {
                        Task { await markIrrelevant(item, docId: docId, entryKey: entryKey) }
                    }
                    .font(.caption)
                    .disabled(isBusy || isMarked)
                    .buttonStyle(.borderless)

                    Button("遗忘", role: .destructive) {
                        Task { await forgetItem(item, docId: docId, entryKey: entryKey) }
                    }
                    .font(.caption)
                    .disabled(isBusy)
                    .buttonStyle(.borderless)
                }
            }
            .padding(.top, 2)
        }
        .padding(.vertical, 4)
    }

    private func load() async {
        loading = true
        loadError = false
        defer { loading = false }
        do {
            items = try await GatewayClient(configuration: configuration).fetchTurnMemoryReferences(turnId: turnId)
        } catch is CancellationError {
        } catch {
            loadError = true
        }
    }

    private func markIrrelevant(_ item: TurnMemoryReference, docId: String, entryKey: String) async {
        busyId = item.id
        actionError = nil
        defer { busyId = nil }
        do {
            try await GatewayClient(configuration: configuration).submitMemoryFeedback(
                entryKey: entryKey,
                docId: docId,
                rating: "irrelevant"
            )
            markedIds.insert(item.id)
        } catch is CancellationError {
        } catch {
            actionError = AppLocalization.resolve("操作失败，请重试")
        }
    }

    private func forgetItem(_ item: TurnMemoryReference, docId: String, entryKey: String) async {
        busyId = item.id
        actionError = nil
        defer { busyId = nil }
        do {
            _ = try await GatewayClient(configuration: configuration).patchMemoryDoc(
                docId: docId,
                patch: MemoryPatchRequest(action: "remove", entryKey: entryKey)
            )
            hiddenIds.insert(item.id)
        } catch is CancellationError {
        } catch {
            actionError = AppLocalization.resolve("遗忘失败，请重试")
        }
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
