import CryptoKit
import Foundation

// swiftlint:disable file_length

private struct SpeechRequest: Encodable {
    let text: String
    let language: String
    var audioOnlyContext: Bool?
    var chunkIndex: Int?
}

private struct MessageNoteCapture: Encodable {
    let text: String
    let channel = "app"
    let platform = "ios"
}

private struct MemoryDocEnvelope: Decodable { let doc: MemoryParsedDoc }
private struct MemoryPatchEnvelope: Decodable { let receipt: MemoryReceipt; let doc: MemoryParsedDoc }
private struct MemorySearchEnvelope: Decodable { let hits: [MemorySearchHit] }
private struct MemoryRevisionsEnvelope: Decodable { let revisions: [MemoryRevision] }
private struct MemorySettingsAboutEnvelope: Decodable { let settings: MobileUserSettings? }
private struct MemoryCreateDocBody: Encodable {
    let kind: String
    let title: String
    let summary: String?
}

private struct MemoryRawSaveBody: Encodable { let rawMarkdown: String }
private struct MemoryQuickCorrectBody: Encodable { let instruction: String }
private struct MemorySettingsPatchBody: Encodable {
    let memoryEnabled: Bool?
    let showMemoryReferences: Bool?
    let sensitiveWritePolicy: String?
}

private struct MemoryFeedbackBody: Encodable {
    let entryKey: String
    let docId: String
    let rating: String
}

struct MemoryPatchRequest: Encodable {
    let action: String
    let section: String?
    let content: String?
    let entryKey: String?
    let pinned: Bool?
    let isHardRule: Bool?
    let checked: Bool?
    let recordHistory: Bool?

    init(
        action: String,
        section: String? = nil,
        content: String? = nil,
        entryKey: String? = nil,
        pinned: Bool? = nil,
        isHardRule: Bool? = nil,
        checked: Bool? = nil,
        recordHistory: Bool? = nil
    ) {
        self.action = action
        self.section = section
        self.content = content
        self.entryKey = entryKey
        self.pinned = pinned
        self.isHardRule = isHardRule
        self.checked = checked
        self.recordHistory = recordHistory
    }
}

struct TaskExternalAction: Decodable, Identifiable {
    let id: String
    let targetSummary: String
    let draftPreview: String
    let status: String
    let errorMessage: String?
}

private struct TaskExternalActionsResponse: Decodable { let items: [TaskExternalAction] }

extension GatewayClient {
    func taskExternalActions(taskID: String) async throws -> [TaskExternalAction] {
        let result: TaskExternalActionsResponse = try await request(path: "/api/tasks/\(pathSegment(taskID))/external-actions")
        return result.items
    }

    func decideTaskExternalAction(taskID: String, actionID: String, approve: Bool) async throws {
        let path = try "/api/tasks/\(pathSegment(taskID))/external-actions/\(pathSegment(actionID))/decision"
        let _: IgnoredResponse = try await request(path: path, method: "POST",
                                                   body: encoder.encode(["decision": approve ? "approve" : "discard"]))
    }
}

private struct UserMutationResult: Decodable {}
private struct ShareRenewRequest: Encodable { let ttlMs: Int64 }
private struct LocalShareExtendRequest: Encodable { let extendTtlMs: Int64 }
private struct HostedNoteShareRequest: Encodable {
    let expectedNoteVersion: Int64
    let ttlMs: Int64
}

extension GatewayClient {
    func fetchNotes(search: String = "", status: String = "", projectID: String? = nil,
                    offset: Int = 0) async throws -> NotePage
    {
        var query = [
            URLQueryItem(name: "limit", value: "100"),
            URLQueryItem(name: "sortBy", value: "updatedAt"),
            URLQueryItem(name: "sortOrder", value: "desc")
        ]
        if offset > 0 {
            query.append(URLQueryItem(name: "offset", value: String(offset)))
        }
        if !search.isEmpty {
            query.append(URLQueryItem(name: "search", value: search))
        }
        if !status.isEmpty {
            query.append(URLQueryItem(name: "status", value: status))
        }
        if let projectID {
            query.append(URLQueryItem(name: "projectId", value: projectID))
        }
        return try await request(path: "/api/notes", queryItems: query)
    }

    func fetchNote(id: String) async throws -> NoteDetail {
        let response: NoteDetailEnvelope = try await request(path: "/api/notes/\(id)")
        return response.note
    }

    func createNote(title: String, markdown: String, kind: String = "thought", projectID: String? = nil,
                    idempotencyKey: UUID? = nil) async throws -> NoteDetail
    {
        let body = try encoder.encode(NoteMutation(title: title, markdown: markdown, kind: kind, platform: "ios", projectId: projectID))
        let response: NoteDetailEnvelope = try await request(path: "/api/notes", method: "POST", body: body,
                                                             idempotencyKey: idempotencyKey)
        return response.note
    }

    func saveMessageAsNote(_ text: String) async throws -> NoteDetail {
        let body = try encoder.encode(MessageNoteCapture(text: text))
        let response: NoteDetailEnvelope = try await request(path: "/api/notes/quick-capture", method: "POST", body: body)
        return response.note
    }

    func updateNote(_ note: NoteDetail, title: String, markdown: String) async throws -> NoteDetail {
        let body = try encoder.encode(NoteUpdateMutation(
            title: title,
            markdown: markdown,
            status: nil,
            pinned: nil,
            tags: nil,
            expectedRevision: note.remoteVersion
        ))
        let response: NoteDetailEnvelope = try await request(path: "/api/notes/\(note.id)", method: "PATCH", body: body)
        return response.note
    }

    func updateNoteState(_ note: NoteDetail, status: String? = nil, pinned: Bool? = nil, tags: [String]? = nil) async throws -> NoteDetail {
        let body = try encoder.encode(NoteUpdateMutation(
            title: nil,
            markdown: nil,
            status: status,
            pinned: pinned,
            tags: tags,
            expectedRevision: note.remoteVersion
        ))
        let response: NoteDetailEnvelope = try await request(
            path: "/api/notes/\(note.id)",
            method: "PATCH",
            body: body
        )
        return response.note
    }

    func updateNoteByID(_ noteID: String, status: String? = nil, pinned: Bool? = nil, tags: [String]? = nil) async throws -> NoteDetail {
        let current = try await fetchNote(id: noteID)
        return try await updateNoteState(current, status: status, pinned: pinned, tags: tags)
    }

    func previewNoteAiEdit(noteID: String, instruction: String, markdown: String, selectedText: String = "") async throws -> NoteAiEditResult {
        let trimmedSelection = selectedText.trimmingCharacters(in: .whitespacesAndNewlines)
        let context: NoteAiEditContext
        if !trimmedSelection.isEmpty,
           let firstRange = markdown.range(of: trimmedSelection),
           markdown.range(of: trimmedSelection, options: .backwards) == firstRange
        {
            let start = markdown.distance(from: markdown.startIndex, to: firstRange.lowerBound)
            let end = markdown.distance(from: markdown.startIndex, to: firstRange.upperBound)
            context = NoteAiEditContext(type: "selection", range: NoteAiEditRange(start: start, end: end))
        } else {
            context = NoteAiEditContext(type: "note", range: NoteAiEditRange(start: 0, end: markdown.count))
        }
        let payload = NoteAiEditRequest(instruction: instruction.trimmingCharacters(in: .whitespacesAndNewlines),
                                        markdown: markdown, context: context)
        let body = try encoder.encode(payload)
        return try await request(path: "/api/notes/\(noteID)/ai/edit", method: "POST", body: body)
    }

    func fetchNoteAttachment(noteID: String, attachmentID: String) async throws -> Data {
        try await requestData(path: "/api/notes/\(noteID)/media/\(attachmentID)")
    }

    func synthesizeSpeech(
        text: String,
        language: String,
        audioOnlyContext: Bool? = nil,
        chunkIndex: Int? = nil
    ) async throws -> Data {
        var request = try URLRequest(url: makeURL(path: "/api/voice/speech", queryItems: []))
        request.httpMethod = "POST"
        request.httpBody = try encoder.encode(
            SpeechRequest(text: text, language: language, audioOnlyContext: audioOnlyContext, chunkIndex: chunkIndex)
        )
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if !configuration.token.isEmpty {
            request.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }
        let (data, response) = try await session.data(for: GatewayPairingService.shared.signedRequest(request))
        guard let http = response as? HTTPURLResponse else { throw GatewayClientError.invalidResponse }
        guard (200 ..< 300).contains(http.statusCode) else {
            let payload = try? decoder.decode(GatewayErrorPayload.self, from: data)
            throw GatewayClientError.http(statusCode: http.statusCode, message: payload?.message)
        }
        guard !data.isEmpty else { throw GatewayClientError.invalidResponse }
        return data
    }

    func uploadNoteAttachmentReturning(noteID: String, name: String, mimeType: String, data: Data,
                                       duration: Double? = nil, idempotencyKey: UUID? = nil) async throws -> NoteAttachment?
    {
        let boundary = "xopc-\(UUID().uuidString.lowercased())"
        let safeName = name.replacingOccurrences(of: "\"", with: "_")
            .replacingOccurrences(of: "\r", with: "_")
            .replacingOccurrences(of: "\n", with: "_")
        var body = Data()
        body.append("--\(boundary)\r\n")
        body.append("Content-Disposition: form-data; name=\"file\"; filename=\"\(safeName)\"\r\n")
        body.append("Content-Type: \(mimeType)\r\n\r\n")
        body.append(data)
        body.append("\r\n")
        if let duration, duration > 0 {
            body.appendMultipart(name: "duration", value: String(Int(ceil(duration))), boundary: boundary)
        }
        body.append("--\(boundary)--\r\n")

        var request = try URLRequest(url: makeURL(path: "/api/notes/\(noteID)/media", queryItems: []))
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        if let idempotencyKey {
            request.setValue(idempotencyKey.uuidString, forHTTPHeaderField: "Idempotency-Key")
        }
        if !configuration.token.isEmpty {
            request.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }
        let (responseData, response) = try await session.data(for: GatewayPairingService.shared.signedRequest(request))
        guard let http = response as? HTTPURLResponse else { throw GatewayClientError.invalidResponse }
        guard (200 ..< 300).contains(http.statusCode) else {
            let payload = try? decoder.decode(GatewayErrorPayload.self, from: responseData)
            throw GatewayClientError.http(statusCode: http.statusCode, message: payload?.message)
        }
        return (try? decoder.decode(NoteAttachmentUploadEnvelope.self, from: responseData))?.attachment
    }

    func deleteNote(_ note: NoteDetail) async throws {
        let body = try encoder.encode(RevisionMutation(expectedRevision: note.remoteVersion.map(Int64.init)))
        let _: DeleteEnvelope = try await request(path: "/api/notes/\(note.id)", method: "DELETE", body: body)
    }

    func deleteNoteByID(_ noteID: String) async throws {
        let current = try await fetchNote(id: noteID)
        try await deleteNote(current)
    }

    func openNoteConversation(id: String) async throws -> String {
        let body = try encoder.encode(EmptyMutation())
        let response: NoteConversationEnvelope = try await request(path: "/api/notes/\(id)/chat", method: "POST", body: body)
        return response.conversationId
    }

    func fetchTasks(projectID: String? = nil, search: String = "", offset: Int = 0, limit: Int = 100) async throws -> TaskPage {
        var query = [URLQueryItem(name: "limit", value: String(limit))]
        if let projectID {
            query.append(URLQueryItem(name: "projectId", value: projectID))
        }
        if !search.isEmpty {
            query.append(URLQueryItem(name: "search", value: search))
        }
        if offset > 0 {
            query.append(URLQueryItem(name: "offset", value: String(offset)))
        }
        return try await request(path: "/api/tasks", queryItems: query)
    }

    func fetchTask(id: String) async throws -> TaskDetailEnvelope {
        try await request(path: "/api/tasks/\(id)")
    }

    func createTask(_ mutation: ProjectTaskMutation) async throws -> TaskRecord {
        let body = try encoder.encode(mutation)
        let result: ProjectTaskCreationEnvelope = try await request(path: "/api/tasks", method: "POST", body: body)
        guard result.ok, let task = result.task else { throw GatewayClientError.server("任务创建未完成") }
        return task
    }

    func commandTask(_ task: TaskRecord, command: String, agentID: String? = nil,
                     waitID: String? = nil, reason: String? = nil) async throws
    {
        let mutation = try TaskCommandMutation(
            idempotencyKey: UUID().uuidString.lowercased(), expectedVersion: task.version,
            command: .make(type: command, agentID: agentID ?? task.delegateAgentId,
                           waitID: waitID, reason: reason)
        )
        let body = try encoder.encode(mutation)
        let result: TaskCommandAcknowledgement = try await request(
            path: "/api/tasks/\(task.id)/commands", method: "POST", body: body
        )
        guard result.ok else { throw GatewayClientError.server("任务更新未完成") }
    }

    func resumeTask(id: String, reason: String? = nil, instruction: String? = nil) async throws {
        let body = try encoder.encode(TaskResumeMutation(
            reason: reason, instruction: instruction, idempotencyKey: UUID().uuidString.lowercased()
        ))
        let result: TaskCommandAcknowledgement = try await request(
            path: "/api/tasks/\(id)/resume", method: "POST", body: body
        )
        guard result.ok else { throw GatewayClientError.server("任务更新未完成") }
    }

    func cancelTask(id: String, reason: String? = nil) async throws {
        let body = try encoder.encode(TaskCancelMutation(
            reason: reason, idempotencyKey: UUID().uuidString.lowercased()
        ))
        let result: TaskCommandAcknowledgement = try await request(
            path: "/api/tasks/\(id)/cancel", method: "POST", body: body
        )
        guard result.ok else { throw GatewayClientError.server("任务更新未完成") }
    }

    func followUpTask(id: String, instruction: String, agentID: String? = nil) async throws {
        let body = try encoder.encode(TaskFollowUpMutation(
            instruction: instruction, agentId: agentID, idempotencyKey: UUID().uuidString.lowercased()
        ))
        let result: TaskCommandAcknowledgement = try await request(
            path: "/api/tasks/\(id)/follow-up", method: "POST", body: body
        )
        guard result.ok else { throw GatewayClientError.server("任务更新未完成") }
    }

    func resolveTaskWait(taskID: String, waitID: String, decision: String? = nil, note: String? = nil) async throws {
        let resolution: TaskWaitResolutionPayload? = if decision != nil || note != nil {
            TaskWaitResolutionPayload(decision: decision, note: note)
        } else {
            nil
        }
        let body = try encoder.encode(TaskWaitResolveMutation(
            resolution: resolution,
            idempotencyKey: UUID().uuidString.lowercased()
        ))
        let result: TaskCommandAcknowledgement = try await request(
            path: "/api/tasks/\(taskID)/waits/\(waitID)/resolve", method: "POST", body: body
        )
        guard result.ok else { throw GatewayClientError.server("任务更新未完成") }
    }

    func cancelTaskRun(runID: String, expectedVersion: Int, reason: String = "Cancelled from mobile") async throws {
        let body = try encoder.encode(TaskRunCancelMutation(expectedVersion: expectedVersion, reason: reason))
        let result: TaskCommandAcknowledgement = try await request(
            path: "/api/task-runs/\(runID)/cancel", method: "POST", body: body
        )
        guard result.ok else { throw GatewayClientError.server("停止执行未完成") }
    }

    func fetchProjects() async throws -> ProjectPage {
        try await request(path: "/api/projects", queryItems: [
            URLQueryItem(name: "limit", value: "100"),
            URLQueryItem(name: "sortBy", value: "updatedAt"),
            URLQueryItem(name: "sortOrder", value: "desc"),
            URLQueryItem(name: "includeOperating", value: "true")
        ])
    }

    func fetchProject(id: String) async throws -> ProjectRecord {
        let response: ProjectDetailEnvelope = try await request(path: "/api/projects/\(id)")
        return response.project
    }

    func fetchProjectSessions(id: String, sidebarFilter: SidebarSessionFilter = .all) async throws -> [ConversationSummary] {
        var query: [URLQueryItem] = []
        if sidebarFilter != .all {
            query.append(URLQueryItem(name: "sidebarFilter", value: sidebarFilter.rawValue))
        }
        let response: ProjectSessionsEnvelope = try await request(path: "/api/projects/\(id)/sessions", queryItems: query)
        return response.sessions
    }

    func fetchAutomations(projectID: String? = nil) async throws -> [AutomationRecord] {
        let query = projectID.map { [URLQueryItem(name: "projectId", value: $0)] } ?? []
        let response: AutomationPage = try await request(path: "/api/automations", queryItems: query)
        return response.automations
    }

    func fetchAutomation(id: String) async throws -> AutomationRecord {
        let segment = try pathSegment(id)
        let response: AutomationDetailEnvelope = try await request(path: "/api/automations/\(segment)")
        return response.automation
    }

    func fetchAutomationRuns(id: String) async throws -> [AutomationRunRecord] {
        let response: AutomationRunsEnvelope = try await request(
            path: "/api/automation-runs",
            queryItems: [
                URLQueryItem(name: "automationId", value: id),
                URLQueryItem(name: "limit", value: "20")
            ]
        )
        return response.runs
    }

    func fetchAutomationRun(id: String) async throws -> AutomationRunRecord {
        let segment = try pathSegment(id)
        let response: AutomationRunDetailEnvelope = try await request(path: "/api/automation-runs/\(segment)")
        return response.run
    }

    func fetchAutomationRunEvents(id: String) async throws -> [AutomationRunEvent] {
        let segment = try pathSegment(id)
        let response: AutomationRunEventsEnvelope = try await request(path: "/api/automation-runs/\(segment)/events")
        return response.events
    }

    func cancelAutomationRun(id: String) async throws {
        let segment = try pathSegment(id)
        let response: AutomationCancelEnvelope = try await request(
            path: "/api/automation-runs/\(segment)/cancel", method: "POST", body: encoder.encode(EmptyMutation())
        )
        guard response.cancelled else { throw GatewayClientError.server("未能取消此次运行") }
    }

    func rerunAutomation(id: String) async throws -> AutomationRunRecord {
        let segment = try pathSegment(id)
        let response: AutomationRunDetailEnvelope = try await request(
            path: "/api/automation-runs/\(segment)/rerun", method: "POST", body: encoder.encode(EmptyMutation())
        )
        return response.run
    }

    func updateScheduledAutomation(_ automation: AutomationRecord, name: String, instruction: String,
                                   cron: String, enabled: Bool) async throws -> AutomationRecord
    {
        let segment = try pathSegment(automation.id)
        let schedule = AutomationSchedule(
            kind: "cron", everyMs: nil, anchorMs: nil, cronExpression: cron,
            timeZone: automation.trigger.schedule?.timeZone, onceAt: nil
        )
        let action = AutomationAction(
            kind: "agent", instruction: instruction, goal: nil,
            agentId: automation.action.agentId, workingDirectory: automation.action.workingDirectory,
            model: automation.action.model, timeoutSeconds: automation.action.timeoutSeconds
        )
        let mutation = ScheduledAutomationUpdateMutation(
            expectedRevision: automation.updatedAtMs, name: name,
            trigger: AutomationTrigger(kind: "schedule", schedule: schedule),
            action: action, enabled: enabled
        )
        let body = try encoder.encode(mutation)
        let response: AutomationDetailEnvelope = try await request(
            path: "/api/automations/\(segment)", method: "PATCH", body: body
        )
        return response.automation
    }

    func setAutomation(_ automation: AutomationRecord, enabled: Bool) async throws -> AutomationRecord {
        let segment = try pathSegment(automation.id)
        let action = enabled ? "resume" : "pause"
        let body = try encoder.encode(RevisionMutation(expectedRevision: automation.updatedAtMs))
        let response: AutomationDetailEnvelope = try await request(
            path: "/api/automations/\(segment)/\(action)",
            method: "POST",
            body: body
        )
        return response.automation
    }

    func deleteAutomation(_ automation: AutomationRecord) async throws {
        let segment = try pathSegment(automation.id)
        let body = try encoder.encode(RevisionMutation(expectedRevision: automation.updatedAtMs))
        let response: AutomationDeleteEnvelope = try await request(
            path: "/api/automations/\(segment)", method: "DELETE", body: body
        )
        guard response.removed else { throw GatewayClientError.invalidResponse }
    }

    func runAutomation(id: String) async throws -> String {
        let segment = try pathSegment(id)
        let body = try encoder.encode(EmptyMutation())
        let response: AutomationRunEnvelope = try await request(path: "/api/automations/\(segment)/run", method: "POST", body: body)
        guard let id = response.run?.id else { throw GatewayClientError.invalidResponse }
        return id
    }

    func openAutomationConversation(
        automationId: String? = nil,
        runId: String? = nil,
        projectId: String? = nil
    ) async throws -> ConversationSelection {
        struct Response: Decodable {
            let conversationId: String
        }
        let body = AutomationConversationScopePayload(
            automationId: automationId,
            runId: runId,
            projectId: projectId
        )
        let response: Response = try await request(
            path: "/api/automations/configuration-conversations",
            method: "POST",
            body: encoder.encode(body)
        )
        guard UUID(uuidString: response.conversationId) != nil else { throw GatewayClientError.invalidResponse }
        return .existing(id: response.conversationId, title: "", agentId: "main")
    }

    func fetchAutomationConfiguration(conversationID: String) async throws -> AutomationConfigurationEnvelope {
        let segment = try pathSegment(conversationID)
        return try await request(path: "/api/automations/configuration-conversations/\(segment)")
    }

    func fetchDefaultFileSpace() async throws -> FileSpace {
        let response: FileSpaceEnvelope = try await request(path: "/api/files/default-space")
        return response.space
    }

    func fetchFileSpaces() async throws -> [FileSpace] {
        let response: FileSpacesPage = try await request(path: "/api/files/spaces")
        return response.spaces
    }

    func fetchRecentFiles() async throws -> [FileResource] {
        let response: FileResourcePage = try await request(
            path: "/api/files/recent", queryItems: [URLQueryItem(name: "limit", value: "50")]
        )
        return response.items
    }

    func fetchFiles(spaceID: String, path: String = "") async throws -> [FileResource] {
        let response: FileResourcePage = try await request(
            path: "/api/files/spaces/\(spaceID)/children",
            queryItems: path.isEmpty ? [] : [URLQueryItem(name: "path", value: path)]
        )
        return response.items
    }

    func searchFiles(query: String, spaceID: String? = nil) async throws -> [FileResource] {
        var items = [URLQueryItem(name: "q", value: query), URLQueryItem(name: "limit", value: "100")]
        if let spaceID, !spaceID.isEmpty {
            items.append(URLQueryItem(name: "spaceId", value: spaceID))
        }
        let response: FileResourcePage = try await request(
            path: "/api/files/search",
            queryItems: items
        )
        return response.items
    }

    func fetchFile(id: String) async throws -> FileResource {
        let response: FileResourceEnvelope = try await request(path: "/api/files/\(id)")
        guard response.resource.id == id else { throw GatewayClientError.invalidResponse }
        return response.resource
    }

    func fetchFileText(_ file: FileResource) async throws -> String {
        let data = try await requestData(path: "/api/files/\(file.id)/content", expectedETag: file.revision)
        guard let value = String(data: data, encoding: .utf8) else {
            throw GatewayClientError.invalidPayload("文件不是 UTF-8 文本")
        }
        return value
    }

    func updateFileText(id: String, content: String, revision: String) async throws -> FileResource {
        let body = try encoder.encode(FileContentMutation(content: content, revision: revision))
        let response: FileResourceEnvelope = try await request(
            path: "/api/files/\(id)/content",
            method: "PUT",
            body: body
        )
        return response.resource
    }

    private struct UploadProgress: Decodable {
        let offset: Int
        let resource: FileResource?
    }

    func uploadFile(spaceID: String, directory: String, name: String, mimeType _: String, data: Data) async throws -> FileResource {
        guard data.count <= FileTransferLimit.uploadBytes, FileUploadName.isValid(name) else {
            throw GatewayClientError.invalidResponse
        }
        let path = try "/api/files/spaces/\(pathSegment(spaceID))/upload"
        let chunkSize = 256 * 1024
        let uploadID = UUID().uuidString.lowercased()
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        var offset = 0
        var failures = 0
        var restarts = 0
        while true {
            try Task.checkCancellation()
            let start = data.startIndex + offset
            let chunk = data[start ..< min(start + chunkSize, data.endIndex)]
            let body = try JSONSerialization.data(withJSONObject: [
                "uploadId": uploadID, "name": name, "directory": directory, "sha256": digest,
                "size": data.count, "offset": offset, "data": chunk.base64EncodedString()
            ])
            let reply: UploadProgress
            do {
                reply = try await request(path: path, method: "POST", body: body, timeout: 30)
            } catch let error as GatewayClientError {
                let transient: Bool = if case let .http(status, _) = error {
                    status == 408 || status == 429 || status >= 500
                } else {
                    error.isConnectionInterruption
                }
                guard transient, failures < 10 else { throw error }
                try await Task.sleep(for: .milliseconds(min(8000, 500 << failures)))
                failures += 1
                continue
            }
            if let file = reply.resource {
                let expected = [directory, name].filter { !$0.isEmpty }.joined(separator: "/")
                guard reply.offset == data.count, file.size == data.count, file.spaceId == spaceID,
                      file.relativePath == expected, file.kind == "file" else { throw GatewayClientError.invalidResponse }
                return file
            }
            if reply.offset < offset {
                restarts += 1
            }
            guard reply.offset >= 0, reply.offset < data.count, reply.offset != offset, restarts <= 2,
                  reply.offset % chunkSize == 0 else { throw GatewayClientError.invalidResponse }
            failures = 0
            offset = reply.offset
        }
    }

    func downloadFile(_ file: FileResource) async throws -> URL {
        var request = try URLRequest(url: makeURL(path: "/api/files/\(file.id)/content", queryItems: []))
        if !configuration.token.isEmpty {
            request.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }
        let (temporaryURL, response) = try await session.download(for: GatewayPairingService.shared.signedRequest(request))
        guard let http = response as? HTTPURLResponse else { throw GatewayClientError.invalidResponse }
        guard (200 ..< 300).contains(http.statusCode) else {
            throw GatewayClientError.http(statusCode: http.statusCode, message: nil)
        }
        let size = try temporaryURL.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard size <= FileTransferLimit.downloadBytes else { throw FileTransferError.tooLargeForDownload }
        let directory = FileManager.default.temporaryDirectory.appending(path: "xopc-file-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let destination = directory.appending(path: URL(fileURLWithPath: file.name).lastPathComponent)
        try FileManager.default.moveItem(at: temporaryURL, to: destination)
        return destination
    }

    private func memoryPathSegment(_ raw: String) throws -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              !trimmed.contains("/"),
              !trimmed.contains("\\"),
              trimmed != ".",
              trimmed != "..",
              trimmed.rangeOfCharacter(from: .controlCharacters) == nil
        else {
            throw GatewayClientError.invalidURL
        }
        return trimmed
    }

    func fetchMemoryTree() async throws -> MemoryTreeResponse {
        try await request(path: "/api/memory/tree")
    }

    func fetchMemoryDoc(docId: String) async throws -> MemoryParsedDoc {
        let segment = try memoryPathSegment(docId)
        let response: MemoryDocEnvelope = try await request(path: "/api/memory/docs/\(segment)")
        return response.doc
    }

    func createMemoryDoc(kind: String, title: String, summary: String? = nil) async throws -> MemoryParsedDoc {
        let body = try encoder.encode(MemoryCreateDocBody(kind: kind, title: title, summary: summary))
        let response: MemoryDocEnvelope = try await request(path: "/api/memory/docs", method: "POST", body: body)
        return response.doc
    }

    func patchMemoryDoc(docId: String, patch: MemoryPatchRequest) async throws -> (receipt: MemoryReceipt, doc: MemoryParsedDoc) {
        let segment = try memoryPathSegment(docId)
        let body = try encoder.encode(patch)
        let response: MemoryPatchEnvelope = try await request(path: "/api/memory/docs/\(segment)/patch", method: "POST", body: body)
        return (response.receipt, response.doc)
    }

    func saveMemoryDocRaw(docId: String, rawMarkdown: String) async throws -> MemoryParsedDoc {
        let segment = try memoryPathSegment(docId)
        let body = try encoder.encode(MemoryRawSaveBody(rawMarkdown: rawMarkdown))
        let response: MemoryDocEnvelope = try await request(path: "/api/memory/docs/\(segment)/raw", method: "PUT", body: body)
        return response.doc
    }

    func deleteMemoryDoc(docId: String) async throws {
        let segment = try memoryPathSegment(docId)
        let _: UserMutationResult = try await request(path: "/api/memory/docs/\(segment)", method: "DELETE")
    }

    func quickCorrectMemory(instruction: String) async throws -> MemoryQuickCorrectResponse {
        let body = try encoder.encode(MemoryQuickCorrectBody(instruction: instruction))
        return try await request(path: "/api/memory/quick-correct", method: "POST", body: body, timeout: 90)
    }

    func searchMemory(query: String) async throws -> [MemorySearchHit] {
        let response: MemorySearchEnvelope = try await request(
            path: "/api/memory/search",
            queryItems: [URLQueryItem(name: "q", value: query)]
        )
        return response.hits
    }

    func fetchMemoryRevisions(limit: Int = 40) async throws -> [MemoryRevision] {
        let response: MemoryRevisionsEnvelope = try await request(
            path: "/api/memory/revisions",
            queryItems: [URLQueryItem(name: "limit", value: String(limit))]
        )
        return response.revisions
    }

    func revertMemoryRevision(revisionId: String) async throws {
        let segment = try memoryPathSegment(revisionId)
        let _: UserMutationResult = try await request(path: "/api/memory/revisions/\(segment)/revert", method: "POST")
    }

    func consolidateMemory() async throws -> MemoryConsolidationResult {
        try await request(path: "/api/memory/consolidate", method: "POST", timeout: 90)
    }

    func fetchMemorySettings() async throws -> MobileUserSettings {
        let response: MemorySettingsAboutEnvelope = try await request(path: "/api/memory/settings")
        return response.settings ?? MobileUserSettings(memoryEnabled: true, showMemoryReferences: true, sensitiveWritePolicy: "confirm")
    }

    func updateMemorySettings(memoryEnabled: Bool? = nil, showMemoryReferences: Bool? = nil, sensitiveWritePolicy: String? = nil) async throws {
        let body = try encoder.encode(MemorySettingsPatchBody(
            memoryEnabled: memoryEnabled,
            showMemoryReferences: showMemoryReferences,
            sensitiveWritePolicy: sensitiveWritePolicy
        ))
        let _: UserMutationResult = try await request(path: "/api/memory/settings", method: "PATCH", body: body)
    }

    func fetchTurnMemoryReferences(turnId: String) async throws -> [TurnMemoryReference] {
        let segment = try memoryPathSegment(turnId)
        let response: TurnExecutionContextResponse = try await request(
            path: "/api/turns/\(segment)/execution-context"
        )
        return response.resolvedItems.filter(\.included)
    }

    func submitMemoryFeedback(entryKey: String, docId: String, rating: String) async throws {
        let body = try encoder.encode(MemoryFeedbackBody(entryKey: entryKey, docId: docId, rating: rating))
        let _: UserMutationResult = try await request(path: "/api/memory/feedback", method: "POST", body: body)
    }

    func fetchShares() async throws -> [MobileShare] {
        try await fetchShareList().shares
    }

    func fetchShareList() async throws -> ShareListResult {
        var hostedConnected = true
        let hostedShares: [MobileShare]
        do {
            let result: HostedPublicationListEnvelope = try await request(path: "/api/hosted-publications")
            hostedShares = result.payload.publications.map(MobileShare.init(hosted:))
        } catch GatewayClientError.hostedShareAuthRequired {
            hostedConnected = false
            hostedShares = []
        }

        let localShares: [MobileShare]
        if configuration.isCloud {
            localShares = []
        } else {
            do {
                let result: MobileShareListEnvelope = try await request(path: "/api/shares")
                localShares = result.payload.shares
            } catch let GatewayClientError.http(statusCode, _) where [403, 404, 501].contains(statusCode) {
                localShares = []
            }
        }

        var seen = Set<String>()
        let merged = (hostedShares + localShares).filter { seen.insert($0.id).inserted }
        return ShareListResult(shares: merged, hostedConnected: hostedConnected)
    }

    func revokeShare(_ share: MobileShare) async throws {
        try await revokeShare(id: share.id, hosted: share.isHosted)
    }

    func revokeShare(id: String, hosted: Bool = true) async throws {
        let segment = try pathSegment(id)
        let path = hosted ? "/api/hosted-publications/\(segment)" : "/api/shares/\(segment)"
        let _: UserMutationResult = try await request(path: path, method: "DELETE")
    }

    func extendShare(_ share: MobileShare, days: Int) async throws {
        try await extendShare(id: share.id, days: days, hosted: share.isHosted)
    }

    func extendShare(id: String, days: Int, hosted: Bool = true) async throws {
        let segment = try pathSegment(id)
        let ttlMs = Int64(days) * 86_400_000
        if hosted {
            let body = try encoder.encode(ShareRenewRequest(ttlMs: ttlMs))
            let _: UserMutationResult = try await request(path: "/api/hosted-publications/\(segment)/renew", method: "POST", body: body)
        } else {
            let body = try encoder.encode(LocalShareExtendRequest(extendTtlMs: ttlMs))
            let _: UserMutationResult = try await request(path: "/api/shares/\(segment)", method: "PATCH", body: body)
        }
    }

    func shareNote(noteID: String, expectedNoteVersion: Int64, ttlMs: Int64 = 86_400_000) async throws -> HostedNotePublicationRecord {
        let noteSegment = try pathSegment(noteID)
        let body = try encoder.encode(HostedNoteShareRequest(expectedNoteVersion: expectedNoteVersion, ttlMs: ttlMs))
        let response: HostedNotePublicationEnvelope = try await request(
            path: "/api/notes/\(noteSegment)/hosted-publications",
            method: "POST",
            body: body
        )
        return response.payload
    }

    // MARK: - Multi-Clip Note Recordings (/api/notes/:noteId/recordings)

    func fetchNoteRecordings(noteID: String) async throws -> [NoteRecording] {
        let noteSegment = try pathSegment(noteID)
        let response: NoteRecordingsListResponse = try await request(path: "/api/notes/\(noteSegment)/recordings")
        return response.recordings
    }

    func startNoteRecording(
        noteID: String,
        language: String? = nil,
        recordedAt: Int64? = nil
    ) async throws -> NoteRecording {
        let noteSegment = try pathSegment(noteID)
        let body = try encoder.encode(NoteRecordingCreateCommand(
            source: "mobile",
            language: language,
            recordedAt: recordedAt
        ))
        return try await request(path: "/api/notes/\(noteSegment)/recordings", method: "POST", body: body)
    }

    func issueNoteRecordingStreamTicket(
        noteID: String,
        recordingID: String,
        language: String? = nil
    ) async throws -> NoteRecordingStreamTicket {
        let noteSegment = try pathSegment(noteID)
        let recordingSegment = try pathSegment(recordingID)
        let body = try encoder.encode(NoteRecordingStreamTicketCommand(language: language))
        return try await request(
            path: "/api/notes/\(noteSegment)/recordings/\(recordingSegment)/stream-ticket",
            method: "POST",
            body: body
        )
    }

    func makeNoteRecordingLiveWebSocketRequest(ticket: NoteRecordingStreamTicket) async throws -> URLRequest {
        var components = URLComponents(url: configuration.baseURL, resolvingAgainstBaseURL: false)
        components?.scheme = configuration.baseURL.scheme == "https" ? "wss" : "ws"
        components?.path = ticket.wsPath.hasPrefix("/") ? ticket.wsPath : "/\(ticket.wsPath)"
        components?.query = nil
        guard let wsURL = components?.url else {
            throw GatewayClientError.invalidResponse
        }
        var request = URLRequest(url: wsURL)
        request.timeoutInterval = 15
        XopcClientMetadata.apply(to: &request)
        request.setValue("\(ticket.protocolName), \(ticket.ticket)", forHTTPHeaderField: "Sec-WebSocket-Protocol")
        if configuration.isCloud {
            request.httpShouldHandleCookies = false
            if !configuration.token.isEmpty {
                request.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
            }
            return request
        }
        return try await GatewayPairingService.shared.signedSocketRequest(request, ticket: ticket.ticket)
    }

    struct NoteRecordingFinishRequest: Sendable {
        let audioFileURL: URL?
        let fileName: String?
        let mimeType: String?
        let durationMs: Int64
        let transcriptText: String?
        let language: String?
        let segments: [NoteRecordingSegment]?
        let liveInterrupted: Bool
    }

    private struct NoteRecordingMultipartInput: Sendable {
        let audioFileURL: URL
        let fileName: String
        let mimeType: String
        let durationMs: Int64
        let transcriptText: String?
        let language: String?
        let segmentsJSON: String?
        let liveInterrupted: Bool
    }

    func finishNoteRecording(
        noteID: String,
        recordingID: String,
        audio: RecordedAudio?,
        durationMs: Int64,
        transcriptText: String? = nil,
        language: String? = nil,
        segments: [NoteRecordingSegment]? = nil,
        liveInterrupted: Bool = false
    ) async throws -> NoteRecording {
        if let audio, !audio.data.isEmpty {
            let tempAudioURL = FileManager.default.temporaryDirectory
                .appending(path: "xopc-rec-inline-\(UUID().uuidString)-\(audio.fileName)")
            try audio.data.write(to: tempAudioURL, options: .atomic)
            defer { try? FileManager.default.removeItem(at: tempAudioURL) }
            return try await finishNoteRecording(
                noteID: noteID,
                recordingID: recordingID,
                request: NoteRecordingFinishRequest(
                    audioFileURL: tempAudioURL,
                    fileName: audio.fileName,
                    mimeType: audio.mimeType,
                    durationMs: durationMs,
                    transcriptText: transcriptText,
                    language: language,
                    segments: segments,
                    liveInterrupted: liveInterrupted
                )
            )
        }
        return try await finishNoteRecording(
            noteID: noteID,
            recordingID: recordingID,
            request: NoteRecordingFinishRequest(
                audioFileURL: nil,
                fileName: nil,
                mimeType: nil,
                durationMs: durationMs,
                transcriptText: transcriptText,
                language: language,
                segments: segments,
                liveInterrupted: liveInterrupted
            )
        )
    }

    func finishNoteRecording(
        noteID: String,
        recordingID: String,
        request finishRequest: NoteRecordingFinishRequest
    ) async throws -> NoteRecording {
        let noteSegment = try pathSegment(noteID)
        let recordingSegment = try pathSegment(recordingID)
        let path = "/api/notes/\(noteSegment)/recordings/\(recordingSegment)/finish"
        let hasAudioFile = finishRequest.audioFileURL.map {
            ((try? FileManager.default.attributesOfItem(atPath: $0.path)[.size] as? NSNumber)?.int64Value ?? 0) > 0
        } ?? false
        guard let audioFileURL = finishRequest.audioFileURL, hasAudioFile else {
            let body = try encoder.encode(NoteRecordingFinishJSONCommand(
                durationMs: max(0, finishRequest.durationMs),
                transcriptText: finishRequest.transcriptText,
                language: finishRequest.language,
                segments: finishRequest.segments
            ))
            return try await request(path: path, method: "POST", body: body, timeout: 120)
        }
        return try await uploadNoteRecordingMultipart(path: path, audioFileURL: audioFileURL, request: finishRequest)
    }

    private func uploadNoteRecordingMultipart(
        path: String,
        audioFileURL: URL,
        request finishRequest: NoteRecordingFinishRequest
    ) async throws -> NoteRecording {
        let boundary = "xopc-ios-rec-\(UUID().uuidString)"
        let multipartURL = FileManager.default.temporaryDirectory
            .appending(path: "xopc-rec-multipart-\(UUID().uuidString).body")
        defer { try? FileManager.default.removeItem(at: multipartURL) }

        let segmentsJSON: String? = if let segments = finishRequest.segments, !segments.isEmpty,
                                       let segmentsData = try? encoder.encode(segments)
        {
            String(data: segmentsData, encoding: .utf8)
        } else {
            nil
        }
        let multipartInput = NoteRecordingMultipartInput(
            audioFileURL: audioFileURL,
            fileName: finishRequest.fileName ?? audioFileURL.lastPathComponent,
            mimeType: finishRequest.mimeType ?? "audio/mp4",
            durationMs: max(0, finishRequest.durationMs),
            transcriptText: finishRequest.transcriptText,
            language: finishRequest.language,
            segmentsJSON: segmentsJSON,
            liveInterrupted: finishRequest.liveInterrupted
        )
        let bodyHash = try await Task.detached(priority: .utility) {
            try Self.writeNoteRecordingMultipartFile(to: multipartURL, boundary: boundary, input: multipartInput)
            return try GatewayRequestProof.digest(fileURL: multipartURL)
        }.value

        var urlRequest = try URLRequest(url: makeURL(path: path, queryItems: []))
        urlRequest.httpMethod = "POST"
        urlRequest.timeoutInterval = 300
        urlRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        urlRequest.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        if !configuration.token.isEmpty {
            urlRequest.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }
        let signed = try await GatewayPairingService.shared.signedRequest(urlRequest, bodyHash: bodyHash)
        let (data, response) = try await session.upload(for: signed, fromFile: multipartURL)
        guard let http = response as? HTTPURLResponse else { throw GatewayClientError.invalidResponse }
        guard (200 ..< 300).contains(http.statusCode) else {
            let payload = try? decoder.decode(GatewayErrorPayload.self, from: data)
            throw GatewayClientError.http(statusCode: http.statusCode, message: payload?.message)
        }
        do { return try decoder.decode(NoteRecording.self, from: data) }
        catch { throw GatewayClientError.invalidPayload(error.localizedDescription) }
    }

    private nonisolated static func writeNoteRecordingMultipartFile(
        to destinationURL: URL,
        boundary: String,
        input multipartInput: NoteRecordingMultipartInput
    ) throws {
        FileManager.default.createFile(atPath: destinationURL.path, contents: nil)
        let output = try FileHandle(forWritingTo: destinationURL)
        defer { try? output.close() }

        var prefix = Data()
        prefix.appendMultipart(name: "durationMs", value: String(multipartInput.durationMs), boundary: boundary)
        if let transcriptText = multipartInput.transcriptText,
           !transcriptText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        {
            prefix.appendMultipart(name: "transcriptText", value: transcriptText, boundary: boundary)
        }
        if let language = multipartInput.language,
           !language.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        {
            prefix.appendMultipart(name: "language", value: language, boundary: boundary)
        }
        if let segmentsJSON = multipartInput.segmentsJSON, !segmentsJSON.isEmpty {
            prefix.appendMultipart(name: "segmentsJson", value: segmentsJSON, boundary: boundary)
        }
        if multipartInput.liveInterrupted {
            prefix.appendMultipart(name: "liveInterrupted", value: "true", boundary: boundary)
        }
        let safeFileName = multipartInput.fileName
            .replacingOccurrences(of: "\"", with: "_")
            .replacingOccurrences(of: "\\", with: "_")
            .replacingOccurrences(of: "\r", with: "")
            .replacingOccurrences(of: "\n", with: "")
        prefix.append("--\(boundary)\r\n")
        prefix.append("Content-Disposition: form-data; name=\"file\"; filename=\"\(safeFileName.isEmpty ? "recording.m4a" : safeFileName)\"\r\n")
        prefix.append("Content-Type: \(multipartInput.mimeType)\r\n\r\n")
        try output.write(contentsOf: prefix)

        let input = try FileHandle(forReadingFrom: multipartInput.audioFileURL)
        defer { try? input.close() }
        while true {
            let chunk = try autoreleasepool { try input.read(upToCount: 64 * 1024) }
            guard let chunk, !chunk.isEmpty else { break }
            try output.write(contentsOf: chunk)
        }
        try output.write(contentsOf: Data("\r\n--\(boundary)--\r\n".utf8))
    }

    func downloadNoteRecordingAudio(noteID: String, recordingID: String, to destinationURL: URL) async throws {
        let noteSegment = try pathSegment(noteID)
        let recordingSegment = try pathSegment(recordingID)
        var urlRequest = try URLRequest(url: makeURL(
            path: "/api/notes/\(noteSegment)/recordings/\(recordingSegment)/audio",
            queryItems: []
        ))
        urlRequest.httpMethod = "GET"
        urlRequest.timeoutInterval = 180
        if !configuration.token.isEmpty {
            urlRequest.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }
        let signed = try await GatewayPairingService.shared.signedRequest(urlRequest)
        let (tempURL, response) = try await session.download(for: signed)
        defer { try? FileManager.default.removeItem(at: tempURL) }
        guard let http = response as? HTTPURLResponse else { throw GatewayClientError.invalidResponse }
        guard (200 ..< 300).contains(http.statusCode) else {
            let errorData = (try? Data(contentsOf: tempURL)) ?? Data()
            let payload = try? decoder.decode(GatewayErrorPayload.self, from: errorData)
            throw GatewayClientError.http(statusCode: http.statusCode, message: payload?.message)
        }
        let parent = destinationURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
        if FileManager.default.fileExists(atPath: destinationURL.path) {
            try FileManager.default.removeItem(at: destinationURL)
        }
        try FileManager.default.moveItem(at: tempURL, to: destinationURL)
    }

    func fetchNoteRecordingAudio(noteID: String, recordingID: String) async throws -> Data {
        let noteSegment = try pathSegment(noteID)
        let recordingSegment = try pathSegment(recordingID)
        var urlRequest = try URLRequest(url: makeURL(
            path: "/api/notes/\(noteSegment)/recordings/\(recordingSegment)/audio",
            queryItems: []
        ))
        urlRequest.httpMethod = "GET"
        if !configuration.token.isEmpty {
            urlRequest.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }
        let (data, response) = try await session.data(for: GatewayPairingService.shared.signedRequest(urlRequest))
        guard let http = response as? HTTPURLResponse else { throw GatewayClientError.invalidResponse }
        guard (200 ..< 300).contains(http.statusCode) else {
            let payload = try? decoder.decode(GatewayErrorPayload.self, from: data)
            throw GatewayClientError.http(statusCode: http.statusCode, message: payload?.message)
        }
        return data
    }

    func deleteNoteRecording(noteID: String, recordingID: String) async throws {
        let noteSegment = try pathSegment(noteID)
        let recordingSegment = try pathSegment(recordingID)
        let _: DeleteEnvelope = try await request(
            path: "/api/notes/\(noteSegment)/recordings/\(recordingSegment)",
            method: "DELETE"
        )
    }
}

private extension Data {
    mutating func append(_ string: String) {
        append(Data(string.utf8))
    }

    mutating func appendMultipart(name: String, value: String, boundary: String) {
        append("--\(boundary)\r\n")
        append("Content-Disposition: form-data; name=\"\(name)\"\r\n\r\n")
        append("\(value)\r\n")
    }
}

private struct NoteUpdateMutation: Encodable {
    let title: String?
    let markdown: String?
    let status: String?
    let pinned: Bool?
    let tags: [String]?
    let expectedRevision: Int?
}

private struct NoteAiEditRange: Encodable {
    let start: Int
    let end: Int
}

private struct NoteAiEditContext: Encodable {
    let type: String
    let range: NoteAiEditRange
}

private struct NoteAiEditRequest: Encodable {
    let instruction: String
    let markdown: String
    let context: NoteAiEditContext
}

struct AutomationConversationScopePayload: Encodable, Equatable {
    let automationId: String?
    let runId: String?
    let projectId: String?

    init(automationId: String? = nil, runId: String? = nil, projectId: String? = nil) {
        self.automationId = Self.normalized(automationId)
        self.runId = Self.normalized(runId)
        self.projectId = Self.normalized(projectId)
    }

    private static func normalized(_ raw: String?) -> String? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        return trimmed
    }
}

private struct RevisionMutation: Encodable {
    let expectedRevision: Int64?
}

private struct EmptyMutation: Encodable {}

private struct FileContentMutation: Encodable {
    let content: String
    let revision: String
}

private struct DeleteEnvelope: Decodable {
    let deleted: Bool?
    let ok: Bool?
}

private struct AutomationDeleteEnvelope: Decodable {
    let removed: Bool
}

private struct AutomationRunEnvelope: Decodable {
    let run: AutomationRunIdentifier?
    let queued: Bool?
}

private struct AutomationRunIdentifier: Decodable {
    let id: String
}

private struct AutomationCancelEnvelope: Decodable {
    let cancelled: Bool
}

private struct ScheduledAutomationUpdateMutation: Encodable {
    let expectedRevision: Int64
    let name: String
    let trigger: AutomationTrigger
    let action: AutomationAction
    let enabled: Bool
}

struct TaskCommandMutation: Encodable {
    let idempotencyKey: String
    let expectedVersion: Int
    let command: Command
    let source = "mobile"

    struct Command: Encodable {
        let type: String
        let executor: Executor?
        let reason: String?
        let waitId: String?
        let wait: WaitInput?

        static func make(type: String, agentID: String? = nil, waitID: String? = nil,
                         reason: String? = nil) throws -> Command
        {
            guard ["start", "resume", "complete", "cancel", "reopen", "add_wait", "resolve_wait"].contains(type) else {
                throw GatewayClientError.invalidResponse
            }
            if type == "resolve_wait", waitID?.isEmpty != false {
                throw GatewayClientError.invalidResponse
            }
            let selectedAgent = agentID?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if type == "start", selectedAgent.isEmpty {
                throw GatewayClientError.invalidResponse
            }
            let trimmedReason = reason?.trimmingCharacters(in: .whitespacesAndNewlines)
            let normalizedReason = trimmedReason?.isEmpty == false ? trimmedReason : nil
            return Command(
                type: type,
                executor: type == "start" ? .init(kind: "agent", agentId: selectedAgent) : nil,
                reason: (type == "resume" || type == "cancel") ? normalizedReason : nil,
                waitId: type == "resolve_wait" ? waitID : nil,
                wait: type == "add_wait" ? .init(kind: "paused", reason: normalizedReason ?? "Paused from mobile") : nil
            )
        }
    }

    struct WaitInput: Encodable {
        let kind: String
        let reason: String
        let condition: [String: String] = [:]
    }

    struct Executor: Encodable {
        let kind: String
        let agentId: String
    }
}

private struct TaskResumeMutation: Encodable {
    let reason: String?
    let instruction: String?
    let idempotencyKey: String
}

private struct TaskCancelMutation: Encodable {
    let reason: String?
    let idempotencyKey: String
}

private struct TaskFollowUpMutation: Encodable {
    let instruction: String
    let agentId: String?
    let idempotencyKey: String
}

private struct TaskWaitResolutionPayload: Encodable {
    let decision: String?
    let note: String?
}

private struct TaskWaitResolveMutation: Encodable {
    let resolution: TaskWaitResolutionPayload?
    let idempotencyKey: String
}

private struct TaskRunCancelMutation: Encodable {
    let expectedVersion: Int
    let reason: String
}

private struct TaskCommandAcknowledgement: Decodable {
    let ok: Bool
}

private struct NoteRecordingCreateCommand: Encodable {
    let source: String
    let language: String?
    let recordedAt: Int64?
}

private struct NoteRecordingStreamTicketCommand: Encodable {
    let language: String?
}

private struct NoteRecordingFinishJSONCommand: Encodable {
    let durationMs: Int64
    let transcriptText: String?
    let language: String?
    let segments: [NoteRecordingSegment]?
}
