import PhotosUI
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

extension NoteDetailView {
    // MARK: - Mode Switching & Direct Manipulation

    func enterEditing(blockIndex: Int?) {
        focusAtEndOnEdit = false
        initialFocusBlock = blockIndex
        externalEditorRevision += 1
        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
            isEditing = true
        }
    }

    func enterEditingAtEnd() {
        initialFocusBlock = nil
        focusAtEndOnEdit = true
        externalEditorRevision += 1
        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
            isEditing = true
        }
    }

    func finishEditing() {
        focusAtEndOnEdit = false
        initialFocusBlock = nil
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

    func toggleReadingTask(at taskIndex: Int, checked: Bool) {
        let updated = NoteMarkdownCodec.toggleMarkdownTask(in: markdown, at: taskIndex, checked: checked)
        guard updated != markdown else { return }
        markdown = updated
        externalEditorRevision += 1
    }

    // MARK: - Auto-Save & Local Recovery

    func handleLocalDraftChange() {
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

    func persistLocalDraft() {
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

    func restoreLocalDraftOnly() {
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
    func flushAutoSave() async {
        guard hasLoadedOnce, conflictingNote == nil, syncState != .saving else { return }
        autoSaveTask?.cancel()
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
            guard let saved = try await saveDraft(using: client, title: titleSnapshot, markdown: markdownSnapshot) else { return }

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

    @MainActor
    private func saveDraft(using client: GatewayClient, title: String, markdown: String) async throws -> NoteDetail? {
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
                return nil
            }
            saved = try await client.updateNote(current, title: title, markdown: markdown)
        } else {
            let attempt = pendingCreate ?? NoteCreateAttempt(title: title, markdown: markdown)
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
        return saved
    }

    struct BackgroundSaveSnapshot {
        let title: String
        let markdown: String
        let note: NoteDetail?
        let noteID: String?
        let projectID: String?
        let pendingCreate: NoteCreateAttempt?
    }

    static func backgroundFlush(
        configuration: GatewayConfiguration,
        snapshot: BackgroundSaveSnapshot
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

    func resolveConflict(keepDraft: Bool) {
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
    func initializeView() async {
        focusAtEndOnEdit = false
        initialFocusBlock = nil
        showsDetailedMetadata = false
        if initialNoteID == nil {
            if startsRecording {
                hasLoadedOnce = true
                isLoading = false
                isEditing = false
                await startNewRecordingClip()
                return
            }
            restoreLocalDraftOnly()
            hasLoadedOnce = true
            isLoading = false
            isEditing = true
            return
        }
        await load()
        await loadRecordings()
    }

    @MainActor
    func load() async {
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
            let wasLoaded = hasLoadedOnce
            hasLoadedOnce = true
            externalEditorRevision += 1
            if !wasLoaded, startsEditing {
                isEditing = true
            }
        } catch {
            self.error = error.localizedDescription
        }
    }
}
