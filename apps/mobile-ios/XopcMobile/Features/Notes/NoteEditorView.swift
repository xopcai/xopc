import SwiftUI

/// Sheet-compatible wrapper around the unified `NoteDetailView` canvas for callers such as `ProjectDetailView`.
struct NoteEditorView: View {
    let configuration: GatewayConfiguration
    let existing: NoteDetail?
    let projectID: String?
    let draftNoteID: String?

    @Environment(\.mobileTheme) private var mobileTheme

    init(
        configuration: GatewayConfiguration,
        existing: NoteDetail? = nil,
        projectID: String? = nil,
        draftNoteID: String? = nil
    ) {
        self.configuration = configuration
        self.existing = existing
        self.projectID = projectID
        self.draftNoteID = draftNoteID
    }

    var body: some View {
        NavigationStack {
            NoteDetailView(
                configuration: configuration,
                noteID: existing?.id ?? draftNoteID,
                projectID: projectID,
                onOpenConversation: { _, _, _ in },
                showsCloseButton: true,
                startsEditing: true,
                dismissOnFinish: true
            )
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
    }

    static func hasLocalDraft(configuration: GatewayConfiguration, noteID: String) -> Bool {
        let store = NoteEditorRecoveryStore(configuration: configuration, noteID: noteID, projectID: nil)
        return (try? store.read(NoteEditorRecovery.self, file: "text")) != nil
    }
}

struct NoteCreateAttempt: Codable, Sendable {
    let title: String
    let markdown: String
    var key = UUID()
}

struct NoteEditorRecovery: Codable, Sendable {
    let title: String
    let markdown: String
    let baseRevision: Int?
    let remoteID: String?
    let pendingCreate: NoteCreateAttempt?
}

struct NoteEditorRecoveryStore: Sendable {
    let configuration: GatewayConfiguration
    let noteID: String?
    let projectID: String?
    var baseDirectory: URL?

    private func directory() throws -> URL {
        let root = try baseDirectory ?? FileManager.default.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )
        let scope = ComposerDraftStore.accountScope(configuration)
        let identity = noteID.map { "note:" + $0 } ?? projectID.map { "project:" + $0 } ?? "new"
        let key = ComposerDraftStore.accountScope(identity: scope + ":" + identity)
        return root.appendingPathComponent("note-editor-drafts", isDirectory: true)
            .appendingPathComponent(key, isDirectory: true)
    }

    func read<Value: Decodable>(_ type: Value.Type, file: String) throws -> Value? {
        let url = try directory().appendingPathComponent(file + ".json")
        do {
            return try JSONDecoder().decode(type, from: Data(contentsOf: url))
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return nil
        }
    }

    func write(_ value: some Encodable, file: String) throws {
        let directory = try directory()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try JSONEncoder().encode(value).write(
            to: directory.appendingPathComponent(file + ".json"),
            options: [.atomic, .completeFileProtectionUnlessOpen]
        )
    }

    func remove() throws {
        do {
            try FileManager.default.removeItem(at: directory())
        } catch let error as CocoaError where error.code == .fileNoSuchFile {}
    }
}
