import Foundation

extension GatewayClient {
    func performSelfHostedRequest(_ original: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let retryDelays = Self.selfHostedRetryDelaysOverride ?? [0.25, 0.75]
        let retryTransient = Self.isSafeToRetryTransient(original)
        var state = SelfHostedRequestState(baseURL: configuration.baseURL, request: original)

        while true {
            let signed = try await signSelfHostedRequest(state.request)
            do {
                let (data, httpResponse) = try await executeSelfHostedAttempt(signed)
                if try await shouldRetrySelfHostedResponse(
                    httpResponse,
                    data: data,
                    retryTransient: retryTransient,
                    retryDelays: retryDelays,
                    state: &state
                ) {
                    continue
                }
                return (data, httpResponse)
            } catch is CancellationError {
                throw CancellationError()
            } catch let clientError as GatewayClientError {
                throw clientError
            } catch {
                if try await shouldRetrySelfHostedError(
                    error,
                    retryTransient: retryTransient,
                    retryDelays: retryDelays,
                    state: &state
                ) {
                    continue
                }
                if Self.isTransientTransportError(error) {
                    let failedURL = state.request.url
                    let profileID = configuration.localIdentity
                    Task {
                        if let failedURL, let profileID {
                            let routeID = await MainActor.run {
                                GatewayPairingService.shared.logicalRouteID(for: failedURL, profileID: profileID)
                            }
                            await XopcNetBridge.shared.recordRouteOutcome(routeID: routeID, failed: true)
                        } else {
                            await XopcNetBridge.shared.recordSample(rttMs: nil, failed: true)
                        }
                    }
                }
                throw GatewayClientError.transport
            }
        }
    }

    private func signSelfHostedRequest(_ request: URLRequest) async throws -> URLRequest {
        do {
            return try await GatewayPairingService.shared.signedRequest(request)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw GatewayClientError.transport
        }
    }

    private func executeSelfHostedAttempt(_ signed: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let activeSession = sessionForRequest(signed)
        let startedAt = Date()
        let (data, response) = try await activeSession.data(for: signed)
        guard let httpResponse = response as? HTTPURLResponse else {
            throw GatewayClientError.invalidResponse
        }
        if let url = signed.url, let profileID = configuration.localIdentity {
            let elapsedMs = max(1, Int64(Date().timeIntervalSince(startedAt) * 1000))
            let totalBytes = Int64((signed.httpBody?.count ?? 0) + data.count)
            Task {
                let kind = await MainActor.run { GatewayPairingService.shared.routeKind(for: url, profileID: profileID) }
                let p2pPath: XopcLinkPathKind? = if kind == "p2p" {
                    await GatewayPairingService.shared.peerPathSnapshot(for: profileID)?.selectedKind
                } else {
                    nil
                }
                await XopcNetBridge.shared.recordTraffic(routeKind: kind, p2pPath: p2pPath, bytes: totalBytes)
                if (200 ..< 500).contains(httpResponse.statusCode) {
                    let routeID = await MainActor.run {
                        GatewayPairingService.shared.logicalRouteID(for: url, profileID: profileID)
                    }
                    await XopcNetBridge.shared.recordRouteOutcome(routeID: routeID, rttMs: elapsedMs, failed: false)
                }
            }
        }
        return (data, httpResponse)
    }

    private func shouldRetrySelfHostedResponse(
        _ httpResponse: HTTPURLResponse,
        data: Data,
        retryTransient: Bool,
        retryDelays: [Double],
        state: inout SelfHostedRequestState
    ) async throws -> Bool {
        if httpResponse.statusCode == 401,
           !isNonGatewayAuth401(data: data),
           !state.refreshedAuth,
           await refreshSelfHostedConnection(recovering: false, requireMultipleRoutes: false, state: &state)
        {
            state.refreshedAuth = true
            return true
        }
        guard retryTransient, Self.isTransientHTTPStatus(httpResponse.statusCode) else {
            return false
        }
        return try await waitAndRefreshForTransientRetry(retryDelays: retryDelays, state: &state)
    }

    private func shouldRetrySelfHostedError(
        _ error: Error,
        retryTransient: Bool,
        retryDelays: [Double],
        state: inout SelfHostedRequestState
    ) async throws -> Bool {
        if !state.healedLoopback,
           let requestURL = state.request.url,
           XopcLinkLoopback.isLoopbackConnectionError(error, for: requestURL)
        {
            state.healedLoopback = true
            await GatewayPairingService.shared.invalidatePeerProxy(for: requestURL)
            if await refreshSelfHostedConnection(recovering: true, requireMultipleRoutes: false, state: &state) {
                return true
            }
        }
        guard retryTransient, Self.isTransientTransportError(error) else {
            return false
        }
        return try await waitAndRefreshForTransientRetry(retryDelays: retryDelays, state: &state)
    }

    private func waitAndRefreshForTransientRetry(
        retryDelays: [Double],
        state: inout SelfHostedRequestState
    ) async throws -> Bool {
        guard state.transientAttempt < retryDelays.count else {
            return false
        }
        let delay = retryDelays[state.transientAttempt]
        state.transientAttempt += 1
        if delay > 0 {
            try await Task.sleep(for: .seconds(delay))
        }
        _ = await refreshSelfHostedConnection(recovering: true, requireMultipleRoutes: true, state: &state)
        return true
    }

    private func refreshSelfHostedConnection(
        recovering: Bool,
        requireMultipleRoutes: Bool,
        state: inout SelfHostedRequestState
    ) async -> Bool {
        guard let profileID = configuration.localIdentity else {
            return false
        }
        if requireMultipleRoutes, await GatewayPairingService.shared.routes(profileID: profileID).count < 2 {
            return false
        }
        guard let refreshed = try? await GatewayPairingService.shared.refresh(profileID: profileID, recovering: recovering) else {
            return false
        }
        state.request = Self.rebindRequest(state.request, from: state.baseURL, to: refreshed)
        state.baseURL = refreshed.baseURL
        return true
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
}

private struct SelfHostedRequestState {
    var baseURL: URL
    var request: URLRequest
    var refreshedAuth = false
    var healedLoopback = false
    var transientAttempt = 0
}
