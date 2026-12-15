import CryptoKit
import Foundation
import UIKit

extension DeviceEndpointHost {
    private func loadBootstrap() async throws -> Bootstrap {
        if let cachedBootstrap {
            return cachedBootstrap
        }
        let response: GatewayEnvelope<DeviceCompatibility> = try await client.request(path: "/api/endpoint-tools/compatibility")
        let compatibility = response.payload ?? DeviceCompatibility(
            deviceId: nil, turnDeviceContextV1: nil, clarificationVersions: nil, deviceLocationTasksV1: nil,
            mobileDeviceDataToolsV1: nil, mobileExtendedDeviceDataToolsV1: nil, deviceStateToolsV1: nil, endpointEnvironmentV1: nil
        )
        let multiQuestion = await client.supportsMultiQuestion(compatibility.clarificationVersions)
        let key = try Self.signingKey()
        let fallback = "ios-" + SHA256.hash(data: key.publicKey.derRepresentation).prefix(16).map { String(format: "%02x", $0) }.joined()
        let principalId = compatibility.deviceId ?? fallback
        try Task.checkCancellation()
        try await registerPrincipal(principalId, key: key)
        try Task.checkCancellation()
        let bootstrap = Bootstrap(compatibility: compatibility, multiQuestion: multiQuestion, principalId: principalId, key: key)
        cachedBootstrap = bootstrap
        return bootstrap
    }

    private struct PreparedSocketConnection {
        let ticket: String
        let request: URLRequest
        let endpoint: [String: Any]
    }

    func connect(generation: Int? = nil) async throws -> DeviceEndpointOrigin {
        updateStage(.preparing, generation: generation)
        let bootstrap = try await loadBootstrap()
        try Task.checkCancellation()
        let endpointId = "ios:\(bootstrap.principalId):\(instance)"
        let prepared = try await prepareConnection(bootstrap: bootstrap, endpointId: endpointId)
        try Task.checkCancellation()
        updateStage(.opening, generation: generation)
        let socket = client.session.webSocketTask(with: prepared.request)
        socket.maximumMessageSize = 2 * 1024 * 1024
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
        endpointId: String
    ) async throws -> PreparedSocketConnection {
        // A route update can replace the host client while the ticket request is suspended.
        let client = client
        let ticketEnvelope: GatewayEnvelope<RealtimeTicket> = try await client.request(
            path: "/api/realtime/tickets",
            method: "POST",
            body: client.encoder.encode(RealtimeTicketCommand(clientId: endpointId, clientKind: "mobile", protocolVersion: 2)),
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
        let isForeground = await MainActor.run { UIApplication.shared.applicationState != .background }
        var endpoint: [String: Any] = [
            "principalId": bootstrap.principalId, "endpointId": endpointId,
            "connectionInstanceId": UUID().uuidString.lowercased(),
            "displayName": "xopc iOS", "kind": "mobile", "platform": "ios", "appVersion": "1",
            "availability": isForeground ? "foreground" : "background",
            "nonce": UUID().uuidString.lowercased(), "signedAt": Self.now(), "tools": tools
        ]
        endpoint["signature"] = try bootstrap.key.signature(for: Self.json(endpoint)).rawRepresentation.base64URL()
        let url = try client.configuration.realtimeWebSocketURL()
        let request = try await GatewayPairingService.shared.signedSocketRequest(
            URLRequest(url: url), ticket: ticket.ticket
        )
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
            supportsDeviceContext: bootstrap.compatibility.turnDeviceContextV1 == true,
            supportsMultiQuestion: bootstrap.multiQuestion
        )
        if let catalog = try JSONSerialization.jsonObject(with: Data(DeviceToolCatalog.appProviderJson.utf8)) as? [String: Any] {
            try await send("provider.catalog.replace", catalog)
        }
        guard self.socket === socket else { throw GatewayClientError.transport }
        computerTakeoverEnabled = (ready["negotiatedCapabilities"] as? [String])?.contains("computer.takeover.v1") == true
            && socket.originalRequest?.url.map(RouteKind.isP2pLink(url:)) == true
        setClaim(claim)
        setPairedDeviceID(bootstrap.compatibility.deviceId)
        markInboundFrameReceived(kind: nil)
        lastPingSentAt = Date()
        startLoops(socket)
        if bootstrap.compatibility.endpointEnvironmentV1 == true {
            environmentTask = Task { await publishEnvironment(claim) }
        }
        return claim
    }

    private func performHelloHandshake(
        socket: URLSessionWebSocketTask,
        ticket: String,
        endpointId: String,
        endpoint: [String: Any]
    ) async throws -> [String: Any] {
        // The first send also waits for the WebSocket upgrade.
        let timeout = Task {
            try? await Task.sleep(for: .seconds(10))
            if !Task.isCancelled {
                socket.cancel(with: .goingAway, reason: nil)
            }
        }
        defer { timeout.cancel() }
        try await send("realtime.hello", [
            "ticket": ticket, "clientId": endpointId, "clientKind": "mobile", "subscriptions": [],
            "endpoint": endpoint,
            "capabilities": [
                "endpoint.tools.v3",
                "mobile.mcp-setup-card.v1",
                "realtime.background-keepalive.v1",
                "endpoint.background-tools.v1",
                "browser.preview.v1",
                "browser.managed.v1",
                "computer.takeover.v1"
            ]
        ])
        let ready = try await receive(socket).frame
        if ready["kind"] as? String == "realtime.error", let errPayload = ready["payload"] as? [String: Any] {
            let code = errPayload["code"] as? String
            let msg = errPayload["message"] as? String ?? "实时连接被拒绝"
            lastErrorCode = code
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

    private func registerPrincipal(_ principalId: String, key: P256.Signing.PrivateKey) async throws {
        let registration: [String: Any] = [
            "principalId": principalId, "kind": "mobile", "platform": "ios",
            "displayName": "xopc iOS", "publicKey": key.publicKey.derRepresentation.base64URL()
        ]
        let registered: GatewayEnvelope<IgnoredResponse> = try await client.request(
            path: "/api/endpoint-tools/principals", method: "POST", body: Self.json(registration)
        )
        guard registered.isSuccessful else { throw GatewayClientError.server("无法注册设备能力") }
    }

    func startLoops(_ socket: URLSessionWebSocketTask) {
        reader = Task { await readLoop(socket) }
        heartbeat = Task {
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .seconds(5))
                    try Task.checkCancellation()
                    guard self.socket === socket else { break }
                    let foreground = await MainActor.run { UIApplication.shared.applicationState != .background }
                    guard self.socket === socket, !Task.isCancelled else { break }
                    let activeTimeout = foreground ? foregroundTimeoutSeconds : backgroundTimeoutSeconds
                    let waitingForProbe = probeTask != nil && Date().timeIntervalSince(lastPingSentAt) < 5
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
                try await send("realtime.ping", ["availability": foreground ? "foreground" : "background"])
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
            await MainActor.run { UIApplication.shared.applicationState != .background }
        }
        let now = Date()
        if !force, foreground == lastReportedForeground, now.timeIntervalSince(lastProviderReportAt) < 15 {
            return
        }
        guard self.socket === socket, appProviderAccepted else { return }
        lastReportedForeground = foreground
        lastProviderReportAt = now
        try await send("endpoint.availability_changed", ["availability": foreground ? "foreground" : "background"])
        guard self.socket === socket, appProviderAccepted else { return }
        appProviderSequence += 1
        try await send("provider.state.changed", [
            "localId": DeviceToolCatalog.appProviderId, "catalogRevision": 1,
            "sequence": appProviderSequence, "validForMs": 30000,
            "reason": foreground ? "ready" : "needs_foreground"
        ])
    }

    private struct EnvironmentAck: Decodable {
        let connectionEpoch: String?
        let revision: Int
    }

    private func environmentRequest(_ path: String, body: Data? = nil) async throws -> EnvironmentAck {
        let response: GatewayEnvelope<EnvironmentAck> = try await client.request(
            path: path, method: body == nil ? "GET" : "POST", body: body
        )
        try Task.checkCancellation()
        guard response.isSuccessful, let payload = response.payload else { throw GatewayClientError.invalidResponse }
        return payload
    }

    func publishEnvironment(_ origin: DeviceEndpointOrigin) async {
        let root = "/api/user-context/environment"
        var epoch: String?
        var sequence = 0
        var heartbeatSequence = 0
        var nextReport: Int64 = 0
        while !Task.isCancelled, claim?.token == origin.token {
            do {
                if epoch == nil {
                    guard let endpoint = origin.endpointId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) else { return }
                    epoch = try await environmentRequest(root + "/endpoints/" + endpoint).connectionEpoch
                }
                guard let epoch else { return }
                let foreground = await MainActor.run { UIApplication.shared.applicationState == .active }
                heartbeatSequence += 1
                let source: [String: Any] = ["type": "endpoint", "endpointId": origin.endpointId, "token": origin.token]
                _ = try await environmentRequest(root + "/heartbeats", body: Self.json([
                    "origin": source,
                    "heartbeat": ["connectionEpoch": epoch, "sequence": heartbeatSequence, "availability": foreground ? "foreground" : "background"]
                ]))
                let now = Self.now()
                if foreground, now >= nextReport {
                    sequence += 1
                    _ = try await environmentRequest(root + "/reports", body: Self.json([
                        "origin": source,
                        "report": [
                            "version": 1, "reportId": UUID().uuidString, "connectionEpoch": epoch, "sequence": sequence,
                            "baseRevision": NSNull(), "mode": "full", "capturedAt": now,
                            "values": [
                                "environment.timezone": TimeZone.current.identifier,
                                "environment.locale": Locale.current.identifier.replacingOccurrences(of: "_", with: "-")
                            ]
                        ]
                    ]))
                    nextReport = now + 60000
                }
            } catch {
                if Task.isCancelled {
                    return
                }
                epoch = nil; nextReport = 0
            }
            do { try await Task.sleep(for: .seconds(15)) } catch { return }
        }
    }

    private func readLoop(_ socket: URLSessionWebSocketTask) async {
        var loopError: Error?
        var terminalErrorCode: String?
        do {
            while !Task.isCancelled {
                let (frame, data) = try await receive(socket)
                guard self.socket === socket else { return }
                markInboundFrameReceived(kind: frame["kind"] as? String)
                dispatchBrowserLiveFrame(frame, data: data)
                if frame["kind"] as? String == "computer.takeover", computerTakeoverEnabled {
                    for observer in computerTakeoverObservers.values {
                        observer.yield(.frame(data))
                    }
                }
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
        if self.socket === socket {
            let code = socket.closeCode.rawValue
            teardownLiveSocket(error: loopError, failedProbe: false, closeCode: code > 0 ? code : nil, errorCode: terminalErrorCode)
        }
    }
}
