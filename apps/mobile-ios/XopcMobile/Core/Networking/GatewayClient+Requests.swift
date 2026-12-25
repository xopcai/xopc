import Foundation

extension GatewayClient {
    func requestRawJSON(
        path: String,
        queryItems: [URLQueryItem] = [],
        method: String = "GET",
        body: Data? = nil,
        idempotencyKey: UUID? = nil,
        timeout: TimeInterval? = nil,
        extraHeaders: [String: String] = [:],
        mapHTTPError: (@Sendable (Int, GatewayErrorPayload?) -> GatewayClientError?)? = nil
    ) async throws -> Data {
        let url = try makeURL(path: path, queryItems: queryItems)
        var request = URLRequest(url: url)
        if let timeout {
            request.timeoutInterval = timeout
        }
        request.httpMethod = method
        request.httpBody = body
        if let idempotencyKey {
            request.setValue(idempotencyKey.uuidString, forHTTPHeaderField: "Idempotency-Key")
        }
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if body != nil {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        request.setValue(Locale.preferredLanguages.first, forHTTPHeaderField: "Accept-Language")
        if !configuration.token.isEmpty {
            request.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }
        for (headerKey, headerValue) in extraHeaders where !headerValue.isEmpty {
            request.setValue(headerValue, forHTTPHeaderField: headerKey)
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: GatewayPairingService.shared.signedRequest(request))
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw GatewayClientError.transport
        }
        guard let httpResponse = response as? HTTPURLResponse else {
            throw GatewayClientError.invalidResponse
        }
        guard (200 ..< 300).contains(httpResponse.statusCode) else {
            let body = (try? decoder.decode(GatewayEnvelope<IgnoredResponse>.self, from: data))?.error
                ?? (try? decoder.decode(GatewayErrorPayload.self, from: data))
            if let mapped = mapHTTPError?(httpResponse.statusCode, body) {
                throw mapped
            }
            throw GatewayClientError.http(
                statusCode: httpResponse.statusCode,
                message: body?.message
            )
        }
        return data
    }

    func request<Response: Decodable>(
        path: String,
        queryItems: [URLQueryItem] = [],
        method: String = "GET",
        body: Data? = nil,
        idempotencyKey: UUID? = nil,
        timeout: TimeInterval? = nil,
        extraHeaders: [String: String] = [:],
        mapHTTPError: (@Sendable (Int, GatewayErrorPayload?) -> GatewayClientError?)? = nil
    ) async throws -> Response {
        let data = try await requestRawJSON(
            path: path,
            queryItems: queryItems,
            method: method,
            body: body,
            idempotencyKey: idempotencyKey,
            timeout: timeout,
            extraHeaders: extraHeaders,
            mapHTTPError: mapHTTPError
        )
        do {
            return try decoder.decode(Response.self, from: data)
        } catch {
            throw GatewayClientError.invalidPayload(error.localizedDescription)
        }
    }

    func requestData(
        path: String,
        queryItems: [URLQueryItem] = [],
        expectedETag: String? = nil
    ) async throws -> Data {
        let url = try makeURL(path: path, queryItems: queryItems)
        var request = URLRequest(url: url)
        request.setValue(Locale.preferredLanguages.first, forHTTPHeaderField: "Accept-Language")
        if !configuration.token.isEmpty {
            request.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: GatewayPairingService.shared.signedRequest(request))
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw GatewayClientError.transport
        }
        guard let httpResponse = response as? HTTPURLResponse else {
            throw GatewayClientError.invalidResponse
        }
        guard (200 ..< 300).contains(httpResponse.statusCode) else {
            let body = try? decoder.decode(GatewayErrorPayload.self, from: data)
            throw GatewayClientError.http(statusCode: httpResponse.statusCode, message: body?.message)
        }
        if let expectedETag, httpResponse.value(forHTTPHeaderField: "ETag") != expectedETag {
            throw GatewayClientError.http(statusCode: 409, message: nil)
        }
        return data
    }

    func requestHTTPStatus(
        path: String,
        queryItems: [URLQueryItem] = [],
        method: String = "GET",
        body: Data? = nil,
        accept: String = "application/json"
    ) async throws -> (statusCode: Int, data: Data) {
        let url = try makeURL(path: path, queryItems: queryItems)
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpBody = body
        request.setValue(accept, forHTTPHeaderField: "Accept")
        if body != nil {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        request.setValue(Locale.preferredLanguages.first, forHTTPHeaderField: "Accept-Language")
        if !configuration.token.isEmpty {
            request.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: GatewayPairingService.shared.signedRequest(request))
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw GatewayClientError.transport
        }
        guard let httpResponse = response as? HTTPURLResponse else {
            throw GatewayClientError.invalidResponse
        }
        return (httpResponse.statusCode, data)
    }

    var encoder: JSONEncoder {
        JSONEncoder()
    }

    func pathSegment(_ raw: String) throws -> String {
        guard ChatMessageLink.validResourceID(raw) else { throw GatewayClientError.invalidURL }
        return raw
    }

    func makeURL(path: String, queryItems: [URLQueryItem]) throws -> URL {
        guard path.hasPrefix("/"), !path.hasPrefix("//"), !path.contains("\\"),
              path.rangeOfCharacter(from: .controlCharacters) == nil,
              !path.split(separator: "/", omittingEmptySubsequences: false).dropFirst().contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }),
              var components = URLComponents(
                  url: configuration.baseURL.appending(path: path),
                  resolvingAgainstBaseURL: false
              )
        else {
            throw GatewayClientError.invalidURL
        }
        components.queryItems = queryItems.isEmpty ? nil : queryItems
        guard let url = components.url else {
            throw GatewayClientError.invalidURL
        }
        return url
    }
}
