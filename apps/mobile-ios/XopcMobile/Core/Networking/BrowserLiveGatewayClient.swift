import CoreGraphics
import Foundation

enum BrowserManagedFrameResponse: Equatable, Sendable {
    case frame(data: Data, seq: Int, width: Int?, height: Int?)
    case empty
    case privacyPaused
    case unavailable
}

// MARK: - REST Request / Response Bodies

private struct ManagedControlBody: Encodable {
    let clientId: String
    let epoch: Int?
    let browserSessionId: String?
    let assistanceId: String?
    var runId: String?
}

private struct ManagedEpochBody: Encodable {
    let clientId: String
    let epoch: Int
}

private struct ManagedOptionalEpochBody: Encodable {
    let clientId: String
    let epoch: Int?
}

private struct ManagedViewportBody: Encodable {
    let clientId: String
    let preset: BrowserViewportPreset
    let epoch: Int?
}

private struct ManagedInputBody: Encodable {
    let clientId: String
    let epoch: Int
    let seq: Int
    let event: BrowserInteractiveEvent
}

private struct ManagedStatusEnvelope: Decodable {
    let ok: Bool?
    let payload: BrowserPreviewStatus?
    let error: GatewayErrorPayload?
}

private struct ManagedStopEnvelope: Decodable {
    let ok: Bool?
    let error: GatewayErrorPayload?
}

// MARK: - GatewayClient REST & Realtime Methods

extension GatewayClient {
    func fetchBrowserPreviewStatus(
        conversationID: String,
        clientID: String
    ) async throws -> BrowserPreviewStatus {
        let segment = try pathSegment(conversationID)
        return try await request(
            path: "/api/browser/preview/\(segment)",
            queryItems: [URLQueryItem(name: "clientId", value: clientID)],
            timeout: 10
        )
    }

    func takeoverManagedBrowser(
        conversationID: String,
        clientID: String,
        target: BrowserPreviewStatus?
    ) async throws -> BrowserPreviewStatus {
        let segment = try pathSegment(conversationID)
        let body = try encoder.encode(ManagedControlBody(
            clientId: clientID, epoch: nil, browserSessionId: target?.browserSessionId, assistanceId: target?.assistanceId
        ))
        let envelope: ManagedStatusEnvelope = try await request(
            path: "/api/browser/managed/\(segment)/takeover",
            method: "POST",
            body: body,
            timeout: 15
        )
        guard envelope.ok == true, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法接管浏览器")
        }
        return payload
    }

    func heartbeatManagedBrowser(
        conversationID: String,
        clientID: String,
        epoch: Int
    ) async throws -> BrowserPreviewStatus {
        let segment = try pathSegment(conversationID)
        let body = try encoder.encode(ManagedEpochBody(clientId: clientID, epoch: epoch))
        let envelope: ManagedStatusEnvelope = try await request(
            path: "/api/browser/managed/\(segment)/heartbeat",
            method: "POST",
            body: body,
            timeout: 8
        )
        guard envelope.ok == true, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "浏览器控制权心跳失败")
        }
        return payload
    }

    @discardableResult
    func releaseManagedBrowser(
        conversationID: String,
        clientID: String,
        epoch: Int?
    ) async throws -> BrowserPreviewStatus? {
        let segment = try pathSegment(conversationID)
        let body = try encoder.encode(ManagedOptionalEpochBody(clientId: clientID, epoch: epoch))
        let envelope: ManagedStatusEnvelope = try await request(
            path: "/api/browser/managed/\(segment)/release",
            method: "POST",
            body: body,
            timeout: 8
        )
        guard envelope.ok == true else {
            throw GatewayClientError.server(envelope.error?.message ?? "释放浏览器控制权失败")
        }
        return envelope.payload
    }

    func handbackManagedBrowser(
        conversationID: String,
        clientID: String,
        epoch: Int?,
        target: BrowserPreviewStatus?
    ) async throws -> BrowserPreviewStatus {
        let segment = try pathSegment(conversationID)
        let body = try encoder.encode(ManagedControlBody(
            clientId: clientID, epoch: epoch, browserSessionId: target?.browserSessionId, assistanceId: target?.assistanceId
        ))
        let envelope: ManagedStatusEnvelope = try await request(
            path: "/api/browser/managed/\(segment)/handback",
            method: "POST",
            body: body,
            timeout: 12
        )
        guard envelope.ok == true, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "交还浏览器控制权失败")
        }
        return payload
    }

    func setManagedBrowserViewport(
        conversationID: String,
        clientID: String,
        preset: BrowserViewportPreset,
        epoch: Int?
    ) async throws -> BrowserPreviewStatus {
        let segment = try pathSegment(conversationID)
        let body = try encoder.encode(ManagedViewportBody(clientId: clientID, preset: preset, epoch: epoch))
        let envelope: ManagedStatusEnvelope = try await request(
            path: "/api/browser/managed/\(segment)/viewport",
            method: "POST",
            body: body,
            timeout: 12
        )
        guard envelope.ok == true, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "切换浏览器视口失败")
        }
        return payload
    }

    func stopManagedBrowserTask(
        conversationID: String,
        clientID: String,
        target: BrowserPreviewStatus
    ) async throws {
        let segment = try pathSegment(conversationID)
        let body = try encoder.encode(ManagedControlBody(
            clientId: clientID, epoch: nil, browserSessionId: target.browserSessionId,
            assistanceId: target.assistanceId, runId: target.runId
        ))
        let envelope: ManagedStopEnvelope = try await request(
            path: "/api/browser/managed/\(segment)/stop",
            method: "POST",
            body: body,
            timeout: 12
        )
        guard envelope.ok == true else {
            throw GatewayClientError.server(envelope.error?.message ?? "终止浏览器任务失败")
        }
    }

    func sendManagedBrowserInput(
        conversationID: String,
        clientID: String,
        epoch: Int,
        seq: Int,
        event: BrowserInteractiveEvent
    ) async throws {
        let segment = try pathSegment(conversationID)
        let body = try encoder.encode(ManagedInputBody(clientId: clientID, epoch: epoch, seq: seq, event: event))
        let url = try makeURL(path: "/api/browser/managed/\(segment)/input", queryItems: [])
        var request = URLRequest(url: url)
        request.timeoutInterval = 8
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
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
            let errBody = (try? decoder.decode(GatewayEnvelope<IgnoredResponse>.self, from: data))?.error
                ?? (try? decoder.decode(GatewayErrorPayload.self, from: data))
            throw GatewayClientError.http(statusCode: httpResponse.statusCode, message: errBody?.message)
        }
    }

    func fetchManagedBrowserFrame(
        conversationID: String,
        after: Int,
        clientID: String,
        thumbnail: Bool = false
    ) async throws -> BrowserManagedFrameResponse {
        let segment = try pathSegment(conversationID)
        var queryItems = [
            URLQueryItem(name: "after", value: String(max(0, after))),
            URLQueryItem(name: "clientId", value: clientID)
        ]
        if thumbnail {
            queryItems.append(URLQueryItem(name: "thumbnail", value: "1"))
        }
        let url = try makeURL(
            path: "/api/browser/managed/\(segment)/frame",
            queryItems: queryItems
        )
        var request = URLRequest(url: url)
        request.timeoutInterval = 8
        request.setValue("image/jpeg", forHTTPHeaderField: "Accept")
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
        switch httpResponse.statusCode {
        case 200:
            let seq = Int(httpResponse.value(forHTTPHeaderField: "X-Xopc-Preview-Frame") ?? "") ?? (after + 1)
            let width = Int(httpResponse.value(forHTTPHeaderField: "X-Xopc-Viewport-Width") ?? "")
            let height = Int(httpResponse.value(forHTTPHeaderField: "X-Xopc-Viewport-Height") ?? "")
            return .frame(data: data, seq: seq, width: width, height: height)
        case 204:
            return .empty
        case 423:
            return .privacyPaused
        case 404:
            return .unavailable
        default:
            throw GatewayClientError.http(statusCode: httpResponse.statusCode, message: nil)
        }
    }

    func fetchExtensionPreviewSnapshot(
        requestID: String,
        token: String,
        after: Int
    ) async throws -> BrowserManagedFrameResponse {
        let segment = try pathSegment(requestID)
        let url = try makeURL(
            path: "/api/browser/preview/\(segment)/snapshot",
            queryItems: [URLQueryItem(name: "after", value: String(max(0, after)))]
        )
        var request = URLRequest(url: url)
        request.timeoutInterval = 8
        request.setValue("image/jpeg", forHTTPHeaderField: "Accept")
        request.setValue(token, forHTTPHeaderField: "X-Xopc-Preview")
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
        switch httpResponse.statusCode {
        case 200:
            let seq = Int(httpResponse.value(forHTTPHeaderField: "X-Xopc-Preview-Frame") ?? "") ?? (after + 1)
            return .frame(data: data, seq: seq, width: nil, height: nil)
        case 204:
            return .empty
        case 404:
            return .unavailable
        default:
            throw GatewayClientError.http(statusCode: httpResponse.statusCode, message: nil)
        }
    }

    // MARK: - Realtime Browser Live Signaling & Events via Shared DeviceEndpointHost

    func streamBrowserPreviewFrames() -> AsyncStream<BrowserPreviewFrameMessage> {
        AsyncStream { continuation in
            let task = Task {
                let host = await DeviceEndpointPool.shared.host(for: self)
                let stream = await host.browserPreviewFrames()
                for await frame in stream {
                    guard !Task.isCancelled else { break }
                    continuation.yield(frame)
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func streamBrowserLiveUpdates() -> AsyncStream<BrowserLiveUpdatedEvent> {
        AsyncStream { continuation in
            let task = Task {
                let host = await DeviceEndpointPool.shared.host(for: self)
                let stream = await host.browserLiveUpdates()
                for await event in stream {
                    guard !Task.isCancelled else { break }
                    continuation.yield(event)
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func sendBrowserPreviewPayloadData(_ payloadData: Data) async throws {
        let host = await DeviceEndpointPool.shared.host(for: self)
        _ = try await host.origin()
        try await host.sendBrowserPreviewPayloadData(payloadData)
    }

    func sendBrowserPreview(_ payload: [String: Any]) async throws {
        let payloadData = try JSONSerialization.data(withJSONObject: payload, options: [])
        try await sendBrowserPreviewPayloadData(payloadData)
    }
}

struct BrowserVaultLease: Equatable, Sendable {
    let conversationID: String
    let clientID: String
    let epoch: Int
    let origin: String

    init?(status: BrowserPreviewStatus?, conversationID: String?, clientID: String) {
        guard let status, status.available, status.isManaged, status.isOwnControl, !status.isPrivacyPaused,
              let origin = status.vaultOrigin, !origin.isEmpty, let conversationID,
              let epoch = status.controlEpoch, epoch > 0 else { return nil }
        self.conversationID = conversationID
        self.clientID = clientID
        self.epoch = epoch
        self.origin = origin
    }
}

struct BrowserVaultLogin: Decodable, Identifiable, Sendable {
    let id: String
    let label: String
    let usernameHint: String
    let origin: String
    let hasTotp: Bool
}

struct BrowserVaultResult: Decodable, Sendable {
    let filledPassword: Bool?
    let filledUsername: Bool?
    let filled: Bool?
    let remainingSeconds: Int?
}

extension GatewayClient {
    func browserVaultLogins(_ lease: BrowserVaultLease) async throws -> [BrowserVaultLogin] {
        struct Payload: Decodable { let entries: [BrowserVaultLogin] }
        struct Logins: Decodable { let payload: Payload }
        let data: Logins = try await request(path: "/api/browser/vault", queryItems: [
            URLQueryItem(name: "origin", value: lease.origin),
            URLQueryItem(name: "conversationId", value: lease.conversationID),
            URLQueryItem(name: "clientId", value: lease.clientID),
            URLQueryItem(name: "epoch", value: String(lease.epoch))
        ], timeout: 10)
        return data.payload.entries.filter { $0.origin == lease.origin }
    }

    func browserVaultFill(_ lease: BrowserVaultLease, login: String, otp: Bool) async throws -> BrowserVaultResult {
        struct Fill: Encodable {
            let clientId: String
            let epoch: Int
            let credentialId: String
        }
        struct Result: Decodable { let payload: BrowserVaultResult }
        let path = try pathSegment(lease.conversationID)
        let action = otp ? "vault-totp" : "vault-fill"
        let result: Result = try await request(
            path: "/api/browser/managed/\(path)/\(action)", method: "POST",
            body: encoder.encode(Fill(clientId: lease.clientID, epoch: lease.epoch, credentialId: login)), timeout: 10
        )
        return result.payload
    }
}
