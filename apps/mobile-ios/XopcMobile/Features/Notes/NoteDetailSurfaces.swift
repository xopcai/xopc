import PhotosUI
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

extension NoteDetailView {
    // MARK: - Unified Note Canvas (Editing & Reading Surfaces)

    var editingSurface: some View {
        VStack(spacing: 0) {
            if recordingCapture.isActive || recordingCapture.displayError != nil {
                NoteRecordingLiveBanner(
                    controller: recordingCapture,
                    onTogglePause: { recordingCapture.togglePause() },
                    onFinish: { Task { await finishActiveRecordingClip() } },
                    onCancel: { Task { await cancelActiveRecordingClip() } },
                    onInsertTimestamp: { insertRecordingTimestamp() }
                )
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 4)
            }

            NoteRichCanvasView(
                title: $title,
                markdown: $markdown,
                configuration: configuration,
                noteID: activeNoteID,
                attachments: note?.attachments ?? [],
                updatedAt: note?.updatedAt,
                status: note?.status,
                pinned: note?.pinned == true,
                initialFocusBlock: initialFocusBlock,
                focusAtEndOnAppear: focusAtEndOnEdit,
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
                onRequestVoiceClip: { Task { await startNewRecordingClip() } },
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
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }

    var newRecordingCanvasSurface: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if let noteID = activeNoteID {
                    recordingsSection(noteID: noteID)
                } else if recordingCapture.isActive || recordingCapture.displayError != nil {
                    NoteRecordingLiveBanner(
                        controller: recordingCapture,
                        onTogglePause: { recordingCapture.togglePause() },
                        onFinish: { Task { await finishActiveRecordingClip() } },
                        onCancel: { Task { await cancelActiveRecordingClip() } },
                        onInsertTimestamp: { insertRecordingTimestamp() }
                    )
                }

                Text("轻点此处记录手记…")
                    .foregroundStyle(mobileTheme.tertiary)
                    .frame(maxWidth: .infinity, minHeight: 120, alignment: .topLeading)
                    .contentShape(Rectangle())
                    .onTapGesture { enterEditing(blockIndex: 0) }
                    .accessibilityIdentifier("note-empty-canvas-tap")
            }
            .padding(.horizontal, 20)
            .padding(.top, 12)
            .padding(.bottom, 32)
            .frame(maxWidth: 740, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
    }

    func readingSurface(_ note: NoteDetail) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    noteHeader(note)

                    recordingsSection(noteID: note.id)

                    noteMarkdownReadingCanvas(note)

                    let attachments = remainingAttachments(in: note)
                    if !attachments.isEmpty {
                        NoteAttachmentsSection(configuration: configuration, noteID: note.id, attachments: attachments)
                    }

                    if note.status != "trashed" {
                        Color.clear
                            .frame(maxWidth: .infinity, minHeight: 260)
                            .contentShape(Rectangle())
                            .onTapGesture {
                                enterEditingAtEnd()
                            }
                            .accessibilityIdentifier("note-reading-trailing-tap")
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
    func recordingsSection(noteID: String) -> some View {
        let hasLiveBanner = recordingCapture.isActive || recordingCapture.displayError != nil
        let readyRecordings = recordings.filter(\.isReady)
        if hasLiveBanner || !recordings.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                if hasLiveBanner {
                    NoteRecordingLiveBanner(
                        controller: recordingCapture,
                        onTogglePause: { recordingCapture.togglePause() },
                        onFinish: { Task { await finishActiveRecordingClip() } },
                        onCancel: { Task { await cancelActiveRecordingClip() } },
                        onInsertTimestamp: { insertRecordingTimestamp() }
                    )
                }

                if !recordings.isEmpty {
                    NoteRecordingsBar(
                        configuration: configuration,
                        noteID: noteID,
                        recordings: recordings,
                        selectedRecordingID: $selectedRecordingID,
                        playback: recordingPlayback,
                        isRecordingActive: recordingCapture.isActive,
                        onAppendClip: { Task { await startNewRecordingClip() } },
                        onOpenTranscript: { clip in transcriptSheetRecording = clip },
                        onRequestDelete: { clip in pendingDeleteRecording = clip }
                    )
                }

                if showPostRecordingSuggestions, !readyRecordings.isEmpty, !recordingCapture.isActive {
                    NoteRecordingSuggestionStrip(
                        isOpeningChat: isOpeningChat,
                        onSelect: { action in
                            Task { await openNoteChat(initialPrompt: action.initialPrompt()) }
                        },
                        onDismiss: {
                            MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                                showPostRecordingSuggestions = false
                            }
                        }
                    )
                }
            }
        }
    }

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
                    },
                    onSeekRecordingClip: { clipIndex, seconds in
                        seekToRecordingClip(clipIndex: clipIndex, seconds: seconds)
                    }
                )
                .environment(\.chatTextSelectionEnabled, true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
