import PhotosUI
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

extension NoteDetailView {
    // MARK: - Top Toolbar (Idle/Reading vs Editing)

    @ToolbarContentBuilder
    var toolbarContent: some ToolbarContent {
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

    func noteHeader(_ note: NoteDetail) -> some View {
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
                    if voicePlayback.isLoading, voicePlayback.activeAttachmentID == audio.id {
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
}
