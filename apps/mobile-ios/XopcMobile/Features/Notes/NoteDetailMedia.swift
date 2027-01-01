import PhotosUI
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

struct PendingNoteUpload {
    let name: String
    let mimeType: String
    let data: Data
    let duration: Double?
    let key = UUID()
}

extension NoteDetailView {
    // MARK: - Media Uploads & Attachment Insertion

    @MainActor
    func ensureNoteExistsForAction() async -> String? {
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
    func uploadSelectedPhoto(_ item: PhotosPickerItem) async {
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
    func uploadScannedPages(_ pages: [Data]) async {
        guard !pages.isEmpty else { return }
        for (idx, jpegData) in pages.enumerated() {
            let name = "scan-\(Int(Date().timeIntervalSince1970))-\(idx + 1).jpg"
            await uploadInlineMedia(name: name, mimeType: "image/jpeg", data: jpegData, duration: nil)
        }
    }

    @MainActor
    func uploadFile(_ result: Result<URL, Error>) async {
        if case let .failure(err) = result {
            let foundationError = err as NSError
            if foundationError.domain == NSCocoaErrorDomain, foundationError.code == NSUserCancelledError {
                return
            }
        }
        isUploadingMedia = true
        defer { isUploadingMedia = false }
        do {
            let url = try result.get()
            let granted = url.startAccessingSecurityScopedResource()
            defer {
                if granted {
                    url.stopAccessingSecurityScopedResource()
                }
            }
            let prepared = try NoteAttachmentUpload.prepareFile(at: url)
            await uploadInlineMedia(name: prepared.name, mimeType: prepared.mimeType, data: prepared.data, duration: nil)
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    func uploadInlineMedia(name: String, mimeType: String, data: Data, duration: Double?) async {
        await uploadInlineMedia(PendingNoteUpload(name: name, mimeType: mimeType, data: data, duration: duration))
    }

    @MainActor
    func uploadInlineMedia(_ upload: PendingNoteUpload) async {
        isUploadingMedia = true
        defer { isUploadingMedia = false }
        guard let targetNoteID = await ensureNoteExistsForAction() else { return }
        do {
            let uploaded = try await GatewayClient(configuration: configuration).uploadNoteAttachmentReturning(
                noteID: targetNoteID,
                name: upload.name,
                mimeType: upload.mimeType,
                data: upload.data,
                duration: upload.duration,
                idempotencyKey: upload.key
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
        } catch where !Task.isCancelled {
            // The note already exists. Keep the payload and idempotency key for a safe retry.
            failedUpload = upload
            uploadFailureMessage = FileUploadFailureMessage.resolve(error)
        } catch {
            return
        }
    }

    @MainActor
    func openAttachmentPreview(_ attachment: NoteAttachment) async {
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

    func remainingAttachments(in note: NoteDetail) -> [NoteAttachment] {
        Self.filterNonRecordingAttachments(
            attachments: note.attachments ?? [],
            noteID: note.id,
            markdown: markdown,
            recordings: recordings
        )
    }

    static func filterNonRecordingAttachments(
        attachments: [NoteAttachment],
        noteID: String,
        markdown: String,
        recordings: [NoteRecording]
    ) -> [NoteAttachment] {
        let recordingAttachmentIDs = Set(recordings.compactMap(\.audioAttachmentId))
        return attachments.filter { attachment in
            guard !recordingAttachmentIDs.contains(attachment.id) else { return false }
            let link = "xopc-attachment://notes/\(noteID)/\(attachment.id)"
            return !markdown.contains(link)
        }
    }

    @MainActor
    func openNoteChat(initialPrompt: String? = nil) async {
        guard !isOpeningChat else { return }
        isOpeningChat = true
        defer { isOpeningChat = false }
        await flushAutoSave()
        guard let targetID = await ensureNoteExistsForAction() else { return }
        do {
            let conversationID = try await GatewayClient(configuration: configuration).openNoteConversation(id: targetID)
            if let prompt = initialPrompt?.trimmingCharacters(in: .whitespacesAndNewlines), !prompt.isEmpty {
                try? ComposerDraftStore().save(
                    SavedComposerDraft(text: prompt),
                    scope: ComposerDraftStore.scope(configuration, conversationID: conversationID)
                )
            }
            if showsCloseButton {
                dismiss()
            }
            let locale = AppLocalization.selectedLocale
            let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
            let trimmedNoteTitle = note?.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let name = !trimmedTitle.isEmpty
                ? trimmedTitle
                : (!trimmedNoteTitle.isEmpty ? trimmedNoteTitle : AppLocalization.string("笔记", locale: locale))
            let convTitle = String(format: AppLocalization.string("讨论：%@", locale: locale), locale: locale, name)
            onOpenConversation(conversationID, convTitle, "main")
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    func remove() async {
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
    func mutate(_ note: NoteDetail, status: String? = nil, pinned: Bool? = nil, tags: [String]? = nil) async {
        do {
            let updated = try await GatewayClient(configuration: configuration)
                .updateNoteState(note, status: status, pinned: pinned, tags: tags)
            self.note = updated
            draftBaseRevision = updated.remoteVersion
        } catch {
            self.error = error.localizedDescription
        }
    }

    // MARK: - Multi-Clip Voice Recordings

    @MainActor
    func loadRecordings() async {
        guard let targetID = activeNoteID else { return }
        do {
            let list = try await GatewayClient(configuration: configuration).fetchNoteRecordings(noteID: targetID)
            recordings = list.sorted { $0.clipIndex < $1.clipIndex }
            if selectedRecordingID == nil || !recordings.contains(where: { $0.id == selectedRecordingID }) {
                selectedRecordingID = recordings.last?.id
            }
            if recordings.contains(where: \.isReady), !showPostRecordingSuggestions {
                showPostRecordingSuggestions = true
            }
        } catch let clientError as GatewayClientError {
            if case .http(statusCode: 404, message: _) = clientError {
                recordings = []
                return
            }
            error = clientError.localizedDescription
        } catch is CancellationError {
            return
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    func startNewRecordingClip() async {
        guard !recordingCapture.isActive else { return }
        recordingPlayback.stop()
        guard let targetID = await ensureNoteExistsForAction() else { return }
        let language = AppLocalization.selectedLocale.language.languageCode?.identifier
        _ = await recordingCapture.start(configuration: configuration, noteID: targetID, language: language)
    }

    @MainActor
    func finishActiveRecordingClip() async {
        guard let finished = await recordingCapture.finish(configuration: configuration) else { return }
        var merged = recordings.filter { $0.id != finished.id }
        merged.append(finished)
        merged.sort { $0.clipIndex < $1.clipIndex }
        recordings = merged
        selectedRecordingID = finished.id
        showPostRecordingSuggestions = true
        // Refresh note metadata (attachments) without overwriting handwritten draft content.
        if let targetID = activeNoteID,
           let refreshed = try? await GatewayClient(configuration: configuration).fetchNote(id: targetID)
        {
            note = refreshed
            draftBaseRevision = refreshed.remoteVersion
        }
    }

    @MainActor
    func cancelActiveRecordingClip() async {
        await recordingCapture.cancel(configuration: configuration)
    }

    @MainActor
    func deleteRecordingClip(_ recording: NoteRecording) async {
        guard let targetID = activeNoteID else { return }
        do {
            try await GatewayClient(configuration: configuration).deleteNoteRecording(
                noteID: targetID,
                recordingID: recording.id
            )
            recordingPlayback.invalidateCache(recordingID: recording.id)
            recordings.removeAll { $0.id == recording.id }
            if selectedRecordingID == recording.id {
                selectedRecordingID = recordings.last?.id
            }
            if !recordings.contains(where: \.isReady) {
                showPostRecordingSuggestions = false
            }
        } catch {
            self.error = error.localizedDescription
        }
    }

    // MARK: - AI Apply & Recording Timestamp Anchors

    @MainActor
    func applyAiProposal(operations: [NotePatchOperation], mode: NoteAiApplyMode) async throws {
        let merged = NoteMarkdownCodec.mergeAiProposal(
            original: markdown,
            operations: operations,
            mode: mode
        )
        switch mode {
        case .replace, .append:
            markdown = merged
            externalEditorRevision += 1
            aiEditOpen = false
            autoSaveTask?.cancel()
            Task { await flushAutoSave() }
        case .saveAsNew:
            let newTitle = NoteMarkdownCodec.deriveAiNewNoteTitle(
                currentTitle: title,
                noteTitle: note?.title,
                updatedMarkdown: merged
            )
            let created = try await GatewayClient(configuration: configuration).createNote(
                title: newTitle,
                markdown: merged,
                projectID: projectID
            )
            aiEditOpen = false
            MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                aiCreatedNoteBanner = created
            }
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(6))
                if aiCreatedNoteBanner?.id == created.id {
                    MobileMotion.perform(MobileMotion.exitDuration, reduceMotion: reduceMotion) {
                        aiCreatedNoteBanner = nil
                    }
                }
            }
        }
    }

    @MainActor
    func insertRecordingTimestamp() {
        let clipIndex = recordingCapture.activeRecording?.clipIndex ?? (recordings.last?.clipIndex ?? 0) + 1
        let elapsedMs = Int64((recordingCapture.duration * 1000).rounded())
        let isZh = NotePresentation.isChineseLocale(AppLocalization.selectedLocale)
        let ref = NotePresentation.formatRecordingTimestampRef(
            clipIndex: clipIndex,
            elapsedMs: elapsedMs,
            isChinese: isZh
        )

        if isEditing {
            var blocks = NoteMarkdownCodec.parseNoteDocument(markdown)
            if blocks.indices.contains(activeBlockIndex), blocks[activeBlockIndex].isTextEditable {
                let existing = blocks[activeBlockIndex].text
                let separator = existing.isEmpty || existing.hasSuffix(" ") || existing.hasSuffix("\n") ? "" : " "
                blocks[activeBlockIndex].text = "\(existing)\(separator)\(ref) "
            } else {
                let insertAt = min(activeBlockIndex + 1, blocks.count)
                blocks.insert(NoteDocBlock(kind: .paragraph, text: "\(ref) "), at: insertAt)
                activeBlockIndex = insertAt
            }
            markdown = NoteMarkdownCodec.serializeNoteDocument(blocks)
        } else {
            let trimmed = markdown.replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression)
            markdown = trimmed.isEmpty ? ref : "\(trimmed)\n\n\(ref)"
        }
        externalEditorRevision += 1
    }

    @MainActor
    func seekToRecordingClip(clipIndex: Int, seconds: TimeInterval) {
        guard let noteID = activeNoteID else { return }
        let matched = recordings.first(where: { $0.clipIndex == clipIndex && $0.isReady })
            ?? recordings.first(where: { $0.clipIndex == clipIndex })
        guard let clip = matched else { return }
        selectedRecordingID = clip.id
        guard clip.isReady else { return }
        recordingPlayback.seekAndPlay(
            configuration: configuration,
            noteID: noteID,
            recording: clip,
            seconds: seconds
        )
    }
}
