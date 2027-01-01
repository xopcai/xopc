// swiftlint:disable file_length
import CryptoKit
import Foundation
import UIKit

extension DeviceEndpointHost {
    private func loadBootstrap(using activeClient: GatewayClient) async throws -> Bootstrap {
        if let cachedBootstrap {
            return cachedBootstrap
        }
        let response: GatewayEnvelope<DeviceCompatibility> = try await activeClient.request(path: "/api/endpoint-tools/compatibility")
        let compatibility = response.payload ?? DeviceCompatibility(
            deviceId: nil, clarificationVersions: nil, deviceLocationTasksV1: nil,
            mobileDeviceDataToolsV1: nil, mobileExtendedDeviceDataToolsV1: nil, deviceStateToolsV1: nil
        )
        let multiQuestion = await activeClient.supportsMultiQuestion(compatibility.clarificationVersions)
        let key = try Self.signingKey()
        let fallback = "ios-" + SHA256.hash(data: key.publicKey.derRepresentation).prefix(16).map { String(format: "%02x", $0) }.joined()
        let principalId = compatibility.deviceId ?? fallback
        try Task.checkCancellation()
        try await registerPrincipal(principalId, key: key, using: activeClient)
        try Task.checkCancellation()
        let bootstrap = Bootstrap(compatibility: compatibility, multiQuestion: multiQuestion, principalId: principalId, key: key)
        cachedBootstrap = bootstrap
        return bootstrap
    }

    private func resolveRealtimeClientForAttempt() async -> GatewayClient {
        let baseClient = client
        guard let profileID = baseClient.configuration.localIdentity, let winningURL = await GatewayPairingService.shared.resolveFastestRealtimeOrigin(
            profileID: profileID,
            currentToken: baseClient.configuration.token,
            currentBaseURL: baseClient.configuration.baseURL
        ), winningURL != baseClient.configuration.baseURL else {
            return baseClient
        }
        var updatedConfig = baseClient.configuration
        updatedConfig.baseURL = winningURL
        let winningClient = GatewayClient(configuration: updatedConfig, session: baseClient.session)
        updateClient(winningClient)
        return winningClient
    }

    private struct PreparedSocketConnection {
        let ticket: String
        let request: URLRequest
        let endpoint: [String: Any]
    }

    func connect(generation: Int? = nil) async throws -> DeviceEndpointOrigin {
        updateStage(.preparing, generation: generation)
        let activeClient = await resolveRealtimeClientForAttempt()
        try Task.checkCancellation()
        let bootstrap = try await loadBootstrap(using: activeClient)
        try Task.checkCancellation()
        let endpointId = "ios:\(bootstrap.principalId):\(instance)"
        let prepared = try await prepareConnection(bootstrap: bootstrap, endpointId: endpointId, using: activeClient)
        try Task.checkCancellation()
        updateStage(.opening, generation: generation)
        let socket = activeClient.session.webSocketTask(with: prepared.request)
        socket.maximumMessageSize = 2 * 1024 * 1024
        liveSocketIsP2p = XopcLinkLoopback.guardToken(for: activeClient.configuration.baseURL) != nil
        setSocket(socket); socket.resume()
        lastCloseCode = nil; lastErrorCode = nil
        do {
            let ready = try await performHelloHandshake(
                socket: socket, ticket: prepared.ticket, endpointId: endpointId, endpoint: prepared.endpoint
            )
            updateStage(.synchronizing, generation: generation)
            return try await finalizeConnectedSocket(socket: socket, ready: ready, bootstrap: bootstrap, endpointId: endpointId)
        } catch {
            if self.socket === socket {
                let code = socket.closeCode.rawValue
                if code > 0 {
                    lastCloseCode = code
                }
                teardownSocketResources(failSubscriptions: false, error: error)
            }
            throw error
        }
    }

    private func updateStage(_ stage: ConnectingStage, generation: Int?) {
        guard let generation else { return }
        connectionState.supervisor.updateConnectingStage(stage, generation: generation)
        publishConnectionState()
    }

    private func prepareConnection(
        bootstrap: Bootstrap,
        endpointId: String,
        using activeClient: GatewayClient
    ) async throws -> PreparedSocketConnection {
        // Bind ticket issuance and WebSocket upgrade to the same immutable winning route client.
        let ticketEnvelope: GatewayEnvelope<RealtimeTicket> = try await activeClient.request(
            path: "/api/realtime/tickets",
            method: "POST",
            body: activeClient.encoder.encode(RealtimeTicketCommand(clientId: endpointId, protocolVersion: 2)),
            timeout: 10
        )
        guard let ticket = ticketEnvelope.payload else {
            throw GatewayClientError.server(ticketEnvelope.error?.message ?? "无法建立实时连接")
        }
        guard ticket.realtime.minVersion <= 2, ticket.realtime.maxVersion >= 2,
              ticket.realtime.capabilities.contains("endpoint.tools.v3")
        else {
            cachedBootstrap = nil
            throw ConnectionBlockedError(reason: .unsupported, detail: "GATEWAY_UPDATE_REQUIRED")
        }
        let tools = try JSONSerialization.jsonObject(with: Data(bootstrap.compatibility.catalogJson.utf8))
        let isForeground = await MainActor.run { UIApplication.shared.applicationState == .active }
        var endpoint: [String: Any] = [
            "principalId": bootstrap.principalId, "endpointId": endpointId,
            "connectionInstanceId": UUID().uuidString.lowercased(),
            "displayName": "xopc iOS", "kind": "mobile", "platform": XopcClientMetadata.platform, "appVersion": XopcClientMetadata.version,
            "availability": isForeground ? "foreground" : "background",
            "nonce": UUID().uuidString.lowercased(), "signedAt": Self.now(), "tools": tools
        ]
        endpoint["signature"] = try bootstrap.key.signature(for: Self.json(endpoint)).rawRepresentation.base64URL()
        let url = try activeClient.configuration.realtimeWebSocketURL()
        var socketRequest = URLRequest(url: url)
        XopcClientMetadata.apply(to: &socketRequest)
        let request: URLRequest
        if activeClient.configuration.isCloud {
            socketRequest.httpShouldHandleCookies = false
            if !activeClient.configuration.token.isEmpty {
                socketRequest.setValue("Bearer \(activeClient.configuration.token)", forHTTPHeaderField: "Authorization")
            }
            request = socketRequest
        } else {
            request = try await GatewayPairingService.shared.signedSocketRequest(
                socketRequest, ticket: ticket.ticket
            )
        }
        return PreparedSocketConnection(ticket: ticket.ticket, request: request, endpoint: endpoint)
    }

    private func finalizeConnectedSocket(
        socket: URLSessionWebSocketTask,
        ready: [String: Any],
        bootstrap: Bootstrap,
        endpointId: String
    ) async throws -> DeviceEndpointOrigin {
        configureHeartbeat(ready)
        guard self.socket === socket else { throw GatewayClientError.invalidResponse }
        let claim = DeviceEndpointOrigin(
            endpointId: endpointId,
            token: (ready["endpoint"] as? [String: Any])?["turnToken"] as? String ?? "",
            supportsMultiQuestion: bootstrap.multiQuestion
        )
        let catalogRequired = (ready["catalogRequired"] as? Bool) ?? true
        if catalogRequired,
           let catalog = try JSONSerialization.jsonObject(with: Data(DeviceToolCatalog.appProviderJson.utf8)) as? [String: Any]
        {
            try await send("provider.catalog.replace", catalog)
        }
        guard self.socket === socket else { throw GatewayClientError.transport }
        setClaim(claim)
        setPairedDeviceID(bootstrap.compatibility.deviceId)
        markInboundFrameReceived(kind: nil)
        lastPingSentAt = Date()
        startLoops(socket)
        if liveSocketIsP2p {
            await XopcNetBridge.shared.recordP2pPromoted()
        }
        let active = await MainActor.run { UIApplication.shared.applicationState == .active }
        guard self.socket === socket else { throw GatewayClientError.transport }
        if active {
            try await sendPing(foreground: true)
        }
        return claim
    }

    // swiftlint:disable cyclomatic_complexity function_body_length
    /// True Make-Before-Break handoff: opens a standby WebSocket on the promoted P2P route,
    /// completes `realtime.hello` -> `realtime.ready` with current topic cursors and catalog hash,
    /// and atomically swaps sockets without emitting `connecting` or dropping subscriptions.
    func performMakeBeforeBreakHandoff(to nextClient: GatewayClient) async -> Bool {
        // swiftlint:enable cyclomatic_complexity function_body_length
        guard !retired, let previousSocket = socket, claim != nil else { return false }
        var standbySocket: URLSessionWebSocketTask?
        do {
            let bootstrap = try await loadBootstrap(using: nextClient)
            try Task.checkCancellation()
            guard !retired, socket === previousSocket, isIdleForRouteMigration else {
                if !retired, !isIdleForRouteMigration {
                    pendingRouteMigrationClient = nextClient
                }
                return false
            }
            let endpointId = "ios:\(bootstrap.principalId):\(instance)"
            let prepared = try await prepareConnection(bootstrap: bootstrap, endpointId: endpointId, using: nextClient)
            try Task.checkCancellation()
            guard !retired, socket === previousSocket, isIdleForRouteMigration else {
                if !retired, !isIdleForRouteMigration {
                    pendingRouteMigrationClient = nextClient
                }
                return false
            }
            let candidate = nextClient.session.webSocketTask(with: prepared.request)
            candidate.maximumMessageSize = 2 * 1024 * 1024
            standbySocket = candidate
            candidate.resume()

            // Mark previousSocket as undergoing handoff before sending hello so a 4001 close
            // frame arriving before standby ready does not flash the UI into reconnecting.
            handoffInFlightFromSocket = previousSocket
            let helloSubscriptions = runSubscriptions.helloSubscriptions()
            let helloTopics = Set(helloSubscriptions.compactMap { $0["topic"] as? String })
            let ready = try await performHelloHandshake(
                socket: candidate,
                ticket: prepared.ticket,
                endpointId: endpointId,
                endpoint: prepared.endpoint,
                subscriptions: helloSubscriptions,
                timeoutSeconds: 8,
                recordErrorCode: false
            )
            guard !retired, socket === previousSocket else {
                handoffInFlightFromSocket = nil
                candidate.cancel(with: .normalClosure, reason: nil)
                return false
            }

            let nextClaim = DeviceEndpointOrigin(
                endpointId: endpointId,
                token: (ready["endpoint"] as? [String: Any])?["turnToken"] as? String ?? "",
                supportsMultiQuestion: bootstrap.multiQuestion
            )
            let catalogRequired = (ready["catalogRequired"] as? Bool) ?? true
            if catalogRequired,
               let catalog = try JSONSerialization.jsonObject(with: Data(DeviceToolCatalog.appProviderJson.utf8)) as? [String: Any]
            {
                try await send("provider.catalog.replace", catalog, on: candidate)
            }

            // Subscribe any topics added during the standby handshake window so zero subscriptions are missed.
            let deltaSubscriptions = runSubscriptions.helloSubscriptions().filter { sub in
                guard let topic = sub["topic"] as? String else { return false }
                return !helloTopics.contains(topic)
            }
            if !deltaSubscriptions.isEmpty {
                try await send("realtime.subscribe", ["subscriptions": deltaSubscriptions], on: candidate)
            }

            // Atomic swap: supersede the old socket silently without failing subscriptions or leaving .connected.
            supersededSockets.insert(ObjectIdentifier(previousSocket))
            handoffInFlightFromSocket = nil
            reader?.cancel(); reader = nil
            heartbeat?.cancel(); heartbeat = nil
            heartbeatWrite?.cancel(); heartbeatWrite = nil
            probeTask?.cancel(); probeTask = nil; activeProbeToken = nil
            failPongWaiters(with: CancellationError())

            updateClient(nextClient)
            cachedBootstrap = bootstrap
            liveSocketIsP2p = true
            resetEnvironmentTracking()
            configureHeartbeat(ready)
            setSocket(candidate)
            setClaim(nextClaim)
            setPairedDeviceID(bootstrap.compatibility.deviceId)
            setAppProviderAccepted(false)
            appProviderSequence = 0
            lastReportedForeground = nil
            lastProviderReportAt = .distantPast
            markInboundFrameReceived(kind: nil)
            lastPingSentAt = Date()
            startLoops(candidate)

            previousSocket.cancel(with: .normalClosure, reason: nil)
            await XopcNetBridge.shared.recordP2pPromoted()

            let active = await MainActor.run { UIApplication.shared.applicationState == .active }
            if active, socket === candidate {
                try? await sendPing(foreground: true)
            }
            return true
        } catch {
            if handoffInFlightFromSocket === previousSocket {
                handoffInFlightFromSocket = nil
            }
            standbySocket?.cancel(with: .normalClosure, reason: nil)
            return false
        }
    }

    private func performHelloHandshake(
        socket: URLSessionWebSocketTask,
        ticket: String,
        endpointId: String,
        endpoint: [String: Any],
        subscriptions: [[String: Any]]? = nil,
        timeoutSeconds: Int = 10,
        recordErrorCode: Bool = true
    ) async throws -> [String: Any] {
        // The first send also waits for the WebSocket upgrade.
        let timeout = Task {
            try? await Task.sleep(for: .seconds(timeoutSeconds))
            if !Task.isCancelled {
                socket.cancel(with: .goingAway, reason: nil)
            }
        }
        defer { timeout.cancel() }
        let catalogHash = SHA256.hash(data: Data(DeviceToolCatalog.appProviderJson.utf8))
            .map { String(format: "%02x", $0) }.joined()
        try await send("realtime.hello", [
            "ticket": ticket, "clientId": endpointId, "clientKind": XopcClientMetadata.kind,
            "subscriptions": subscriptions ?? runSubscriptions.helloSubscriptions(),
            "endpoint": endpoint,
            "providerCatalogHash": catalogHash,
            "capabilities": [
                "endpoint.tools.v3",
                "mobile.mcp-setup-card.v1",
                "realtime.background-keepalive.v1",
                "endpoint.background-tools.v1",
                "realtime.direct-auth.v1",
                "realtime.chat-commands.v1",
                "realtime.catalog-hash.v1",
                "browser.preview.v1",
                "browser.managed.v1"
            ]
        ], on: socket)
        let ready = try await receive(socket).frame
        if ready["kind"] as? String == "realtime.error", let errPayload = ready["payload"] as? [String: Any] {
            let code = errPayload["code"] as? String
            let msg = errPayload["message"] as? String ?? "实时连接被拒绝"
            if recordErrorCode {
                lastErrorCode = code
            }
            if let reason = ConnectionFailureClassification.classify(error: nil, closeCode: nil, errorCode: code).blockedReason {
                throw ConnectionBlockedError(reason: reason, detail: msg)
            }
            throw GatewayClientError.server(msg)
        }
        guard ready["kind"] as? String == "realtime.ready",
              let payload = ready["payload"] as? [String: Any],
              let endpointMeta = payload["endpoint"] as? [String: Any],
              endpointMeta["endpointId"] as? String == endpointId,
              let token = endpointMeta["turnToken"] as? String,
              token.count >= 32
        else {
            throw GatewayClientError.invalidResponse
        }
        return payload
    }

    private func configureHeartbeat(_ payload: [String: Any]) {
        if let fgMs = payload["heartbeatTimeoutMs"] as? Double, fgMs > 0 {
            foregroundTimeoutSeconds = fgMs / 1000.0
        }
        if let bgMs = payload["backgroundHeartbeatTimeoutMs"] as? Double, bgMs > 0 {
            backgroundTimeoutSeconds = bgMs / 1000.0
        } else {
            backgroundTimeoutSeconds = foregroundTimeoutSeconds
        }
    }

    private func registerPrincipal(_ principalId: String, key: P256.Signing.PrivateKey, using activeClient: GatewayClient) async throws {
        let registration: [String: Any] = [
            "principalId": principalId, "kind": "mobile", "platform": "ios",
            "displayName": "xopc iOS", "publicKey": key.publicKey.derRepresentation.base64URL()
        ]
        let registered: GatewayEnvelope<IgnoredResponse> = try await activeClient.request(
            path: "/api/endpoint-tools/principals", method: "POST", body: Self.json(registration)
        )
        guard registered.isSuccessful else { throw GatewayClientError.server("无法注册设备能力") }
    }

    func startLoops(_ socket: URLSessionWebSocketTask) {
        reader = Task { await readLoop(socket) }
        heartbeat = Task {
            var wasForeground = true
            var resumedAt: Date?
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .seconds(5))
                    try Task.checkCancellation()
                    guard self.socket === socket else { break }
                    let foreground = await MainActor.run { UIApplication.shared.applicationState == .active }
                    guard self.socket === socket, !Task.isCancelled else { break }
                    if foreground && !wasForeground {
                        resumedAt = Date()
                    }
                    wasForeground = foreground
                    let inResumeGrace = foreground && (resumedAt.map {
                        $0 > lastReceivedAt && Date().timeIntervalSince($0) < foregroundTimeoutSeconds
                    } ?? false)
                    let activeTimeout = (foreground && !inResumeGrace)
                        ? foregroundTimeoutSeconds
                        : max(foregroundTimeoutSeconds, backgroundTimeoutSeconds)
                    let waitingForProbe = probeTask != nil
                    if !waitingForProbe, Date().timeIntervalSince(lastReceivedAt) > activeTimeout {
                        teardownLiveSocket(error: GatewayClientError.transport, failedProbe: false, closeCode: nil, errorCode: nil)
                        break
                    }
                    // A stalled socket write must not stop the receive deadline from firing.
                    guard heartbeatWrite == nil else { continue }
                    heartbeatWrite = Task { await writeHeartbeat(socket, foreground: foreground) }
                } catch {
                    break
                }
            }
        }
    }

    private func writeHeartbeat(_ socket: URLSessionWebSocketTask, foreground: Bool) async {
        guard self.socket === socket, !Task.isCancelled else { return }
        defer {
            if self.socket === socket {
                heartbeatWrite = nil
            }
        }
        do {
            let pingInterval: TimeInterval = foreground ? 15 : 25
            if foreground, backgroundedAtMs == nil, probeTask == nil, ProbePlan.shouldVerifyHeartbeat(
                foreground: foreground, now: Date(), lastReceived: lastReceivedAt, lastPing: lastPingSentAt
            ) {
                await probeRoute(socket)
                guard self.socket === socket, backgroundedAtMs == nil else { return }
            } else if Date().timeIntervalSince(lastPingSentAt) >= pingInterval {
                lastPingSentAt = Date()
                try await sendPing(foreground: foreground)
            }
            try await publishAppProviderState(socket, force: false, foregroundOverride: foreground)
        } catch {
            if self.socket === socket, !Task.isCancelled {
                teardownLiveSocket(error: error, failedProbe: false, closeCode: nil, errorCode: nil)
            }
        }
    }

    func publishAppProviderState(_ socket: URLSessionWebSocketTask, force: Bool = false, foregroundOverride: Bool? = nil) async throws {
        guard appProviderAccepted else { return }
        let foreground: Bool = if let foregroundOverride {
            foregroundOverride
        } else {
            await MainActor.run { UIApplication.shared.applicationState == .active }
        }
        let now = Date()
        if !force, foreground == lastReportedForeground, now.timeIntervalSince(lastProviderReportAt) < 15 {
            return
        }
        guard self.socket === socket, appProviderAccepted else { return }
        lastReportedForeground = foreground
        lastProviderReportAt = now
        guard self.socket === socket, appProviderAccepted else { return }
        appProviderSequence += 1
        try await send("provider.state.changed", [
            "localId": DeviceToolCatalog.appProviderId, "catalogRevision": 1,
            "sequence": appProviderSequence, "validForMs": 30000,
            "reason": foreground ? "ready" : "needs_foreground"
        ])
    }

    // swiftlint:disable:next cyclomatic_complexity function_body_length
    private func readLoop(_ socket: URLSessionWebSocketTask) async {
        var loopError: Error?
        var terminalErrorCode: String?
        do {
            while !Task.isCancelled {
                let (frame, data) = try await receive(socket)
                guard self.socket === socket else { return }
                markInboundFrameReceived(kind: frame["kind"] as? String)
                if frame["kind"] as? String == "realtime.pong" {
                    let rttMs = Int64(max(0, Date().timeIntervalSince(lastPingSentAt) * 1000))
                    if rttMs <= 10000 {
                        let profileID = client.configuration.localIdentity
                        let fallbackRouteID = client.configuration.baseURL.absoluteString
                        let socketOnP2p = liveSocketIsP2p
                        Task {
                            let routeID: String = if socketOnP2p, let profileID,
                                                     let peerRoute = await GatewayPairingService.shared.p2pLink(profileID: profileID)?.routeURL.absoluteString
                            {
                                peerRoute
                            } else if !socketOnP2p, XopcLinkLoopback.guardToken(for: URL(string: fallbackRouteID) ?? URL(fileURLWithPath: "/")) == nil {
                                fallbackRouteID
                            } else if let profileID,
                                      let logical = await GatewayPairingService.shared.activeLogicalRouteID(profileID: profileID),
                                      socketOnP2p == logical.hasPrefix("xopc-p2p://")
                            {
                                logical
                            } else {
                                fallbackRouteID
                            }
                            await XopcNetBridge.shared.recordRouteOutcome(routeID: routeID, rttMs: rttMs, failed: false)
                        }
                    }
                    acknowledgeEnvironment((frame["payload"] as? [String: Any])?["environmentSequence"] as? Int)
                }
                dispatchBrowserLiveFrame(frame, data: data)
                if let topic = try runSubscriptions.receive(frame, data: data) {
                    try await send("realtime.unsubscribe", ["topics": [topic]])
                }
                publishSubscriptionState()
                let handleResult = try await handleFrame(frame, socket: socket)
                if !handleResult.keepRunning {
                    terminalErrorCode = handleResult.errorCode
                    break
                }
            }
        } catch {
            loopError = error
        }
        let socketID = ObjectIdentifier(socket)
        if supersededSockets.remove(socketID) != nil {
            return
        }
        // If Gateway sent 4001 to this superseded socket slightly before the standby P2P socket
        // finished realtime.ready, wait for the in-flight handoff to settle before deciding.
        if handoffInFlightFromSocket === socket, let handoffTask = standbyHandoffTask {
            _ = await handoffTask.value
            if supersededSockets.remove(socketID) != nil || self.socket !== socket {
                return
            }
        }
        if self.socket === socket {
            let code = socket.closeCode.rawValue
            teardownLiveSocket(error: loopError, failedProbe: false, closeCode: code > 0 ? code : nil, errorCode: terminalErrorCode)
        }
    }
}
