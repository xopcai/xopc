import AVFoundation
import PhotosUI
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

enum NoteSyncBadgeState: Equatable {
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
    var startsRecording = false
    var dismissOnFinish = false
    var suggestedTags: [String] = []

    @Environment(\.dismiss) var dismiss
    @Environment(\.mobileTheme) var mobileTheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) var reduceMotion

    @State var note: NoteDetail?
    @State var resolvedNoteID: String?
    @State var title = ""
    @State var markdown = ""
    @State var isEditing = false
    @State var isLoading = true
    @State var error: String?
    @State var syncState: NoteSyncBadgeState = .clean
    @State var draftBaseRevision: Int?
    @State var pendingCreate: NoteCreateAttempt?
    @State var conflictingNote: NoteDetail?
    @State var showsConflict = false
    @State var hasLoadedOnce = false

    @State var activeBlockIndex = 0
    @State var initialFocusBlock: Int?
    @State var focusAtEndOnEdit = false
    @State var showsDetailedMetadata = false
    @State var externalEditorRevision = 0
    @State var undoTrigger = 0
    @State var redoTrigger = 0
    @State var canUndo = false
    @State var canRedo = false
    @State var autoSaveTask: Task<Void, Never>?

    @State var confirmsDelete = false
    @State var recordings: [NoteRecording] = []
    @State var selectedRecordingID: String?
    @State var recordingCapture = NoteRecordingCaptureController()
    @State var recordingPlayback = NoteRecordingPlaybackController()
    @State var transcriptSheetRecording: NoteRecording?
    @State var showPostRecordingSuggestions = false
    @State var isOpeningChat = false
    @State var pendingDeleteRecording: NoteRecording?

    @State var isImportingFile = false
    @State var isPickingPhoto = false
    @State private var selectedPhotoItem: PhotosPickerItem?
    @State var isScanningDocument = false
    @State var isUploadingMedia = false
    @State var failedUpload: PendingNoteUpload?
    @State var uploadFailureMessage = ""

    @State var readingParts: [MarkdownPart] = []
    @State var readingToolsOpen = false
    @State var readingTarget: UUID?
    @State var aiEditOpen = false
    @State var aiCreatedNoteBanner: NoteDetail?
    @State var openedAiNoteID: String?
    @State var tagsSheetOpen = false
    @State var sharedPublication: HostedNotePublicationRecord?
    @State var isSharingNote = false
    @State var previewURL: URL?
    @State var previewFileURL: URL?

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
        startsRecording = false
        dismissOnFinish = false
        suggestedTags = []
        _resolvedNoteID = State(initialValue: noteID)
    }

    init(
        configuration: GatewayConfiguration,
        noteID: String?,
        projectID: String? = nil,
        onOpenConversation: @escaping (String, String, String) -> Void,
        showsCloseButton: Bool = false,
        startsEditing: Bool = false,
        startsRecording: Bool = false,
        dismissOnFinish: Bool = false,
        suggestedTags: [String] = []
    ) {
        self.configuration = configuration
        initialNoteID = noteID
        self.projectID = projectID
        self.onOpenConversation = onOpenConversation
        self.showsCloseButton = showsCloseButton
        self.startsEditing = startsEditing
        self.startsRecording = startsRecording
        self.dismissOnFinish = dismissOnFinish
        self.suggestedTags = suggestedTags
        _resolvedNoteID = State(initialValue: noteID)
        _isEditing = State(initialValue: startsEditing || (noteID == nil && !startsRecording))
        _isLoading = State(initialValue: noteID != nil)
    }

    var activeNoteID: String? {
        note?.id ?? resolvedNoteID ?? initialNoteID
    }

    var recovery: NoteEditorRecoveryStore {
        NoteEditorRecoveryStore(configuration: configuration, noteID: activeNoteID, projectID: projectID)
    }

    var resolvedSuggestedTags: [String] {
        var seen = Set<String>()
        var collected: [String] = []
        let cachedNotes: [NoteSummary] = MobileListCache.shared.read(
            .notes,
            scope: ComposerDraftStore.accountScope(configuration)
        ) ?? []
        let sources = suggestedTags + cachedNotes.flatMap { $0.tags ?? [] } + (note?.tags ?? [])
        for raw in sources {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, seen.insert(trimmed).inserted else { continue }
            collected.append(trimmed)
        }
        return collected
    }

    var body: some View {
        noteContent
            .alert("笔记已保存，附件待上传", isPresented: Binding(
                get: { failedUpload != nil },
                set: {
                    if !$0 {
                        failedUpload = nil
                    }
                }
            ), presenting: failedUpload) { upload in
                Button("重试") { Task { await uploadInlineMedia(upload) } }
                Button("取消", role: .cancel) {}
            } message: { _ in Text(uploadFailureMessage) }
    }

    private var noteContent: some View {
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
                newRecordingCanvasSurface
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
        .background(mobileTheme.canvas.ignoresSafeArea())
        .mobilePageTitle(Text(isEditing && activeNoteID == nil ? LocalizedStringResource("新建笔记") : LocalizedStringResource("笔记"))) {
            if !isEditing {
                MobileHeaderTitlePill(title: Text("笔记"))
            }
        }
        .toolbar { toolbarContent }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { notification in
            recordingCapture.handleAudioInterruption(notification)
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification)) { notification in
            recordingCapture.handleAudioRouteChange(notification)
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
            recordingPlayback.stop()
            if recordingCapture.isActive {
                let config = configuration
                let capture = recordingCapture
                Task { await capture.cancel(configuration: config) }
            }
            autoSaveTask?.cancel()
            persistLocalDraft()
            let shouldFlush = syncState == .dirty || syncState == .offline
            if shouldFlush {
                let snapshot = BackgroundSaveSnapshot(title: title, markdown: markdown, note: note, noteID: activeNoteID,
                                                      projectID: projectID, pendingCreate: pendingCreate)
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
        .fileImporter(isPresented: $isImportingFile, allowedContentTypes: [.item]) { result in
            Task { await uploadFile(result) }
        }
        .sheet(item: $transcriptSheetRecording) { selected in
            if let noteID = activeNoteID {
                NoteRecordingTranscriptSheet(
                    configuration: configuration,
                    noteID: noteID,
                    recordings: recordings,
                    initialRecordingID: selected.id,
                    playback: recordingPlayback
                )
                .mobileSheetPreset(.medium)
            }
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
                onApply: { operations, mode in
                    try await applyAiProposal(operations: operations, mode: mode)
                }
            )
            .mobileSheetPreset(.medium)
        }
        .sheet(isPresented: $tagsSheetOpen) {
            NoteTagsSheet(
                initialTags: note?.tags ?? [],
                suggestedTags: resolvedSuggestedTags
            ) { updatedTags in
                tagsSheetOpen = false
                if let note {
                    Task { await mutate(note, tags: updatedTags) }
                }
            }
            .mobileSheetPreset(.compact)
        }
        .navigationDestination(item: $openedAiNoteID) { createdID in
            NoteDetailView(
                configuration: configuration,
                noteID: createdID,
                onOpenConversation: onOpenConversation,
                suggestedTags: resolvedSuggestedTags
            )
        }
        .overlay(alignment: .bottom) {
            if let created = aiCreatedNoteBanner {
                HStack(spacing: 10) {
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundStyle(mobileTheme.success)
                    Text("已存为新笔记")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                    Spacer(minLength: 4)
                    Button("打开") {
                        aiCreatedNoteBanner = nil
                        openedAiNoteID = created.id
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("note-ai-created-open")
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .background(mobileTheme.panel, in: .capsule)
                .padding(.horizontal, 20)
                .padding(.bottom, 16)
                .accessibilityIdentifier("note-ai-created-banner")
            }
        }
        .sheet(item: $sharedPublication) { publication in
            NoteHostedShareResultSheet(publication: publication)
        }
        .quickLookPreview($previewURL)
        .onChange(of: previewURL) { _, newValue in
            if newValue == nil, let previewFileURL {
                try? FileManager.default.removeItem(at: previewFileURL.deletingLastPathComponent())
                self.previewFileURL = nil
            }
        }
        .alert("操作失败", isPresented: Binding(get: { error != nil && (note != nil || initialNoteID == nil) }, set: {
            if !$0 {
                error = nil
            }
        })) {
            if activeNoteID != nil {
                Button("刷新") { Task { await load(); await loadRecordings() } }
            }
            Button("好", role: .cancel) {}
        } message: { Text(error ?? AppLocalization.string("未知错误", locale: AppLocalization.selectedLocale)) }
        .confirmationDialog("删除这条笔记？", isPresented: $confirmsDelete, titleVisibility: .visible) {
            Button("删除", role: .destructive) { Task { await remove() } }
            Button("取消", role: .cancel) {}
        } message: { Text("删除后将无法在移动端恢复。") }
        .confirmationDialog(
            "删除这段录音？",
            isPresented: Binding(
                get: { pendingDeleteRecording != nil },
                set: {
                    if !$0 {
                        pendingDeleteRecording = nil
                    }
                }
            ),
            titleVisibility: .visible
        ) {
            Button("删除片段", role: .destructive) {
                if let target = pendingDeleteRecording {
                    pendingDeleteRecording = nil
                    Task { await deleteRecordingClip(target) }
                }
            }
            Button("取消", role: .cancel) { pendingDeleteRecording = nil }
        } message: { Text("删除后这段录音及逐字稿将无法恢复，笔记手记内容会保留。") }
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
}
