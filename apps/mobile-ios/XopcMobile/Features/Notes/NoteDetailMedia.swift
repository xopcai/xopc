import PhotosUI
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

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

    func originalRecording(in note: NoteDetail) -> NoteAttachment? {
        guard note.kind == "voice" else { return nil }
        let audio = note.attachments?.filter { $0.mimeType.hasPrefix("audio/") || $0.type == "audio" } ?? []
        if let originalID = discussion?.discussion.audioAttachmentId {
            return audio.first(where: { $0.id == originalID }) ?? audio.first
        }
        return audio.first
    }

    func remainingAttachments(in note: NoteDetail) -> [NoteAttachment] {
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
    func openConversation(_ note: NoteDetail) async {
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

    // MARK: - Discussion Monitoring

    @MainActor
    func triggerDiscussionRetry() async {
        guard let discussion else { return }
        if hasLocalRecording, discussion.discussion.failureStage == "audio_upload" {
            await retryLocalRecording()
        } else {
            await retryDiscussion()
        }
    }

    @MainActor
    func monitorDiscussion() async {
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
