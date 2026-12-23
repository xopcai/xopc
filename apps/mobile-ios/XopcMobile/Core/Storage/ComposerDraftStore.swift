import CryptoKit
import Foundation

struct SavedComposerDraft: Codable, Equatable {
    var text = ""
    var attachments: [MessageAttachment] = []
    var references: [ContextReference] = []
    var intakeReceipts: [UUID] = []
    var replyTo: ComposerReplyDraft?
    func addingExternalFiles(_ batch: ExternalIntakeBatch, store: ExternalIntakeStore) throws -> SavedComposerDraft {
        if intakeReceipts.contains(batch.id) {
            return self
        }
        var result = self
        for file in batch.files where !result.attachments.contains(where: { $0.id == file.id }) {
            try AttachmentPolicy.validateChat(size: file.size, current: result.attachments)
            let bytes = try store.data(file, in: batch)
            result.attachments.append(MessageAttachment(id: file.id, type: file.mimeType.hasPrefix("image/") ? "image" : "file",
                                                        name: file.name, mimeType: file.mimeType, size: file.size, data: bytes.base64EncodedString()))
        }
        result.intakeReceipts.append(batch.id)
        return result
    }
}

struct ComposerDraftStore {
    var baseDirectory: URL?
    static func accountScope(_ configuration: GatewayConfiguration) -> String {
        accountScope(identity: configuration.localIdentity ?? (configuration.baseURL.absoluteString + "\n" + configuration.token))
    }

    static func accountScope(identity: String) -> String {
        SHA256.hash(data: Data(identity.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    static func scope(_ configuration: GatewayConfiguration, conversationID: String?) -> String {
        accountScope(configuration) + ":" + (conversationID ?? "unassigned")
    }

    private func url(_ scope: String) throws -> URL {
        let root = try (baseDirectory ?? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            .appendingPathComponent("composer-drafts", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let key = SHA256.hash(data: Data(scope.utf8)).map { String(format: "%02x", $0) }.joined()
        return root.appendingPathComponent(key + ".json")
    }

    func readProjectDrafts(_ configuration: GatewayConfiguration, projectID: String) throws -> [ConversationSelection] {
        let path = try url(Self.accountScope(configuration) + ":project-drafts:" + projectID)
        do {
            return try JSONDecoder().decode([ConversationSelection].self, from: Data(contentsOf: path))
                .filter { $0.isDraft && $0.projectId == projectID }
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile { return [] }
    }

    func saveProjectDrafts(_ drafts: [ConversationSelection], _ configuration: GatewayConfiguration, projectID: String) throws {
        let path = try url(Self.accountScope(configuration) + ":project-drafts:" + projectID)
        try JSONEncoder().encode(drafts).write(to: path, options: [.atomic, .completeFileProtection])
    }

    func saveSelection(_ selection: ConversationSelection, configuration: GatewayConfiguration) throws {
        try saveSelection(selection, configurationScope: Self.accountScope(configuration))
    }

    func saveSelection(_ selection: ConversationSelection, configurationScope: String) throws {
        try JSONEncoder().encode(selection).write(to: url(configurationScope + ":selection"), options: [.atomic, .completeFileProtection])
    }

    func clearSelection(configuration: GatewayConfiguration) throws {
        let path = try url(Self.accountScope(configuration) + ":selection")
        do { try FileManager.default.removeItem(at: path) }
        catch let error as CocoaError where error.code == .fileNoSuchFile {}
    }

    func readSelection(configuration: GatewayConfiguration) throws -> ConversationSelection? {
        try readSelection(configurationScope: Self.accountScope(configuration))
    }

    func readSelection(configurationScope: String) throws -> ConversationSelection? {
        let path = try url(configurationScope + ":selection")
        guard FileManager.default.fileExists(atPath: path.path) else { return nil }
        return try JSONDecoder().decode(ConversationSelection.self, from: Data(contentsOf: path))
    }

    func read(_ scope: String) throws -> SavedComposerDraft {
        let path = try url(scope)
        guard FileManager.default.fileExists(atPath: path.path) else { return SavedComposerDraft() }
        return try JSONDecoder().decode(SavedComposerDraft.self, from: Data(contentsOf: path))
    }

    func save(_ draft: SavedComposerDraft, scope: String) throws {
        try JSONEncoder().encode(draft).write(to: url(scope), options: [.atomic, .completeFileProtection])
    }
}

struct QueuedChatInput: Codable, Identifiable, Sendable {
    let id: String
    var conversation: ConversationSelection
    let draft: SavedComposerDraft
    var attempted = false
    var failed = false
}

extension ComposerDraftStore {
    func queuedInputs(_ account: String) throws -> [QueuedChatInput] {
        let path = try url("outbox:" + account)
        do { return try JSONDecoder().decode([QueuedChatInput].self, from: Data(contentsOf: path)) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return [] }
    }

    func saveInputs(_ inputs: [QueuedChatInput], account: String) throws {
        try JSONEncoder().encode(inputs).write(to: url("outbox:" + account), options: [.atomic, .completeFileProtection])
    }
}

@MainActor @Observable
final class ChatOutbox {
    static let shared = ChatOutbox()
    private let store: ComposerDraftStore
    private(set) var items: [String: [QueuedChatInput]] = [:]
    private var draining = Set<String>()

    init(store: ComposerDraftStore = ComposerDraftStore()) {
        self.store = store
    }

    func load(_ account: String) throws {
        if items[account] == nil {
            items[account] = try store.queuedInputs(account)
        }
    }

    private func save(_ inputs: [QueuedChatInput], account: String) throws {
        try store.saveInputs(inputs, account: account)
        items[account] = inputs
    }

    func enqueue(_ input: QueuedChatInput, account: String) throws {
        try load(account)
        let current = items[account] ?? []
        guard !current.contains(where: { $0.id == input.id }) else { return }
        try save(current + [input], account: account)
    }

    func remove(_ id: String, account: String) throws {
        try save((items[account] ?? []).filter { $0.id != id }, account: account)
    }

    func next(_ account: String) -> QueuedChatInput? {
        var blocked = Set<String>()
        for item in items[account] ?? [] {
            if item.failed {
                blocked.insert(item.conversation.id)
            }
            if !blocked.contains(item.conversation.id) {
                return item
            }
        }
        return nil
    }

    /// Persist the ambiguous state before the first POST, including across app restarts.
    func deliverNext(_ account: String, send: (QueuedChatInput) async throws -> String) async throws -> ConversationSelection? {
        guard !draining.contains(account), let head = next(account) else { return nil }
        draining.insert(account)
        defer { draining.remove(account) }
        func update(failed: Bool) throws {
            var current = items[account] ?? []
            guard let index = current.firstIndex(where: { $0.id == head.id }) else { return }
            current[index].attempted = true
            current[index].failed = failed
            try save(current, account: account)
        }
        if !head.attempted {
            try update(failed: false)
        }
        let transcript: String
        do {
            transcript = try await send(head)
        } catch {
            try Task.checkCancellation()
            if let failure = error as? GatewayClientError, failure.isConnectionInterruption {
                throw error
            }
            if case let GatewayClientError.http(status, _) = error, status == 408 || status == 429 || status >= 500 {
                throw error
            }
            if error is URLError || error is CancellationError {
                throw error
            }
            try update(failed: true)
            return nil
        }
        let accepted = head.conversation.materialized(transcriptId: transcript)
        var remaining = (items[account] ?? []).filter { $0.id != head.id }
        // Commit the receipt and promote all offline follow-ups in one atomic write.
        if head.conversation.isDraft {
            for index in remaining.indices where remaining[index].conversation.id == accepted.id {
                remaining[index].conversation = accepted
            }
            if try store.readSelection(configurationScope: account)?.id == accepted.id {
                try store.saveSelection(accepted, configurationScope: account)
            }
        }
        try save(remaining, account: account)
        return accepted
    }
}
