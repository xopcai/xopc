import Foundation

extension GatewayClient {
    func searchReferences(
        kind: ContextReferenceKind,
        query: String,
        conversationID: String?
    ) async throws -> [ReferenceItem] {
        switch kind {
        case .note: try await searchNotes(query: query)
        case .task: try await searchTasks(query: query)
        case .file: try await searchFiles(query: query, conversationID: conversationID)
        }
    }

    private func searchNotes(query: String) async throws -> [ReferenceItem] {
        let response: NoteReferencePage = try await request(
            path: "/api/notes",
            queryItems: [
                URLQueryItem(name: "limit", value: "50"),
                URLQueryItem(name: "sortBy", value: "updatedAt"),
                URLQueryItem(name: "sortOrder", value: "desc"),
                URLQueryItem(name: "search", value: query)
            ]
        )
        return response.items.compactMap { note in
            guard note.status != "trashed" else { return nil }
            return ReferenceItem(
                kind: .note,
                id: note.id,
                title: note.title.nonEmpty ?? note.snippet.nonEmpty ?? "未命名笔记",
                description: note.snippet ?? "",
                version: String(note.updatedAt)
            )
        }
    }

    private func searchTasks(query: String) async throws -> [ReferenceItem] {
        let response: TaskReferencePage = try await request(
            path: "/api/tasks",
            queryItems: [URLQueryItem(name: "search", value: query)]
        )
        return response.items.map { item in
            ReferenceItem(
                kind: .task,
                id: item.task.id,
                title: item.task.title,
                description: item.task.body ?? "",
                version: String(item.task.version)
            )
        }
    }

    private func searchFiles(query: String, conversationID: String?) async throws -> [ReferenceItem] {
        guard let conversationID else {
            throw GatewayClientError.server("发送第一条消息后才能引用会话文件")
        }
        let context: FileSpaceContext = try await request(path: "/api/files/contexts/session/\(conversationID)")
        let response: FileReferencePage = if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            try await request(path: "/api/files/spaces/\(context.space.id)/children")
        } else {
            try await request(path: "/api/files/search", queryItems: [
                URLQueryItem(name: "limit", value: "50"),
                URLQueryItem(name: "spaceId", value: context.space.id),
                URLQueryItem(name: "q", value: query)
            ])
        }
        return response.items.compactMap { file in
            guard file.kind != "directory" else { return nil }
            return ReferenceItem(
                kind: .file,
                id: file.id,
                title: file.name,
                description: file.relativePath,
                version: file.revision
            )
        }
    }
}

private struct NoteReferencePage: Decodable {
    let items: [NoteReferenceRecord]
}

private struct NoteReferenceRecord: Decodable {
    let id: String
    let title: String?
    let status: String
    let snippet: String?
    let updatedAt: Int
}

private struct TaskReferencePage: Decodable {
    let items: [TaskReferenceResult]
}

private struct TaskReferenceResult: Decodable {
    let task: TaskReferenceRecord
}

private struct TaskReferenceRecord: Decodable {
    let id: String
    let title: String
    let body: String?
    let version: Int
}

private struct FileSpaceContext: Decodable {
    let space: FileSpaceRecord
}

private struct FileSpaceRecord: Decodable {
    let id: String
}

private struct FileReferencePage: Decodable {
    let items: [FileReferenceRecord]
}

private struct FileReferenceRecord: Decodable {
    let id: String
    let name: String
    let relativePath: String
    let revision: String
    let kind: String
}

private extension String? {
    var nonEmpty: String? {
        let value = self?.trimmingCharacters(in: .whitespacesAndNewlines)
        return value?.isEmpty == false ? value : nil
    }
}
