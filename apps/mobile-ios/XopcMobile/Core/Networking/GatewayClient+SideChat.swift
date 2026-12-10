import Foundation

enum SideChatClientIdentity {
    private static let prefix = "xopc.sidechat.clientInstanceId."

    static func id(for configuration: GatewayConfiguration) -> String {
        let scope = (configuration.localIdentity ?? configuration.baseURL.absoluteString)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let key = prefix + (scope.isEmpty ? "default" : scope)
        if let saved = UserDefaults.standard.string(forKey: key), !saved.isEmpty {
            return saved
        }
        let created = "mobile-ios-\(UUID().uuidString.lowercased())"
        UserDefaults.standard.set(created, forKey: key)
        return created
    }
}

private struct SideChatCreateBody: Encodable, Sendable {
    let clientInstanceId: String
    let selections: [SideChatSelection]?
}

private struct SideChatInputBody: Encodable, Sendable {
    let clientInstanceId: String
    let content: String
    let delivery: String
    let clientMessageId: String
}

private struct SideChatAbortBody: Encodable, Sendable {
    let clientInstanceId: String
    let runId: String?
}

private struct SideChatErrorBody: Decodable, Sendable {
    let error: String?
    let code: String?
    let reason: String?
}

private struct SideChatOKResponse: Decodable, Sendable {
    let ok: Bool?
}

extension GatewayClient {
    private var sideChatHeaders: [String: String] {
        ["x-xopc-client-instance-id": SideChatClientIdentity.id(for: configuration)]
    }

    private func sideChatRequest<Response: Decodable>(
        path: String,
        queryItems: [URLQueryItem] = [],
        method: String = "GET",
        body: Data? = nil
    ) async throws -> Response {
        do {
            return try await request(
                path: path,
                queryItems: queryItems,
                method: method,
                body: body,
                extraHeaders: sideChatHeaders
            )
        } catch let GatewayClientError.http(statusCode, message) {
            throw Self.mapSideChatError(statusCode: statusCode, message: message)
        }
    }

    private static func mapSideChatError(statusCode: Int, message: String?) -> SideChatClientError {
        switch statusCode {
        case 410: return .expired(reason: nil)
        case 429: return .limitReached(message: message)
        case 503: return .capacityReached(message: message)
        case 404: return .notFound(message: message)
        case 409: return .conflict(message: message)
        default: return .api(statusCode: statusCode, message: message ?? "Request failed (\(statusCode))")
        }
    }

    func listSideChats(parentConversationID: String? = nil) async throws -> SideChatListResponse {
        var queryItems: [URLQueryItem] = []
        if let parentConversationID, !parentConversationID.isEmpty {
            queryItems.append(URLQueryItem(name: "parentConversationId", value: parentConversationID))
        }
        return try await sideChatRequest(path: "/api/side-chats", queryItems: queryItems)
    }

    func createSideChat(
        parentConversationID: String,
        selections: [SideChatSelection] = []
    ) async throws -> SideChatView {
        let encoded = parentConversationID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? parentConversationID
        let body = try encoder.encode(SideChatCreateBody(
            clientInstanceId: SideChatClientIdentity.id(for: configuration),
            selections: selections.isEmpty ? nil : selections
        ))
        let response: SideChatViewResponse = try await sideChatRequest(
            path: "/api/sessions/\(encoded)/side-chats",
            method: "POST",
            body: body
        )
        return response.sideChat
    }

    func fetchSideChat(id: String) async throws -> SideChatView {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let response: SideChatViewResponse = try await sideChatRequest(path: "/api/side-chats/\(encoded)")
        return response.sideChat
    }

    func fetchSideChatMessages(id: String) async throws -> [WireMessage] {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let response: SideChatMessagesResponse = try await sideChatRequest(path: "/api/side-chats/\(encoded)/messages")
        return response.messages
    }

    func patchSideChatConfig(id: String, patch: SideChatConfigPatch) async throws -> SideChatView {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let body = try encoder.encode(patch)
        let response: SideChatViewResponse = try await sideChatRequest(
            path: "/api/side-chats/\(encoded)/config",
            method: "PATCH",
            body: body
        )
        return response.sideChat
    }

    func heartbeatSideChat(id: String) async throws -> SideChatView {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let response: SideChatViewResponse = try await sideChatRequest(
            path: "/api/side-chats/\(encoded)/heartbeat",
            method: "POST",
            body: Data("{}".utf8)
        )
        return response.sideChat
    }

    func extendSideChat(id: String) async throws -> SideChatView {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let response: SideChatViewResponse = try await sideChatRequest(
            path: "/api/side-chats/\(encoded)/extend",
            method: "POST",
            body: Data("{}".utf8)
        )
        return response.sideChat
    }

    func sendSideChatInput(
        id: String,
        content: String,
        delivery: String,
        clientMessageID: String
    ) async throws -> SideChatInputResult {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let body = try encoder.encode(SideChatInputBody(
            clientInstanceId: SideChatClientIdentity.id(for: configuration),
            content: content,
            delivery: delivery,
            clientMessageId: clientMessageID
        ))
        let response: SideChatInputResponse = try await sideChatRequest(
            path: "/api/side-chats/\(encoded)/inputs",
            method: "POST",
            body: body
        )
        return response.payload
    }

    func abortSideChat(id: String, runID: String?) async throws {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let body = try encoder.encode(SideChatAbortBody(
            clientInstanceId: SideChatClientIdentity.id(for: configuration),
            runId: runID
        ))
        let _: SideChatOKResponse = try await sideChatRequest(
            path: "/api/side-chats/\(encoded)/abort",
            method: "POST",
            body: body
        )
    }

    func answerSideChatClarification(id: String, requestID: String, submission: Data) async throws {
        let encodedID = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let encodedReq = requestID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? requestID
        let _: SideChatOKResponse = try await sideChatRequest(
            path: "/api/side-chats/\(encodedID)/clarify/\(encodedReq)",
            method: "POST",
            body: submission
        )
    }

    func promoteSideChat(id: String) async throws -> SideChatPromoteResponse {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        return try await sideChatRequest(
            path: "/api/side-chats/\(encoded)/promote",
            method: "POST",
            body: Data("{}".utf8)
        )
    }

    func disposeSideChat(id: String) async throws {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let _: SideChatOKResponse = try await sideChatRequest(
            path: "/api/side-chats/\(encoded)",
            method: "DELETE"
        )
    }
}
