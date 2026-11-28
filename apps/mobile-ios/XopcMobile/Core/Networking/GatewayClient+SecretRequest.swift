import Foundation

extension GatewayClient {
    func fetchSecretRequests(conversationID: String) async throws -> [SecretRequestView] {
        let segment = try pathSegment(conversationID)
        let response: SecretRequestsListResponse = try await requestSecretEndpoint(
            path: "/api/sessions/\(segment)/secret-requests",
            method: "GET",
            body: nil
        )
        return response.requests
    }

    func respondToSecretRequest(
        requestID: String,
        submission: SecretSubmissionPayload
    ) async throws -> SecretRequestView {
        let segment = try pathSegment(requestID)
        let body = try encoder.encode(submission)
        let response: SecretRequestResponseResult = try await requestSecretEndpoint(
            path: "/api/secret-requests/\(segment)/responses",
            method: "POST",
            body: body
        )
        guard response.ok else {
            throw GatewayClientError.invalidResponse
        }
        return response.request
    }

    private func requestSecretEndpoint<Response: Decodable>(
        path: String,
        method: String,
        body: Data?
    ) async throws -> Response {
        let url = try makeURL(path: path, queryItems: [])
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = method
        urlRequest.httpBody = body
        urlRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        if body != nil {
            urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        urlRequest.setValue(Locale.preferredLanguages.first, forHTTPHeaderField: "Accept-Language")
        if !configuration.token.isEmpty {
            urlRequest.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: GatewayPairingService.shared.signedRequest(urlRequest))
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw GatewayClientError.transport
        }

        guard let httpResponse = response as? HTTPURLResponse else {
            throw GatewayClientError.invalidResponse
        }
        guard (200 ..< 300).contains(httpResponse.statusCode) else {
            let errorPayload = (try? decoder.decode(GatewayEnvelope<IgnoredResponse>.self, from: data))?.error
                ?? (try? decoder.decode(GatewayErrorPayload.self, from: data))
            throw SecretRequestClientError.api(
                statusCode: httpResponse.statusCode,
                code: errorPayload?.code,
                message: errorPayload?.message
            )
        }

        do {
            return try decoder.decode(Response.self, from: data)
        } catch {
            throw GatewayClientError.invalidPayload(error.localizedDescription)
        }
    }
}
