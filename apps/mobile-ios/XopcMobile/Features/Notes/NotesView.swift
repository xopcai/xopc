import SwiftUI

struct NotesView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let configuration: GatewayConfiguration
    let onOpenConversation: (String, String, String) -> Void
    var onOpenSidebar: (() -> Void)?
    var retapToken = 0
    var tabBarClearance: CGFloat = 0
    var searchDismissToken = 0
    var onSearchOpenChange: ((Bool) -> Void)?
    var onDetailPresentedChange: ((Bool) -> Void)?

    @State private var notes: [NoteSummary] = []
    @State private var search = ""
    @State private var searchOpen = false
    @State private var status = ""
    @State private var selectedTag: String?
    @State private var isLoading = true
    @State private var isLoadingMore = false
    @State private var nextOffset: Int?
    @State private var error: String?
    @State private var pushedDestination: NotesDestination?
    @State private var pendingDeleteNote: NoteSummary?
    @State private var notesLoadRevision = 0
    @State private var loadedQuery: NotesSearch?
}

extension NotesView {
    var body: some View {
        let baseNotes = loadedQuery == currentQuery ? notes : []
        let matchingNotes: [NoteSummary] = if let selectedTag {
            baseNotes.filter { note in
                note.tags?.contains(where: { $0.trimmingCharacters(in: .whitespacesAndNewlines) == selectedTag }) == true
            }
        } else {
            baseNotes
        }
        let activeFilter = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return VStack(spacing: 0) {
            if !searchOpen, !activeFilter.isEmpty {
                HStack {
                    ActiveSearchChip(query: activeFilter, chipID: "notes-active-search-chip", clearID: "notes-active-search-clear",
                                     onEdit: { MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { searchOpen = true } },
                                     onClear: { search = "" })
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, MobileDesignTokens.pagePaddingX).padding(.bottom, 8)
            }
            if !availableTags.isEmpty {
                NotesTagFilterStrip(tags: availableTags, selectedTag: $selectedTag)
            }
            ScrollViewReader { scroller in
                List {
                    Color.clear
                        .frame(height: 0)
                        .id("notes-list-top")
                        .accessibilityHidden(true)
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                    if matchingNotes.isEmpty, isLoading || loadedQuery != currentQuery && error == nil {
                        MobileListSkeleton(rows: 4)
                            .listRowInsets(EdgeInsets(top: 8, leading: 20, bottom: 8, trailing: 20))
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                    } else if matchingNotes.isEmpty, error == nil {
                        MobileEmptyState(
                            message: String(localized: emptyTitle),
                            systemImage: "note.text"
                        )
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                    }
                    ForEach(matchingNotes) { note in
                        Button {
                            collapseSearchKeepingFilter()
                            pushedDestination = .detail(note.id)
                        } label: {
                            NoteRow(note: note)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .swipeActions(edge: .leading, allowsFullSwipe: true) {
                            Button {
                                Task { await togglePin(note) }
                            } label: {
                                Label(note.pinned == true ? "取消置顶" : "置顶",
                                      systemImage: note.pinned == true ? "pin.slash.fill" : "pin.fill")
                            }
                            .tint(mobileTheme.action)
                        }
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            Button(role: .destructive) {
                                pendingDeleteNote = note
                            } label: {
                                Label("删除", systemImage: "trash")
                            }
                            Button {
                                Task { await toggleArchive(note) }
                            } label: {
                                Label(note.status == "archived" ? "移回收件箱" : "归档",
                                      systemImage: note.status == "archived" ? "tray.and.arrow.up" : "archivebox")
                            }
                            .tint(.orange)
                        }
                        .contextMenu {
                            Button {
                                Task { await togglePin(note) }
                            } label: {
                                Label(note.pinned == true ? "取消置顶" : "置顶",
                                      systemImage: note.pinned == true ? "pin.slash" : "pin")
                            }
                            Button {
                                Task { await toggleArchive(note) }
                            } label: {
                                Label(note.status == "archived" ? "移回收件箱" : "归档",
                                      systemImage: note.status == "archived" ? "tray.and.arrow.up" : "archivebox")
                            }
                            Button {
                                Task { await openConversation(for: note) }
                            } label: {
                                Label("继续对话", systemImage: "bubble.left")
                            }
                            Divider()
                            Button(role: .destructive) {
                                pendingDeleteNote = note
                            } label: {
                                Label("删除", systemImage: "trash")
                            }
                        }
                        .listRowInsets(EdgeInsets(top: 5, leading: 16, bottom: 5, trailing: 16))
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                        .accessibilityIdentifier("note-row-\(note.id)")
                    }
                    if loadedQuery == currentQuery, nextOffset != nil {
                        Button("加载更多") { Task { await loadMore() } }
                            .disabled(isLoading || isLoadingMore)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                            .accessibilityIdentifier("notes-load-more")
                    }
                }
                .listStyle(.plain)
                .environment(\.defaultMinListRowHeight, 0)
                .scrollContentBackground(.hidden)
                .contentMargins(.top, 0, for: .scrollContent)
                .refreshable { await load() }
                .onChange(of: retapToken) {
                    guard retapToken > 0 else { return }
                    MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                        scroller.scrollTo("notes-list-top", anchor: .top)
                    }
                }
            }
        }
        .background(mobileTheme.canvas)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            BottomActionSearchBar(
                title: "搜索笔记",
                expanded: $searchOpen,
                query: $search,
                hasTabBarBelow: onOpenSidebar != nil,
                tabBarClearance: tabBarClearance,
                searchButtonID: "notes-open-search",
                inputID: "notes-search-field",
                clearID: "notes-search-clear",
                closeButtonID: "notes-open-search-close",
                onSubmit: { Task { await load() } },
                onCollapse: collapseSearchKeepingFilter,
                onClose: closeSearchAndClear
            ) {
                NotesCaptureActions(onRecord: { collapseSearchKeepingFilter(); pushedDestination = .createRecording },
                                    onCreate: { collapseSearchKeepingFilter(); pushedDestination = .create })
            }
        }
        .onChange(of: searchOpen) { _, open in onSearchOpenChange?(open) }
        .onChange(of: searchDismissToken) { _, _ in searchOpen = false }
        .onChange(of: ComposerDraftStore.accountScope(configuration)) { _, _ in
            search = ""
            searchOpen = false
            selectedTag = nil
        }
        .onChange(of: pushedDestination) { _, destination in onDetailPresentedChange?(destination != nil) }
        .onDisappear {
            searchOpen = false
            onSearchOpenChange?(false)
            if pushedDestination == nil {
                onDetailPresentedChange?(false)
            }
        }
        .mobilePageTitle(Text(selectedStatusTitle)) {
            MobilePageTitleMenu(options: statusOptions, selected: status, identifier: "notes-page-menu") { status = $0 }
        }
        .mobileSearchBack(onOpenSidebar == nil && (searchOpen || !activeFilter.isEmpty)) {
            if searchOpen {
                closeSearchAndClear()
            } else {
                search = ""
            }
        }
        .toolbar {
            if let onOpenSidebar {
                ToolbarItem(placement: .topBarLeading) {
                    MobileHeaderIconButton("打开导航", systemImage: "line.3.horizontal", action: onOpenSidebar)
                        .accessibilityIdentifier("chat-header-sidebar")
                }
                .mobileTransparentToolbarItem()
            }
        }
        .navigationDestination(item: $pushedDestination) { destination in
            switch destination {
            case .create:
                NoteDetailView(
                    configuration: configuration,
                    noteID: nil,
                    onOpenConversation: onOpenConversation,
                    showsCloseButton: false,
                    startsEditing: true,
                    suggestedTags: availableTags
                )
            case .createRecording:
                NoteDetailView(
                    configuration: configuration,
                    noteID: nil,
                    onOpenConversation: onOpenConversation,
                    showsCloseButton: false,
                    startsEditing: false,
                    startsRecording: true,
                    suggestedTags: availableTags
                )
            case let .detail(id):
                NoteDetailView(
                    configuration: configuration,
                    noteID: id,
                    onOpenConversation: onOpenConversation,
                    showsCloseButton: false,
                    suggestedTags: availableTags
                )
            }
        }
        .onChange(of: pushedDestination) { oldValue, newValue in
            if oldValue != nil, newValue == nil {
                Task {
                    await load()
                }
            }
        }
        .confirmationDialog(
            "删除这条笔记？",
            isPresented: Binding(get: { pendingDeleteNote != nil }, set: {
                if !$0 {
                    pendingDeleteNote = nil
                }
            }),
            titleVisibility: .visible
        ) {
            Button("删除", role: .destructive) {
                if let target = pendingDeleteNote {
                    pendingDeleteNote = nil
                    Task { await deleteNote(target) }
                }
            }
            Button("取消", role: .cancel) { pendingDeleteNote = nil }
        } message: {
            Text("删除后将无法在移动端恢复。")
        }
        .task(id: currentQuery) {
            error = nil
            if !currentQuery.query.isEmpty {
                do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
            }
            await load()
        }
        .alert("无法读取笔记", isPresented: errorBinding) {
            Button("重试") { Task { await load() } }
            Button("取消", role: .cancel) {}
        } message: { Text(error ?? "未知错误") }
    }
}

private extension NotesView {
    var currentQuery: NotesSearch {
        NotesSearch(query: search.trimmingCharacters(in: .whitespacesAndNewlines), status: status, configuration: configuration)
    }

    var statusOptions: [SegmentOption<String>] {
        [
            SegmentOption(id: "", title: "全部", accessibilityID: "notes-status-all"),
            SegmentOption(id: "inbox", title: "收件箱", accessibilityID: "notes-status-inbox"),
            SegmentOption(id: "processed", title: "已处理", accessibilityID: "notes-status-processed"),
            SegmentOption(id: "archived", title: "已归档", accessibilityID: "notes-status-archived")
        ]
    }

    var selectedStatusTitle: LocalizedStringResource {
        statusOptions.first(where: { $0.id == status })?.title ?? "全部"
    }

    var availableTags: [String] {
        var counts: [String: Int] = [:]
        for note in notes {
            for raw in note.tags ?? [] {
                let tag = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                if !tag.isEmpty {
                    counts[tag, default: 0] += 1
                }
            }
        }
        return counts.keys.sorted { lhs, rhs in
            let lCount = counts[lhs, default: 0]
            let rCount = counts[rhs, default: 0]
            return lCount != rCount ? lCount > rCount : lhs.localizedStandardCompare(rhs) == .orderedAscending
        }
    }

    var emptyTitle: LocalizedStringResource {
        (currentQuery.query.isEmpty && selectedTag == nil) ? "暂无笔记" : "没有匹配的笔记"
    }

    var errorBinding: Binding<Bool> {
        Binding(get: { error != nil }, set: {
            if !$0 {
                error = nil
            }
        })
    }

    @MainActor
    func togglePin(_ note: NoteSummary) async {
        do {
            _ = try await GatewayClient(configuration: configuration)
                .updateNoteByID(note.id, pinned: note.pinned != true)
            await load()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    func toggleArchive(_ note: NoteSummary) async {
        do {
            let nextStatus = note.status == "archived" ? "inbox" : "archived"
            _ = try await GatewayClient(configuration: configuration)
                .updateNoteByID(note.id, status: nextStatus)
            await load()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    func deleteNote(_ note: NoteSummary) async {
        do {
            try await GatewayClient(configuration: configuration).deleteNoteByID(note.id)
            notes.removeAll { $0.id == note.id }
            clearSelectedTagIfMissing()
            await load()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    func openConversation(for note: NoteSummary) async {
        do {
            let id = try await GatewayClient(configuration: configuration).openNoteConversation(id: note.id)
            let locale = AppLocalization.selectedLocale
            let name = note.title ?? AppLocalization.string("笔记", locale: locale)
            let convTitle = String(format: AppLocalization.string("讨论：%@", locale: locale), locale: locale, name)
            onOpenConversation(id, convTitle, "main")
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    func load() async {
        notesLoadRevision += 1
        let revision = notesLoadRevision
        let request = currentQuery
        let scope = ComposerDraftStore.accountScope(configuration)
        let requestedAt = Date.now
        let unfiltered = request.query.isEmpty && request.status.isEmpty
        if unfiltered, notes.isEmpty || loadedQuery != request,
           let cached: [NoteSummary] = MobileListCache.shared.read(.notes, scope: scope)
        {
            loadedQuery = request
            notes = cached
            clearSelectedTagIfMissing()
            nextOffset = nil
        }
        isLoading = true
        defer {
            if revision == notesLoadRevision {
                isLoading = false
            }
        }
        do {
            let page = try await GatewayClient(configuration: configuration)
                .fetchNotes(search: request.query, status: request.status)
            guard revision == notesLoadRevision, currentQuery == request, !Task.isCancelled else { return }
            loadedQuery = request
            notes = page.items
            clearSelectedTagIfMissing()
            nextOffset = page.hasMore && !page.items.isEmpty ? page.items.count : nil
            if unfiltered {
                MobileListCache.shared.write(page.items, to: .notes, scope: scope, requestedAt: requestedAt)
            }
            error = nil
        } catch is CancellationError {
        } catch {
            guard revision == notesLoadRevision, currentQuery == request, !Task.isCancelled else { return }
            if loadedQuery != request {
                loadedQuery = request
                notes = []
                clearSelectedTagIfMissing()
                nextOffset = nil
            }
            self.error = error.localizedDescription
        }
    }

    private func clearSelectedTagIfMissing() {
        if let activeTag = selectedTag, !availableTags.contains(activeTag) {
            selectedTag = nil
        }
    }

    @MainActor
    func loadMore() async {
        let request = currentQuery
        guard loadedQuery == request, let offset = nextOffset, !isLoading, !isLoadingMore else { return }
        let revision = notesLoadRevision
        isLoadingMore = true
        defer { isLoadingMore = false }
        do {
            let page = try await GatewayClient(configuration: configuration)
                .fetchNotes(search: request.query, status: request.status, offset: offset)
            guard revision == notesLoadRevision, currentQuery == request, !Task.isCancelled else { return }
            let existing = Set(notes.map(\.id))
            notes.append(contentsOf: page.items.filter { !existing.contains($0.id) })
            nextOffset = page.hasMore && !page.items.isEmpty ? offset + page.items.count : nil
        } catch is CancellationError {
        } catch {
            guard revision == notesLoadRevision, currentQuery == request else { return }
            self.error = error.localizedDescription
        }
    }

    private func collapseSearchKeepingFilter() {
        if search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            search = ""
        }
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { searchOpen = false }
    }

    private func closeSearchAndClear() {
        search = ""
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { searchOpen = false }
    }
}

private enum NotesDestination: Hashable, Identifiable {
    case create
    case createRecording
    case detail(String)

    var id: String {
        switch self {
        case .create: "create"
        case .createRecording: "create-recording"
        case let .detail(id): "detail-\(id)"
        }
    }
}

private struct NotesSearch: Equatable {
    let query: String
    let status: String
    let configuration: GatewayConfiguration
}
