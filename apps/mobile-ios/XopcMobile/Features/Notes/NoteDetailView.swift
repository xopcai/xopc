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
    var dismissOnFinish = false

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
    @State var externalEditorRevision = 0
    @State var undoTrigger = 0
    @State var redoTrigger = 0
    @State var canUndo = false
    @State var canRedo = false
    @State var autoSaveTask: Task<Void, Never>?

    @State var confirmsDelete = false
    @State var discussion: DiscussionDetail?
    @State var isRetryingDiscussion = false
    @State var hasLocalRecording = false
    @State var voiceTab: VoiceNoteTab = .summary
    @State var voicePlayback = NoteVoicePlaybackController()

    @State var isImportingFile = false
    @State var isPickingPhoto = false
    @State private var selectedPhotoItem: PhotosPickerItem?
    @State var isScanningDocument = false
    @State var isRecordingVoiceClip = false
    @State var isUploadingMedia = false

    @State var readingParts: [MarkdownPart] = []
    @State var readingToolsOpen = false
    @State var readingTarget: UUID?
    @State var aiEditOpen = false
    @State var tagsSheetOpen = false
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

    var activeNoteID: String? {
        note?.id ?? resolvedNoteID ?? initialNoteID
    }

    var isVoiceNote: Bool {
        note?.kind == "voice" || discussion != nil
    }

    var recovery: NoteEditorRecoveryStore {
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
            if !$0 {
                error = nil
            }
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
}
