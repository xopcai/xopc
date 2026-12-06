import PhotosUI
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

extension NoteDetailView {
    // MARK: - Reading & Editing Surfaces

    var editingSurface: some View {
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

    func readingSurface(_ note: NoteDetail) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    noteHeader(note)

                    if isVoiceNote {
                        voiceReadingContent(note)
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

    private func voiceReadingContent(_ note: NoteDetail) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            SegmentedTabs(
                options: VoiceNoteTab.allCases.map {
                    SegmentOption(id: $0, title: $0.title, accessibilityID: "voice-note-tab-\($0.rawValue)")
                },
                selected: voiceTab,
                label: "语音笔记视图",
                swipeToSelect: true
            ) { nextTab in
                voiceTab = nextTab
            }
            .padding(.top, 2)

            voiceTabBody(note)
        }
        .pageSelectionSwipe(VoiceNoteTab.allCases, selected: voiceTab) { nextTab in
            voiceTab = nextTab
        }
    }

    @ViewBuilder
    private func voiceTabBody(_ note: NoteDetail) -> some View {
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
                    }
                )
                .environment(\.chatTextSelectionEnabled, true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
