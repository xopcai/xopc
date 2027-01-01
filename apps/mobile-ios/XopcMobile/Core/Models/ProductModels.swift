import Foundation

// swiftlint:disable file_length

struct NotePage: Decodable, Sendable {
    let items: [NoteSummary]
    let total: Int
    let hasMore: Bool
}

struct NoteSummary: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let title: String?
    let kind: String
    let status: String
    let createdAt: Int64
    let updatedAt: Int64
    let tags: [String]?
    let snippet: String?
    let voiceAttachmentId: String?
    let voiceDurationSec: Double?
    let attachmentNames: [String]?
    let projects: [NoteProjectReference]?
    let pinned: Bool?

    var displayTitle: String {
        title?.trimmedNonEmpty ?? snippet?.trimmedNonEmpty
            ?? AppLocalization.string("未命名笔记", locale: AppLocalization.selectedLocale)
    }
}

struct NoteProjectReference: Decodable, Hashable, Sendable {
    let name: String
}

struct NoteDetailEnvelope: Decodable, Sendable {
    let note: NoteDetail
}

struct NoteDetail: Decodable, Identifiable, Sendable {
    let id: String
    let title: String?
    let markdown: String
    let kind: String
    let status: String
    let createdAt: Int64
    let updatedAt: Int64
    let tags: [String]?
    let pinned: Bool?
    let remoteVersion: Int?
    let attachments: [NoteAttachment]?
}

struct NoteAttachment: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let type: String
    let mimeType: String
    let fileName: String
    let size: Int
    let duration: Double?
    let transcript: String?
}

struct NoteAttachmentUploadEnvelope: Decodable, Sendable {
    let attachment: NoteAttachment
}

struct NoteAiEditResult: Decodable, Equatable, Sendable {
    let message: String
    let patch: NoteAiPatch
}

struct NoteAiPatch: Decodable, Equatable, Sendable {
    let id: String
    let summary: String
    let operations: [NotePatchOperation]
}

struct NotePatchOperation: Decodable, Equatable, Sendable {
    let type: String
    let from: Int?
    let toOffset: Int?
    let offset: Int?
    let sectionId: String?
    let heading: String?
    let markdown: String?
    let title: String?
    let tags: [String]?
    let status: String?

    private enum CodingKeys: String, CodingKey {
        case type, from, offset, sectionId, heading, markdown, title, tags, status
        case toOffset = "to"
    }
}

struct NoteConversationEnvelope: Decodable, Sendable {
    let conversationId: String
}

struct NoteRecordingSegment: Codable, Equatable, Identifiable, Sendable {
    let sequence: Int
    let startedAtMs: Int64
    let endedAtMs: Int64
    let text: String
    let speakerLabel: String?

    var id: Int {
        sequence
    }
}

struct NoteRecording: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let noteId: String
    let clipIndex: Int
    let status: String
    let audioAttachmentId: String?
    let audioUrl: String?
    let mimeType: String?
    let durationMs: Int64
    let transcriptText: String
    let language: String?
    let source: String
    let recordedAt: Int64
    let finishedAt: Int64?
    let createdAt: Int64
    let updatedAt: Int64
    let segments: [NoteRecordingSegment]

    var durationSeconds: Double {
        Double(max(0, durationMs)) / 1000.0
    }

    var isReady: Bool {
        status == "ready"
    }

    var hasTranscript: Bool {
        !segments.isEmpty || !transcriptText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

struct NoteRecordingsListResponse: Decodable, Equatable, Sendable {
    let noteId: String
    let recordings: [NoteRecording]
}

struct NoteRecordingStreamCapabilities: Decodable, Equatable, Sendable {
    let streaming: Bool
    let dualTrack: Bool
    let sampleRate: Int
}

struct NoteRecordingStreamTicket: Decodable, Equatable, Sendable {
    let ticket: String
    let wsPath: String
    let protocolName: String
    let capabilities: NoteRecordingStreamCapabilities

    private enum CodingKeys: String, CodingKey {
        case ticket, wsPath, capabilities
        case protocolName = "protocol"
    }
}

struct TaskPage: Decodable, Sendable {
    let ok: Bool
    let items: [TaskListItem]
    let total: Int
}

struct TaskListItem: Decodable, Identifiable, Hashable, Sendable {
    let task: TaskRecord
    let status: String
    let attention: [TaskAttention]?
    let presentation: TaskDetailPresentation?
    let activeConversationId: String?

    var id: String {
        task.id
    }

    var displayStatus: String {
        if let presented = presentation?.status, !presented.isEmpty {
            return presented
        }
        if !status.isEmpty {
            return status
        }
        return task.status
    }

    var isClosed: Bool {
        ["completed", "cancelled"].contains(displayStatus)
    }

    var needsUserAttention: Bool {
        ["waiting_user", "failed"].contains(displayStatus) || !(attention ?? []).isEmpty
    }
}

enum TaskListFilterGroup: String, CaseIterable, Identifiable, Sendable {
    case attention
    case active
    case completed
    case all

    var id: String {
        rawValue
    }

    var title: LocalizedStringResource {
        switch self {
        case .attention: "需关注"
        case .active: "进行中"
        case .completed: "已完成"
        case .all: "全部"
        }
    }

    var accessibilityID: String {
        "tasks-filter-\(rawValue)"
    }

    func matches(_ item: TaskListItem) -> Bool {
        let normalized = item.displayStatus.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        switch self {
        case .all:
            return true
        case .attention:
            return ["waiting_user", "failed"].contains(normalized)
                || (!item.isClosed && !["running", "queued"].contains(normalized) && item.needsUserAttention)
        case .active:
            return ["running", "queued"].contains(normalized)
        case .completed:
            return ["completed", "cancelled"].contains(normalized)
        }
    }
}

func taskPresentationLabel(_ status: String) -> String {
    AppLocalization.resolve(LocalizedStringResource(stringLiteral: taskPresentationLabels[status] ?? status))
}

private let taskPresentationLabels = [
    "queued": "排队中",
    "running": "进行中",
    "waiting_user": "需要你处理",
    "completed": "已完成",
    "failed": "执行失败",
    "cancelled": "已取消",
    "succeeded": "已完成",
    "waiting": "等待条件",
    "verifying": "验证中"
]

struct TaskRecord: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let version: Int
    let title: String
    let body: String?
    let status: String
    let priority: String?
    let source: String?
    let dueAt: Int64?
    let projectId: String?
    let ownerId: String?
    let delegateAgentId: String?
    let createdAt: Int64
    let updatedAt: Int64
    let closedAt: Int64?
    let contract: TaskContract?
    let latestContractVersion: Int?
}

struct TaskContract: Decodable, Hashable, Sendable {
    let objective: String?
    let expectedOutputs: [String]?
    let constraints: [String]?
}

struct TaskDetailEnvelope: Decodable, Sendable {
    let ok: Bool
    let task: TaskRecord
    let status: String
    let allowedCommands: [String]?
    let runs: [TaskRun]?
    let receipts: [TaskReceipt]?
    let deliverables: [TaskDeliverableItem]?
    let context: [TaskContextEdge]?
    let conversation: TaskConversation?
    let attention: [TaskAttention]?
    let presentation: TaskDetailPresentation?
    let waits: [TaskWait]?
}

struct TaskContextEdge: Decodable, Sendable, Identifiable {
    let id: String
    let role: String
    let targetKind: String
    let targetId: String
    let title: String?
}

struct TaskDeliverableItem: Decodable, Sendable, Identifiable {
    let id: String
    let artifact: Artifact?
    let reference: Reference?

    struct Artifact: Decodable, Sendable {
        let title: String?
        let uri: String?
        let shareUrl: String?
        let workspaceRelativePath: String?
        let kind: String?
    }

    struct Reference: Decodable, Sendable {
        let title: String?
        let kind: String?
        let id: String?
    }

    var displayTitle: String {
        let candidate = artifact?.title ?? reference?.title ?? artifact?.workspaceRelativePath ?? id
        let trimmed = candidate.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? id : trimmed
    }

    var displayURI: String? {
        let raw = artifact?.shareUrl ?? artifact?.uri ?? artifact?.workspaceRelativePath
        let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines)
        return (trimmed?.isEmpty == false) ? trimmed : nil
    }
}

struct TaskDetailPresentation: Decodable, Hashable, Sendable {
    let status: String?
    let reason: String?
    let primaryAction: Action?

    struct Action: Decodable, Hashable, Sendable {
        let type: String
        let waitId: String?
        let runId: String?
    }
}

struct TaskWait: Decodable, Sendable {
    let id: String
    let kind: String?
    let status: String
    let reason: String?
}

struct TaskAttention: Decodable, Hashable, Sendable {
    let kind: String
    let summary: String
    let sourceId: String?
}

struct TaskRun: Decodable, Identifiable, Sendable {
    let id: String
    let status: String
    let attempt: Int
    let version: Int?
    let conversationId: String?
    let queuedAt: Int64?
    let startedAt: Int64?
    let completedAt: Int64?
    let contractVersion: Int?
    let parentRunId: String?
}

extension TaskDetailEnvelope {
    var displayStatus: String {
        if let presented = presentation?.status, !presented.isEmpty {
            return presented
        }
        if !status.isEmpty {
            return status
        }
        return task.status
    }

    var isClosed: Bool {
        ["completed", "cancelled"].contains(displayStatus)
    }

    var pausedWaitID: String? {
        waits?.first(where: { $0.status == "active" && $0.kind == "paused" })?.id
    }

    var activeWait: TaskWait? {
        waits?.first(where: { $0.status == "active" })
    }

    var activeWaitReason: String? {
        let candidates = [
            attention?.first?.summary,
            activeWait?.reason,
            presentation?.reason
        ]
        for candidate in candidates {
            let trimmed = candidate?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !trimmed.isEmpty {
                return trimmed
            }
        }
        return nil
    }

    var activeRootRun: TaskRun? {
        runs?.first(where: {
            $0.parentRunId == nil && ["queued", "running", "waiting", "verifying"].contains($0.status)
        })
    }
}

struct TaskReceipt: Decodable, Identifiable, Sendable {
    let runId: String
    let status: String
    let summary: String?
    let remainingWork: [String]?
    let needsUser: Bool?
    let finalizedAt: Int64?
    let evidence: [TaskEvidence]?
    var id: String {
        runId
    }
}

struct TaskEvidence: Decodable, Sendable {
    let kind: String
    let title: String
    let summary: String?
    let strength: String
    let provenance: String?
    let uri: String?
}

struct TaskConversation: Decodable, Sendable {
    let activeConversationId: String?
    let currentExecutorAgentId: String?
}

struct ProjectPage: Decodable, Sendable {
    let ok: Bool
    let items: [ProjectRecord]
    let total: Int
    let hasMore: Bool
}

struct ProjectRecord: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let status: String
    let health: String?
    let description: String?
    let brief: String?
    let defaultAgentId: String?
    let workspaceRoot: String?
    let executionMode: String?
    let updatedAt: Int64
    let sessionCount: Int?
    let taskCount: Int?
    let activeTaskCount: Int?
    var version: Int?
    var pinnedAt: Int64?

    var resolvedDescription: String? {
        let primary = description?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let primary, !primary.isEmpty {
            return primary
        }
        let legacy = brief?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let legacy, !legacy.isEmpty {
            return legacy
        }
        return nil
    }

    var workspaceFolderName: String? {
        guard let root = workspaceRoot?.trimmingCharacters(in: .whitespacesAndNewlines), !root.isEmpty else {
            return nil
        }
        let name = URL(fileURLWithPath: root).lastPathComponent
        return name.isEmpty ? root : name
    }
}

struct ProjectDetailEnvelope: Decodable, Sendable {
    let ok: Bool
    let project: ProjectRecord
}

struct ProjectSessionsEnvelope: Decodable, Sendable {
    let ok: Bool
    let sessions: [ConversationSummary]
}

struct AutomationPage: Decodable, Sendable {
    let automations: [AutomationRecord]
}

struct AutomationRecord: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let description: String?
    let enabled: Bool
    let trigger: AutomationTrigger
    let action: AutomationAction
    let conversationMode: String?
    let projectId: String?
    let delivery: AutomationDelivery?
    let state: AutomationState?
    let management: AutomationManagement?
    let createdAtMs: Int64
    let updatedAtMs: Int64
}

struct AutomationDelivery: Decodable, Hashable, Sendable {
    let notificationPolicy: String?
}

struct AutomationManagement: Decodable, Hashable, Sendable {
    let owner: String?
    let editable: [String]?
    let runnable: Bool?
    let deletable: Bool?
}

struct AutomationAction: Codable, Hashable, Sendable {
    let kind: String
    let instruction: String?
    let goal: String?
    let agentId: String?
    let workingDirectory: String?
    let model: String?
    let timeoutSeconds: Int?
}

struct AutomationTrigger: Codable, Hashable, Sendable {
    let kind: String
    let schedule: AutomationSchedule?
}

struct AutomationSchedule: Codable, Hashable, Sendable {
    let kind: String
    let everyMs: Int64?
    let anchorMs: Int64?
    let cronExpression: String?
    let timeZone: String?
    let onceAt: String?

    enum CodingKeys: String, CodingKey {
        case kind, everyMs, anchorMs
        case cronExpression = "expr"
        case timeZone = "tz"
        case onceAt = "at"
    }
}

struct AutomationState: Decodable, Hashable, Sendable {
    let nextRunAtMs: Int64?
    let lastRunAtMs: Int64?
    let lastRunStatus: String?
    let consecutiveFailures: Int?
    let runningRunId: String?
    let lastError: String?
}

struct AutomationDetailEnvelope: Decodable, Sendable {
    let automation: AutomationRecord
}

struct AutomationConfigurationEnvelope: Decodable, Sendable {
    let automation: AutomationRecord?
    let deleted: Bool
}

struct AutomationRunsEnvelope: Decodable, Sendable {
    let runs: [AutomationRunRecord]
}

struct AutomationRunRecord: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let automationId: String
    let automationName: String
    let status: String
    let summary: String?
    let error: String?
    let conversationId: String?
    let createdAtMs: Int64
    let startedAtMs: Int64?
    let endedAtMs: Int64?
    let durationMs: Int64?
    let manual: Bool?
    let currentPhase: String?
    let attemptNumber: Int?

    var isActive: Bool {
        ["queued", "running", "cancelling"].contains(status)
    }

    var canRerun: Bool {
        ["failed", "timeout", "timed_out", "cancelled"].contains(status)
    }
}

struct AutomationRunDetailEnvelope: Decodable, Sendable {
    let run: AutomationRunRecord
}

struct AutomationRunEventsEnvelope: Decodable, Sendable {
    let events: [AutomationRunEvent]
}

struct AutomationRunEvent: Decodable, Identifiable, Sendable {
    let id: String
    let message: String
    let createdAtMs: Int64
}

struct FileSpaceEnvelope: Decodable, Sendable {
    let space: FileSpace
}

struct FileSpacesPage: Decodable, Sendable {
    let spaces: [FileSpace]
}

struct FileSpace: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let kind: String
    let writable: Bool
    let lastActivityAt: Int64
}

struct FileResourcePage: Decodable, Sendable {
    let items: [FileResource]
}

struct FileResourceEnvelope: Decodable, Sendable {
    let resource: FileResource
}

struct FileResource: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let spaceId: String
    let name: String
    let relativePath: String
    let parentPath: String
    let kind: String
    let mimeType: String
    let size: Int
    let modifiedAt: Int64
    let revision: String
    let capabilities: [String]
}

struct MobileUserSettings: Decodable, Sendable {
    let memoryEnabled: Bool
    let showMemoryReferences: Bool
    let sensitiveWritePolicy: String
}

struct MemoryDocMeta: Decodable, Identifiable, Sendable {
    let docId: String
    let relPath: String
    let kind: String
    let title: String
    let scopeType: String
    let scopeId: String
    let summary: String
    let lineCount: Int
    let charCount: Int
    let entryCount: Int
    let updatedAt: Int64

    var id: String {
        docId
    }
}

struct MemoryTreeResponse: Decodable, Sendable {
    let memoryDir: String
    let profile: MemoryDocMeta?
    let projects: [MemoryDocMeta]
    let topics: [MemoryDocMeta]
    let agents: [MemoryDocMeta]
    let journals: [MemoryDocMeta]
    let recentRevisionCount: Int
    let totalEntries: Int
    let profileCharLimit: Int
    let lastDreamingAt: Int64?
    let lastDreamingSummary: String?
}

struct MemoryDocFrontmatter: Decodable, Sendable {
    let id: String
    let title: String
    let kind: String
    let scope: String
    let scopeType: String
    let scopeId: String
    let summary: String
    let updated: String
}

struct MemoryParsedEntry: Decodable, Identifiable, Sendable {
    let entryKey: String
    let docId: String
    let sectionTitle: String
    let entryDate: String?
    let pinned: Bool
    let isHardRule: Bool
    let checked: Bool?
    let origin: String
    let sourceRef: String?
    let rawText: String
    let cleanText: String

    var id: String {
        entryKey
    }
}

struct MemoryParsedSection: Decodable, Identifiable, Sendable {
    let title: String
    let bodyText: String
    let entries: [MemoryParsedEntry]

    var id: String {
        title
    }
}

struct MemoryParsedDoc: Decodable, Identifiable, Sendable {
    let docId: String
    let relPath: String
    let frontmatter: MemoryDocFrontmatter
    let narrativeSummary: String?
    let sections: [MemoryParsedSection]
    let rawMarkdown: String
    let lineCount: Int
    let charCount: Int
    let updatedAt: Int64

    var id: String {
        docId
    }
}

struct MemoryReceipt: Decodable, Equatable, Sendable {
    let status: String
    let revisionId: String?
    let docId: String
    let docTitle: String
    let summary: String
    let newContent: String?
}

struct TurnMemoryReference: Decodable, Equatable, Identifiable, Sendable {
    let objectType: String
    let objectId: String
    let included: Bool
    let content: String
    let origin: String
    let sourceLabel: String
    let docId: String?
    let docTitle: String?
    let sectionTitle: String?
    let entryKey: String?
    let entryDate: String?
    let sourceRef: String?

    var id: String {
        "\(objectType):\(objectId)"
    }
}

struct TurnExecutionContextResponse: Decodable, Sendable {
    let resolvedItems: [TurnMemoryReference]
}

struct MemoryRevision: Decodable, Identifiable, Sendable {
    let revisionId: String
    let batchId: String
    let docId: String
    let relPath: String
    let docTitle: String
    let actor: String
    let action: String
    let summary: String
    let diffUnified: String
    let createdAt: Int64
    let revertedAt: Int64?

    var id: String {
        revisionId
    }
}

struct MemorySearchHit: Decodable, Identifiable, Sendable {
    let entryKey: String
    let docId: String
    let docTitle: String
    let docKind: String
    let sectionTitle: String
    let entryDate: String?
    let cleanText: String
    let finalScore: Double

    var id: String {
        "\(docId):\(entryKey)"
    }
}

struct MemoryQuickCorrectResponse: Decodable, Sendable {
    let batchId: String
    let receipts: [MemoryReceipt]
    let doc: MemoryParsedDoc
    let usedLlm: Bool
}

struct MemoryConsolidationResult: Decodable, Sendable {
    let batchId: String
    let summary: String
    let deduplicatedCount: Int
    let archivedTodoCount: Int
    let llmAppliedCount: Int
}

private struct MemoryReceiptEnvelope: Decodable {
    let receipt: MemoryReceipt?
    let memoryReceipt: MemoryReceipt?
}

extension WireMessage {
    var memoryReceipts: [MemoryReceipt] {
        let validStatuses: Set = ["saved", "updated", "removed"]
        var collected: [MemoryReceipt] = []
        let decoder = JSONDecoder()

        func tryDecode(name: String?, resultText: String?) {
            guard let name else { return }
            let normalized = name.trimmingCharacters(in: .whitespacesAndNewlines)
                .lowercased()
                .replacingOccurrences(of: "-", with: "_")
            guard normalized == "memory_write",
                  let raw = resultText?.trimmingCharacters(in: .whitespacesAndNewlines),
                  raw.hasPrefix("{"),
                  let data = raw.data(using: .utf8)
            else { return }
            let direct = try? decoder.decode(MemoryReceipt.self, from: data)
            let wrapped = try? decoder.decode(MemoryReceiptEnvelope.self, from: data)
            guard let receipt = direct ?? wrapped?.memoryReceipt ?? wrapped?.receipt,
                  validStatuses.contains(receipt.status),
                  !receipt.docId.isEmpty
            else { return }
            collected.append(receipt)
        }

        for call in toolCalls ?? [] {
            tryDecode(name: call.name, resultText: call.result)
        }
        let body: MessageContent = if case let .blocks(blocks)? = rawContent, !blocks.isEmpty {
            .blocks(blocks)
        } else {
            content
        }
        if case let .blocks(blocks) = body {
            for block in blocks where ["toolCall", "tool_use", "tool_call"].contains(block.type) {
                tryDecode(name: block.name, resultText: block.result)
            }
        }
        var seen = Set<String>()
        return collected.filter { receipt in
            let key = receipt.revisionId ?? "\(receipt.docId):\(receipt.summary)"
            return seen.insert(key).inserted
        }
    }
}

struct ShareListResult: Sendable {
    let shares: [MobileShare]
    let hostedConnected: Bool
}

struct MobileShare: Decodable, Identifiable, Sendable {
    let id: String
    let fileName: String
    let shareUrl: String?
    let kind: String?
    let createdAt: String?
    let expiresAt: String
    let revoked: Bool
    let expired: Bool
    let isHosted: Bool

    var isActive: Bool {
        !revoked && !expired
    }

    private enum CodingKeys: String, CodingKey {
        case id, fileName, shareUrl, kind, createdAt, expiresAt, revoked, expired
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        fileName = try container.decode(String.self, forKey: .fileName)
        shareUrl = try container.decodeIfPresent(String.self, forKey: .shareUrl)
        kind = try container.decodeIfPresent(String.self, forKey: .kind)
        createdAt = try container.decodeIfPresent(String.self, forKey: .createdAt)
        expiresAt = try container.decode(String.self, forKey: .expiresAt)
        revoked = try container.decode(Bool.self, forKey: .revoked)
        expired = try container.decode(Bool.self, forKey: .expired)
        isHosted = false
    }

    init(
        id: String,
        fileName: String,
        shareUrl: String?,
        kind: String?,
        createdAt: String?,
        expiresAt: String,
        revoked: Bool,
        expired: Bool,
        isHosted: Bool = true
    ) {
        self.id = id
        self.fileName = fileName
        self.shareUrl = shareUrl
        self.kind = kind
        self.createdAt = createdAt
        self.expiresAt = expiresAt
        self.revoked = revoked
        self.expired = expired
        self.isHosted = isHosted
    }

    init(hosted: HostedPublicationRecord) {
        let mappedKind = switch hosted.kind {
        case "note_document": "note"
        case "session_document": "session"
        case "static_site": "site"
        case "living_space": "living_space"
        default: "file_artifact"
        }
        let expiryDate = (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(hosted.expiresAt))
            ?? (try? Date.ISO8601FormatStyle().parse(hosted.expiresAt))
        let isExpired = expiryDate.map { $0 <= Date() } ?? false
        self.init(
            id: hosted.id,
            fileName: hosted.title.isEmpty ? hosted.id : hosted.title,
            shareUrl: hosted.shareUrl,
            kind: mappedKind,
            createdAt: hosted.createdAt,
            expiresAt: hosted.expiresAt,
            revoked: hosted.status == "revoked" || hosted.status == "suspended",
            expired: isExpired,
            isHosted: true
        )
    }
}

struct HostedPublicationRecord: Decodable, Identifiable, Sendable {
    let id: String
    let kind: String
    let title: String
    let status: String
    let expiresAt: String
    let createdAt: String?
    let shareUrl: String?
}

struct HostedPublicationListEnvelope: Decodable, Sendable {
    let ok: Bool
    let payload: HostedPublicationList
}

struct HostedPublicationList: Decodable, Sendable {
    let publications: [HostedPublicationRecord]
}

struct HostedNotePublicationRecord: Decodable, Identifiable, Sendable {
    let id: String
    let kind: String
    let title: String
    let shareUrl: String
    let expiresAt: String
    let revision: Int?
}

struct HostedNotePublicationEnvelope: Decodable, Sendable {
    let ok: Bool
    let payload: HostedNotePublicationRecord
}

struct MobileShareListEnvelope: Decodable, Sendable {
    let ok: Bool
    let payload: MobileShareList
}

struct MobileShareList: Decodable, Sendable { let shares: [MobileShare] }

extension Int64 {
    var millisecondsDate: Date {
        Date(timeIntervalSince1970: Double(self) / 1000)
    }
}

private extension String {
    var trimmedNonEmpty: String? {
        let value = trimmingCharacters(in: .whitespacesAndNewlines)
        return value.isEmpty ? nil : value
    }
}
