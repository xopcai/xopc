import PhotosUI
import QuickLook
import SwiftUI
import UIKit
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
                    .tint(mobileTheme.action)
                    .foregroundStyle(mobileTheme.action)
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
                    MobileHeaderIconButton(
                        recordingCapture.isActive ? "完成录音" : "录制语音片段",
                        systemImage: recordingCapture.isActive ? "stop.circle.fill" : "mic",
                        size: 36
                    ) {
                        if recordingCapture.isActive {
                            Task { await finishActiveRecordingClip() }
                        } else {
                            Task { await startNewRecordingClip() }
                        }
                    }
                    .disabled(recordingCapture.isStarting || recordingCapture.isFinishing)
                    .accessibilityIdentifier("note-detail-record-clip")

                    if !readingParts.isEmpty, NotePresentation.shouldShowHeaderSearch(markdown: markdown) {
                        MobileHeaderIconButton("在笔记中查找", systemImage: "magnifyingglass", size: 36) {
                            readingTarget = nil
                            readingToolsOpen = true
                        }
                        .accessibilityIdentifier("note-reading-tools")
                    }
                    if let note {
                        MobileHeaderIconButton("继续对话", systemImage: "bubble.left", size: 36) {
                            Task { await openNoteChat() }
                        }
                        .accessibilityIdentifier("note-detail-chat")

                        Menu {
                            Button("查找与目录", systemImage: "magnifyingglass") {
                                readingTarget = nil
                                readingToolsOpen = true
                            }
                            Button("分享笔记", systemImage: "square.and.arrow.up") {
                                Task { await publishNoteShare(note) }
                            }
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

    private var syncStatusText: LocalizedStringKey {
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
                if !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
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
                enterEditing(blockIndex: nil)
            }

            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { noteMetadata(note) }
                VStack(alignment: .leading, spacing: 6) { noteMetadata(note) }
            }
            .mobileTextStyle(.caption)
            .foregroundStyle(mobileTheme.secondary)

            noteTagsRow(note)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func noteTagsRow(_ note: NoteDetail) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(note.tags ?? [], id: \.self) { tag in
                    Button {
                        tagsSheetOpen = true
                    } label: {
                        Text("#\(tag)")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(mobileTheme.action)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                            .background(mobileTheme.active, in: .capsule)
                    }
                    .buttonStyle(.plain)
                }
                Button {
                    tagsSheetOpen = true
                } label: {
                    HStack(spacing: 3) {
                        Image(systemName: "plus")
                            .font(.caption2.weight(.semibold))
                        Text("标签")
                            .font(.caption.weight(.medium))
                    }
                    .foregroundStyle(mobileTheme.secondary)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
                    .background(mobileTheme.panel, in: .capsule)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("note-inline-add-tag")
            }
        }
    }

    @ViewBuilder
    private func noteMetadata(_ note: NoteDetail) -> some View {
        Button {
            MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                showsDetailedMetadata.toggle()
            }
        } label: {
            Text(
                showsDetailedMetadata
                    ? NotePresentation.detailedMetadataText(
                        createdAt: note.createdAt,
                        markdown: markdown,
                        locale: AppLocalization.selectedLocale
                    )
                    : NotePresentation.relativeTimestamp(
                        from: note.updatedAt,
                        locale: AppLocalization.selectedLocale
                    )
            )
            .contentTransition(.numericText())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("note-metadata-timestamp")

        Menu {
            statusMenuOption("inbox", label: "收件箱", systemImage: "tray", note: note)
            statusMenuOption("processed", label: "已处理", systemImage: "checkmark.circle", note: note)
            statusMenuOption("archived", label: "已归档", systemImage: "archivebox", note: note)
        } label: {
            HStack(spacing: 4) {
                Text(note.status.noteStatusLabel)
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.semibold))
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(mobileTheme.panel, in: .rect(cornerRadius: 6))
        }
        .accessibilityIdentifier("note-status-pill")

        if note.pinned == true {
            Label("已置顶", systemImage: "pin.fill")
                .foregroundStyle(mobileTheme.action)
        }
    }

    private func statusMenuOption(_ targetStatus: String, label: LocalizedStringKey, systemImage: String, note: NoteDetail) -> some View {
        Button {
            guard note.status != targetStatus else { return }
            Task { await mutate(note, status: targetStatus) }
        } label: {
            if note.status == targetStatus {
                Label(label, systemImage: "checkmark")
            } else {
                Label(label, systemImage: systemImage)
            }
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

    @MainActor
    func publishNoteShare(_ note: NoteDetail) async {
        guard !isSharingNote else { return }
        isSharingNote = true
        defer { isSharingNote = false }
        do {
            await flushAutoSave()
            let version = self.note?.updatedAt ?? note.updatedAt
            let published = try await GatewayClient(configuration: configuration).shareNote(
                noteID: note.id,
                expectedNoteVersion: version
            )
            sharedPublication = published
        } catch {
            self.error = error.localizedDescription
        }
    }
}

struct NoteHostedShareResultSheet: View {
    let publication: HostedNotePublicationRecord
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false

    var body: some View {
        NavigationStack {
            Form {
                Section("公开分享链接") {
                    Text(publication.title)
                        .font(.headline)
                    Text(publication.shareUrl)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
                Section {
                    Button {
                        UIPasteboard.general.string = publication.shareUrl
                        copied = true
                    } label: {
                        Label(copied ? "已复制" : "复制链接", systemImage: "doc.on.doc")
                    }
                    if let url = URL(string: publication.shareUrl) {
                        Link(destination: url) {
                            Label("在浏览器中打开", systemImage: "arrow.up.right")
                        }
                        ShareLink(item: url) {
                            Label("系统分享", systemImage: "square.and.arrow.up")
                        }
                    }
                }
            }
            .navigationTitle("分享笔记")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium])
    }
}
