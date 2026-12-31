import Foundation

extension GatewayClient {
    func fetchBrowserInteractions(conversationID: String) async throws -> ConversationBrowserInteractionsPayload {
        struct Envelope: Decodable {
            let ok: Bool?
            let payload: ConversationBrowserInteractionsPayload?
        }
        let segment = try pathSegment(conversationID)
        let response: Envelope = try await requestBrowserInteraction(
            path: "/api/browser/conversations/\(segment)/interactions",
            method: "GET",
            body: nil
        )
        return response.payload ?? .empty
    }

    func peekBrowserInputForm(formID: String) async throws -> BrowserInputFormStartData {
        struct Envelope: Decodable {
            let ok: Bool?
            let payload: BrowserInputFormStartData?
        }
        let segment = try pathSegment(formID)
        let response: Envelope = try await requestBrowserInteraction(
            path: "/api/browser/input-forms/\(segment)/peek",
            method: "POST",
            body: nil
        )
        guard let payload = response.payload else {
            throw GatewayClientError.invalidResponse
        }
        return payload
    }

    func startBrowserInputForm(formID: String) async throws -> BrowserInputFormStartData {
        struct Envelope: Decodable {
            let ok: Bool?
            let payload: BrowserInputFormStartData?
        }
        let segment = try pathSegment(formID)
        let response: Envelope = try await requestBrowserInteraction(
            path: "/api/browser/input-forms/\(segment)/start",
            method: "POST",
            body: nil
        )
        guard let payload = response.payload else {
            throw GatewayClientError.invalidResponse
        }
        return payload
    }

    func stageBrowserInputFormPage(
        formID: String,
        pageID: String,
        values: [String: String],
        saveToVault: Bool?
    ) async throws -> BrowserInputStageResponse {
        struct RequestBody: Encodable {
            let pageId: String
            let values: [String: String]
            let saveToVault: Bool?
        }
        struct Envelope: Decodable {
            let ok: Bool?
            let payload: BrowserInputStageResponse?
        }
        let segment = try pathSegment(formID)
        let body = try encoder.encode(RequestBody(pageId: pageID, values: values, saveToVault: saveToVault))
        let response: Envelope = try await requestBrowserInteraction(
            path: "/api/browser/input-forms/\(segment)/stage",
            method: "POST",
            body: body
        )
        guard let payload = response.payload else {
            throw GatewayClientError.invalidResponse
        }
        return payload
    }

    func submitBrowserInputForm(
        formID: String,
        payload: BrowserInputSubmitPayload,
        idempotencyKey: UUID = UUID()
    ) async throws -> BrowserInputSubmitResponse {
        struct Envelope: Decodable {
            let ok: Bool?
            let payload: BrowserInputSubmitResponse?
        }
        let segment = try pathSegment(formID)
        let body = try encoder.encode(payload)
        let response: Envelope = try await requestBrowserInteraction(
            path: "/api/browser/input-forms/\(segment)/submit",
            method: "POST",
            body: body,
            idempotencyKey: idempotencyKey
        )
        guard let result = response.payload else {
            throw GatewayClientError.invalidResponse
        }
        return result
    }

    func openBrowserTakeover(
        assistanceID: String,
        conversationID: String,
        clientID: String?,
        autoAcquireControl: Bool = false
    ) async throws -> BrowserTakeoverOpenResponse {
        struct RequestBody: Encodable {
            let conversationId: String
            let clientId: String?
            let autoAcquireControl: Bool
        }
        struct Envelope: Decodable {
            let ok: Bool?
            let payload: BrowserTakeoverOpenResponse?
        }
        let segment = try pathSegment(assistanceID)
        let body = try encoder.encode(RequestBody(
            conversationId: conversationID,
            clientId: clientID,
            autoAcquireControl: autoAcquireControl
        ))
        let response: Envelope = try await requestBrowserInteraction(
            path: "/api/browser/takeover/\(segment)/open",
            method: "POST",
            body: body
        )
        guard let result = response.payload else {
            throw GatewayClientError.invalidResponse
        }
        return result
    }

    @discardableResult
    func dismissBrowserTakeover(
        assistanceID: String,
        conversationID: String,
        clientID: String?
    ) async throws -> BrowserTakeoverView? {
        struct RequestBody: Encodable {
            let conversationId: String
            let clientId: String?
        }
        struct Envelope: Decodable {
            let ok: Bool?
            let payload: BrowserTakeoverActionResponse?
        }
        let segment = try pathSegment(assistanceID)
        let body = try encoder.encode(RequestBody(conversationId: conversationID, clientId: clientID))
        let response: Envelope = try await requestBrowserInteraction(
            path: "/api/browser/takeover/\(segment)/dismiss",
            method: "POST",
            body: body
        )
        return response.payload?.takeover
    }

    @discardableResult
    func completeBrowserTakeover(
        assistanceID: String,
        conversationID: String,
        clientID: String?
    ) async throws -> BrowserTakeoverView? {
        struct RequestBody: Encodable {
            let conversationId: String
            let clientId: String?
        }
        struct Envelope: Decodable {
            let ok: Bool?
            let payload: BrowserTakeoverActionResponse?
        }
        let segment = try pathSegment(assistanceID)
        let body = try encoder.encode(RequestBody(conversationId: conversationID, clientId: clientID))
        let response: Envelope = try await requestBrowserInteraction(
            path: "/api/browser/takeover/\(segment)/complete",
            method: "POST",
            body: body
        )
        return response.payload?.takeover
    }

    private func requestBrowserInteraction<Response: Decodable>(
        path: String,
        method: String,
        body: Data?,
        idempotencyKey: UUID? = nil
    ) async throws -> Response {
        let url = try makeURL(path: path, queryItems: [])
        var urlRequest = URLRequest(url: url)
        urlRequest.timeoutInterval = 15
        urlRequest.httpMethod = method
        urlRequest.httpBody = body
        urlRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        if body != nil {
            urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if let idempotencyKey {
            urlRequest.setValue(idempotencyKey.uuidString.lowercased(), forHTTPHeaderField: "Idempotency-Key")
        }
        urlRequest.setValue(Locale.preferredLanguages.first, forHTTPHeaderField: "Accept-Language")
        if !configuration.token.isEmpty {
            urlRequest.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }

        let (data, httpResponse) = try await performRequest(urlRequest)
        guard (200 ..< 300).contains(httpResponse.statusCode) else {
            throw parseBrowserInteractionError(statusCode: httpResponse.statusCode, data: data)
        }
        do {
            return try decoder.decode(Response.self, from: data)
        } catch {
            throw GatewayClientError.invalidPayload(error.localizedDescription)
        }
    }

    private func parseBrowserInteractionError(statusCode: Int, data: Data) -> BrowserInteractionClientError {
        if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            let errorObject = json["error"] as? [String: Any]
            let code = (json["code"] as? String)
                ?? (errorObject?["code"] as? String)
                ?? "REQUEST_FAILED"
            let fieldKey = json["fieldKey"] as? String
            let message = (json["error"] as? String)
                ?? (errorObject?["message"] as? String)
                ?? "Request failed (\(statusCode))"
            return .api(statusCode: statusCode, code: code, fieldKey: fieldKey, message: message)
        }
        return .api(statusCode: statusCode, code: "REQUEST_FAILED", fieldKey: nil, message: "Request failed (\(statusCode))")
    }
}
