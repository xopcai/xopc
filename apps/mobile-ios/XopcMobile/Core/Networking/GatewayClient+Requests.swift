import Foundation

extension GatewayClient {
    static func defaultTimeout(forPath path: String) -> TimeInterval {
        switch path {
        case "/api/health", "/api/realtime/tickets":
            10
        case "/api/memory/consolidate", "/api/memory/quick-correct":
            90
        default:
            20
        }
    }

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
        request.timeoutInterval = timeout ?? Self.defaultTimeout(forPath: path)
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

        let (data, httpResponse) = try await performRequest(request)
        guard (200 ..< 300).contains(httpResponse.statusCode) else {
            let body = (try? decoder.decode(GatewayEnvelope<IgnoredResponse>.self, from: data))?.error
                ?? (try? decoder.decode(GatewayErrorPayload.self, from: data))
            if let mapped = mapHTTPError?(httpResponse.statusCode, body) {
                throw mapped
            }
            if httpResponse.statusCode == 402 {
                throw GatewayClientError.insufficientCredits(message: body?.message)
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
        request.timeoutInterval = 60
        request.setValue(Locale.preferredLanguages.first, forHTTPHeaderField: "Accept-Language")
        if !configuration.token.isEmpty {
            request.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }
        let (data, httpResponse) = try await performRequest(request)
        guard (200 ..< 300).contains(httpResponse.statusCode) else {
            let body = try? decoder.decode(GatewayErrorPayload.self, from: data)
            if httpResponse.statusCode == 402 {
                throw GatewayClientError.insufficientCredits(message: body?.message)
            }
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
        request.timeoutInterval = Self.defaultTimeout(forPath: path)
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
        let (data, httpResponse) = try await performRequest(request)
        return (httpResponse.statusCode, data)
    }

    func performRequest(_ original: URLRequest) async throws -> (Data, HTTPURLResponse) {
        var request = original
        XopcClientMetadata.apply(to: &request)
        if !configuration.isCloud {
            return try await performSelfHostedRequest(request)
        }
        return try await performCloudRequest(request)
    }

    private func performSelfHostedRequest(_ original: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let retryDelays = Self.selfHostedRetryDelaysOverride ?? [0.25, 0.75]
        let retryTransient = Self.isSafeToRetryTransient(original)
        var currentBaseURL = configuration.baseURL
        var currentRequest = original
        var refreshedAuth = false
        var healedLoopback = false
        var transientAttempt = 0

        while true {
            let signed: URLRequest
            do {
                signed = try await GatewayPairingService.shared.signedRequest(currentRequest)
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                throw GatewayClientError.transport
            }

            let activeSession = sessionForRequest(signed)
            do {
                let (data, response) = try await activeSession.data(for: signed)
                guard let httpResponse = response as? HTTPURLResponse else {
                    throw GatewayClientError.invalidResponse
                }
                if httpResponse.statusCode == 401,
                   !refreshedAuth,
                   let profileID = configuration.localIdentity,
                   let refreshed = try? await GatewayPairingService.shared.refresh(profileID: profileID)
                {
                    refreshedAuth = true
                    currentRequest = Self.rebindRequest(currentRequest, from: currentBaseURL, to: refreshed)
                    currentBaseURL = refreshed.baseURL
                    continue
                }
                if retryTransient,
                   Self.isTransientHTTPStatus(httpResponse.statusCode),
                   transientAttempt < retryDelays.count
                {
                    let delay = retryDelays[transientAttempt]
                    transientAttempt += 1
                    if delay > 0 {
                        try await Task.sleep(for: .seconds(delay))
                    }
                    if let profileID = configuration.localIdentity,
                       await GatewayPairingService.shared.routes(profileID: profileID).count >= 2,
                       let refreshed = try? await GatewayPairingService.shared.refresh(profileID: profileID, recovering: true)
                    {
                        currentRequest = Self.rebindRequest(currentRequest, from: currentBaseURL, to: refreshed)
                        currentBaseURL = refreshed.baseURL
                    }
                    continue
                }
                return (data, httpResponse)
            } catch is CancellationError {
                throw CancellationError()
            } catch let clientError as GatewayClientError {
                throw clientError
            } catch {
                if !healedLoopback,
                   let requestURL = currentRequest.url,
                   XopcLinkLoopback.isLoopbackConnectionError(error, for: requestURL)
                {
                    healedLoopback = true
                    await GatewayPairingService.shared.invalidatePeerProxy(for: requestURL)
                    if let profileID = configuration.localIdentity,
                       let refreshed = try? await GatewayPairingService.shared.refresh(profileID: profileID, recovering: true)
                    {
                        currentRequest = Self.rebindRequest(currentRequest, from: currentBaseURL, to: refreshed)
                        currentBaseURL = refreshed.baseURL
                        continue
                    }
                }
                if retryTransient,
                   Self.isTransientTransportError(error),
                   transientAttempt < retryDelays.count
                {
                    let delay = retryDelays[transientAttempt]
                    transientAttempt += 1
                    if delay > 0 {
                        try await Task.sleep(for: .seconds(delay))
                    }
                    if let profileID = configuration.localIdentity,
                       await GatewayPairingService.shared.routes(profileID: profileID).count >= 2,
                       let refreshed = try? await GatewayPairingService.shared.refresh(profileID: profileID, recovering: true)
                    {
                        currentRequest = Self.rebindRequest(currentRequest, from: currentBaseURL, to: refreshed)
                        currentBaseURL = refreshed.baseURL
                    }
                    continue
                }
                if Self.isTransientTransportError(error) {
                    Task { await XopcNetBridge.shared.recordSample(rttMs: nil, failed: true) }
                }
                throw GatewayClientError.transport
            }
        }
    }

    private func sessionForRequest(_ request: URLRequest) -> URLSession {
        guard let url = request.url else { return session }
        if session === URLSession.shared, XopcLinkLoopback.guardToken(for: url) != nil {
            return XopcLinkLoopback.session
        }
        if session === XopcLinkLoopback.session, XopcLinkLoopback.guardToken(for: url) == nil {
            return URLSession.shared
        }
        return session
    }

    static func isSafeToRetryTransient(_ request: URLRequest) -> Bool {
        let method = (request.httpMethod ?? "GET").uppercased()
        if method == "GET" || method == "HEAD" {
            return true
        }
        if let idempotencyKey = request.value(forHTTPHeaderField: "Idempotency-Key"),
           !idempotencyKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        {
            return true
        }
        return false
    }

    private static func isTransientHTTPStatus(_ statusCode: Int) -> Bool {
        statusCode == 408 || statusCode == 502 || statusCode == 503 || statusCode == 504
    }

    private static func isTransientTransportError(_ error: Error) -> Bool {
        guard let urlError = error as? URLError else { return false }
        switch urlError.code {
        case .timedOut, .cannotFindHost, .cannotConnectToHost, .networkConnectionLost, .dnsLookupFailed, .resourceUnavailable:
            return true
        default:
            return false
        }
    }

    static func rebindRequest(_ request: URLRequest, from oldBaseURL: URL, to connection: GatewayPairedConnection) -> URLRequest {
        var updated = request
        if !connection.accessToken.isEmpty {
            updated.setValue("Bearer \(connection.accessToken)", forHTTPHeaderField: "Authorization")
        }
        if let oldURL = request.url,
           let oldComponents = URLComponents(url: oldURL, resolvingAgainstBaseURL: false),
           let oldBaseComponents = URLComponents(url: oldBaseURL, resolvingAgainstBaseURL: false),
           var nextComponents = URLComponents(url: connection.baseURL, resolvingAgainstBaseURL: false)
        {
            let oldPrefix = oldBaseComponents.percentEncodedPath.hasSuffix("/")
                ? String(oldBaseComponents.percentEncodedPath.dropLast())
                : oldBaseComponents.percentEncodedPath
            let oldFullPath = oldComponents.percentEncodedPath
            let relativePath: String = if !oldPrefix.isEmpty, oldFullPath.hasPrefix(oldPrefix + "/") {
                String(oldFullPath.dropFirst(oldPrefix.count))
            } else if !oldPrefix.isEmpty, oldFullPath == oldPrefix {
                ""
            } else {
                oldFullPath
            }
            let nextPrefix = nextComponents.percentEncodedPath.hasSuffix("/")
                ? String(nextComponents.percentEncodedPath.dropLast())
                : nextComponents.percentEncodedPath
            nextComponents.percentEncodedPath = nextPrefix + (relativePath.hasPrefix("/") || relativePath.isEmpty ? relativePath : "/" + relativePath)
            nextComponents.percentEncodedQuery = oldComponents.percentEncodedQuery
            if let nextURL = nextComponents.url {
                updated.url = nextURL
            }
        }
        updated.setValue(nil, forHTTPHeaderField: "X-Xopc-Proof")
        updated.setValue(nil, forHTTPHeaderField: XopcLinkTransport.localGuardHeader)
        return updated
    }

    private func performCloudRequest(_ original: URLRequest) async throws -> (Data, HTTPURLResponse) {
        var state = CloudRequestLoopState(token: configuration.token)
        while true {
            let (data, httpResponse) = try await executeCloudAttempt(original, state: state)
            switch await nextCloudAction(data: data, response: httpResponse, state: &state) {
            case .returnResponse:
                return (data, httpResponse)
            case .retryImmediately:
                continue
            case let .retryAfter(delay):
                do {
                    try await Task.sleep(for: .seconds(delay))
                } catch {
                    await CloudRuntimeStatus.shared.endWake(succeeded: false)
                    throw CancellationError()
                }
            }
        }
    }

    private func executeCloudAttempt(
        _ original: URLRequest,
        state: CloudRequestLoopState
    ) async throws -> (Data, HTTPURLResponse) {
        var request = original
        request.httpShouldHandleCookies = false
        if !state.token.isEmpty {
            request.setValue("Bearer \(state.token)", forHTTPHeaderField: "Authorization")
        }
        do {
            let (data, response) = try await session.data(for: request)
            guard let httpResponse = response as? HTTPURLResponse else {
                if state.beganWake {
                    await CloudRuntimeStatus.shared.endWake(succeeded: false)
                }
                throw GatewayClientError.invalidResponse
            }
            return (data, httpResponse)
        } catch is CancellationError {
            if state.beganWake {
                await CloudRuntimeStatus.shared.endWake(succeeded: false)
            }
            throw CancellationError()
        } catch {
            if state.beganWake {
                await CloudRuntimeStatus.shared.endWake(succeeded: false)
            }
            throw GatewayClientError.transport
        }
    }

    private func nextCloudAction(
        data: Data,
        response: HTTPURLResponse,
        state: inout CloudRequestLoopState
    ) async -> CloudRequestAction {
        if (200 ..< 300).contains(response.statusCode) {
            if state.beganWake {
                await CloudRuntimeStatus.shared.endWake(succeeded: true)
            }
            return .returnResponse
        }
        if response.statusCode == 401, !state.refreshedOnce, let profileID = configuration.localIdentity {
            state.refreshedOnce = true
            if let nextToken = await CloudRuntimeStatus.shared.refreshAccessToken(forProfileID: profileID), !nextToken.isEmpty {
                state.token = nextToken
                return .retryImmediately
            }
        }
        if response.statusCode == 402 {
            let body = decodeGatewayError(from: data)
            await CloudRuntimeStatus.shared.markInsufficientCredits(message: body?.message)
            return .returnResponse
        }
        if response.statusCode == 403 {
            let body = decodeGatewayError(from: data)
            let code = body?.code?.lowercased() ?? ""
            if code == "invite_required" || code == "access_revoked" {
                await CloudRuntimeStatus.shared.markInviteRequired(
                    revoked: code == "access_revoked",
                    reason: body?.message
                )
                return .returnResponse
            }
        }
        if response.statusCode == 503, state.wakeAttempt < 10, isCloudWakingResponse(data: data, response: response) {
            state.wakeAttempt += 1
            if !state.beganWake {
                state.beganWake = true
                await CloudRuntimeStatus.shared.beginWake()
            }
            return .retryAfter(cloudWakeDelaySeconds(attempt: state.wakeAttempt, response: response))
        }
        if state.beganWake {
            await CloudRuntimeStatus.shared.endWake(succeeded: false)
        }
        return .returnResponse
    }

    private func decodeGatewayError(from data: Data) -> GatewayErrorPayload? {
        (try? decoder.decode(GatewayEnvelope<IgnoredResponse>.self, from: data))?.error
            ?? (try? decoder.decode(GatewayErrorPayload.self, from: data))
    }

    private func isCloudWakingResponse(data: Data, response: HTTPURLResponse) -> Bool {
        if let code = decodeGatewayError(from: data)?.code?.lowercased(),
           code == "instance_waking" || code == "cell_quiescing" || code == "cell_waking"
        {
            return true
        }
        return response.value(forHTTPHeaderField: "Retry-After") != nil
    }

    private func cloudWakeDelaySeconds(attempt: Int, response: HTTPURLResponse) -> Double {
        if let override = GatewayClient.cloudWakeRetryDelayOverride {
            return override
        }
        if let retryAfterHeader = response.value(forHTTPHeaderField: "Retry-After"),
           let retryAfter = Double(retryAfterHeader.trimmingCharacters(in: .whitespacesAndNewlines)),
           retryAfter > 0
        {
            return min(4.0, max(0.6, retryAfter))
        }
        return min(4.0, 0.6 + Double(max(0, attempt - 1)) * 0.5)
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

private struct CloudRequestLoopState {
    var token: String
    var refreshedOnce = false
    var beganWake = false
    var wakeAttempt = 0
}

private enum CloudRequestAction {
    case returnResponse
    case retryImmediately
    case retryAfter(Double)
}
