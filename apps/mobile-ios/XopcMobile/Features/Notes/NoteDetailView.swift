import PhotosUI
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

enum VoiceNoteTab: String, CaseIterable, Hashable, Sendable {
    case summary
    case transcript
    case notes

    var title: LocalizedStringResource {
        switch self {
        case .summary: "纪要"
        case .transcript: "逐字稿"
        case .notes: "笔记"
        }
    }
}

private enum NoteSyncBadgeState: Equatable {
    case clean
    case dirty
    case saving
    case offline
    case conflict
}

// swiftlint:disable:next type_body_length
struct NoteDetailView: View {
    let configuration: GatewayConfiguration
    let initialNoteID: String?
    let projectID: String?
    let onOpenConversation: (String, String, String) -> Void
    var showsCloseButton = false
    var startsEditing = false
    var dismissOnFinish = false

    @Environment(\.dismiss) private var dismiss
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var note: NoteDetail?
    @State private var resolvedNoteID: String?
    @State private var title = ""
    @State private var markdown = ""
    @State private var isEditing = false
    @State private var isLoading = true
    @State private var error: String?
    @State private var syncState: NoteSyncBadgeState = .clean
    @State private var draftBaseRevision: Int?
    @State private var pendingCreate: NoteCreateAttempt?
    @State private var conflictingNote: NoteDetail?
    @State private var showsConflict = false
    @State private var hasLoadedOnce = false

    @State private var activeBlockIndex = 0
    @State private var initialFocusBlock: Int?
    @State private var externalEditorRevision = 0
    @State private var undoTrigger = 0
    @State private var redoTrigger = 0
    @State private var canUndo = false
    @State private var canRedo = false
    @State private var autoSaveTask: Task<Void, Never>?

    @State private var confirmsDelete = false
    @State private var discussion: DiscussionDetail?
    @State private var isRetryingDiscussion = false
    @State private var hasLocalRecording = false
    @State private var voiceTab: VoiceNoteTab = .summary
    @State private var voicePlayback = NoteVoicePlaybackController()

    @State private var isImportingFile = false
    @State private var isPickingPhoto = false
    @State private var selectedPhotoItem: PhotosPickerItem?
    @State private var isScanningDocument = false
    @State private var isRecordingVoiceClip = false
    @State private var isUploadingMedia = false

    @State private var readingParts: [MarkdownPart] = []
    @State private var readingToolsOpen = false
    @State private var readingTarget: UUID?
    @State private var aiEditOpen = false
    @State private var tagsSheetOpen = false
    @State private var previewURL: URL?
    @State private var previewFileURL: URL?

    init(
        configuration: GatewayConfiguration,
        noteID: String,
        onOpenConversation: @escaping (String, String, String) -> Void,
        showsCloseButton: Bool = false
    ) {
        self.configuration = configuration
        initialNoteID = noteID
        projectID = nil
        self.onOpenConversation = onOpenConversation
        self.showsCloseButton = showsCloseButton
        startsEditing = false
        dismissOnFinish = false
        _resolvedNoteID = State(initialValue: noteID)
    }

    init(
        configuration: GatewayConfiguration,
        noteID: String?,
        projectID: String? = nil,
        onOpenConversation: @escaping (String, String, String) -> Void,
        showsCloseButton: Bool = false,
        startsEditing: Bool = false,
        dismissOnFinish: Bool = false
    ) {
        self.configuration = configuration
        initialNoteID = noteID
        self.projectID = projectID
        self.onOpenConversation = onOpenConversation
        self.showsCloseButton = showsCloseButton
        self.startsEditing = startsEditing
        self.dismissOnFinish = dismissOnFinish
        _resolvedNoteID = State(initialValue: noteID)
        _isEditing = State(initialValue: startsEditing || noteID == nil)
        _isLoading = State(initialValue: noteID != nil)
    }

    private var activeNoteID: String? {
        note?.id ?? resolvedNoteID ?? initialNoteID
    }

    private var isVoiceNote: Bool {
        note?.kind == "voice" || discussion != nil
    }

    private var recovery: NoteEditorRecoveryStore {
        NoteEditorRecoveryStore(configuration: configuration, noteID: activeNoteID, projectID: projectID)
    }

    var body: some View {
        Group {
            if isLoading {
                MobileListSkeleton(rows: 4)
                    .padding(.horizontal, 20)
                    .padding(.top, 12)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            } else if isEditing {
                editingSurface
            } else if let note {
                readingSurface(note)
            } else if initialNoteID == nil {
                editingSurface
            } else {
                ContentUnavailableView {
                    Label("无法打开笔记", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(error ?? AppLocalization.string("笔记不存在", locale: AppLocalization.selectedLocale))
                } actions: {
                    if let initialNoteID, NoteEditorView.hasLocalDraft(configuration: configuration, noteID: initialNoteID) {
                        Button("继续编辑本地草稿") {
                            restoreLocalDraftOnly()
                            isEditing = true
                        }
                    }
                    Button("重试") { Task { await load() } }
                }
            }
        }
        .background(mobileTheme.canvas)
        .navigationTitle(isEditing && activeNoteID == nil ? LocalizedStringResource("新建笔记") : LocalizedStringResource("笔记"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbarContent }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !isEditing, isVoiceNote, voicePlayback.isSessionActive, let note, let audio = originalRecording(in: note) {
                NoteFloatingMiniAudioCapsule(
                    controller: voicePlayback,
                    onToggle: { voicePlayback.toggle(configuration: configuration, noteID: note.id, attachment: audio) },
                    onClose: { voicePlayback.stop() }
                )
            }
        }
        .task(id: markdown) {
            let source = markdown
            let previous = readingParts
            let parts = await Task.detached(priority: .userInitiated) {
                MarkdownPart.project(MarkdownBlock.parse(source), previous: previous)
            }.value
            if !Task.isCancelled {
                readingParts = parts
            }
        }
        .onChange(of: title) { oldValue, newValue in
            guard hasLoadedOnce, oldValue != newValue else { return }
            handleLocalDraftChange()
        }
        .onChange(of: markdown) { oldValue, newValue in
            guard hasLoadedOnce, oldValue != newValue else { return }
            handleLocalDraftChange()
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active {
                persistLocalDraft()
                Task { await flushAutoSave() }
            }
        }
        .onDisappear {
            voicePlayback.stop()
            autoSaveTask?.cancel()
            persistLocalDraft()
            let shouldFlush = syncState == .dirty || syncState == .offline
            if shouldFlush {
                let snapshot = (title: title, markdown: markdown, note: note, noteID: activeNoteID,
                                projectID: projectID, baseRevision: draftBaseRevision, pendingCreate: pendingCreate)
                let config = configuration
                Task.detached(priority: .utility) {
                    await Self.backgroundFlush(configuration: config, snapshot: snapshot)
                }
            }
        }
        .photosPicker(isPresented: $isPickingPhoto, selection: $selectedPhotoItem, matching: .images)
        .onChange(of: selectedPhotoItem) { _, item in
            guard let item else { return }
            selectedPhotoItem = nil
            Task { await uploadSelectedPhoto(item) }
        }
        .fullScreenCover(isPresented: $isScanningDocument) {
            NoteDocumentScannerView(
                onScanData: { pages in
                    isScanningDocument = false
                    Task { await uploadScannedPages(pages) }
                },
                onCancel: { isScanningDocument = false }
            )
            .ignoresSafeArea()
        }
        .sheet(isPresented: $isRecordingVoiceClip) {
            NoteInlineVoiceClipSheet { data, fileName, duration in
                Task { await uploadInlineMedia(name: fileName, mimeType: "audio/mp4", data: data, duration: duration) }
            }
            .mobileSheetPreset(.compact)
        }
        .fileImporter(isPresented: $isImportingFile, allowedContentTypes: [.item]) { result in
            Task { await uploadFile(result) }
        }
        .sheet(isPresented: $readingToolsOpen) {
            NoteReadingTools(parts: readingParts) { target in
                readingTarget = target
                readingToolsOpen = false
            }
            .mobileSheetPreset(.medium)
        }
        .sheet(isPresented: $aiEditOpen) {
            NoteAiEditSheet(
                configuration: configuration,
                noteID: activeNoteID,
                markdown: markdown,
                onEnsureNoteSaved: { await ensureNoteExistsForAction() },
                onApply: { updatedMarkdown in
                    markdown = updatedMarkdown
                    externalEditorRevision += 1
                    aiEditOpen = false
                    Task { await flushAutoSave() }
                }
            )
            .mobileSheetPreset(.medium)
        }
        .sheet(isPresented: $tagsSheetOpen) {
            NoteTagsSheet(initialTags: note?.tags ?? []) { updatedTags in
                tagsSheetOpen = false
                if let note {
                    Task { await mutate(note, tags: updatedTags) }
                }
            }
            .mobileSheetPreset(.compact)
        }
        .quickLookPreview($previewURL)
        .onChange(of: previewURL) { _, newValue in
            if newValue == nil, let previewFileURL {
                try? FileManager.default.removeItem(at: previewFileURL.deletingLastPathComponent())
                self.previewFileURL = nil
            }
        }
        .alert("操作失败", isPresented: Binding(get: { error != nil && (note != nil || initialNoteID == nil) }, set: {
            if !$0 { error = nil }
        })) {
            if activeNoteID != nil {
                Button("刷新") { Task { await load(); await monitorDiscussion() } }
            }
            Button("好", role: .cancel) {}
        } message: { Text(error ?? AppLocalization.string("未知错误", locale: AppLocalization.selectedLocale)) }
        .confirmationDialog("删除这条笔记？", isPresented: $confirmsDelete, titleVisibility: .visible) {
            Button("删除", role: .destructive) { Task { await remove() } }
            Button("取消", role: .cancel) {}
        } message: { Text("删除后将无法在移动端恢复。") }
        .confirmationDialog("笔记在其他设备上有更新", isPresented: $showsConflict, titleVisibility: .visible) {
            Button("使用我的草稿") { resolveConflict(keepDraft: true) }
            Button("使用同步版本", role: .destructive) { resolveConflict(keepDraft: false) }
            Button("稍后处理", role: .cancel) {}
        } message: {
            Text("本地草稿已保留。选定版本后可以继续编辑。")
        }
        .task(id: initialNoteID) {
            await initializeView()
        }
    }

    // MARK: - Reading & Editing Surfaces

    private var editingSurface: some View {
        NoteRichCanvasView(
            title: $title,
            markdown: $markdown,
            configuration: configuration,
            noteID: activeNoteID,
            attachments: note?.attachments ?? [],
            initialFocusBlock: initialFocusBlock,
            externalRevision: externalEditorRevision,
            undoTrigger: undoTrigger,
            redoTrigger: redoTrigger,
            onHistoryChange: { undo, redo in
                canUndo = undo
                canRedo = redo
            },
            onActiveBlockChange: { idx in
                activeBlockIndex = idx
            },
            onRequestPhoto: { isPickingPhoto = true },
            onRequestScan: { isScanningDocument = true },
            onRequestVoiceClip: { isRecordingVoiceClip = true },
            onRequestFile: { isImportingFile = true },
            onOpenAttachment: { attachment in Task { await openAttachmentPreview(attachment) } },
            onDismissEditing: { finishEditing() }
        )
        .overlay(alignment: .top) {
            if isUploadingMedia {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("正在插入附件…")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(.ultraThinMaterial, in: .capsule)
                .padding(.top, 8)
            }
        }
    }

    private func readingSurface(_ note: NoteDetail) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    noteHeader(note)

                    if isVoiceNote {
                        SegmentedTabs(
                            options: VoiceNoteTab.allCases.map {
                                SegmentOption(id: $0, title: $0.title, accessibilityID: "voice-note-tab-\($0.rawValue)")
                            },
                            selected: voiceTab,
                            label: "语音笔记视图"
                        ) { nextTab in
                            voiceTab = nextTab
                        }
                        .padding(.top, 2)

                        switch voiceTab {
                        case .summary:
                            if let discussion {
                                DiscussionProcessingSection(
                                    detail: discussion,
                                    isRetrying: isRetryingDiscussion,
                                    retryUsesLocalAudio: hasLocalRecording && discussion.discussion.failureStage == "audio_upload",
                                    displayMode: .summary,
                                    onRetry: { Task { await triggerDiscussionRetry() } }
                                )
                            } else {
                                Text("暂无讨论纪要")
                                    .foregroundStyle(mobileTheme.secondary)
                            }
                        case .transcript:
                            if let discussion {
                                DiscussionProcessingSection(
                                    detail: discussion,
                                    isRetrying: isRetryingDiscussion,
                                    retryUsesLocalAudio: hasLocalRecording && discussion.discussion.failureStage == "audio_upload",
                                    displayMode: .transcript,
                                    onSeekTimestamp: { seconds in
                                        if let audio = originalRecording(in: note) {
                                            voicePlayback.seekAndPlay(
                                                configuration: configuration,
                                                noteID: note.id,
                                                attachment: audio,
                                                seconds: seconds
                                            )
                                        }
                                    },
                                    onRetry: { Task { await triggerDiscussionRetry() } }
                                )
                            } else {
                                Text("暂无逐字稿")
                                    .foregroundStyle(mobileTheme.secondary)
                            }
                        case .notes:
                            noteMarkdownReadingCanvas(note)
                        }
                    } else {
                        noteMarkdownReadingCanvas(note)
                    }

                    let attachments = remainingAttachments(in: note)
                    if !attachments.isEmpty {
                        NoteAttachmentsSection(configuration: configuration, noteID: note.id, attachments: attachments)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 10)
                .padding(.bottom, 32)
                .frame(maxWidth: 740, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .onChange(of: readingTarget) { _, target in
                guard let target else { return }
                proxy.scrollTo(target, anchor: .top)
            }
        }
    }

    @ViewBuilder
    private func noteMarkdownReadingCanvas(_ note: NoteDetail) -> some View {
        Group {
            if markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Text("轻点此处开始记录…")
                    .foregroundStyle(mobileTheme.tertiary)
                    .frame(maxWidth: .infinity, minHeight: 88, alignment: .topLeading)
                    .contentShape(Rectangle())
                    .onTapGesture { enterEditing(blockIndex: 0) }
                    .accessibilityIdentifier("note-empty-canvas-tap")
            } else {
                MarkdownBodyView(
                    parts: readingParts,
                    configuration: configuration,
                    conversationID: nil,
                    highlightedPart: readingTarget,
                    noteID: note.id,
                    noteAttachments: note.attachments ?? [],
                    collapsibleHeadings: true,
                    onToggleTask: { taskIndex, checked in
                        toggleReadingTask(at: taskIndex, checked: checked)
                    },
                    onBlockTap: { blockIndex in
                        enterEditing(blockIndex: blockIndex)
                    },
                    onOpenAttachment: { attachment in
                        Task { await openAttachmentPreview(attachment) }
                    }
                )
                .environment(\.chatTextSelectionEnabled, true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - Top Toolbar (Idle/Reading vs Editing)

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        if showsCloseButton {
            ToolbarItem(placement: .topBarLeading) {
                MobileHeaderIconButton("关闭", systemImage: "xmark") {
                    Task {
                        await flushAutoSave()
                        dismiss()
                    }
                }
                .accessibilityIdentifier("note-close")
            }
            .mobileTransparentToolbarItem()
        }

        ToolbarItem(placement: .topBarTrailing) {
            HStack(spacing: 6) {
                if syncState != .clean {
                    syncStatusPill
                }
                if isEditing {
                    MobileHeaderIconButton("撤销", systemImage: "arrow.uturn.backward", size: 36) {
                        undoTrigger += 1
                    }
                    .disabled(!canUndo)
                    .opacity(canUndo ? 1 : MobileDesignTokens.disabledOpacity)
                    .accessibilityIdentifier("note-toolbar-undo")

                    MobileHeaderIconButton("重做", systemImage: "arrow.uturn.forward", size: 36) {
                        redoTrigger += 1
                    }
                    .disabled(!canRedo)
                    .opacity(canRedo ? 1 : MobileDesignTokens.disabledOpacity)
                    .accessibilityIdentifier("note-toolbar-redo")

                    MobileHeaderIconButton("AI 编辑", systemImage: "sparkles", size: 36) {
                        aiEditOpen = true
                    }
                    .accessibilityIdentifier("note-toolbar-ai")

                    Button {
                        finishEditing()
                    } label: {
                        Text("完成")
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(mobileTheme.onAction)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 36)
                            .background(mobileTheme.action, in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("note-toolbar-done")
                } else {
                    if !readingParts.isEmpty {
                        MobileHeaderIconButton("在笔记中查找", systemImage: "magnifyingglass", size: 36) {
                            readingTarget = nil
                            readingToolsOpen = true
                        }
                        .accessibilityIdentifier("note-reading-tools")
                    }
                    if let note {
                        MobileHeaderIconButton("继续对话", systemImage: "bubble.left", size: 36) {
                            Task { await openConversation(note) }
                        }
                        .accessibilityIdentifier("note-detail-chat")

                        Menu {
                            Button("AI 编辑", systemImage: "sparkles") { aiEditOpen = true }
                            Button("管理标签", systemImage: "tag") { tagsSheetOpen = true }
                            Button("编辑正文", systemImage: "square.and.pencil") { enterEditing(blockIndex: 0) }
                            Divider()
                            noteStateActions(note)
                        } label: {
                            MobileHeaderIconLabel(systemImage: "ellipsis.circle", size: 36)
                        }
                        .accessibilityLabel("更多")
                        .accessibilityIdentifier("note-detail-more")
                    }
                }
            }
        }
        .mobileTransparentToolbarItem()
    }

    @ViewBuilder
    private var syncStatusPill: some View {
        Button {
            if syncState == .conflict {
                showsConflict = true
            } else {
                Task { await flushAutoSave() }
            }
        } label: {
            Text(syncStatusText)
                .font(.caption2.weight(.medium))
                .foregroundStyle(syncState == .conflict ? mobileTheme.danger : mobileTheme.secondary)
                .padding(.horizontal, 8)
                .frame(minHeight: 28)
                .background(syncState == .conflict ? mobileTheme.dangerSoft : mobileTheme.panel, in: .capsule)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("note-sync-status")
    }

    private var syncStatusText: String {
        switch syncState {
        case .clean: ""
        case .dirty: "待同步"
        case .saving: "同步中…"
        case .offline: "本机已存"
        case .conflict: "冲突"
        }
    }

    // MARK: - Header & Metadata

    private func noteHeader(_ note: NoteDetail) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Group {
                if isDefaultVoiceNoteTitle(title.isEmpty ? note.title : title, kind: note.kind) {
                    Text("语音记录").font(.title.bold())
                } else if !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text(verbatim: title).font(.title.bold())
                } else if let raw = note.title, !raw.isEmpty {
                    Text(verbatim: raw).font(.title.bold())
                } else {
                    Text("未命名笔记").font(.title.bold())
                }
            }
            .foregroundStyle(mobileTheme.foreground)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture {
                if isVoiceNote {
                    voiceTab = .notes
                }
                enterEditing(blockIndex: nil)
            }

            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { noteMetadata(note) }
                VStack(alignment: .leading, spacing: 6) { noteMetadata(note) }
            }
            .mobileTextStyle(.caption)
            .foregroundStyle(mobileTheme.secondary)

            if let tags = note.tags, !tags.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(tags, id: \.self) { tag in
                            Text("#\(tag)")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(mobileTheme.action)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(mobileTheme.active, in: .capsule)
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func noteMetadata(_ note: NoteDetail) -> some View {
        Text(note.updatedAt.millisecondsDate, format: .dateTime.year().month().day().hour().minute())
        Text(note.status.noteStatusLabel)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(mobileTheme.panel, in: .rect(cornerRadius: 6))
        if note.pinned == true {
            Label("已置顶", systemImage: "pin.fill")
                .foregroundStyle(mobileTheme.action)
        }
        if isVoiceNote, let audio = originalRecording(in: note) {
            let active = voicePlayback.activeAttachmentID == audio.id && voicePlayback.isPlaying
            Button {
                voicePlayback.toggle(configuration: configuration, noteID: note.id, attachment: audio)
            } label: {
                HStack(spacing: 5) {
                    if voicePlayback.isLoading && voicePlayback.activeAttachmentID == audio.id {
                        ProgressView().controlSize(.mini)
                    } else {
                        Image(systemName: active ? "pause.fill" : "play.fill")
                            .font(.caption2.weight(.bold))
                    }
                    Text(active ? "暂停录音" : "播放录音")
                        .font(.caption.weight(.semibold))
                    if let duration = audio.duration {
                        Text(voiceNoteTime(duration))
                            .font(.caption2.monospacedDigit())
                    }
                }
                .foregroundStyle(mobileTheme.action)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(mobileTheme.active, in: .capsule)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("voice-note-header-play")
        }
    }

    @ViewBuilder
    private func noteStateActions(_ note: NoteDetail) -> some View {
        Button {
            Task { await mutate(note, pinned: note.pinned != true) }
        } label: {
            Label {
                Text(note.pinned == true ? LocalizedStringResource("取消置顶") : "置顶")
            } icon: {
                Image(systemName: note.pinned == true ? "pin.slash" : "pin")
            }
        }
        Button {
            Task { await mutate(note, status: note.status == "archived" ? "inbox" : "archived") }
        } label: {
            Label {
                Text(note.status == "archived" ? LocalizedStringResource("移回收件箱") : "归档")
            } icon: {
                Image(systemName: note.status == "archived" ? "tray.and.arrow.up" : "archivebox")
            }
        }
        Button("删除", systemImage: "trash", role: .destructive) { confirmsDelete = true }
    }

    // MARK: - Mode Switching & Direct Manipulation

    private func enterEditing(blockIndex: Int?) {
        initialFocusBlock = blockIndex
        externalEditorRevision += 1
        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
            isEditing = true
        }
    }

    private func finishEditing() {
        autoSaveTask?.cancel()
        persistLocalDraft()
        Task {
            await flushAutoSave()
            if dismissOnFinish {
                dismiss()
            } else {
                MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                    isEditing = false
                }
            }
        }
    }

    private func toggleReadingTask(at taskIndex: Int, checked: Bool) {
        let updated = NoteMarkdownCodec.toggleMarkdownTask(in: markdown, at: taskIndex, checked: checked)
        guard updated != markdown else { return }
        markdown = updated
        externalEditorRevision += 1
    }

    // MARK: - Auto-Save & Local Recovery

    private func handleLocalDraftChange() {
        persistLocalDraft()
        if isMatchingSavedServerState {
            syncState = .clean
            return
        }
        syncState = .dirty
        autoSaveTask?.cancel()
        autoSaveTask = Task {
            do {
                try await Task.sleep(for: .milliseconds(600))
            } catch {
                return
            }
            await flushAutoSave()
        }
    }

    private var isMatchingSavedServerState: Bool {
        guard let note else {
            return title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        return title == (note.title ?? "") && markdown == note.markdown
    }

    private func persistLocalDraft() {
        guard hasLoadedOnce else { return }
        let draft = NoteEditorRecovery(
            title: title,
            markdown: markdown,
            baseRevision: draftBaseRevision,
            remoteID: activeNoteID,
            pendingCreate: pendingCreate
        )
        try? recovery.write(draft, file: "text")
    }

    private func restoreLocalDraftOnly() {
        if let draft = try? recovery.read(NoteEditorRecovery.self, file: "text") {
            title = draft.title
            markdown = draft.markdown
            draftBaseRevision = draft.baseRevision
            if let remoteID = draft.remoteID {
                resolvedNoteID = remoteID
            }
            pendingCreate = draft.pendingCreate
            externalEditorRevision += 1
        }
    }

    @MainActor
    private func flushAutoSave() async {
        guard hasLoadedOnce, conflictingNote == nil else { return }
        let hasContent = !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if note == nil, !hasContent {
            syncState = .clean
            return
        }
        if isMatchingSavedServerState {
            try? recovery.remove()
            syncState = .clean
            return
        }

        syncState = .saving
        let client = GatewayClient(configuration: configuration)
        let titleSnapshot = title
        let markdownSnapshot = markdown

        do {
            let saved: NoteDetail
            var current = note
            if current == nil, let existingID = activeNoteID {
                current = try await client.fetchNote(id: existingID)
            }
            if let current {
                if let base = draftBaseRevision, let remote = current.remoteVersion, base != remote {
                    conflictingNote = current
                    syncState = .conflict
                    showsConflict = true
                    return
                }
                saved = try await client.updateNote(current, title: titleSnapshot, markdown: markdownSnapshot)
            } else {
                let attempt = pendingCreate ?? NoteCreateAttempt(title: titleSnapshot, markdown: markdownSnapshot)
                pendingCreate = attempt
                persistLocalDraft()
                saved = try await client.createNote(
                    title: attempt.title,
                    markdown: attempt.markdown,
                    projectID: projectID,
                    idempotencyKey: attempt.key
                )
                pendingCreate = nil
                resolvedNoteID = saved.id
            }

            note = saved
            draftBaseRevision = saved.remoteVersion
            // Keep newer user keystrokes if the user kept typing while network call was in flight
            if title == titleSnapshot, markdown == markdownSnapshot {
                try? recovery.remove()
                syncState = .clean
            } else {
                persistLocalDraft()
                syncState = .dirty
                handleLocalDraftChange()
            }
        } catch GatewayClientError.http(statusCode: 409, _) {
            if let id = activeNoteID, let latest = try? await client.fetchNote(id: id) {
                conflictingNote = latest
                syncState = .conflict
                showsConflict = true
            } else {
                syncState = .offline
            }
        } catch is CancellationError {
        } catch {
            syncState = .offline
        }
    }

    private static func backgroundFlush(
        configuration: GatewayConfiguration,
        snapshot: (title: String, markdown: String, note: NoteDetail?, noteID: String?,
                   projectID: String?, baseRevision: Int?, pendingCreate: NoteCreateAttempt?)
    ) async {
        let client = GatewayClient(configuration: configuration)
        let hasContent = !snapshot.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !snapshot.markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        guard snapshot.note != nil || hasContent else { return }
        do {
            if let current = snapshot.note {
                guard snapshot.title != (current.title ?? "") || snapshot.markdown != current.markdown else { return }
                _ = try await client.updateNote(current, title: snapshot.title, markdown: snapshot.markdown)
            } else if let noteID = snapshot.noteID {
                let fetched = try await client.fetchNote(id: noteID)
                _ = try await client.updateNote(fetched, title: snapshot.title, markdown: snapshot.markdown)
            } else {
                let key = snapshot.pendingCreate?.key ?? UUID()
                _ = try await client.createNote(
                    title: snapshot.title,
                    markdown: snapshot.markdown,
                    projectID: snapshot.projectID,
                    idempotencyKey: key
                )
            }
            let store = NoteEditorRecoveryStore(configuration: configuration, noteID: snapshot.noteID, projectID: snapshot.projectID)
            try? store.remove()
        } catch {
            // Local draft stays safely persisted in NoteEditorRecoveryStore.
        }
    }

    private func resolveConflict(keepDraft: Bool) {
        guard let conflictingNote else { return }
        if !keepDraft {
            title = conflictingNote.title ?? ""
            markdown = conflictingNote.markdown
            externalEditorRevision += 1
        }
        note = conflictingNote
        draftBaseRevision = conflictingNote.remoteVersion
        self.conflictingNote = nil
        syncState = keepDraft ? .dirty : .clean
        if keepDraft {
            persistLocalDraft()
            Task { await flushAutoSave() }
        } else {
            try? recovery.remove()
        }
    }

    // MARK: - Lifecycle & Loading

    @MainActor
    private func initializeView() async {
        if initialNoteID == nil {
            restoreLocalDraftOnly()
            hasLoadedOnce = true
            isLoading = false
            isEditing = true
            return
        }
        await load()
        await monitorDiscussion()
    }

    @MainActor
    private func load() async {
        guard let targetID = activeNoteID else { return }
        isLoading = note == nil
        defer { isLoading = false }
        do {
            let loaded = try await GatewayClient(configuration: configuration).fetchNote(id: targetID)
            note = loaded
            resolvedNoteID = loaded.id
            draftBaseRevision = loaded.remoteVersion
            error = nil

            if !hasLoadedOnce, let localDraft = try? recovery.read(NoteEditorRecovery.self, file: "text") {
                if localDraft.baseRevision != loaded.remoteVersion,
                   localDraft.title != (loaded.title ?? "") || localDraft.markdown != loaded.markdown
                {
                    title = localDraft.title
                    markdown = localDraft.markdown
                    conflictingNote = loaded
                    syncState = .conflict
                    showsConflict = true
                } else if localDraft.title != (loaded.title ?? "") || localDraft.markdown != loaded.markdown {
                    title = localDraft.title
                    markdown = localDraft.markdown
                    syncState = .dirty
                } else {
                    title = loaded.title ?? ""
                    markdown = loaded.markdown
                    try? recovery.remove()
                    syncState = .clean
                }
            } else if syncState == .clean {
                title = loaded.title ?? ""
                markdown = loaded.markdown
            }
            hasLoadedOnce = true
            externalEditorRevision += 1
            if startsEditing {
                isEditing = true
            }
        } catch {
            self.error = error.localizedDescription
        }
    }

    // MARK: - Media Uploads & Attachment Insertion

    @MainActor
    private func ensureNoteExistsForAction() async -> String? {
        if let id = activeNoteID, note != nil {
            return id
        }
        await flushAutoSave()
        if let id = activeNoteID {
            return id
        }
        do {
            let attempt = pendingCreate ?? NoteCreateAttempt(title: title, markdown: markdown)
            pendingCreate = attempt
            let created = try await GatewayClient(configuration: configuration).createNote(
                title: attempt.title,
                markdown: attempt.markdown,
                projectID: projectID,
                idempotencyKey: attempt.key
            )
            pendingCreate = nil
            note = created
            resolvedNoteID = created.id
            draftBaseRevision = created.remoteVersion
            return created.id
        } catch {
            self.error = error.localizedDescription
            return nil
        }
    }

    @MainActor
    private func uploadSelectedPhoto(_ item: PhotosPickerItem) async {
        isUploadingMedia = true
        defer { isUploadingMedia = false }
        do {
            guard let data = try await item.loadTransferable(type: Data.self), !data.isEmpty else { return }
            let ext = item.supportedContentTypes.first?.preferredFilenameExtension ?? "jpg"
            let mime = item.supportedContentTypes.first?.preferredMIMEType ?? "image/jpeg"
            let name = "photo-\(Int(Date().timeIntervalSince1970)).\(ext)"
            await uploadInlineMedia(name: name, mimeType: mime, data: data, duration: nil)
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    private func uploadScannedPages(_ pages: [Data]) async {
        guard !pages.isEmpty else { return }
        for (idx, jpegData) in pages.enumerated() {
            let name = "scan-\(Int(Date().timeIntervalSince1970))-\(idx + 1).jpg"
            await uploadInlineMedia(name: name, mimeType: "image/jpeg", data: jpegData, duration: nil)
        }
    }

    @MainActor
    private func uploadFile(_ result: Result<URL, Error>) async {
        if case let .failure(err) = result {
            let ns = err as NSError
            if ns.domain == NSCocoaErrorDomain, ns.code == NSUserCancelledError { return }
        }
        isUploadingMedia = true
        defer { isUploadingMedia = false }
        do {
            let url = try result.get()
            let granted = url.startAccessingSecurityScopedResource()
            defer { if granted { url.stopAccessingSecurityScopedResource() } }
            let prepared = try NoteAttachmentUpload.prepareFile(at: url)
            await uploadInlineMedia(name: prepared.name, mimeType: prepared.mimeType, data: prepared.data, duration: nil)
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    private func uploadInlineMedia(name: String, mimeType: String, data: Data, duration: Double?) async {
        isUploadingMedia = true
        defer { isUploadingMedia = false }
        guard let targetNoteID = await ensureNoteExistsForAction() else { return }
        do {
            let uploaded = try await GatewayClient(configuration: configuration).uploadNoteAttachmentReturning(
                noteID: targetNoteID,
                name: name,
                mimeType: mimeType,
                data: data,
                duration: duration,
                idempotencyKey: UUID()
            )
            // Refresh note detail so attachments metadata stays current
            if let refreshed = try? await GatewayClient(configuration: configuration).fetchNote(id: targetNoteID) {
                note = refreshed
                draftBaseRevision = refreshed.remoteVersion
            }
            if let attachment = uploaded ?? note?.attachments?.last {
                let inserted = NoteMarkdownCodec.insertAttachmentMarkdown(
                    in: markdown,
                    noteID: targetNoteID,
                    attachment: attachment,
                    afterBlock: activeBlockIndex
                )
                markdown = inserted
                externalEditorRevision += 1
                await flushAutoSave()
            }
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    private func openAttachmentPreview(_ attachment: NoteAttachment) async {
        guard let targetID = activeNoteID else { return }
        do {
            let data = try await GatewayClient(configuration: configuration)
                .fetchNoteAttachment(noteID: targetID, attachmentID: attachment.id)
            let directory = FileManager.default.temporaryDirectory
                .appendingPathComponent("xopc-note-preview-\(UUID().uuidString.lowercased())", isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
            let fileName = URL(fileURLWithPath: attachment.fileName).lastPathComponent
            let safeName = fileName.isEmpty || fileName == "." || fileName == ".." ? "attachment" : fileName
            let fileURL = directory.appendingPathComponent(safeName)
            try data.write(to: fileURL, options: .atomic)
            previewFileURL = fileURL
            previewURL = fileURL
        } catch {
            self.error = error.localizedDescription
        }
    }

    // MARK: - Attachments Filtering & Actions

    private func originalRecording(in note: NoteDetail) -> NoteAttachment? {
        guard note.kind == "voice" else { return nil }
        let audio = note.attachments?.filter { $0.mimeType.hasPrefix("audio/") || $0.type == "audio" } ?? []
        if let originalID = discussion?.discussion.audioAttachmentId {
            return audio.first(where: { $0.id == originalID }) ?? audio.first
        }
        return audio.first
    }

    private func remainingAttachments(in note: NoteDetail) -> [NoteAttachment] {
        let originalID = originalRecording(in: note)?.id
        return (note.attachments ?? []).filter { attachment in
            guard attachment.id != originalID else { return false }
            let link = "xopc-attachment://notes/\(note.id)/\(attachment.id)"
            if markdown.contains(link) {
                return false
            }
            guard note.kind == "voice", attachment.mimeType == "application/json" else { return true }
            return !isRecordingManifest(attachment.fileName)
        }
    }

    private func isRecordingManifest(_ name: String) -> Bool {
        guard name.hasSuffix(".json"),
              let prefix = ["recording-events-", "recording-sources-"].first(where: { name.hasPrefix($0) })
        else { return false }
        return UUID(uuidString: String(name.dropFirst(prefix.count).dropLast(5))) != nil
    }

    @MainActor
    private func openConversation(_ note: NoteDetail) async {
        await flushAutoSave()
        do {
            let id = try await GatewayClient(configuration: configuration).openNoteConversation(id: note.id)
            if showsCloseButton {
                dismiss()
            }
            let locale = AppLocalization.selectedLocale
            let name = note.title ?? AppLocalization.string("笔记", locale: locale)
            let convTitle = String(format: AppLocalization.string("讨论：%@", locale: locale), locale: locale, name)
            onOpenConversation(id, convTitle, "main")
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    private func remove() async {
        guard let note else { return }
        do {
            try await GatewayClient(configuration: configuration).deleteNote(note)
            try? recovery.remove()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    private func mutate(_ note: NoteDetail, status: String? = nil, pinned: Bool? = nil, tags: [String]? = nil) async {
        do {
            let updated = try await GatewayClient(configuration: configuration)
                .updateNoteState(note, status: status, pinned: pinned, tags: tags)
            self.note = updated
            draftBaseRevision = updated.remoteVersion
        } catch {
            self.error = error.localizedDescription
        }
    }

    // MARK: - Discussion Monitoring

    @MainActor
    private func triggerDiscussionRetry() async {
        guard let discussion else { return }
        if hasLocalRecording, discussion.discussion.failureStage == "audio_upload" {
            await retryLocalRecording()
        } else {
            await retryDiscussion()
        }
    }

    @MainActor
    private func monitorDiscussion() async {
        guard let targetID = activeNoteID else { return }
        while !Task.isCancelled {
            do {
                let next = try await GatewayClient(configuration: configuration).fetchDiscussion(noteID: targetID)
                let store = PendingVoiceNoteStore(gatewayURL: configuration.baseURL)
                if next.discussion.audioAttachmentId != nil {
                    _ = try? await store.clearIfUploaded(noteID: targetID)
                }
                hasLocalRecording = await (try? store.load())?.noteID == targetID
                let shouldReloadNote = discussion?.discussion.audioAttachmentId != next.discussion.audioAttachmentId
                    || discussion?.discussion.status != next.discussion.status
                discussion = next
                if shouldReloadNote {
                    await load()
                }
                guard next.isProcessing else { return }
                try await Task.sleep(for: .seconds(3))
            } catch let clientError as GatewayClientError {
                if case .http(statusCode: 404, message: _) = clientError {
                    return
                }
                error = clientError.localizedDescription
                return
            } catch is CancellationError {
                return
            } catch {
                self.error = error.localizedDescription
                return
            }
        }
    }

    @MainActor
    private func retryDiscussion() async {
        guard let id = discussion?.discussion.id else { return }
        isRetryingDiscussion = true
        defer { isRetryingDiscussion = false }
        do {
            discussion = try await GatewayClient(configuration: configuration).retryDiscussion(id: id)
            await monitorDiscussion()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    private func retryLocalRecording() async {
        guard let targetID = activeNoteID else { return }
        let store = PendingVoiceNoteStore(gatewayURL: configuration.baseURL)
        isRetryingDiscussion = true
        defer { isRetryingDiscussion = false }
        do {
            guard let pending = try await store.load(), pending.noteID == targetID else {
                hasLocalRecording = false
                return
            }
            _ = try await VoiceNoteSubmission(
                store: store,
                gateway: GatewayClient(configuration: configuration)
            ).resume(pending)
            await monitorDiscussion()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

extension String {
    var noteStatusLabel: String {
        let key = switch self {
        case "inbox": "收件箱"
        case "processed": "已处理"
        case "archived": "已归档"
        case "trashed": "已删除"
        default: self
        }
        return AppLocalization.string(key, locale: AppLocalization.selectedLocale)
    }
}

// MARK: - Reading Outline & Search Sheet

private struct NoteReadingTools: View {
    let parts: [MarkdownPart]
    let select: (UUID) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var entries: [NoteReadingEntry] {
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return parts.compactMap { part in
            switch part.block {
            case let .heading(level, text) where search.isEmpty:
                return NoteReadingEntry(id: part.id, text: NoteMarkdownCodec.stripInlineMarkdown(text), level: level)
            default:
                guard !search.isEmpty, let text = searchableText(part.block),
                      let match = text.range(of: search, options: [.caseInsensitive, .diacriticInsensitive])
                else { return nil }
                let leading = text[..<match.lowerBound].suffix(48)
                let trailing = text[match.upperBound...].prefix(72)
                let snippet = (leading.count < text.distance(from: text.startIndex, to: match.lowerBound) ? "…" : "")
                    + leading + text[match] + trailing
                return NoteReadingEntry(id: part.id, text: String(snippet), level: 0)
            }
        }
    }

    var body: some View {
        NavigationStack {
            List(entries) { entry in
                Button {
                    select(entry.id)
                } label: {
                    Text(entry.text)
                        .lineLimit(3)
                        .padding(.leading, CGFloat(max(0, entry.level - 1) * 10))
                }
            }
            .overlay {
                if entries.isEmpty {
                    ContentUnavailableView(query.isEmpty ? "暂无标题" : "没有匹配内容", systemImage: "doc.text.magnifyingglass")
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "搜索笔记正文")
            .navigationTitle(query.isEmpty ? "目录" : "查找结果")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } } }
        }
    }

    private func searchableText(_ block: MarkdownBlock) -> String? {
        switch block {
        case let .heading(_, text), let .paragraph(text), let .bullet(_, text), let .numbered(_, _, text),
             let .quote(text), let .code(text), let .image(text, _): text
        case let .table(rows, _): rows.flatMap(\.cells).map(\.text).joined(separator: " ")
        case .math, .chart, .divider: nil
        }
    }
}

private struct NoteReadingEntry: Identifiable {
    let id: UUID
    let text: String
    let level: Int
}

// MARK: - AI Edit Sheet

private struct NoteAiEditSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss

    let configuration: GatewayConfiguration
    let noteID: String?
    let markdown: String
    let onEnsureNoteSaved: () async -> String?
    let onApply: (String) -> Void

    @State private var instruction = ""
    @State private var isLoading = false
    @State private var proposal: NoteAiEditResult?
    @State private var errorMessage: String?

    private let quickPrompts = ["润色文字并保持原意", "整理成清晰的要点结构", "提取待办清单", "总结核心结论"]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(quickPrompts, id: \.self) { prompt in
                                Button(prompt) {
                                    instruction = prompt
                                }
                                .font(.caption.weight(.medium))
                                .foregroundStyle(mobileTheme.action)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 7)
                                .background(mobileTheme.active, in: .capsule)
                                .buttonStyle(.plain)
                            }
                        }
                    }

                    TextField("告诉 AI 如何修改这篇笔记…", text: $instruction, axis: .vertical)
                        .lineLimit(2 ... 5)
                        .padding(12)
                        .background(mobileTheme.input, in: .rect(cornerRadius: mobileTheme.corner(12)))

                    Button {
                        Task { await runPreview() }
                    } label: {
                        HStack {
                            if isLoading {
                                ProgressView().controlSize(.small)
                            } else {
                                Image(systemName: "sparkles")
                            }
                            Text(isLoading ? "正在生成修改建议…" : "生成建议")
                                .font(.subheadline.weight(.semibold))
                        }
                        .foregroundStyle(mobileTheme.onAction)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(mobileTheme.action, in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .disabled(isLoading || instruction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                    if let errorMessage {
                        Text(errorMessage)
                            .font(.caption)
                            .foregroundStyle(mobileTheme.danger)
                    }

                    if let proposal {
                        VStack(alignment: .leading, spacing: 10) {
                            Text(proposal.patch.summary.isEmpty ? proposal.message : proposal.patch.summary)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(mobileTheme.foreground)

                            let previewMarkdown = NoteMarkdownCodec.applyNotePatch(
                                markdown: markdown,
                                operations: proposal.patch.operations
                            )
                            Text(previewMarkdown)
                                .font(.footnote)
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(12)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(12)
                                .background(mobileTheme.grouped, in: .rect(cornerRadius: mobileTheme.corner(10)))

                            Button {
                                onApply(previewMarkdown)
                            } label: {
                                Text("应用修改")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(mobileTheme.onAction)
                                    .frame(maxWidth: .infinity, minHeight: 44)
                                    .background(mobileTheme.action, in: .capsule)
                            }
                            .buttonStyle(.plain)
                        }
                        .padding(14)
                        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(14)))
                    }
                }
                .padding(20)
            }
            .background(mobileTheme.canvas)
            .navigationTitle("AI 编辑")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
            }
        }
    }

    @MainActor
    private func runPreview() async {
        let trimmed = instruction.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        let resolvedID: String? = if let noteID { noteID } else { await onEnsureNoteSaved() }
        guard let targetID = resolvedID else {
            errorMessage = "请先输入笔记内容再使用 AI 编辑"
            return
        }
        do {
            proposal = try await GatewayClient(configuration: configuration).previewNoteAiEdit(
                noteID: targetID,
                instruction: trimmed,
                markdown: markdown
            )
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

// MARK: - Tags Sheet

private struct NoteTagsSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss

    @State private var tagsText: String
    let onSave: ([String]) -> Void

    init(initialTags: [String], onSave: @escaping ([String]) -> Void) {
        _tagsText = State(initialValue: initialTags.joined(separator: ", "))
        self.onSave = onSave
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 14) {
                Text("使用逗号或空格分隔多个标签")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                TextField("例如：产品, 灵感, 待跟进", text: $tagsText)
                    .padding(12)
                    .background(mobileTheme.input, in: .rect(cornerRadius: mobileTheme.corner(12)))
                Spacer()
            }
            .padding(20)
            .background(mobileTheme.canvas)
            .navigationTitle("管理标签")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        let parsed = tagsText
                            .replacingOccurrences(of: "，", with: ",")
                            .split(whereSeparator: { $0 == "," || $0.isWhitespace })
                            .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "#")) }
                            .filter { !$0.isEmpty }
                        var unique: [String] = []
                        for tag in parsed where !unique.contains(tag) {
                            unique.append(tag)
                        }
                        onSave(unique)
                    }
                    .fontWeight(.semibold)
                }
            }
        }
    }
}
